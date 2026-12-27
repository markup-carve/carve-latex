import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cslToBiblatex, parseCarve, readProject, renderAst, renderCarve } from '../dist/index.js';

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
    ['# Head[^x]\n\nLater[^x].\n', '\\section[{Head}]{Head\\textsuperscript{\\ref{fn:x}}}\\label{Head}'],
    [':: Term[^x]\n: Body\n\nLater[^x].\n', '\\item[Term\\textsuperscript{\\ref{fn:x}}]\\leavevmode'],
    ['A{^b[^x]^}\n\nLater[^x].\n', 'A\\textsuperscript{b\\textsuperscript{\\ref{fn:x}}}'],
    ['A[^y].\n\n[^y]: To [^x] and [^x].\n', '\\ref{fn:x}}.}'],
  ]) {
    const { value } = tex(`${source}\n[^x]: shared\n`);
    assert.ok(value.includes(`${end}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:x}shared}`), value);
    assert.equal(count(value, 'shared'), 1);
  }
});

test('a footnote in a heading stays out of the table of contents', () => {
  assert.equal(tex('= Head^[note]\n').value.trim(), '\\section[{Head}]{Head\\footnote{note}}\\label{Head}');
  assert.equal(tex('= Head^[note]\n', { numberedHeadings: false }).value.trim(), '\\section*{Head\\footnote{note}}\\label{Head}');
  assert.equal(tex('= Head\n').value.trim(), '\\section{Head}\\label{Head}');
  assert.deepEqual(codes(tex('= Head `x`{=latex}^[note]\n')), ['raw-latex-disabled']);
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

test('the first definition of a footnote wins and a later one is reported', () => {
  const result = tex('A[^x].\n\n[^x]: Old\n\n[^x]: New\n');
  assert.equal(result.value.trim(), 'A\\footnote{Old}.');
  assert.deepEqual(result.report.diagnostics.map((item) => [item.code, item.fidelity, item.source.line]), [['duplicate-footnote-definition', 'dropped', 5]]);
});

test('two definitions at one position without a file name are told apart by their content', () => {
  const joined = (...sources) => renderAst({ type: 'document', children: sources.flatMap((source) => parseCarve(source).children) }, { standalone: false });
  const result = joined('A[^x].\n\n[^x]: Old\n', 'B[^x].\n\n[^x]: New\n');
  assert.deepEqual(codes(result), ['duplicate-footnote-definition']);
  assert.match(result.value, /Old/); assert.doesNotMatch(result.value, /New/);
  assert.deepEqual(codes(joined('A[^x].\n\n[^x]: Old\n', 'A[^x].\n\n[^x]: Old\n')), []);
});

test('an included file keeps its own note for a name another file uses', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-notes-'));
  writeFileSync(join(root, 'one.crv'), 'Main[^n].\n\n{{ a.crv }}\n\n[^n]: main note\n');
  writeFileSync(join(root, 'a.crv'), 'A[^n].\n\n[^n]: a note\n');
  writeFileSync(join(root, 'book.yml'), 'version: 1\nchapters: [one.crv]\n');
  const result = renderAst(readProject(join(root, 'book.yml')).document, { standalone: false });
  assert.match(result.value, /Main\\footnote\{main note\}\.\s+A\\footnote\{a note\}\./);
  assert.deepEqual(codes(result), []);
  writeFileSync(join(root, 'one.crv'), '{{ a.crv }}\n\n{{ a.crv }}\n');
  assert.deepEqual(codes(renderAst(readProject(join(root, 'book.yml')).document)), []);
});

test('ids that differ in characters a label cannot hold keep separate labels', () => {
  const { value } = tex('= A😄\n\n= A😶\n\n= A\n\n[one](#A😄) [two](#A😶) </#A😶> </#A>\n');
  assert.deepEqual([...value.matchAll(/\\label\{([^}]*)\}/g)].map((match) => match[1]), ['A-2', 'A-3', 'A']);
  assert.match(value, /\\hyperref\[A-2\]\{one\} \\hyperref\[A-3\]\{two\} \\cref\{A-3\} \\cref\{A\}/);
});

