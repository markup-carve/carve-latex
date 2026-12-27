import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCarve, readProject, renderAst, renderCarve } from '../dist/index.js';

const tex = (source, options = {}) => renderCarve(source, { standalone: false, ...options });
const codes = (result) => result.report.diagnostics.map((item) => item.code);
const count = (value, part) => value.split(part).length - 1;

test('a footnote with several references prints once under one number', () => {
  const { value } = tex('A[^x] B[^x].\n\n[^x]: word\n');
  assert.equal(value.trim(), 'A\\footnote{\\label{fn:x}word} B\\textsuperscript{\\ref{fn:x}}.');
  assert.equal(tex('A[^x].\n\n[^x]: word\n').value.trim(), 'A\\footnote{word}.');
});

test('notes that refer to each other print once each', () => {
  const source = (levels) => ['A[^0].', ...Array.from({ length: levels }, (_, i) => `[^${i}]: See [^${i + 1}] and [^${i + 1}].`), `[^${levels}]: End.`].join('\n\n');
  const { value } = tex(source(14), { strict: true });
  assert.equal(count(value, 'End.'), 1);
  assert.ok(tex(source(200)).value.length < 25_000);
  const loop = tex('A[^a].\n\n[^a]: To [^b].\n\n[^b]: Back to [^a].\n').value;
  assert.equal(count(loop, 'Back to'), 1);
});

test('a shared note first used where TeX loses it prints after the block', () => {
  for (const [source, end] of [
    ['![a](a.png)\n^ Cap[^x]\n\nLater[^x].\n', '\\end{figure}'],
    ['|= H[^x] |\n| 1 |\n\nLater[^x].\n', '\\end{longtable}'],
    ['# Head[^x]\n\nLater[^x].\n', '\\section{Head\\textsuperscript{\\ref{fn:x}}}\\label{Head}'],
    [':: Term[^x]\n: Body\n\nLater[^x].\n', '\\item[Term\\textsuperscript{\\ref{fn:x}}]\\leavevmode'],
    ['A{^b[^x]^}\n\nLater[^x].\n', 'A\\textsuperscript{b\\textsuperscript{\\ref{fn:x}}}'],
    ['A[^y].\n\n[^y]: To [^x] and [^x].\n', '\\ref{fn:x}}.}'],
  ]) {
    const { value } = tex(`${source}\n[^x]: shared\n`);
    assert.ok(value.includes(`${end}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:x}shared}`), value);
    assert.equal(count(value, 'shared'), 1);
  }
});

test('notes of one block print in the order of their numbers', () => {
  const order = (source) => [...tex(source).value.matchAll(/\\footnote(?:text)?\{(?:\\label\{[^}]*\})?(\w+)/g)].map((match) => match[1]);
  const notes = '\n[^a]: AA\n\n[^b]: BB\n\n[^c]: CC\n';
  assert.deepEqual(order(`:: Term[^a]\n: Body[^b]\n\nLater[^a].\n${notes}`), ['AA', 'BB']);
  assert.deepEqual(order(`|= H[^a] | x[^b] |\n| 1 | 2 |\n^ Cap[^c]\n\nLater[^a][^c].\n${notes}`), ['CC', 'AA', 'BB']);
});

test('a note inside a note or a box keeps its text', () => {
  assert.equal(tex('A[^a].\n\n[^a]: To [^b].\n\n[^b]: Back to [^a].\n').value.trim(),
    'A\\footnote{\\label{fn:a}To \\textsuperscript{\\ref{fn:b}}.}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:b}Back to \\textsuperscript{\\ref{fn:a}}.}.');
  assert.equal(tex('{-y ^[z]-}').value.trim(), '\\sout{y \\textsuperscript{\\ref{fn:inline}}}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:inline}z}');
});

test('a held note leaves a highlight and a term, and a short caption takes none', () => {
  assert.equal(tex('{={^foo [a](https://a.com)^[hi]^}=}').value.trim(),
    '\\hl{\\mbox{\\textsuperscript{foo \\href{https://a.com}{a}\\textsuperscript{\\ref{fn:inline}}}}}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:inline}hi}');
  assert.ok(tex(':: Term[^a]\n: Body\n\n[^a]: A[^b]\n\n[^b]: B\n').value.includes('\\item[Term\\textsuperscript{\\ref{fn:a}}]\\leavevmode\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:a}A\\textsuperscript{\\ref{fn:b}}}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:b}B} Body'));
  const text = (value) => ({ type: 'text', value }); const note = (value) => ({ type: 'inline_footnote', children: [text(value)] });
  const tree = parseCarve('![x](a.png)\n^ Cap\n');
  tree.children[0].caption.children[0].children.push({ type: 'ruby', pairs: [{ base: [text('b'), note('one')], annotation: [text('t')] }] },
    { type: 'citation_group', children: [{ type: 'citation', key: 'k', suffix: [note('two')] }] });
  const { value } = renderAst(tree, { standalone: false });
  const all = (pattern) => [...value.matchAll(pattern)].map((match) => match[1]);
  assert.deepEqual([all(/\\ref\{([^}]*)\}/g), all(/footnotetext\{\\label\{([^}]*)\}/g)], [['fn:inline', 'fn:inline-2'], ['fn:inline', 'fn:inline-2']], value);
});

test('a title that is not printed takes no note with it', () => {
  const { value } = tex('::: box "T[^x]"\nBody[^x].\n:::\n\n[^x]: shared\n');
  assert.ok(value.includes('Body\\footnote{'), value);
});

test('the first definition of a footnote wins', () => {
  const result = tex('A[^x].\n\n[^x]: Old\n\n[^x]: New\n');
  assert.equal(result.value.trim(), 'A\\footnote{Old}.');
});

test('an included file keeps its own note for a name another file uses', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-notes-'));
  writeFileSync(join(root, 'one.crv'), 'Main[^n].\n\n{{ a.crv }}\n\n[^n]: main note\n');
  writeFileSync(join(root, 'a.crv'), 'A[^n].\n\n[^n]: a note\n');
  writeFileSync(join(root, 'book.yml'), 'version: 1\nchapters: [one.crv]\n');
  const result = renderAst(readProject(join(root, 'book.yml')).document, { standalone: false });
  assert.match(result.value, /Main\\footnote\{main note\}\.\s+A\\footnote\{a note\}\./);
  assert.deepEqual(codes(result), []);
});

test('ids that differ in characters a label cannot hold keep separate labels', () => {
  const { value } = tex('= A😄\n\n= A😶\n\n= A\n\n[one](#A😄) [two](#A😶) </#A😶> </#A>\n');
  assert.deepEqual([...value.matchAll(/\\label\{([^}]*)\}/g)].map((match) => match[1]), ['A-2', 'A-3', 'A']);
  assert.match(value, /\\hyperref\[A-2\]\{one\} \\hyperref\[A-3\]\{two\} \\cref\{A-3\} \\cref\{A\}/);
});

test('a link to an unknown id does not take the label of a similar one', () => {
  const result = tex('= A😄\n\n[one](#A😄) [two](#A😶)\n');
  assert.match(result.value, /\\hyperref\[A\]\{one\} two/);
  assert.deepEqual(codes(result), ['link-target-missing']);
});
