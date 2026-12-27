import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readProject, renderAst, renderCarve, reportToSarif, watchProject } from '../dist/index.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const files = (contents) => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-projects-'));
  for (const [name, content] of Object.entries(contents)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
};
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });

test('a single file expands its includes', () => {
  const root = files({ 'main.crv': 'Before\n\n{{ sub/one.crv }}\n\nAfter\n', 'sub/one.crv': '---yaml\ntitle: Inner\n---\n\nOne\n\n{{ two.crv }}\n', 'sub/two.crv': 'Two </#Lost>\n' });
  const report = join(root, 'report.json');
  const result = run([join(root, 'main.crv'), '--fragment', '--report', report]);
  assert.equal(result.stdout.replace(/\n+/g, '|'), 'Before|One|Two </\\#Lost>|After|');
  assert.equal(result.stderr, '');
  assert.doesNotMatch(run([join(root, 'main.crv')]).stdout, /Inner/);
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).diagnostics[0].source.file, join(root, 'sub/two.crv'));
});

test('a single file may quote an include that has frontmatter and notes', () => {
  const root = files({ 'main.crv': '{$v}: Carve\n\n{{ $v }}\n\n> {{ one.crv }}\n', 'one.crv': '---\ntitle: Inner\n---\n\nOne[^n].\n\n[^n]: Note\n' });
  const result = run([join(root, 'main.crv')]);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /Carve\s+\\begin\{quote\}\s*One\\footnote\{Note\}\./);
  assert.doesNotMatch(result.stdout, /Inner/);
});

test('an included heading or bibliography works as if written in place', () => {
  const root = files({ 'main.crv': '> {{ head.crv }}\n\n:cite[k]\n\n::: bibliography\n{{ refs.crv }}\n:::\n', 'head.crv': '= Q\n', 'refs.crv': ':: k\n: Ada. Title. 2026.\n', 'flat.crv': '> = Q\n\n:cite[k]\n\n::: bibliography\n:: k\n: Ada. Title. 2026.\n:::\n' });
  const [included, flat] = ['main.crv', 'flat.crv'].map((name) => run([join(root, name)]));
  assert.equal(included.stderr, '');
  assert.equal(included.stdout.replace(/\n+/g, '\n'), flat.stdout.replace(/\n+/g, '\n'));
});

test('an include keeps its link target, and its definitions get no figure panel', () => {
  const root = files({ 'link.crv': '[go](#t)\n\n{#t}\n{{ part.crv }}\n', 'part.crv': 'Part.\n', 'group.crv': '::: figure\n{{ img.crv }}\n\n![b](b.png)\n:::\n', 'img.crv': '![a](a.png)\n\n[^n]: Note.\n' });
  const link = run([join(root, 'link.crv'), '--strict']);
  assert.equal(link.status, 0, link.stderr);
  assert.match(link.stdout, /\\hyperref\[t\]\{go\}/);
  const named = files({ 'main.crv': '[go](#t) [two](#g) [none](#e) :cite[k]\n\n> {#t}\n> {{ head.crv }}\n\n::: bibliography\n{#r}\n{{ refs.crv }}\n:::\n\n::: figure\n{#g}\n{{ pair.crv }}\n\n{#e}\n{{ notes.crv }}\n:::\n', 'head.crv': '= Q\n', 'refs.crv': ':: k\n: Ada. Title. 2026.\n', 'pair.crv': '![a](a.png)\n^ One\n\n![b](b.png)\n^ Two\n', 'notes.crv': '[^n]: Note.\n' });
  const all = run([join(named, 'main.crv')]);
  assert.match(all.stdout, /\\hyperref\[t\]\{go\} \\hyperref\[g\]\{two\} \\hyperref\[e\]\{none\}/);
  assert.match(all.stdout, /\\leavevmode/);
  assert.doesNotMatch(all.stderr, /citation-unresolved/);
  assert.equal(all.stdout.match(/\\begin\{minipage\}/g)?.length, 2, all.stdout);
  assert.equal(all.stdout.match(/\\subcaption/g)?.length, 2, all.stdout);
  const group = run([join(root, 'group.crv')]);
  assert.equal(group.stdout.match(/\\begin\{minipage\}/g)?.length, 2, group.stdout + group.stderr);
});

test('a single file shows and reports an include it cannot expand', () => {
  const root = files({ 'main.crv': 'Before\n\n{{ gone.crv }}\n\n{{ ../up.crv }}\n', 'here.crv': 'Here\n' });
  const main = join(root, 'main.crv');
  const result = run([main, '--fragment']);
  assert.match(result.stdout, /\\\{\\\{ gone\.crv \\\}\\\}\n\n\\\{\\\{ \.\.\/up\.crv \\\}\\\}/);
  assert.match(result.stderr, /main\.crv:3:1: include-not-found: /);
  assert.match(result.stderr, /main\.crv:5:1: include-outside-root: /);
  assert.equal(run([main, '--fragment', '--strict']).status, 1);
});

