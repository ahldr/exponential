use serde::Serialize;

const MAX_TRACE_CELLS: usize = 512 * 1024;
const MAX_DIFF_LINES: usize = 100_000;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub(crate) struct Hunk {
    pub(crate) before_start: usize,
    pub(crate) before_end: usize,
    pub(crate) after_start: usize,
    pub(crate) after_end: usize,
    pub(crate) before: String,
    pub(crate) after: String,
}

#[derive(Debug)]
pub(crate) struct TooLarge;

struct Span {
    before_start: usize,
    before_end: usize,
    after_start: usize,
    after_end: usize,
}

enum Op {
    Equal(usize),
    Delete(usize),
    Insert(usize),
}

pub(crate) fn hunks(before: &str, after: &str, limit: usize) -> Result<Vec<Hunk>, TooLarge> {
    let spans = spans(before, after);
    let mut total = 0usize;
    for span in &spans {
        let size =
            (span.before_end - span.before_start).saturating_add(span.after_end - span.after_start);
        total = total.saturating_add(size);
        if total > limit {
            return Err(TooLarge);
        }
    }
    Ok(spans
        .into_iter()
        .map(|span| Hunk {
            before_start: span.before_start,
            before_end: span.before_end,
            after_start: span.after_start,
            after_end: span.after_end,
            before: before[span.before_start..span.before_end].to_owned(),
            after: after[span.after_start..span.after_end].to_owned(),
        })
        .collect())
}

pub(crate) fn map_offset(before: &str, after: &str, offset: usize) -> Option<usize> {
    if offset > before.len() {
        return None;
    }
    let spans = spans(before, after);
    let mut shift = 0isize;
    for span in spans {
        if offset < span.before_start {
            break;
        }
        if span.before_start == span.before_end && offset == span.before_start {
            return Some(span.after_end);
        }
        if offset < span.before_end {
            return None;
        }
        if offset == span.before_end {
            return Some(span.after_end);
        }
        shift = span.after_end as isize - span.before_end as isize;
    }
    usize::try_from(offset as isize + shift).ok()
}

fn spans(before: &str, after: &str) -> Vec<Span> {
    if before == after {
        return Vec::new();
    }
    let a: Vec<&str> = before.split_inclusive('\n').collect();
    let b: Vec<&str> = after.split_inclusive('\n').collect();
    if a.len() > MAX_DIFF_LINES || b.len() > MAX_DIFF_LINES {
        return byte_fallback_span(before, after).into_iter().collect();
    }
    match line_ops(&a, &b) {
        Some(ops) => ops_to_spans(&a, &b, ops),
        None => byte_fallback_span(before, after).into_iter().collect(),
    }
}

fn ops_to_spans(a: &[&str], b: &[&str], ops: Vec<Op>) -> Vec<Span> {
    let mut spans = Vec::new();
    let mut a_off = 0usize;
    let mut b_off = 0usize;
    let mut current: Option<Span> = None;
    for op in ops {
        match op {
            Op::Equal(index) => {
                if let Some(span) = current.take() {
                    spans.push(span);
                }
                let len = a[index].len();
                a_off += len;
                b_off += len;
            }
            Op::Delete(index) => {
                let span = current.get_or_insert(Span {
                    before_start: a_off,
                    before_end: a_off,
                    after_start: b_off,
                    after_end: b_off,
                });
                let len = a[index].len();
                span.before_end += len;
                a_off += len;
            }
            Op::Insert(index) => {
                let span = current.get_or_insert(Span {
                    before_start: a_off,
                    before_end: a_off,
                    after_start: b_off,
                    after_end: b_off,
                });
                let len = b[index].len();
                span.after_end += len;
                b_off += len;
            }
        }
    }
    if let Some(span) = current {
        spans.push(span);
    }
    spans
}

fn byte_fallback_span(before: &str, after: &str) -> Option<Span> {
    let before_bytes = before.as_bytes();
    let after_bytes = after.as_bytes();
    let mut prefix = 0usize;
    while prefix < before_bytes.len()
        && prefix < after_bytes.len()
        && before_bytes[prefix] == after_bytes[prefix]
    {
        prefix += 1;
    }
    while prefix > 0 && (!before.is_char_boundary(prefix) || !after.is_char_boundary(prefix)) {
        prefix -= 1;
    }
    let before_rest = before_bytes.len() - prefix;
    let after_rest = after_bytes.len() - prefix;
    let mut suffix = 0usize;
    while suffix < before_rest
        && suffix < after_rest
        && before_bytes[before_bytes.len() - 1 - suffix]
            == after_bytes[after_bytes.len() - 1 - suffix]
    {
        suffix += 1;
    }
    while suffix > 0
        && (!before.is_char_boundary(before.len() - suffix)
            || !after.is_char_boundary(after.len() - suffix))
    {
        suffix -= 1;
    }
    let before_end = before.len() - suffix;
    let after_end = after.len() - suffix;
    if prefix == before_end && prefix == after_end {
        return None;
    }
    Some(Span {
        before_start: prefix,
        before_end,
        after_start: prefix,
        after_end,
    })
}