test('abbreviations that differ in characters a glossary key cannot hold keep separate entries', () => {
  const keys = ['C++', 'C#', 'C'];
  const { value } = renderAst({ type: 'document', children: [
    ...keys.map((key) => ({ type: 'abbreviation_def', namespace: 'abbr', key, expansion: `about ${key}` })),
    { type: 'paragraph', children: keys.map((key) => ({ type: 'abbreviation', namespace: 'abbr', key, expansion: `about ${key}` })) },
  ] }, { glossaries: true });
  assert.ok(value.includes('\\gls{C-2}\\gls{C-3}\\gls{C}'), value);
  assert.deepEqual(value.match(/\\newacronym.*/g), ['\\newacronym{C-2}{C++}{about C++}', '\\newacronym{C-3}{C\\#}{about C\\#}', '\\newacronym{C}{C}{about C}']);
});

test('a link to an unknown id does not take the label of a similar one', () => {
  const result = tex('= A😄\n\n[one](#A😄) [two](#A😶)\n');
  assert.match(result.value, /\\hyperref\[A\]\{one\} two/);
  assert.deepEqual(codes(result), ['link-target-missing']);
});

test('citation keys that BibLaTeX can read are written as they are', () => {
  const keys = ['foo+bar', 'foo-bar', 'DBLP:conf/icse/Doe20', '10.1000/a;b', 'http://zotero.org/i/A1'];
  const result = tex(keys.map((key) => `:cite[${key}]`).join(' '), { bibliography: ['references.bib'] });
  assert.deepEqual([...result.value.matchAll(/\\autocite\{([^}]*)\}/g)].map((match) => match[1]), keys);
  assert.deepEqual(codes(result), []);
});

test('a citation key that has to change is reported and stays distinct', () => {
  const result = tex(':cite[a b] :cite[a,b] :cite[a-b]', { bibliography: ['references.bib'] });
  assert.match(result.value, /\\autocite\{a-b-2\} \\autocite\{a-b-3\} \\autocite\{a-b\}/);
  assert.deepEqual(codes(result), ['citation-key-changed', 'citation-key-changed']);
  assert.match(result.report.diagnostics[0].message, /citation key "a b", so it is written as "a-b-2"/);
});

