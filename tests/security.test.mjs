import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { cslToBiblatex, readProject, renderAst, renderCarve } from '../dist/index.js';

const top = realpathSync(mkdtempSync(join(tmpdir(), 'carve-latex-roots-')));
const doc = join(top, 'doc'); const outside = join(top, 'doc-other');
mkdirSync(doc); mkdirSync(outside);
writeFileSync(join(doc, 'ok.png'), ''); writeFileSync(join(outside, 's.png'), '');
symlinkSync(join(outside, 's.png'), join(doc, 'link.png')); symlinkSync(outside, join(doc, 'dir'));

const image = (src, options = {}) => renderAst({ type: 'document', children: [{ type: 'image', src, alt: 'plot' }] }, { assetRoot: doc, standalone: false, ...options });
const refused = (result) => !result.value.includes('includegraphics') && result.report.diagnostics.some((item) => item.code === 'image-outside-root' && item.fidelity === 'dropped');

test('an image inside the asset root loads, present or not', () => {
  for (const src of ['ok.png', './ok.png', 'missing.png', 'sub/../ok.png', '..plot.png', join(doc, 'ok.png')]) assert.match(image(src).value, /includegraphics/, src);
});

test('an image outside the asset root is dropped and reported', () => {
  for (const src of [join(outside, 's.png'), '../doc-other/s.png', 'link.png', 'link', 'dir/s.png', 'dir/missing.png']) assert.ok(refused(image(src)), src);
});

test('a file without an extension does not hide the one graphicx would pick', () => {
  writeFileSync(join(doc, 'plot'), ''); symlinkSync(join(outside, 's.png'), join(doc, 'plot.pdf'));
  assert.ok(refused(image('plot')));
  symlinkSync(join(outside, 's.png'), join(doc, 'ok.png.pdf'));
  assert.match(image('ok.png').value, /includegraphics/);
});

test('a path that becomes a traversal once TeX reads it is refused', () => {
  for (const dots of ['."".', '"."."', '.{}.', '.$.', '.\u0000.', '.%.', '.^.']) assert.ok(refused(image(`${dots}/doc-other/s.png`)), dots);
  // TeX decodes ^^2e to a dot and expands an unset variable to nothing.
  for (const dots of ['^^2e^^2e', '.$UNSET.']) assert.doesNotMatch(image(`${dots}/doc-other/s.png`).value, /[\^$]/, dots);
});

test('without an asset root the working directory is the root', () => {
  for (const src of ['~/s.png', '../s.png', join(outside, 's.png')]) assert.ok(refused(image(src, { assetRoot: undefined })), src);
  assert.doesNotMatch(image('$HOME/s.png', { assetRoot: undefined }).value, /\$/);
  assert.match(image('p.png', { assetRoot: undefined }).value, /detokenize\{p\.png\}/);
});

test('assetRoots replaces the default and must hold absolute directories', () => {
  assert.match(image(join(outside, 's.png'), { assetRoots: [outside] }).value, /includegraphics/);
  assert.ok(refused(image('ok.png', { assetRoots: [outside] })));
  assert.ok(refused(image('ok.png', { assetRoots: [] })));
  assert.throws(() => image('ok.png', { assetRoots: ['doc'] }), /absolute/);
  assert.throws(() => image('ok.png', { assetRoots: [join(top, 'nope')] }), /not a directory/);
});

test('frontmatter cannot set the asset roots', () => {
  const source = `---yaml\nassetRoots: ["${outside}"]\nassetRoot: "${top}"\n---\n\n![a](../doc-other/s.png)\n`;
  assert.ok(refused(renderCarve(source, { assetRoot: doc, standalone: false })));
});

test('--asset-root adds a directory to the document directory', () => {
  const input = join(doc, 'page.crv'); writeFileSync(input, '![a](ok.png)\n\n![b](../doc-other/s.png)\n');
  const run = (...args) => spawnSync(process.execPath, ['dist/cli.js', input, '--fragment', ...args], { encoding: 'utf8' }).stdout.match(/includegraphics/g)?.length;
  assert.equal(run(), 1);
  assert.equal(run('--asset-root', outside), 2);
});

test('a project allows its own directory and its include root', () => {
  const manifest = join(doc, 'book.yml'); writeFileSync(join(doc, 'one.crv'), 'One.\n');
  writeFileSync(manifest, `version: 1\nchapters: [one.crv]\nincludeRoot: "${top}"\n`);
  assert.deepEqual(readProject(manifest).publish.assetRoots, [doc, top]);
  writeFileSync(manifest, 'version: 1\nchapters: [one.crv]\npublish:\n  assetRoots: []\n');
  assert.deepEqual(readProject(manifest).publish.assetRoots, []);
});

// TeX decodes ^^5c to a backslash and ^^7d to a brace while it reads a line.
test('document text cannot smuggle TeX in through caret notation', () => {
  const payload = 'x^^7d^^7d^^5cinput^^7b/etc/passwd^^7d';
  const result = renderCarve(`---yaml\nbibliography: ["${payload}.bib"]\n---\n\n[a](https://x.test/${payload}) ![b](${payload}.png) :cite[k]\n\n::: bibliography\n:: k\n: Note ${payload}\n:::\n`);
  assert.match(result.value, /href\{https:\/\/x\.test\/x\\%5E\\%5E7d/);
  assert.match(result.value, /note = \{Note x\\textasciicircum\{\}\\textasciicircum\{\}7d/);
  assert.doesNotMatch(result.value, /\^\^/);
  assert.doesNotMatch(cslToBiblatex({ id: 'k', title: payload, publisher: 'a^{^}b' }), /\^\^/);
});