test('--no-includes and standard input leave a directive visible and report it', () => {
  const root = files({ 'main.crv': '{{ here.crv }}\n', 'here.crv': 'Here\n' });
  for (const result of [run([join(root, 'main.crv'), '--no-includes', '--fragment']), run(['-', '--fragment'], '{{ here.crv }}\n')]) {
    assert.equal(result.stdout.trim(), '\\{\\{ here.crv \\}\\}');
  }
  assert.equal(run(['-', '--fragment', '--strict'], '{{ here.crv }}\n').status, 1);
});

test('the library prints an include nothing expanded as its directive', () => {
  const result = renderCarve('> {{ "a b.crv" #Intro @shift:1 }}\n', { standalone: false });
  assert.match(result.value, /\\\{\\\{ "a b\.crv" \\#Intro @shift:1 \\\}\\\}/);
  assert.deepEqual(result.report.diagnostics.map((item) => [item.code, item.fidelity, item.source.line]), [['include-unresolved', 'degraded', 1]]);
});

test('a project may use snippets and citations together', () => {
  const root = files({ 'one.crv': 'One\n', 'two.crv': '{$v}: Carve\n\n{{ $v }} :cite[p].\n', 'book.yml': 'version: 1\nchapters: [one.crv, two.crv]\n' });
  assert.match(renderAst(readProject(join(root, 'book.yml')).document).value, /Carve \\autocite\{p\}/);
});

test('a project diagnostic names its chapter', () => {
  for (const extra of ['', 'includes: false\n']) {
    const root = files({ 'one.crv': 'Hello\n', 'two.crv': 'See </#Lost>.\n', 'book.yml': `version: 1\nchapters: [one.crv, two.crv]\n${extra}` });
    const { report } = renderAst(readProject(join(root, 'book.yml')).document);
    const [{ physicalLocation }] = reportToSarif(report, 'book.yml').runs[0].results[0].locations;
    assert.deepEqual(physicalLocation, { artifactLocation: { uri: join(root, 'two.crv') }, region: { startLine: 1, startColumn: 5 } });
  }
});

test('refused includes keep their spelling next to multi-byte text', () => {
  const root = files({ 'one.crv': 'é😄\n\n{{ x.crv  #É }}\n\n{{ sub.crv }}\n', 'sub.crv': 'ü\n\n{{ y.crv   }}\n', 'book.yml': 'version: 1\nchapters: [one.crv]\n' });
  const { document } = readProject(join(root, 'book.yml'));
  assert.deepEqual(document.children.map((node) => node.children[0].value), ['é😄', '{{ x.crv  #É }}', 'ü', '{{ y.crv   }}']);
});

test('watch mode keeps an include that cannot be read for a while', async () => {
  const root = files({ 'one.crv': '{{ part.crv }}\n', 'part.crv': 'Part\n', 'book.yml': 'version: 1\nchapters: [one.crv]\n' });
  let rebuilds = 0;
  const stop = watchProject(join(root, 'book.yml'), () => { rebuilds += 1; });
  try {
    for (const content of ['\0', 'Part again\n']) {
      const before = rebuilds;
      writeFileSync(join(root, 'part.crv'), content); await sleep(400);
      assert.ok(rebuilds > before, JSON.stringify(content));
    }
  } finally { stop(); }
});

test('watch mode follows a chapter added to the manifest and drops a removed one', async () => {
  const root = files({ 'one.crv': 'One\n', 'two.crv': 'Two\n', 'book.yml': 'version: 1\nchapters: [one.crv]\n' });
  let rebuilds = 0;
  const stop = watchProject(join(root, 'book.yml'), () => { rebuilds += 1; });
  const rebuiltBy = async (name, content) => { const before = rebuilds; writeFileSync(join(root, name), content); await sleep(400); return rebuilds > before; };
  try {
    assert.ok(await rebuiltBy('book.yml', 'version: 1\nchapters: [two.crv]\n'));
    assert.ok(await rebuiltBy('two.crv', 'Two again\n'));
    assert.ok(!await rebuiltBy('one.crv', 'One again\n'));
    assert.ok(await rebuiltBy('book.yml', 'version: 1\n'));
    assert.ok(await rebuiltBy('two.crv', 'Two once more\n'));
  } finally { stop(); }
});
