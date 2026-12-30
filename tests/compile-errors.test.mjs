import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cslToBiblatex, prepareDiagrams, readProject, renderAst, renderCarve } from '../dist/index.js';

const tex = (source, options = {}) => renderCarve(source, { standalone: false, ...options });
const codes = (result) => result.report.diagnostics.map((item) => item.code);

test('a captioned figure group is one figure with one caption and its labels', () => {
  const { value } = tex('{#both}\n::: figure\n{#one}\n![a](a.png)\n^ First\n\n![b](b.png)\n:::\n^ Both\n');
  assert.equal(value.match(/begin\{figure\}/g).length, 1);
  assert.equal(value.match(/\\caption\{Both\}/g).length, 1);
  assert.match(value, /\\subcaption\{First\}\n\\label\{one\}/); assert.match(value, /\\label\{both\}/);
});

test('a panel caption with its own letter is not numbered again', () => {
  assert.match(tex('::: figure\n![a](a.png)\n^ (a) First\n:::\n^ Both\n').value, /\\subcaption\*\{\(a\) First\}/);
});

test('a captioned table carries its label', () => {
  assert.match(tex('{#results}\n|= A |\n| 1 |\n^ Numbers\n\nSee </#results>.\n').value, /\\caption\{Numbers\}\\label\{results\}/);
});

test('a footnote that refers to itself names its own number', () => {
  const result = tex('See [^a].\n\n[^a]: Back to [^a].\n');
  assert.equal(result.value.trim(), 'See\\footnote{\\label{fn:a}Back to \\textsuperscript{\\ref{fn:a}}.}.'.replace('See', 'See '));
  assert.deepEqual(codes(result), []);
});

