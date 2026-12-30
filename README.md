# carve-latex

[![CI](https://img.shields.io/github/actions/workflow/status/markup-carve/carve-latex/ci.yml?branch=main&label=CI)](https://github.com/markup-carve/carve-latex/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@markup-carve/carve-latex)](https://www.npmjs.com/package/@markup-carve/carve-latex)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Convert Carve 0.2 documents to editable LaTeX or PDF with LuaLaTeX. The package uses the Carve JavaScript engine (`@markup-carve/carve` 0.2). See the [Carve documentation](https://markup-carve.github.io/carve/).

## Install

Node.js 20.19 or later is required. Building a PDF also needs LuaLaTeX.

```sh
npm install -g @markup-carve/carve-latex
```

## Usage

```sh
carve-latex paper.crv --output paper.tex
```

## Documentation

- [Carve documentation](https://markup-carve.github.io/carve/)
- [Guide](docs/guide.md)
- [Documentation index](docs/README.md)
- [Contributing and development](docs/development.md)