test('CSL entries follow the keys their citations take', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-csl-')); const file = join(root, 'refs.json');
  writeFileSync(file, JSON.stringify([{ id: 'a b', title: 'Space' }, { id: 'a,b', title: 'Comma' }]));
  const result = renderCarve(':cite[a b] :cite[a,b]', { cslBibliography: [file] });
  assert.match(result.value, /\\autocite\{a-b\} \\autocite\{a-b-2\}/);
  assert.match(result.value, /@misc\{a-b,\n {2}title = \{Space\}/); assert.match(result.value, /@misc\{a-b-2,\n {2}title = \{Comma\}/);
  assert.deepEqual(codes(result), []);
});

test('a changed key stays clear of CSL entries, and of nothing but citations', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-csl-')); const file = join(root, 'refs.json');
  writeFileSync(file, JSON.stringify(['a-b-2', 'a-b', 'a b'].map((id) => ({ id, title: `T ${id}` }))));
  const { value } = renderCarve(':cite[a b] :cite[a-b]', { cslBibliography: [file] });
  assert.match(value, /\\autocite\{a-b-3\} \\autocite\{a-b\}/);
  assert.match(value, /@misc\{a-b-3,\n {2}title = \{T a b\}/);
  writeFileSync(file, JSON.stringify([{ id: 'item,' }, { title: 'Unnamed' }]));
  const unnamed = renderCarve(':cite[item,]\n\n::: references\n:: item\n: Defined\n:::\n', { cslBibliography: [file] }).value;
  const written = [...unnamed.matchAll(/@\w+\{([^,]+),/g)].map((match) => match[1]);
  assert.equal(new Set(written).size, written.length, written.join(' '));
  writeFileSync(file, '[{"id":{"toString":null}}]');
  assert.ok(codes(renderCarve(':cite[a b]', { cslBibliography: [file] })).includes('csl-import-degraded'));
  const noted = renderCarve('See :cite[a b][^a-b].\n\n[^a-b]: Note\n', { generatedBibliography: cslToBiblatex({ id: 'a b', title: 'Real' }) });
  assert.deepEqual(codes(noted), []);
  assert.equal([{ id: 'k', title: 'T' }].map(cslToBiblatex).length, 1);
});

test('a supplied bibliography entry gets no unresolved stub', () => {
  for (const id of ['test', '10.1000/example', '10.1016/S0140-6736(96)01088-9']) {
    const result = renderCarve(`See :cite[${id}].`, { generatedBibliography: cslToBiblatex({ id, title: 'Real' }) });
    assert.equal(count(result.value, '@misc{'), 1, id);
    assert.doesNotMatch(result.value, /Unresolved Carve citation/);
    assert.deepEqual(codes(result), [], id);
  }
});

test('supplied records are told apart from comments, and a lone star is no key', () => {
  assert.match(tex(':cite[a-b] :cite[a b]', { bibliography: ['r.bib'], generatedBibliography: '@misc{a-b-2,\n  title = {Other}\n}' }).value, /\\autocite\{a-b\} \\autocite\{a-b-3\}/);
  assert.doesNotMatch(tex(':cite[*]', { bibliography: ['r.bib'] }).value, /\{\*\}/);
  assert.deepEqual(codes(renderCarve(':cite[k]', { generatedBibliography: '@comment{k, no record}' })), ['citation-unresolved']);
  assert.deepEqual(codes(renderCarve(':cite[k]', { generatedBibliography: '@misc(k, title={Real})' })), []);
});

test('chapters keep apart ids of characters a label cannot hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-latex-ids-')); const source = '= 😃\n\n[here](#😃)\n';
  writeFileSync(join(root, 'one.crv'), source); writeFileSync(join(root, 'two.crv'), source);
  writeFileSync(join(root, 'book.yml'), 'version: 1\nchapters: [one.crv, two.crv]\n');
  const { value } = renderAst(readProject(join(root, 'book.yml')).document, { standalone: false });
  const labels = [...value.matchAll(/\\label\{([^}]*)\}/g)].map((match) => match[1]); const links = [...value.matchAll(/\\hyperref\[([^\]]*)\]/g)].map((match) => match[1]);
  assert.equal(new Set(labels).size, 2); assert.deepEqual(links, labels);
});

test('a citation key of special characters does not take the entry of another key', () => {
  const real = (id) => cslToBiblatex({ id, title: `Real ${id}` });
  assert.deepEqual(codes(renderCarve(':cite[*]', { generatedBibliography: real('untitled') })), ['citation-unresolved']);
  const result = renderCarve(':cite[*] :cite[~] :cite[untitled]', { generatedBibliography: ['*', '~', 'untitled'].map(real).join('\n\n') });
  assert.match(result.value, /\\autocite\{key-2a\} \\autocite\{key-7e\} \\autocite\{untitled\}/);
  assert.deepEqual(codes(result), []);
});

test('only a record at the top level of a supplied bibliography counts as supplied', () => {
  const missing = (generatedBibliography) => codes(renderCarve(':cite[k]', { generatedBibliography }));
  for (const source of ['@comment{\n@misc{k, title={Old}}\n}', '@Comment(\n@misc{k, title={Old}}\n)', '@misc{a, note={\n@misc{k, title={Old}}\n}}', '@misc(a, note="x)\n@misc{k, t={}}")', '% @misc{k, title={Old}}', '@string(x = "P (2023) @misc{k, title={Old}}")', '@comment(@misc(a, title={Old}) @misc{k, title={Old}})', '@misc{k, title={Unfinished}']) {
    assert.deepEqual(missing(source), ['citation-unresolved'], source);
  }
  for (const source of ['% note\r@misc{k, title={Real}}', '@comment{x {y}}\n@misc{k, title={Real}}', '@misc{a, title={A}} @misc{k, title={Real}}', '@string{x = "y"}\n@misc{k,\n  title = {5" disk}\n}']) {
    assert.deepEqual(missing(source), [], source);
  }
});
