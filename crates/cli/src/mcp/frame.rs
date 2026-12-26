use std::io::{self, BufRead, ErrorKind, Write};

pub(super) const MAX_FRAME_BYTES: usize = 64 * 1024;
pub(super) const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

pub(super) enum ReadFrame {
    Line(String),
    TooLarge,
    InvalidUtf8,
    Eof,
}

pub(super) struct FrameReader<R> {
    reader: R,
    buf: Vec<u8>,
    max_frame_bytes: usize,
}

impl<R: BufRead> FrameReader<R> {
    pub(super) fn new(reader: R, max_frame_bytes: usize) -> Self {
        Self {
            reader,
            buf: Vec::new(),
            max_frame_bytes,
        }
    }

    pub(super) fn read_frame(&mut self) -> io::Result<ReadFrame> {
        loop {
            let available = match self.reader.fill_buf() {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if available.is_empty() {
                self.buf.clear();
                return Ok(ReadFrame::Eof);
            }
            if let Some(newline) = available.iter().position(|&byte| byte == b'\n') {
                return self.finish_line(newline);
            }
            let total_len = self.buf.len().checked_add(available.len());
            let could_end_with_crlf = total_len.is_some_and(|len| {
                self.max_frame_bytes.checked_add(1) == Some(len)
                    && available.last().is_some_and(|&byte| byte == b'\r')
            });
            if total_len.is_none_or(|len| len > self.max_frame_bytes && !could_end_with_crlf) {
                self.buf.clear();
                return self.drain_line();
            }
            let consumed = available.len();
            self.buf.extend_from_slice(available);
            self.reader.consume(consumed);
        }
    }

    fn finish_line(&mut self, newline: usize) -> io::Result<ReadFrame> {
        let (line_chunk, ends_with_cr) = {
            let available = self.reader.fill_buf()?;
            let line_chunk = available[..newline].to_vec();
            let ends_with_cr = line_chunk
                .last()
                .or_else(|| self.buf.last())
                .is_some_and(|&byte| byte == b'\r');
            (line_chunk, ends_with_cr)
        };
        let total_len = self.buf.len().checked_add(line_chunk.len());
        let effective_len = total_len.map(|len| if ends_with_cr { len - 1 } else { len });
        self.reader.consume(newline + 1);
        if effective_len.is_none_or(|len| len > self.max_frame_bytes) {
            self.buf.clear();
            return Ok(ReadFrame::TooLarge);
        }
        self.buf.extend_from_slice(&line_chunk);
        if ends_with_cr {
            self.buf.pop();
        }
        Ok(match String::from_utf8(std::mem::take(&mut self.buf)) {
            Ok(line) => ReadFrame::Line(line),
            Err(_) => ReadFrame::InvalidUtf8,
        })
    }

    fn drain_line(&mut self) -> io::Result<ReadFrame> {
        loop {
            let available = match self.reader.fill_buf() {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if available.is_empty() {
                return Ok(ReadFrame::TooLarge);
            }
            if let Some(newline) = available.iter().position(|&byte| byte == b'\n') {
                self.reader.consume(newline + 1);
                return Ok(ReadFrame::TooLarge);
            }
            let consumed = available.len();
            self.reader.consume(consumed);
        }
    }
}

struct BoundedBuffer {
    bytes: Vec<u8>,
    limit: usize,
}

impl Write for BoundedBuffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > self.limit.saturating_sub(self.bytes.len()) {
            return Err(io::Error::other("response exceeds limit"));
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn encode_bounded(value: &impl serde::Serialize, limit: usize) -> Option<Vec<u8>> {
    let mut output = BoundedBuffer {
        bytes: Vec::new(),
        limit,
    };
    serde_json::to_writer(&mut output, value).ok()?;
    Some(output.bytes)
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::io::Read;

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

    fn reader(
        chunks: VecDeque<&'static [u8]>,
        max: usize,
    ) -> FrameReader<io::BufReader<ChunkedReader>> {
        FrameReader::new(io::BufReader::new(ChunkedReader(chunks)), max)
    }

    #[test]
    fn enforces_frame_limit_across_crlf_chunk_boundary() {
        let mut frames = reader(VecDeque::from([&b"0123456789"[..], b"\r\n"]), 10);
        assert!(
            matches!(frames.read_frame().unwrap(), ReadFrame::Line(line) if line == "0123456789")
        );

        let mut frames = reader(VecDeque::from([&b"0123456789"[..], b"X\n"]), 10);
        assert!(matches!(frames.read_frame().unwrap(), ReadFrame::TooLarge));
    }

    #[test]
    fn oversized_frame_is_rejected_and_following_frame_is_kept() {
        let mut frames = reader(VecDeque::from([&b"0123456789abcdef"[..], b"\nok\n"]), 8);
        assert!(matches!(frames.read_frame().unwrap(), ReadFrame::TooLarge));
        assert!(matches!(frames.read_frame().unwrap(), ReadFrame::Line(line) if line == "ok"));
        assert!(matches!(frames.read_frame().unwrap(), ReadFrame::Eof));
    }

    #[test]
    fn reports_invalid_utf8_and_resumes_at_next_line() {
        let mut frames = reader(VecDeque::from([&b"\xff\xfe\nok\n"[..]]), 16);
        assert!(matches!(
            frames.read_frame().unwrap(),
            ReadFrame::InvalidUtf8
        ));
        assert!(matches!(frames.read_frame().unwrap(), ReadFrame::Line(line) if line == "ok"));
    }

    #[test]
    fn bounded_encoding_refuses_oversized_responses() {
        let value = serde_json::json!({"text": "x".repeat(64)});
        assert!(encode_bounded(&value, 1024).is_some());
        assert!(encode_bounded(&value, 16).is_none());
    }
}
