import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readProject, renderAst, renderCarve } from '../dist/index.js';

const render = (source) => renderCarve(source, { standalone: false });
const codes = (result) => result.report.diagnostics.map((item) => item.code);
const labels = (result) => result.value.match(/\\label\{[^}]*\}/g);

function project(...chapters) {
  const root = mkdtempSync(join(tmpdir(), 'carve-chapters-'));
  chapters.forEach((source, index) => writeFileSync(join(root, `${index}.crv`), source));
  writeFileSync(join(root, 'p.yml'), `version: 1\nchapters: [${chapters.map((_, index) => `${index}.crv`).join(', ')}]\n`);
  const { document, publish } = readProject(join(root, 'p.yml'));
  return renderAst(document, { ...publish, standalone: false });
}

test('a reference finds its heading in another chapter', () => {
  const result = project('# Intro\n', '# Intro\n\nSee </#Setup>.\n', '# Setup\n');
  assert.ok(result.value.includes('See \\cref{Setup}.'), result.value);
  assert.deepEqual(labels(result), ['\\label{Intro-1}', '\\label{Intro-2}', '\\label{Setup}']);
  assert.deepEqual(codes(result), []);
});

test('a shared id points at the own chapter, and from a third chapter at none', () => {
  const result = project('# Intro\n\n</#Intro> [a](#Intro)\n', '# Intro\n\n</#Intro> [b](#Intro)\n', '</#Intro> [c](#Intro)\n');
  assert.ok(result.value.includes('\\cref{Intro-1} \\hyperref[Intro-1]{a}'), result.value);
  assert.ok(result.value.includes('\\cref{Intro-2} \\hyperref[Intro-2]{b}'), result.value);
  assert.ok(result.value.includes('</\\#Intro> c'), result.value);
  assert.deepEqual(codes(result), ['crossref-unresolved', 'link-target-missing']);
});

test('a new label avoids the ids in use', () => {
  const all = labels(project('# Intro\n\n{#Intro-2}\n# Other\n', '# Intro\n'));
  assert.equal(new Set(all).size, 3, all.join());
});

test('a footnote or snippet name used in two chapters keeps each text', () => {
  const { value } = project('{$v}: one\n\nA[^1] {{ $v }}.\n\n[^1]: first\n', '{$v}: two\n\nB[^1] {{ $v }}.\n\n[^1]: second\n');
  assert.ok(value.includes('A\\footnote{first} one.'), value);
  assert.ok(value.includes('B\\footnote{second} two.'), value);
});

test('renamed ids survive the expansion of a snippet', () => {
  const { value } = project('{$v}: one\n\n# Intro\n\n{{ $v }}\n', '# Intro\n\n</#Intro> [b](#Intro)\n');
  assert.ok(value.includes('\\cref{Intro-2} \\hyperref[Intro-2]{b}'), value);
  assert.ok(value.includes('\\section{Intro}\\label{Intro-2}'), value);
});

test('every link to an id in the document has its label', () => {
  for (const block of ['{#t}\nText.\n', '{#t}\n> Text.\n', '{#t}\n- a\n', '- {#t}\n  a\n', '{#t}\n```\nc\n```\n', '{#t}\n|= a |\n| b |\n',
    '|= [a]{#t} |\n| b |\n', '# A [b]{#t}\n', '{=a [b]{#t}=}\n', ':: [a]{#t}\n: b\n', '{#t}\n> a\n^ Cap\n', '> a\n^ Cap [b]{#t}\n']) {
    const { value } = render(`[go](#t)\n\n${block}`);
    assert.ok(value.startsWith('\\hyperref[t]{go}'), `${block}${value}`);
    assert.equal(value.split('\\label{t}').length, 2, `${block}${value}`);
  }
});

test('a link to nothing keeps its text', () => {
  const missing = render('[go](#gone) [a][] [b][c]\n');
  assert.equal(missing.value.trim(), 'go {[}a{]}{[}{]} {[}b{]}{[}c{]}');
  assert.deepEqual(codes(missing), ['link-target-missing', 'link-unresolved', 'link-unresolved']);
  const unprinted = render('[go](#t) x\n\n{#t}\n[^n]: never used\n');
  assert.equal(unprinted.value.trim(), '{go} x');
  assert.deepEqual(codes(unprinted), ['link-target-missing']);
});

test('nesting stays within what LaTeX allows', () => {
  const quotes = render(`${'> '.repeat(40)}deep\n`);
  assert.equal(quotes.value.split('\\begin{quote}').length - 1, 6);
  assert.match(quotes.value, /deep/);
  assert.ok(codes(quotes).length > 0 && codes(quotes).every((code) => code === 'nesting-flattened'));
  assert.equal(quotes.report.summary.degraded, 0);
  const list = render('- a\n  - b\n    - c\n      - d\n        - e\n');
  assert.equal(list.value.split('\\begin{itemize}').length - 1, 4);
  assert.ok(list.value.includes('\\par $\\bullet$ e'), list.value);
});

test('a nested ordered list starts at its own number', () => {
  const { value } = render('1. a\n\n   3. b\n');
  assert.ok(value.includes('\\begin{enumerate}\n\\setcounter{enumii}{2}'), value);
});

test('a heading that opens a quote or an item follows an empty line', () => {
  for (const source of ['> # Q\n', '- # Q\n']) {
    const { value } = render(source);
    assert.ok(value.includes('\\leavevmode\\par\\nobreak\\kern-\\baselineskip\n\\section{Q}'), value);
  }
});

test('a backslash at the end of a verse line adds no second break', () => {
  assert.equal(render('::: |\na\\\nb\\\n:::\n').value.trim(), '\\begin{verse}\na\\\\{}\nb\n\\end{verse}');
});

test('a link leads to the first of several equal ids', () => {
  const result = render('[go](#t)\n\n{#t}\nOne.\n\n{#t}\nTwo.\n');
  assert.ok(result.value.includes('\\phantomsection\\label{t}One.\n\nTwo.'), result.value);
  assert.deepEqual(codes(result), []);
});
