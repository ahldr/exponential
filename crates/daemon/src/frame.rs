use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::Serialize;

pub const DEFAULT_MAX_FRAME_BYTES: usize = 64 * 1024;

const HTTP_METHODS: &[&[u8]] = &[
    b"GET ",
    b"POST ",
    b"PUT ",
    b"DELETE ",
    b"HEAD ",
    b"OPTIONS ",
    b"PATCH ",
    b"CONNECT ",
    b"TRACE ",
];

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum ReadFrame {
    Line(String),
    TooLarge,
    InvalidUtf8,
    HttpProbe,
    Eof,
}

pub(crate) struct FrameReader<R> {
    reader: BufReader<R>,
    buf: Vec<u8>,
    max_frame_bytes: usize,
}

impl<R: Read> FrameReader<R> {
    pub(crate) fn new(reader: R, max_frame_bytes: usize) -> Self {
        Self {
            reader: BufReader::new(reader),
            buf: Vec::new(),
            max_frame_bytes,
        }
    }

    pub(crate) fn read_frame(
        &mut self,
        deadline: Instant,
        shutdown: &AtomicBool,
    ) -> io::Result<ReadFrame> {
        loop {
            check_shutdown(shutdown)?;
            if self.reader.buffer().is_empty() {
                check_deadline(deadline)?;
            }
            let available = match self.reader.fill_buf() {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error)
                    if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) =>
                {
                    continue;
                }
                Err(error) => return Err(error),
            };
            check_shutdown(shutdown)?;
            if available.is_empty() {
                self.buf.clear();
                return Ok(ReadFrame::Eof);
            }

            if starts_with_http_method(&self.buf, available) {
                self.buf.clear();
                return Ok(ReadFrame::HttpProbe);
            }

            if let Some(newline) = available.iter().position(|&byte| byte == b'\n') {
                return Ok(self.finish_line(newline));
            }

            let total_len = self.buf.len().checked_add(available.len());
            let could_end_with_crlf = total_len.is_some_and(|len| {
                self.max_frame_bytes.checked_add(1) == Some(len)
                    && available.last().is_some_and(|&byte| byte == b'\r')
            });
            if total_len.is_none_or(|len| len > self.max_frame_bytes && !could_end_with_crlf) {
                self.buf.clear();
                return Ok(ReadFrame::TooLarge);
            }

            let consumed = available.len();
            self.buf.extend_from_slice(available);
            self.reader.consume(consumed);
        }
    }

    fn finish_line(&mut self, newline: usize) -> ReadFrame {
        let available = self.reader.buffer();
        let line_chunk = &available[..newline];
        let total_len = self.buf.len().checked_add(line_chunk.len());
        let ends_with_cr = line_chunk
            .last()
            .or_else(|| self.buf.last())
            .is_some_and(|&byte| byte == b'\r');
        let effective_len = total_len.map(|len| if ends_with_cr { len - 1 } else { len });
        if effective_len.is_none_or(|len| len > self.max_frame_bytes) {
            self.reader.consume(newline + 1);
            self.buf.clear();
            return ReadFrame::TooLarge;
        }

        self.buf.extend_from_slice(line_chunk);
        if ends_with_cr {
            self.buf.pop();
        }
        self.reader.consume(newline + 1);
        match String::from_utf8(std::mem::take(&mut self.buf)) {
            Ok(line) => ReadFrame::Line(line),
            Err(_) => ReadFrame::InvalidUtf8,
        }
    }
}

pub(crate) fn write_response(writer: &mut impl Write, response: &impl Serialize) -> io::Result<()> {
    let encoded = serde_json::to_vec(response)
        .map_err(|error| io::Error::new(ErrorKind::InvalidData, error))?;
    write_encoded(writer, &encoded)
}

