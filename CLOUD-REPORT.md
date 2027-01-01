# Highlight builds (carve-latex 80)

Base: `origin/main` at 6ad7068. Everything below was reproduced on the base first.

## What changed

All changes are in `src/render.ts` (+41/-15), tests in the new `tests/highlights.test.mjs`. One commit per cause:

1. **Non-text in a highlight stopped the build.** `\hl` from soul reads its argument letter by letter. Math, citations, superscript, subscript, images and cross-references broke it. Each now sits in an `\mbox`, as links and struck text already did. In bold or italic text with math, only the math is boxed, so the rest still wraps. Display math in a highlight prints as `\displaystyle` inline math, because a box cannot hold a display.
2. **A highlight in a numbered heading stopped the build.** The heading now gets a short text without the highlight for the table of contents, bookmarks and running heads: `\section[{Head mark}]{Head \hl{mark}}`.
3. **Text loss, not in the issue, found while reading the PDFs.** A character past U+00FF at the end of a highlighted word was not printed: `{=said “hello” now… a – b=}` lost the closing quote, the ellipsis and the dash, and `{=Łódź=}` lost its last letter. soul measures words in an 8-bit font where these characters have no width. A 1sp kern after such a character keeps it.
4. **A highlight inside a highlight stopped the build, also not in the issue** (`soul Error: Reconstruction failed`). The inner one now prints as text of the outer one.

No spec clause decides any of this; it is PDF output only. No existing expectation was changed.

## Changelog lines

- A highlight that contains math, a citation, a superscript, a subscript, an image or a cross-reference no longer stops the PDF build.
- A highlight in a heading no longer stops the PDF build; the table of contents and bookmarks show its plain text.
- A highlighted word keeps its last character when that is a typographic quote, a dash, an ellipsis or another character past U+00FF.
- A highlight inside another highlight no longer stops the PDF build.

## Repro

```
printf '= Head {=mark=}\n\nText.\n' > repro.crv
node dist/cli.js repro.crv --pdf --toc --output repro.pdf; pdftotext -nopgbrk repro.pdf -
```

Before (TeX Live 2023): exit 1, `./repro-base-dist.tex:46: Argument of \let has an extra }.`, no PDF.

After: exit 0. The text (blank lines removed) is `Contents / 1 Head mark / 2 / 1 / 1 / Head mark / Text. / 2`. The bookmark is `Head mark`.

## Tests

- `npm run check`: clean. `npm test`: 223 tests, 222 pass, 0 fail, 1 skipped (needs Graphviz `dot`, skipped before too). The base had 213.
- 10 new tests. Each failed before the fix of its commit. Four build a real PDF and are skipped where `lualatex` or `pdftotext` is missing. The `test` job of CI installs no TeX, so they skip there. They also pass with TeX Live 2026.
- The `resolved-range` job (`npm install --no-package-lock`, check, test) in a fresh clone: engine 0.2.4, 222 pass, 1 skipped.
- `npm pack --dry-run`: works.

### PDF matrix

Engine: the repository supports LuaLaTeX only. TeX Live 2023 came from Ubuntu, where CI also installs its TeX from; TeX Live 2026 is the full TinyTeX bundle.

283 documents: 10 places (paragraph, heading level 1 and 3, figure caption, table caption, table cell with head cell, quote, footnote, term, list item) times up to 29 contents (plain, bold, italics, code, link, autolink, footnote, line break, long text, math, fraction, citation, mixes of these, scripts, accents and quotes, TeX special characters, image, reference, tag and others). The line break was tried in paragraph, quote and list item only.

| | before | after |
|---|---|---|
| TeX Live 2023, without heading level 3 | 255 documents, 92 fail | 255 documents, 0 fail |
| TeX Live 2023, all | not run | 283 documents, 0 fail |
| TeX Live 2026 | 100 documents, 44 fail | 283 documents, 2 fail (an image in a heading, see below) |

- Each of the 283 documents was also built without the highlight markers. Text and bookmarks are the same in 280. The other 3 are long text in a table cell or term that runs off the page with and without a highlight; only the cut is a few letters apart.
- Of the 163 documents that built before, all still build. 147 have the same text, and 16 got back characters that cause 3 had lost.
- The matrix ran before commit 4. The LaTeX of all 283 documents is identical after it.
- Also built: all five presets with a highlight in a heading, unnumbered headings in frontmatter, heading levels 5 and 6, and the lists of figures and tables with highlighted captions.

### Repository examples and spec files

- The PDF builds of the CI smoke job (paper, interchange, notes, figures, book project, five presets) ran before and after on commit 3: all exit 0, and the `pdftotext` output is the same for all 10. The notes document has its 9 footnote destinations.
- All 1322 `.crv` and `.md` files of the spec repository: LaTeX and reports are the same before and after. Only 2 of them print a highlight, so this says little about highlights.

### Time of `renderCarve` on 128 KB, median

| document | before | after |
|---|---|---|
| ordinary | 276 ms | 287 ms |
| `= Head {=mark=}` repeated | 215 ms | 232 ms |
| highlight with math repeated | 313 ms | 316 ms |
| highlight with quotes repeated | 94 ms | 97 ms |
| one highlight of 128 KB | 257 ms | 275 ms |

An earlier run on commit 3 had the ordinary document at 284 ms before and 269 ms after, so that difference is noise.

## What did not match the task

- The issue names only TinyTeX 2026. The same errors occur with TeX Live 2023.
- The issue has two symptoms; both reproduced. Causes 3 and 4 are additions.
- An unnumbered heading (`numberedHeadings: false`) is starred. A plain highlight in one already built on TeX Live 2023.

## Still open

- **A long link in a highlight does not wrap.** It sits in one box and runs off the line (overfull by 138 pt in a test with 25 words), before and after. The same holds for struck or underlined text, a long citation, and bold text that contains a link or a footnote. An existing test fixes the whole box for a font run with a note, so it was left.
- **An image in a heading fails on TeX Live 2026 without any highlight** when it prints as its description (`= Head ![alt](a.svg)`): `Argument of \boxframe has an extra }`. TeX Live 2023 builds it, with stray words in the bookmark.
- **An autolink in a heading garbles the bookmark**, with or without a highlight.
- **The `id` of display math inside a highlight is not written as a label**, so a cross-reference to it stays unresolved. Such a document did not build before.
- Characters that the document font lacks (Cyrillic in Latin Modern) print as gaps, in a highlight and outside it.

## Not run

- Node 20 and 24; only Node 22 was used.
- The GitHub workflows themselves.

DONE