test('a footnote in a caption stays out of the list of figures', () => {
  assert.match(tex('![a](a.png)\n^ Title^[note]\n').value, /\\caption\[\{Title\}\]\{Title\\textsuperscript\{\\ref\{fn:inline\}\}\}\n\\end\{figure\}\\sbox0\{\\footnotemark\}\\footnotetext\{\\label\{fn:inline\}note\}/);
  // The short text has no note, so it needs no box, which could not wrap.
  assert.match(tex('![a](a.png)\n^ {=[long text^[note]]{.some}=}\n').value, /\\caption\[\{\\hl\{long text\}\}\]\{\\hl\{\\mbox\{/);
});

test('struck and underlined text in a highlight sits in a box', () => {
  assert.equal(tex('{=a {-b-} {_c_} {+d+} /{-e-}/=}\n').value.trim(), '\\hl{a \\mbox{\\sout{b}} \\mbox{\\uline{c}} \\mbox{\\uline{d}} \\mbox{\\emph{\\sout{e}}}}');
  assert.match(tex('![a](a.png)\n^ {={-old-}=}\n').value, /\\caption\{\\hl\{\\mbox\{\\sout\{old\}\}\}\}/);
});

test('an unresolved footnote reference is escaped', () => {
  assert.doesNotMatch(tex('a[^missing]\n').value, /\[\^/);
});

test('brackets and stars cannot be read as TeX arguments', () => {
  assert.match(tex('- \\[b] c\n').value, /\\item \{\[\}b\{\]\} c/);
  assert.match(tex(':: A]B\n: Meaning\n').value, /\\item\[A\{\]\}B\]/);
  assert.match(tex('a\\\n* b\n').value, /\\\\\{\}\* b/);
  assert.match(tex('|= A |\n| \\* x |\n').value, /\n\{\}\* x/);
});

test('a citation prefix is the prenote', () => {
  assert.match(tex(':cite[k]{prefix="see a]b"}\n').value, /\\autocite\[see a\{\]\}b\]\[\]\{k\}/);
});

test('bibliography fields are escaped and keep their key', () => {
  assert.match(cslToBiblatex({ id: 'k', title: 'A & B_c', URL: 'https://x.test/a%20b_c' }), /title = \{A \\& B\\_c\},\n {2}url = \{https:\/\/x\.test\/a%20b_c\}/);
  const { value } = renderCarve(':cite[a b]\n\n::: bibliography\n:: a b\n: Authored A^B entry.\n:::\n');
  assert.match(value, /title = \{Authored A\\textasciicircum\{\}B entry/);
  assert.match(value, /@misc\{a-b,[^@]*Authored A/);
});

test('ids that differ only in an accent keep separate labels', () => {
  const { value } = tex('# café\n\n# cafe\n');
  assert.match(value, /\\label\{café\}/); assert.match(value, /\\label\{cafe\}/);
});

test('control characters do not reach TeX', () => {
  assert.equal(tex('a\u0001b\n').value.trim(), 'ab');
});

test('invalid frontmatter is reported', () => {
  assert.ok(codes(tex('---yaml\ntitle: [\n---\n\nText\n')).includes('frontmatter-invalid'));
});

test('a Graphviz fence is drawn when dot is installed', { skip: spawnSync('dot', ['-V']).status !== 0 }, () => {
  const tree = { type: 'document', children: [{ type: 'code_block', syntax: 'dot', value: 'digraph { a -> b }' }] };
  assert.equal(prepareDiagrams(tree, mkdtempSync(join(tmpdir(), 'carve-latex-dot-'))).children[0].type, 'image');
});

test('--project names the manifest whatever else is on the command line', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-project-')); const manifest = join(root, 'book.yml');
  writeFileSync(join(root, '..one.crv'), 'Chapter.\n'); writeFileSync(manifest, 'version: 1\nchapters: ["..one.crv"]\n');
  assert.equal(readProject(manifest).document.children.length, 1);
  const run = spawnSync(process.execPath, ['dist/cli.js', join(root, '..one.crv'), '--project', manifest, '--fragment'], { encoding: 'utf8' });
  assert.equal(run.stdout, 'Chapter.\n');
});

test('a hard break in a table cell does not end the row', () => {
  const line = { type: 'paragraph', children: [{ type: 'text', value: 'a' }, { type: 'hard_break' }, { type: 'text', value: 'b' }] };
  const tree = { type: 'document', children: [{ type: 'table', children: [{ type: 'table_body', children: [{ type: 'table_row', children: [{ type: 'table_cell', children: [line] }] }] }] }, line] };
  const { value } = renderAst(tree, { standalone: false });
  assert.match(value, /a\\newline b/); assert.match(value, /a\\leavevmode\\\\\{\}b/);
});

test('a figure inside a footnote does not float', () => {
  const block = (text) => text.replace(/^(?=.)/gm, '    ');
  for (const [source, caption] of [['![a](a.png)\n^ Cap', /\\caption\{Cap\}/], ['> q\n^ Cap', /\\caption\{Cap\}/], ['::: figure\n![a](a.png)\n^ One\n:::\n^ Both', /\\subcaption\{One\}[\s\S]*\\caption\{Both\}/]]) {
    for (const use of ['t[^n]', 't[^n] u[^n]', '= Head[^n]', '|= a[^n] |\n| b |']) {
      const { value } = tex(`${use}\n\n[^n]: x\n\n${block(source)}\n`);
      assert.doesNotMatch(value, /begin\{figure\}/, value);
      assert.match(value, /\\begin\{center\}\\captionsetup\{type=figure\}/); assert.match(value, caption);
    }
    assert.match(tex(`t[^n]\n\n${source}\n\n[^n]: x\n`).value, /begin\{figure\}/);
  }
});

test('an image format LuaLaTeX cannot read is reported and prints its description', () => {
  for (const file of ['a.svg', 'a.SVG', 'a.svgz', 'a.gif', 'a.webp', 'a.avif', 'a.bmp', 'a.tif', 'a.tiff', 'a.ico']) {
    const result = tex(`![The plot](${file})\n`);
    assert.deepEqual(codes(result), ['image-format-unsupported'], file);
    assert.match(result.value, /\\fbox\{The plot\}/); assert.doesNotMatch(result.value, /includegraphics/);
  }
  for (const file of ['a.png', 'a.jpg', 'a.JPEG', 'a.pdf', 'a.svg.png', 'svg', 'a.eps']) assert.match(tex(`![x](${file})\n`).value, /includegraphics/, file);
  assert.throws(() => tex('![x](a.svg)\n', { strict: true }), /Strict/);
});

test('a missing LuaLaTeX is named, not shown as a failed spawn', () => {
  const directory = mkdtempSync(join(tmpdir(), 'carve-latex-tool-'));
  writeFileSync(join(directory, 'a.crv'), 'Text.\n');
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const run = spawnSync(process.execPath, [cli, 'a.crv', '--pdf'], { cwd: directory, encoding: 'utf8', env: { ...process.env, PATH: directory } });
  assert.equal(run.status, 1); assert.match(run.stderr, /^LuaLaTeX was not found\. Install TeX Live/); assert.doesNotMatch(run.stderr, /ENOENT/);
});

test('a footnote TeX would lose or stop at prints after its block', () => {
  const texts = (value) => [value.split(/\\sbox0/)[0].includes('NoteText'), value.split('NoteText').length - 1];
  const long = 'NoteText\n\n    Second';
  for (const [use, note] of [['|= a[^n] |\n| b |', 'NoteText'], ['|= a |\n| b |\n^ Cap[^n]', 'NoteText'], ['|= a[^n] |\n| b |', long], ['= Head[^n]', long], ['![a](a.png)\n^ Cap[^n]', long], ['![a](a.png)\n^ Cap[^n]', 'NoteText'], ['> q\n^ Cap[^n]', 'NoteText'], ['::: figure\n![a](a.png)\n^ One[^n]\n:::\n^ Both', 'NoteText'], ['|= H |= I |\n| x[^n] | 1 |\n| ^ | 2 |', 'NoteText'], ['[li[^n]](http://x.y)', long]]) {
    assert.deepEqual(texts(tex(`${use}\n\n[^n]: ${note}\n`).value), [false, 1], use);
  }
  assert.match(tex('|= a^[NoteText] |\n| b |').value, /\\end\{longtable\}\\sbox0\{\\footnotemark\}\\footnotetext\{\\label\{fn:inline\}NoteText\}/);
  assert.match(tex('|= a |\n| b[^n] |\n\n[^n]: NoteText\n').value, /b\\footnote\{NoteText\}/);
});

test('a converted file next to an unreadable image is used', () => {
  const directory = mkdtempSync(join(tmpdir(), 'carve-latex-image-'));
  for (const file of ['a.svg', 'a.svg.pdf']) writeFileSync(join(directory, file), '');
  writeFileSync(join(directory, 'b.gif.eps'), '');
  assert.deepEqual(codes(tex('![x](b.gif)\n', { assetRoot: directory })), ['image-format-unsupported']);
  const result = tex('![x](a.svg)\n', { assetRoot: directory });
  assert.deepEqual(codes(result), []); assert.match(result.value, /includegraphics/);
});
