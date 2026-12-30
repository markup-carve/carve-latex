# Changelog

Notable changes to `@markup-carve/carve-latex`.

## [Unreleased]

## [0.2.4] - 2026-12-31

### Breaking

- The package requires Node.js 20.19 or later, which the Carve engine 0.2.4 needs. Update Node.js 20.0 to 20.18 before installing (#78).
- LaTeX output is refused when the output path ends in `.pdf`, also when the path comes from a project's `output`. Add `--pdf` or `--bundle`, or pass `--output` with a `.tex` name (#72).
- `failOn` now works in library calls, where rendering throws, and in a project's `publish` settings. An unknown, empty or missing threshold is refused (#72).
- `--strict` and `--fail-on` stop on findings that were not reported before. Fix the source, or leave the option out:
  - an include in a single file that was not expanded (#69);
  - a comment between table rows (#68);
  - a footnote that is defined twice (#67, #75);
  - a printed snippet use that stays as source, and a `dot`, `graphviz` or `vega-lite` fence (#72);
  - an image in a format LuaLaTeX cannot read (#77).
- A citation key that BibLaTeX can read is written unchanged. A `.bib` file adapted to the old spelling, such as `foo-bar` for `foo+bar`, needs the real key again. A key it cannot read is changed and reported as `citation-key-changed` (#67).
- The `book`, `thesis` and `technical-report` presets print a top-level heading as a chapter. Pass `--class article` for sections (#72).
- A single file expands its `{{ path }}` includes from its own directory and below. Pass `--no-includes` to keep the directives (#69).
- A file, or a chapter of a project, expands at most 1,000 includes, refused ones counted. The rest stay as directives and are reported on stderr as `include-budget`. `--strict` refuses them in a single file; a project build only warns. Split a file that needs more (#78).

### Fixes

- Highlighted code keeps every character. `$n`, `1e3`, `1_000` and `12px` lost theirs (#66).
- An ordered list prints the style and delimiter the author wrote (#66).
- Only `[x]` prints a checked box. Other task states print an open box and are reported as `task-state-normalized` (#66).
- A width on the line above an image applies to that image (#66).
- A footnote with several references prints once, under one number. Notes that refer to each other no longer grow the output exponentially (#71).
- A footnote inside another note, a superscript, a subscript, ruby, a described term, or highlighted, underlined or struck text keeps its text (#71).
- A footnote in a table head, a table caption or a cell that spans rows keeps its text (#77).
- A footnote in a heading no longer stops a build with a table of contents (#75), and one with more than one block no longer stops it in a heading or a link (#77).
- A footnote in the caption of a figure, quote, code block or figure group keeps its text (#79).
- A captioned image, quote or code block inside a footnote no longer stops the build (#77).
- An SVG, GIF, WebP, AVIF, BMP, TIFF or ICO image no longer stops the build. It prints its description and is reported as `image-format-unsupported` (#77).
- Struck or underlined text in a highlight no longer stops the build (#75).
- A table read from AST JSON keeps its spans when they are given as counts only, and a vertical alignment in a head cell applies to its column (#70).
- Headings whose ids differ only in characters a LaTeX label cannot hold keep separate labels (#71), and so do abbreviations such as `C`, `C++` and `C#` in a glossary (#75).
- The citation key `*` no longer takes the entry of the key `untitled` (#75).
- A bibliography entry from the library, `--doi` or CSL no longer gets a second, unresolved record (#67).
- A project may use snippets and citations together (#69).
- Diagnostics and SARIF results of a project name the chapter they belong to (#69).
- `--watch` follows chapters that are added to the manifest later (#69).
- A build that fails its threshold no longer cuts off output that goes to a pipe (#72).
- A missing LuaLaTeX or Biber is named, with what to do, instead of `spawnSync lualatex ENOENT` (#77).

### Improvements

- LaTeX and PDF output is now built on Carve 0.2.4, whose `parse5` 8.1.1 fixes GHSA-wp8c-jm64-5g84 (#78).

## [0.2.3] - 2026-12-15

### Improvements

- LaTeX and PDF output is now built on Carve 0.2.2 (#65).

## [0.2.2] - 2026-12-13

### Breaking

- Local images load only from the document's directory, or from the project directory and `includeRoot` in a project. An absolute path, `../` or a symlink that leads elsewhere is dropped and reported as `image-outside-root`. `--asset-root A,B` adds directories, and the `assetRoots` option replaces the default; `[]` refuses every local image. Building an untrusted document before this change could copy any image or PDF the process can read into the output (#60).
- Library callers without an `assetRoot` are limited to the working directory. A caller that runs `prepareDiagrams()` and `renderAst()` itself must list the diagram directory in `assetRoots`; `compileAst()` does this already (#60).

### Fixes

- Document text can no longer inject TeX through caret notation. TeX reads `^^5c` as a backslash, and a link target, an image or bibliography path, or a bibliography entry carried it through unescaped, so compiling an untrusted document could read files and run Lua code. `^` is written as `%5E` in URLs, removed from paths and escaped in bibliography fields. Compile untrusted documents only with this version or later (#60).
- Quotes, `$` and control characters are removed from image and bibliography paths, because TeX drops or expands them itself (#60).
- A captioned figure group prints one figure with one caption. It printed two nested figures with the caption twice. The group and its panels now carry their labels, and panel captions no longer give a LaTeX error (#63).
- A captioned table carries its label, so references to it resolve (#63).
- Brackets are braced, so `[` at the start of a list item or after a line break is no longer read as a TeX argument, and `]` in a term, caption or citation prefix no longer ends one (#63).
- A citation prefix without a locator prints before the citation, not after it (#63).
- Bibliography fields keep `&`, `%`, `#`, `_` and `^`, which were dropped or broke the build, and URLs keep their percent escapes. A citation key with a space finds its entry (#63).
- A footnote that refers to itself no longer overflows the stack, and one in a caption no longer breaks the build (#63).
- Ids that differ only in an accent keep separate labels (#63).
- `--render-diagrams` renders fences again. It read field names from the 0.1 tree and left every diagram as source. PlantUML runs with its `SANDBOX` security profile unless `PLANTUML_SECURITY_PROFILE` is set (#63).
- Invalid YAML frontmatter is reported as `frontmatter-invalid` (#63).
- `--project` names the manifest when another file is on the command line too, and a chapter name may start with two dots (#63).
- In a project, a reference to a heading in another chapter resolves. Chapters that use the same id get a label each, and a reference points at its own chapter's. From a chapter without the id, a reference to one that several chapters use is reported and stays text (#64).
- In a project, two chapters that use the same footnote or snippet name print their own text. Both printed the last chapter's footnote (#64).
- `[text](#id)` jumps to the block, caption, cell or span with that id. The link had no target in the PDF. A link to an id the document does not have is reported as `link-target-missing` and prints its text (#64).
- A reference link without a definition prints as its source, `[a][]`, and is reported as `link-unresolved`. It was an empty link (#64).
- Quotes and lists nested deeper than LaTeX allows print without further indentation and are reported as `nesting-flattened`. They stopped the build (#64).
- A nested ordered list keeps its start number (#64).
- A quote that starts with a heading, a link inside a highlight and a verse line that ends in a backslash no longer give TeX errors (#64).
- Unresolved footnote references, control characters and a line break without text before it no longer give TeX errors (#63).

## [0.2.1] - 2026-12-12

### Fixes

- LaTeX export works with the published Carve 0.2.1 engine, including its typed public API and the new long-arrow output (#58).

### Improvements

- Require the published Carve 0.2.1 package instead of the release cut (#58).


## [0.2.0] - 2026-12-04

### Breaking

- Ported to Carve 0.2: the renderer reads the 0.2 tree (AST contract 2.0), and `readAst()` and `--from-json` refuse a 0.1 tree. It requires `@markup-carve/carve` 0.2 (#45).
- Citations are written `:cite[key]` with `locator`, `prefix`, `suffix` and `mode` attributes, and their definitions sit in a `::: bibliography` description list; `[@key]` is a mention in 0.2. `carveExtensions()` returns the `:cite` matcher (`citeExtension`) (#45).
- `::: theorem` and the other non-notice names are divs: an unknown name is flattened and reported as `container-flattened` instead of becoming a remark (#45).
- Include warnings use the engine's codes `include-outside-root`, `include-not-found` and `include-cycle` (#45).

### Added

- A thematic break with `{.page-break}` starts a new page (`\clearpage`) and draws no rule (#50).
- Named snippets print their value, and a leaf extension line prints its label as a paragraph (#53).

## [0.1.4] - 2026-11-12

### Fixed

- Per-cell table alignment is honored: a body cell's alignment applies to that cell, head-row header cells set their column default, and a head of several rows is treated as one head (#39).
- A paragraph split only by an erased `%%` comment line renders as one paragraph (#41).

### Added

- Diagnostics and include warnings name the included file they point into (`source.file`, SARIF artifact URI, `included from` in the CLI) (#40).
- Braced cell alignment (`|={>}`) is read; the old glued `|=>` still works and the engine reports it as `deprecated-cell-alignment` (#41).

### Changed

- Requires `@markup-carve/carve` 0.1.16 or later, from the npm registry (#44).

## [0.1.3] - 2026-10-23

### Breaking

- A custom template must define the `carvevalue` and `carveseparator` colors, which CSV and TSV fences now use; the bundled templates define both. The separator color was named `carvepunctuation` on `main` before this release and has no alias (#31, #33).

### Fixed

- A table head is ruled once: the `\bottomrule` drawn under the head's `\midrule` on every page is gone, and a head of several rows gets its `\midrule` below the last of them instead of the first (#35).

### Added

- CSV and TSV fences are highlighted: values, quoted strings (doubled quotes included) and separators each get a color, and the header record is bold (#30, #31). The separator is red so it stands apart from comment grey (#32).

### Changed

- Requires `@markup-carve/carve` 0.1.13 or later.

## [0.1.2] - 2026-10-14

### Fixed

- A table continuation line renders as a space between the joined lines, matching carve 0.1.11's `cell_wrap` node (#26).
- A `^` or `<` span marker that cannot span stays a cell of its own, keeping its continuation text. It used to be dropped, which shifted the rest of the row one column left (#26).
- `carve-latex --version` prints the installed version instead of `0.1.0` (#26).
- A `::: toc` placement prints `\tableofcontents` where it stands instead of rendering nothing, and the template's own table of contents is then left out. `::: footnotes` and the other placements render the blocks inside them and report `directive-normalized`; none is reported as an unsupported inline any more (#27, #28).
- A block extension renders its fallback (`block-extension-fallback-rendered`), or its payload as text when it has none (#27, #28).
- A `small_caps` node renders as `\textsc{...}` and keeps its marks. A `ruby` node stacks each annotation over its base, where it used to drop the text. Neither is reported as an unsupported inline any more (#27).

### Changed

- Requires `@markup-carve/carve` 0.1.11 or later (#26).

## [0.1.1] - 2026-10-08

### Fixed

- **Cross-references resolve instead of compiling to `??`.** A heading without
  an attribute block got no `\label`, because only an explicit id produced one,
  while every `</#Name>` pointing at it still emitted a `\cref`. `# Plan` plus
  `See </#Plan>.` wrote `\section{Plan}` with no label and a reference to it.
  The document now goes through the engine's own resolution pass, so a heading
  is labelled with the id the engine assigns - `# 1. First` takes `s-1-First`,
  since an id may not open with a digit. markup-carve/carve-latex#18
- **A reference that resolves to nothing is written as text.** It used to emit a
  `\cref` to a label that was never written, which compiles to `??` with only a
  LaTeX warning. It is now emitted as its own source text and reported under the
  new `crossref-unresolved` diagnostic code at `degraded` fidelity. This matters
  more since carve 0.1.8: names compare case exactly, so `</#plan>` against a
  heading written `{#Plan}` resolves to nothing rather than to the
  differently-cased target. markup-carve/carve-latex#18
- **A caption number away from the label position is printed.** It was dropped
  with a `caption-number-normalized` diagnostic, where the engine renders
  `A plot 1 of values: revised` for the same source. markup-carve/carve-latex#18

### Changed

- Requires `@markup-carve/carve` 0.1.10.

## [0.1.0] - 2026-10-01

### Added

- First release. Renders Carve source or the serialized Carve AST to editable
  LaTeX, and compiles a reproducible PDF with LuaLaTeX without shell escape.
- Publishing metadata from frontmatter, overridable per run: document class,
  table of contents, lists of figures and tables, abstract, keywords, margins
  and language.
- Five document presets selected with `--preset`: article, book, thesis,
  journal and technical report. Each is compiled in CI.
- Citations written in Carve source reach BibLaTeX, with bibliographies
  through Biber from `--bibliography`, CSL-JSON (`--csl`) and DOI (`--doi`)
  input, indexes through MakeIndex, and glossaries through `makeglossaries`.
- Admonitions and theorem kinds each render their own environment and carry
  their title.
- An auto-numbered caption draws its number from LaTeX's own counter.
- Project manifests (`--project`) describe a multi-document build and resolve
  includes under a contained root; `--bundle` writes the whole build tree.
- Diagnostics and gates: fidelity reports, SARIF output with source positions,
  `--strict` and `--quality-gate`.
- PDF/A and tagged-PDF output, `--verify-reproducible`, and
  `--allow-raw-latex` for trusted sources.