fn line_ops(a: &[&str], b: &[&str]) -> Option<Vec<Op>> {
    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];
    if a_mid.is_empty() && b_mid.is_empty() {
        return Some(Vec::new());
    }
    let mut ops = Vec::new();
    for index in 0..prefix {
        ops.push(Op::Equal(index));
    }
    let middle = middle_ops(a_mid, b_mid)?;
    for op in middle {
        ops.push(match op {
            Op::Equal(index) => Op::Equal(prefix + index),
            Op::Delete(index) => Op::Delete(prefix + index),
            Op::Insert(index) => Op::Insert(prefix + index),
        });
    }
    for offset in 0..suffix {
        ops.push(Op::Equal(a.len() - suffix + offset));
    }
    Some(ops)
}

fn middle_ops(a: &[&str], b: &[&str]) -> Option<Vec<Op>> {
    let n = a.len();
    let m = b.len();
    if n == 0 {
        return Some((0..m).map(Op::Insert).collect());
    }
    if m == 0 {
        return Some((0..n).map(Op::Delete).collect());
    }
    let max = n + m;
    let offset = max as isize;
    let v_len = 2 * max + 1;
    if v_len > MAX_TRACE_CELLS {
        return None;
    }
    let mut v = vec![0isize; v_len];
    let mut trace = Vec::new();
    let mut final_d = None;
    'outer: for d in 0..=max {
        let needed = v_len.checked_mul(trace.len().saturating_add(1))?;
        if needed > MAX_TRACE_CELLS {
            return None;
        }
        trace.push(v.clone());
        let d_isize = d as isize;
        let mut k = -d_isize;
        while k <= d_isize {
            let idx = (k + offset) as usize;
            let mut x = if k == -d_isize || (k != d_isize && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x < n as isize && y < m as isize && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[idx] = x;
            if x >= n as isize && y >= m as isize {
                final_d = Some(d);
                break 'outer;
            }
            k += 2;
        }
    }
    let final_d = final_d?;
    let mut ops = Vec::new();
    let mut x = n as isize;
    let mut y = m as isize;
    for d in (0..=final_d).rev() {
        let v = &trace[d];
        let d_isize = d as isize;
        let k = x - y;
        let (prev_k, prev_x) = if d == 0 {
            (0, 0)
        } else {
            let prev_k = if k == -d_isize
                || (k != d_isize && v[(k - 1 + offset) as usize] < v[(k + 1 + offset) as usize])
            {
                k + 1
            } else {
                k - 1
            };
            (prev_k, v[(prev_k + offset) as usize])
        };
        let prev_y = prev_x - prev_k;
        while x > prev_x && y > prev_y {
            ops.push(Op::Equal((x - 1) as usize));
            x -= 1;
            y -= 1;
        }
        if d > 0 {
            if x == prev_x {
                ops.push(Op::Insert((y - 1) as usize));
                y -= 1;
            } else {
                ops.push(Op::Delete((x - 1) as usize));
                x -= 1;
            }
        }
    }
    while x > 0 && y > 0 {
        ops.push(Op::Equal((x - 1) as usize));
        x -= 1;
        y -= 1;
    }
    ops.reverse();
    Some(ops)
}

#[cfg(test)]
mod tests {
    use super::hunks;

    fn apply(before: &str, hunks: &[super::Hunk]) -> String {
        let mut out = String::new();
        let mut cursor = 0;
        for hunk in hunks {
            assert_eq!(hunk.before.len(), hunk.before_end - hunk.before_start);
            assert_eq!(hunk.after.len(), hunk.after_end - hunk.after_start);
            out.push_str(&before[cursor..hunk.before_start]);
            out.push_str(&hunk.after);
            cursor = hunk.before_end;
        }
        out.push_str(&before[cursor..]);
        out
    }

    #[test]
    fn hunks_reconstruct_exact_bytes_for_moves_and_edits() {
        let cases = [
            ("", "a\n"),
            ("a\n", ""),
            ("a\nb\nc\n", "a\nX\nc\n"),
            ("a\nb\nc\nd\n", "c\nd\na\nb\n"),
            ("one\r\ntwo\r\nthree\r\n", "one\r\ntwo\r\nthree\r\nfour\r\n"),
            ("* TODO A\nbody\n", "* TODO [#A] A\nbody\n"),
        ];
        for (before, after) in cases {
            let result = hunks(before, after, usize::MAX).unwrap();
            assert_eq!(apply(before, &result), after);
        }
        assert_eq!(hunks("same\n", "same\n", usize::MAX).unwrap().len(), 0);
        let moved = hunks("a\nb\nc\nd\n", "c\nd\na\nb\n", usize::MAX).unwrap();
        assert!(moved.len() >= 2);
    }

    #[test]
    fn hunk_limit_refuses_oversized_previews() {
        assert!(hunks("old\n", "new\n", 3).is_err());
    }

    #[test]
    fn large_line_changes_use_bounded_fallback_and_translate_offsets() {
        let before = (0..1500)
            .map(|index| format!("old {index}\n"))
            .collect::<String>();
        let after = (0..1500)
            .map(|index| format!("new {index}\n"))
            .collect::<String>();
        let result = hunks(&before, &after, 64 * 1024).unwrap();
        assert_eq!(apply(&before, &result), after);
        assert_eq!(result.len(), 1);
        let before = format!("title :abcde:\n{body}", body = "x".repeat(4000));
        let after = format!("title :abcde:more\n{body}", body = "x".repeat(4000));
        let offset = before.find("xxxx").unwrap();
        assert_eq!(super::map_offset(&before, &after, offset), Some(offset + 4));
        let huge_before = "a\n".repeat(1500);
        let huge_after = "b\n".repeat(1500);
        assert_eq!(super::map_offset(&huge_before, &huge_after, 10), None);
    }
}
