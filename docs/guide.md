# carve-latex

Publication-grade Carve to LaTeX and PDF publishing. `carve-latex` reads Carve source or the canonical serialized Carve AST, produces editable `.tex`, and can compile a reproducible PDF with LuaLaTeX.

It complements [`carve-pdf`](https://github.com/markup-carve/carve-pdf):

| Tool | Best for | Engine |
|---|---|---|
| `carve-pdf` | Fast, web-faithful documents | HTML/CSS + Chromium |
| `carve-latex` | Books, theses, papers and publisher workflows | LaTeX + LuaLaTeX |

## Install

```bash
npm install -g @markup-carve/carve-latex    # puts `carve-latex` on your PATH
npm install @markup-carve/carve-latex       # or as a project dependency
```

A project dependency is reachable as `npx carve-latex`, and the library is importable from `@markup-carve/carve-latex`.

Installing from the git URL works too, for a branch or an unreleased commit. It builds `dist/` on install, so it needs the development dependencies and takes longer than the registry tarball:

```bash
npm install github:markup-carve/carve-latex
```

Generating `.tex` needs only Node.js 20.19 or later. PDF compilation additionally needs LuaLaTeX. Bibliographies use Biber; indexes use MakeIndex; glossaries use `makeglossaries` when installed.

## Use

```bash
carve-latex paper.crv --output paper.tex
carve-latex paper.crv --pdf --output paper.pdf
carve-latex book.crv --pdf --class book --toc --index \
  --bibliography references.bib --cite-style authoryear
carve ast paper.crv | carve-latex - --from-json \
  --output paper.tex --report fidelity.json
carve-latex paper.crv --strict --output paper.tex
carve-latex trusted.crv --allow-raw-latex --pdf
carve-latex book.crv --no-includes --output book.tex
carve-latex --project book.carve-latex.yml --bundle dist/book --quality-gate
carve-latex paper.crv --pdfa --tagged-pdf --pdf
carve-latex paper.crv --asset-root ../shared/figures --pdf
carve-latex paper.crv --csl library.json --doi 10.1000/example --pdf
```

LaTeX is the default output. Without `--pdf` or `--bundle`, an output path that ends in `.pdf` is refused, also when it comes from a project's `output`. Compilation never enables shell escape. `SOURCE_DATE_EPOCH`, a UTC build environment and deterministic command ordering support reproducible builds.

A file given by name expands its `{{ path }}` includes. A target must lie in the directory of that file or below it, and a nested path resolves against the file that wrote it. A directive that cannot expand is printed in its canonical spelling. It is also reported on stderr with its reason, and in the fidelity report as `include-unresolved`, so `--strict` refuses it. One file expands at most 1,000 includes, nested and refused ones counted; the rest stay as directives with the reason `include-budget`. `--no-includes` turns expansion off. At most 100 of these reasons are printed per file, but the fidelity report lists every directive. Standard input and `renderCarve()` have no directory to read from, so they print every directive and report it.

## Publishing metadata

Frontmatter supplies document settings; CLI options override it:

```carve
---yaml
title: A Reproducible Paper
author: Ada Example
date: 2026-09-14
lang: en
bibliography: [references.bib]
citationStyle: authoryear
tableOfContents: true
listOfFigures: true
listOfTables: true
index: true
glossaries: true
abstract: A structured abstract.
keywords: [Carve, publishing]
margin: 25mm
---
```

A `::: toc` block prints the table of contents where it stands instead of at the template's slot. `::: footnotes` adds nothing, since footnotes print at their references; the other placements (`bibliography`, `references`, `glossary`, `index`) stay at the template's slot. Each ignored placement is reported as `normalized`.

Supported document classes are `article`, `report`, `book`, and `thesis`. The bundled templates are starting points for publisher-specific work. A custom template uses placeholders such as `{{body}}`, `{{title}}`, `{{bibliographySetup}}`, and `{{indexPrint}}`. It must also define the highlight colors the bundled templates define: `carvekeyword`, `carvestring`, `carvenumber`, `carvecomment`, `carvevalue` and `carveseparator`.

## Citations

Carve 0.2 has no core citation syntax: `[@key]` is a mention. `carve-latex` registers the `:cite[key]` inline extension, and every parse in the package (single files and project chapters) uses it. The locator, a prefix, a suffix and the citation mode are attributes:

```carve
See :cite[doe2020] and :cite[doe2020]{locator="p. 4"}.
As :cite[doe2020]{mode=author-in-text} argues, :cite[roe]{mode=suppress-author}.
```

`mode=author-in-text` prints `\textcite`, `mode=suppress-author` prints `\autocite*`, and the default prints `\autocite`. A tree written by an engine that did not register the matcher (`carve ast`) carries the unclaimed `cite` inline, which renders the same way.

Definitions go in a `bibliography` or `references` directive as a description list, each term the key and its description the entry. A key with neither a definition, a `--bibliography` resource nor a CSL entry gets a stub record and a `citation-unresolved` diagnostic:

```carve
::: bibliography
:: doe2020
: Doe, J. A Book. 2020.
:::
```

A key is written as it stands, so `DBLP:conf/icse/Doe20` and `foo+bar` match the entries in a `.bib` file. BibLaTeX cannot read a key with a space, a comma, a bracket or a character that is special in TeX. Such a key is written with `-` in place of those characters, and a `citation-key-changed` diagnostic reports it when only a `--bibliography` file could hold the entry. A key made only of such characters is written as `key-` with its code points: `*` becomes `key-2a`.

`carveExtensions()` returns the extension list for hosts that parse the source themselves.

## Publication features

- section, chapter and heading numbering
- labels and cross-references through `cleveref`
- links to ids in the same document, `[text](#id)`, as jumps inside the PDF
- inline and numbered display mathematics with AMS packages
- theorem, lemma, proposition, corollary, definition, proof and remark environments (`::: theorem` and the other names are divs in 0.2; the eight notice kinds are admonitions)
- typed BibLaTeX/Biber records, CSL JSON import, and explicit DOI lookup
- figures, subfigure groups, short captions, placement, sizing, and tagged-PDF alternative text
- multipage tables with captions, widths, repeated heads, and row/column spans; a head-row cell's alignment (`|={>} Price |`) sets its column, and a body cell's (`|{<} 12 |`) applies to that cell alone
- ordered, unordered, task and definition lists; an ordered list keeps its authored style (`a.`, `i)`), and a task state other than `[x]` and `[ ]` prints as an open box and is reported as `task-state-normalized`
- page breaks: a thematic break with the class `page-break` (`{.page-break}` on the line above `***`) writes `\clearpage` instead of a rule
- injection-safe syntax-highlighted code blocks with compact language labels
- CSV and TSV fences color every field (value, quoted string, separator) and bold the header record, including doubled quotes
- footnotes and inline footnotes; a footnote with several references prints once, and every reference shows its number; a note first used in a figure, a table head or a caption, or a long note in a heading, prints after that block; a captioned figure inside a footnote stays there instead of floating
- small caps (`\textsc`) and ruby annotations stacked over their base text, for AST JSON input
- table of contents, indexes and glossaries
- abstracts, keywords, dedications, acknowledgements, epigraphs, appendices, and lists of figures/tables
- article, report, book and thesis output
- editable `.tex` fragments or complete documents
- deterministic, no-shell-escape LuaLaTeX builds
- PDF/A-2b metadata, experimental tagged PDF, log quality gates, and reproducibility checks

## Projects, diagrams, and bundles

A project manifest assembles chapters in order and shares publishing configuration:

```yaml
version: 1
chapters: [front.crv, chapters/one.crv, chapters/two.crv]
publish:
  documentClass: book
  tableOfContents: true
```

A reference such as `</#Setup>` or `[text](#Setup)` finds its target in any chapter. When several chapters use the same id, each gets its own label (`Intro-1`, `Intro-2`, by chapter number), a reference points at the one in its own chapter, and from any other chapter it is reported and stays text. The same holds for footnote and snippet names.

Chapters may pull in other files with `{{ path }}`. A project expands them under a containment root that defaults to the project root, resolving a nested path against the file that wrote it. `includeRoot` narrows that root and must be an absolute path: a relative one would be resolved against whatever directory the build ran in, so it is refused rather than guessed. `includes: false` in the manifest, or `--no-includes` on the command line, leaves the directives literal. A target outside the root, a missing one and a cycle each leave the directive as written and report a warning on stderr, under the engine's codes `include-outside-root`, `include-not-found` and `include-cycle`. Each chapter expands at most 1,000 includes, and the rest are reported as `include-budget`. At most 100 warnings are printed per chapter. In a project these are warnings only: `--strict` and `--fail-on` do not refuse them. The warning names the file the directive is written in, and a warning from a nested include adds the top-level directive that reached it (`(included from one.crv:3:1)`); `readProject()` returns that chain as `includedBy`.

```yaml
version: 1
chapters: [front.crv, chapters/one.crv]
includeRoot: /srv/book
```

`readProject()` and `watchProject()` provide dependency-aware project loading and rebuild hooks. `readProject()` returns the files expansion read as `includeDependencies`, and `watchProject()` rebuilds when one of them changes; a target that never resolved has no directory behind it, so creating a missing file still needs a manual rebuild. Each rebuild refreshes the list of watched files, so a chapter added to the manifest is watched as well. `--bundle` writes the PDF, editable TeX, fidelity report, build commands, quality results, and SHA-256 manifest together.

With explicit `--render-diagrams`, PDF compilation renders Mermaid, PlantUML, Graphviz/DOT, Vega and Vega-Lite fences when their respective local tools (`mmdc`, `plantuml`, `dot`, `vg2svg`/`vl2svg`, and `rsvg-convert`) are available. The opt-in matters because these are external executables and may support their own include mechanisms. Missing tools leave readable source and a `diagram-source-degraded` diagnostic, as does a build without `--render-diagrams`; `carve-latex` itself contacts no diagram service.

Bundled presets include `article`, `book`, `thesis`, `journal`, and `technical-report`. `book`, `thesis` and `technical-report` print a top-level heading as a chapter, unless `--class` says otherwise. Custom templates remain plain editable TeX.

## Fidelity contract

Rendering returns the generated value and a versioned report:

```json
{
  "schemaVersion": 2,
  "sourceFormat": "carve-ast",
  "targetFormat": "latex",
  "diagnostics": [],
  "summary": { "preserved": 0, "normalized": 0, "degraded": 0, "dropped": 0 }
}
```

Every unsupported or target-specific construct is classified as `normalized`, `degraded`, or `dropped`; supported content is silent. A snippet use without a single matching definition, or one that uses itself, stays as its source text and is reported as `snippet-unresolved` or `snippet-cycle`. Remote images are not downloaded implicitly. LuaLaTeX cannot read SVG, GIF, WebP, AVIF, BMP, TIFF or ICO images: such an image prints its description and is reported as `image-format-unsupported`, so convert it to PDF, PNG or JPEG first. Non-LaTeX raw blocks are rendered visibly and diagnosed. Comments are intentionally dropped and diagnosed. `--strict` turns degradation or loss into a failed build.

`--fail-on normalized|degraded|dropped` gives release pipelines a precise threshold. The `failOn` option does the same in the library, where rendering throws, and in a project's `publish` settings; `--fail-on` overrides the project. The command line writes the output and the report before it fails. A diagnostic for a project chapter or for content an include brought in carries `source.file`, the absolute path of that file, and its line and column are counted there. `--sarif diagnostics.sarif` emits source-positioned diagnostics for code-scanning systems. SARIF results point at that file too. The report and project formats have JSON Schemas under `resources/`.

## Library

```js
import { renderCarve, renderAst, readAst, compileCarve, readProject, reportToSarif } from '@markup-carve/carve-latex'

const rendered = renderCarve('= Paper\n\nText.')
const fromAst = renderAst(readAst(treeJson), { documentClass: 'book' })
const compiled = compileCarve(source, { bibliography: ['refs.bib'] }, { output: 'paper.pdf' })
```

The renderer consumes the canonical tree (AST contract 3.0) directly. It does not translate rendered HTML back into document structure. `parseCarve()` returns that tree as JSON data, and `readAst()` validates a tree from elsewhere with the engine's `decodeTree`, so a 0.1 tree is refused instead of rendered wrong.

## Security

- LuaLaTeX runs with `--no-shell-escape`.
- Remote and `data:` images are never fetched automatically.
- Local images load only from the document's directory, or from the project directory and `includeRoot` in a project. Symlinks are followed before the check. An image elsewhere is dropped and reported as `image-outside-root`; add its directory with `--asset-root A,B`, or set the `assetRoots` option (absolute paths) in the library or a project's `publish` settings. `assetRoots` replaces the default, and an empty list refuses every local image.
- Includes read only files in the document's directory, or in the project directory or `includeRoot` in a project. Any text file there can be included, so use `--no-includes` for an untrusted document that sits next to private files.
- TeX-sensitive authored text, URLs, labels and index entries are escaped separately.
- Code and inert raw blocks are emitted as character tokens, so environment delimiters cannot escape into executable TeX.
- Potentially executable TeX primitives in math are degraded to visible text and reported.
- Raw content is passed through only when explicitly labeled `latex` or `tex` and `--allow-raw-latex` is set.
- A `^` in a URL, path or bibliography entry cannot form TeX's `^^5c` notation.
- Bibliography files are trusted input: BibLaTeX runs the TeX commands in them, and frontmatter may name any local `.bib` file. Check both before you build an untrusted document.
- Compilation uses argument arrays rather than a command shell.
- Canonical AST validation remains the responsibility of the Carve engine at the input boundary.
- DOI lookup happens only when explicitly requested; ordinary builds perform no metadata network access.

Raw LaTeX is inert by default. `--allow-raw-latex` is a trust decision; never enable it for untrusted documents.

## Development

Contributor setup, testing, and maintenance notes are in the [development guide](../docs/development.md).
