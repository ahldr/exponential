# orgize parser evaluation

**Task:** ORG-1  
**Evaluated:** `orgize` 0.10.0-alpha.10 from crates.io  
**Environment:** pinned Rust toolchain from `nix develop`; release build on macOS

## Reproduction

The experiment used a temporary Cargo project outside the repository, with the
dependency pinned exactly:

```toml
[dependencies]
orgize = "=0.10.0-alpha.10"
```

`Org::parse(input)` parsed fixtures and `Org::to_org()` was compared byte for
byte with the input. Rowan syntax nodes were traversed to read `text_range()`
and headline ASTs. Malformed samples included an unterminated property drawer,
an unterminated source block, and an invalid priority. The scale sample
contained 100,000 two-line headings (`** TODO Task N` plus `body`).

Reproduce with a temporary Cargo project and:

```sh
nix develop -c cargo run --release
```

## Findings

- **Byte preservation:** CRLF, repeated spaces and the tested Org text survived
  `parse` → `to_org` unchanged (116 input and output bytes). The syntax API
  exposes Rowan text ranges; the heading range for `Keep  spaces` was bytes
  `41..79`. This is promising for source-oriented edits, but one sample does
  not establish preservation for all constructs or edits.
- **Malformed input:** the three malformed samples were returned unchanged,
  but parsing was infallible and produced a `DOCUMENT` root without error
  nodes. The library did not report the malformed property drawer, missing
  source-block terminator, or invalid priority. Callers would need independent
  validation and cannot use parse success as a validity check.
- **Source blocks:** for `#+BEGIN_SRC rust\n* hidden\n#+END_SRC\n`, the AST
  exposed `* hidden` as a `HEADLINE`, and represented `#+BEGIN_SRC` /
  `#+END_SRC` as paragraph text with subscript nodes. This conflicts with the
  requirement that source-block contents not be interpreted as outline nodes.
- **Large outline:** the release run parsed 2,388,890 bytes / 100,000 headings
  in 61 ms and round-tripped the bytes. This is a single local timing, not a
  memory, worst-case, or comparative benchmark.

## Recommendation and limitations

Do not adopt this release as the sole Org parser for managed vault operations.
The source-block result violates an important parsing boundary, and malformed
input receives no diagnostics. The lossless tree and useful byte ranges remain
promising; reconsider a maintained release or fork only after regression
fixtures show correct block handling and validation can report malformed
constructs. Do not add a production dependency based on this evaluation.

This was a bounded probe, not comprehensive Org conformance, security review,
cross-platform benchmark, or memory benchmark. No repository code depends on
orgize.
