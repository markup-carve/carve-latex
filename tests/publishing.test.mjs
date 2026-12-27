import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCarve, parseCarve, readProject, renderAst, renderCarve } from '../dist/index.js';
import { expandSnippets } from '../dist/snippets.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const files = (contents) => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-publishing-'));
  for (const [name, content] of Object.entries(contents)) writeFileSync(join(root, name), content);
  return root;
};
const codes = (result) => result.report.diagnostics.map((item) => item.code);

test('LaTeX is never written to a PDF path', () => {
  const root = files({ 'one.crv': 'One\n', 'old.pdf': '%PDF old' });
  const pdf = join(root, 'old.pdf');
  writeFileSync(join(root, 'book.yml'), `version: 1\nchapters: [one.crv]\noutput: ${pdf}\n`);
  for (const args of [['--project', join(root, 'book.yml')], [join(root, 'one.crv'), '-o', pdf], [join(root, 'one.crv'), '-o', join(root, 'NEW.PDF')], [join(root, 'one.crv'), '-o', `${pdf}/`]]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, `Refusing to write LaTeX to ${args.at(-1).endsWith('.yml') ? pdf : args.at(-1)}. Add --pdf to build a PDF, or pass --output with a .tex name.\n`);
  }
  assert.equal(readFileSync(pdf, 'utf8'), '%PDF old');
  assert.ok(!existsSync(join(root, 'NEW.PDF')));
  assert.equal(run('--project', join(root, 'book.yml'), '-o', join(root, 'book.tex')).status, 0);
});

test('a preset uses the heading commands of its document class', () => {
  for (const preset of ['article', 'book', 'thesis', 'journal', 'technical-report']) {
    const manifest = JSON.parse(readFileSync(new URL(`../templates/${preset}.manifest.json`, import.meta.url), 'utf8'));
    const { value } = renderCarve('= Intro', { preset, title: 'T', author: 'A' });
    assert.ok(value.includes(`\\${manifest.documentClass === 'article' ? 'section' : 'chapter'}{Intro}`), preset);
  }
  assert.ok(renderCarve('= Intro', { preset: 'book', title: 'T', documentClass: 'article' }).value.includes('\\section{Intro}'));
});

test('failOn stops the library at its threshold', () => {
  const source = 'See </#Lost>.\n';
  assert.throws(() => renderCarve(source, { failOn: 'degraded' }), /Fidelity threshold degraded was reached\./);
  assert.throws(() => compileCarve(source, { failOn: 'degraded' }), /Fidelity threshold degraded was reached\./);
  assert.deepEqual(codes(renderCarve(source, { failOn: 'dropped' })), ['crossref-unresolved']);
});

test('failOn in a project stops the build and still writes the report', () => {
  const root = files({ 'one.crv': 'See </#Lost>.\n', 'book.yml': 'version: 1\nchapters: [one.crv]\npublish:\n  failOn: degraded\n' });
  const manifest = join(root, 'book.yml'); const report = join(root, 'report.json');
  const project = readProject(manifest);
  assert.throws(() => renderAst(project.document, project.publish), /Fidelity threshold degraded/);
  const result = run('--project', manifest, '-o', join(root, 'book.tex'), '--report', report);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'Fidelity threshold degraded was reached.\n');
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).summary.degraded, 1);
  assert.equal(run('--project', manifest, '-o', join(root, 'book.tex'), '--fail-on', 'dropped').status, 0);
});