pub(crate) fn write_encoded(writer: &mut impl Write, encoded: &[u8]) -> io::Result<()> {
    writer.write_all(encoded)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

fn check_shutdown(shutdown: &AtomicBool) -> io::Result<()> {
    if shutdown.load(Ordering::Acquire) {
        return Err(io::Error::new(
            ErrorKind::ConnectionAborted,
            "server shutting down",
        ));
    }
    Ok(())
}

fn check_deadline(deadline: Instant) -> io::Result<()> {
    if Instant::now() >= deadline {
        return Err(io::Error::new(ErrorKind::TimedOut, "frame read timed out"));
    }
    Ok(())
}

fn starts_with_http_method(buffered: &[u8], incoming: &[u8]) -> bool {
    let mut head = [0_u8; 8];
    let mut len = 0;
    for &byte in buffered.iter().chain(incoming.iter()).take(head.len()) {
        head[len] = byte;
        len += 1;
    }
    let slice = &head[..len];
    HTTP_METHODS.iter().any(|method| slice.starts_with(method))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;

    struct ChunkedReader(VecDeque<&'static [u8]>);

    impl Read for ChunkedReader {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let Some(chunk) = self.0.pop_front() else {
                return Ok(0);
            };
            let count = chunk.len().min(out.len());
            out[..count].copy_from_slice(&chunk[..count]);
            if count < chunk.len() {
                self.0.push_front(&chunk[count..]);
            }
            Ok(count)
        }
    }

    fn read(reader: &mut FrameReader<impl Read>) -> ReadFrame {
        let shutdown = AtomicBool::new(false);
        reader
            .read_frame(
                Instant::now() + std::time::Duration::from_secs(1),
                &shutdown,
            )
            .unwrap()
    }

    #[test]
    fn enforces_max_frame_bytes_across_crlf_chunk_boundary() {
        let mut reader = FrameReader::new(
            ChunkedReader(VecDeque::from([&b"0123456789"[..], b"\r\n"])),
            10,
        );
        assert_eq!(read(&mut reader), ReadFrame::Line("0123456789".into()));

        let mut reader = FrameReader::new(
            ChunkedReader(VecDeque::from([&b"0123456789"[..], b"X\n"])),
            10,
        );
        assert_eq!(read(&mut reader), ReadFrame::TooLarge);

        let mut reader = FrameReader::new(
            ChunkedReader(VecDeque::from([&b"0123456789\r"[..], b"X\n"])),
            10,
        );
        assert_eq!(read(&mut reader), ReadFrame::TooLarge);
    }

    #[test]
    fn detects_http_probe_split_across_chunks_even_when_exceeding_frame_limit() {
        let mut reader = FrameReader::new(
            ChunkedReader(VecDeque::from([&b"PO"[..], b"ST / HTTP/1.1\r\n"])),
            8,
        );
        assert_eq!(read(&mut reader), ReadFrame::HttpProbe);
    }

    #[test]
    fn reports_invalid_utf8_and_resumes_at_next_line() {
        let input: &[u8] = b"\xff\xfe\nok\n";
        let mut reader = FrameReader::new(input, 16);
        assert_eq!(read(&mut reader), ReadFrame::InvalidUtf8);
        assert_eq!(read(&mut reader), ReadFrame::Line("ok".into()));
        assert_eq!(read(&mut reader), ReadFrame::Eof);
    }

    #[test]
    fn stops_on_shutdown_and_deadline_between_reads() {
        let shutdown = AtomicBool::new(true);
        let mut reader = FrameReader::new(ChunkedReader(VecDeque::new()), 16);
        let error = reader
            .read_frame(
                Instant::now() + std::time::Duration::from_secs(1),
                &shutdown,
            )
            .unwrap_err();
        assert_eq!(error.kind(), ErrorKind::ConnectionAborted);

        let shutdown = AtomicBool::new(false);
        let mut reader = FrameReader::new(ChunkedReader(VecDeque::new()), 16);
        let error = reader.read_frame(Instant::now(), &shutdown).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::TimedOut);
    }

    #[test]
    fn consumes_buffered_frame_even_when_deadline_passed() {
        let shutdown = AtomicBool::new(false);
        let mut reader = FrameReader::new(ChunkedReader(VecDeque::from([&b"one\ntwo\n"[..]])), 16);
        assert_eq!(read(&mut reader), ReadFrame::Line("one".into()));
        assert_eq!(
            reader.read_frame(Instant::now(), &shutdown).unwrap(),
            ReadFrame::Line("two".into())
        );
    }
}