test('an unknown threshold is refused instead of ignored', () => {
  const root = files({ 'one.crv': 'See </#Lost>.\n', 'bad.yml': 'version: 1\nchapters: [one.crv]\npublish:\n  failOn: degrade\n' });
  for (const args of [['--project', join(root, 'bad.yml')], [join(root, 'one.crv'), '--fail-on', 'degrade']]) {
    const result = run(...args);
    assert.deepEqual([result.status, result.stdout, result.stderr], [2, '', 'Unknown fidelity threshold degrade. Use normalized, degraded, or dropped.\n']);
  }
  assert.throws(() => renderCarve('A', { failOn: 'degrade' }), /Unknown fidelity threshold degrade/);
  for (const failOn of ['', false, null]) assert.throws(() => renderCarve('A', { failOn }), /Unknown fidelity threshold/);
  const missing = run(join(root, 'one.crv'), '--fail-on');
  assert.deepEqual([missing.status, missing.stdout, missing.stderr], [2, '', '--fail-on needs a threshold: normalized, degraded, or dropped.\n']);
});

test('a failed threshold does not cut off piped output', async () => {
  const root = files({ 'one.crv': `See </#Lost>.\n\n${'word '.repeat(200_000)}end-of-text\n` });
  const child = spawn(process.execPath, [cli, join(root, 'one.crv'), '--fail-on', 'degraded'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  await new Promise((done) => { setTimeout(done, 500); });
  let output = '';
  for await (const chunk of child.stdout) output += chunk;
  assert.match(output, /end-of-text/);
  assert.deepEqual((await closed)[0], 1);
});

test('snippets past the derived text budget are reported', () => {
  const source = `{$s}: ${'x '.repeat(15_000)}\n\n${'A {{ $s }}\n\n'.repeat(40)}`;
  assert.deepEqual(codes(renderCarve(source)), ['derived-text-budget']);
  assert.throws(() => renderCarve(source, { strict: true }), /Strict publishing/);
  assert.deepEqual(codes(renderCarve(`*[API]: ${'x '.repeat(15_000)}\n\n{$s}: API\n\n${'A {{ $s }}\n\n'.repeat(45)}`)), []);
});

test('a snippet use that stays as source is reported', () => {
  const result = renderCarve('See {{ $unknown }}.\n\n{$w}: {{ $w }}\n\n{{ $w }}\n');
  assert.deepEqual(result.report.diagnostics.map((item) => [item.code, item.fidelity, item.source.line]), [['snippet-unresolved', 'degraded', 1], ['snippet-cycle', 'degraded', 3]]);
  assert.throws(() => renderCarve('See {{ $unknown }}.\n', { strict: true }), /Strict publishing/);
  const root = files({ 'a.crv': '{$v}: A\n', 'b.crv': '{$v}: B\n', 'c.crv': 'Use {{ $v }}.\n', 'book.yml': 'version: 1\nchapters: [a.crv, b.crv, c.crv]\n' });
  assert.deepEqual(codes(renderAst(readProject(join(root, 'book.yml')).document)), ['snippet-unresolved']);
});

test('many other losses do not hide a snippet that stays as source', () => {
  assert.ok(codes(renderCarve(`${'``` =html\n<b>\n```\n\n'.repeat(120)}{{ $u }}\n`)).includes('snippet-unresolved'));
});

test('every diagram language that prints as source is reported', () => {
  for (const language of ['mermaid', 'plantuml', 'graphviz', 'dot', 'chart', 'vega', 'vega-lite']) {
    assert.deepEqual(codes(renderCarve(`\`\`\`${language}\nx\n\`\`\`\n`)), ['diagram-source-degraded'], language);
  }
  assert.deepEqual(codes(renderCarve('```js\nx\n```\n')), []);
});

test('a failed snippet in a footnote is reported only when the footnote prints', () => {
  const note = '[^n]: See {{ $missing }}.\n';
  assert.deepEqual(codes(renderCarve(`Hello.\n\n${note}`, { strict: true })), []);
  assert.deepEqual(codes(renderCarve(`Hello[^n].\n\n${note}`)), ['snippet-unresolved']);
  assert.deepEqual(codes(renderCarve(`Hello.\n\n[^a]: See [^n].\n\n${note}`)), []);
  assert.deepEqual(codes(renderCarve(`Hello[^a].\n\n[^a]: See [^n].\n\n${note}`)), ['snippet-unresolved']);
  assert.deepEqual(codes(renderCarve('Hello.\n\n{$a}: {{ $missing }}\n\n[^n]: {{ $a }}.\n')), []);
  assert.deepEqual(codes(renderCarve('Hello {{ $a }}.\n\n{$a}: x[^n]\n\n[^n]: {{ $missing }}.\n')), ['snippet-unresolved']);
  const long = `{$s}: ${'x '.repeat(15_000)}\n\n`; const spent = `[^n]: ${'{{ $s }} '.repeat(40)}\n\n`;
  assert.ok(!renderCarve(`${long}${spent}Z {{ $s }}\n`, { strict: true }).value.includes('\\{\\{'));
  const root = files({ 'part.crv': note, 'one.crv': 'Hello.\n\n{{ part.crv }}\n' });
  const included = run(join(root, 'one.crv'), '--strict');
  assert.deepEqual([included.status, included.stderr], [0, '']);
  writeFileSync(join(root, 'part.crv'), '{$s}: World\n');
  writeFileSync(join(root, 'one.crv'), 'Hello {{ $s }}.\n\n[^n]: Note {{ $s }} {{ $missing }}\n\n    {{ part.crv }}\n');
  assert.match(run(join(root, 'one.crv'), '--strict').stdout, /Hello World\./);
  writeFileSync(join(root, 'part.crv'), '[k]: https://part.example\n\n{$s}: [part][k]\n\n::: references\n:: b\n: Entry {{ $e }}\n:::\n\n{$e}: Title\n');
  writeFileSync(join(root, 'one.crv'), 'Hello {{ $s }} :cite[b].\n\n[k]: https://main.example\n\n[^n]: Note\n\n    {{ $missing }}\n\n    {{ part.crv }}\n');
  const scoped = run(join(root, 'one.crv'), '--strict');
  assert.deepEqual([scoped.status, scoped.stderr], [0, '']);
  assert.match(scoped.stdout, /part\.example/);
  assert.match(scoped.stdout, /Entry Title/);
  writeFileSync(join(root, 'refs.crv'), ':: b\n: Entry {{ $e }}\n');
  writeFileSync(join(root, 'part.crv'), '[k]: https://part.example\n\n{$s}: [part][k]\n\n::: references\n{{ refs.crv }}\n:::\n\n{$e}: Title\n');
  assert.match(run(join(root, 'one.crv'), '--strict').stdout, /Entry Title/);
  writeFileSync(join(root, 'one.crv'), 'Hello {{ $s }}.\n\n{$s}: World\n\n[^n]: Note\n\n    ::: references\n    {{ lost.crv }}\n    :::\n');
  assert.match(run(join(root, 'one.crv')).stdout, /Hello World\./);
  writeFileSync(join(root, 'code.js'), 'x\n');
  writeFileSync(join(root, 'one.crv'), 'Hello.\n\n[^n]: Note\n\n    ::: references\n    {{ code.js }}\n    ^ cap {{ $missing }}\n    :::\n');
  assert.equal(run(join(root, 'one.crv'), '--strict').stderr, '');
  assert.deepEqual(codes(renderCarve('Hello.\n\n[^n]: Note\n\n    ::: toc\n    Extra {{ $missing }}\n    :::\n')), []);
});

test('a citation definition in an unprinted footnote keeps its snippet', () => {
  const tree = parseCarve('{$s}: Title\n\n{{ $s }} x\n'); const use = tree.children.at(-1).children[0];
  assert.equal(use.type, 'snippet_use');
  const entry = { type: 'citation_definition', key: 'k', namespace: 'citation', children: [use] };
  tree.children.push({ type: 'footnote', key: 'n', namespace: 'footnote', children: [{ type: 'include', path: 'p.crv', file: 'p.crv', children: [entry] }] });
  assert.equal(expandSnippets(tree).children.at(-1).children[0].children[0].children[0].value, 'Title');
});
