import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCarve, readAst, renderAst, renderCarve } from '../dist/index.js';

const tex = (tree) => renderAst(tree, { standalone: false }).value;
/** The same tree as an importer writes it: spans as counts, without the `<` and `^` cells. */
const withoutMarkers = (tree) => readAst(JSON.parse(JSON.stringify(tree), (key, value) => (key === 'children' ? value.filter((node) => node.span === undefined) : value)));

test('an imported span without marker cells keeps every cell in its column', () => {
  for (const source of ['|a|<|b|\n|x|y|z|\n', '|a|b|\n|^|c|\n', '|a|b|c|\n|d|^|e|\n|f|^|g|\n|h|i|j|\n', '|= A |= B |\n| a | b |\n| ^ | c |\n']) {
    const tree = parseCarve(source); const imported = withoutMarkers(tree);
    assert.notDeepEqual(imported.children, tree.children);
    assert.equal(tex(imported), tex(tree), source);
  }
  assert.match(tex(withoutMarkers(parseCarve('|a|<|b|\n|x|y|z|\n'))), /\\multicolumn\{2\}\{l\}\{a\} & b \\\\/);
  assert.match(tex(withoutMarkers(parseCarve('|a|b|\n|^|c|\n'))), /\\multirow\{2\}\{\*\}\{a\} & b \\\\\n & c \\\\/);
});

test('an imported span over rows and columns covers its whole block', () => {
  const tree = parseCarve('|a|b|\n|c|\n|d|\n|e|f|g|\n');
  Object.assign(tree.children[0].children[0].children[0].children[0], { colspan: 2, rowspan: 3 });
  assert.ok(tex(readAst(tree)).includes('\\multicolumn{2}{l}{\\multirow{3}{*}{a}} & b \\\\\n &  & c \\\\\n &  & d \\\\\ne & f & g \\\\'), tex(readAst(tree)));
});

test('an imported span goes on past a short row, a later marker and a merged block', () => {
  const span = (source, ...cells) => {
    const tree = parseCarve(source);
    for (const [row, column, counts] of cells) Object.assign(tree.children[0].children[0].children[row].children[column], counts);
    return tex(readAst(tree)).split('\n').slice(2, -3);
  };
  assert.deepEqual(span('|a|b|c|\n|d|\n|e|f|\n', [0, 2, { rowspan: 3 }]), ['a & b & \\multirow{3}{*}{c} \\\\', 'd &  &  \\\\', 'e & f &  \\\\']);
  assert.deepEqual(span('|a|b|\n|c|d|\n|^|e|\n|f|g|\n', [0, 0, { rowspan: 4 }]),
    ['\\multirow{4}{*}{a} & b \\\\', ' & \\multirow{2}{*}{c} & d \\\\', ' &  & e \\\\', ' & f & g \\\\']);
  assert.deepEqual(span('|a|b|\n|^|c|\n', [0, 0, { colspan: 2, rowspan: 2 }]), ['\\multicolumn{2}{l}{\\multirow{2}{*}{a}} & b \\\\', ' &  & c \\\\']);
  assert.deepEqual(span('|a|<|b|\n|^|c|\n', [0, 0, { rowspan: 2 }], [1, 0, { span: 'rowspan', children: [] }]), ['\\multicolumn{2}{l}{\\multirow{2}{*}{a}} & b \\\\', ' &  & c \\\\']);
  assert.deepEqual(span('|a|b|c|\n|^|^|d|\n|x|^|e|\n', [0, 0, { colspan: 2 }], [2, 0, { colspan: 2 }]),
    ['\\multicolumn{2}{l}{\\multirow{2}{*}{a}} & \\multirow{3}{*}{b} & c \\\\', ' &  &  & d \\\\', '\\multicolumn{2}{l}{x} &  & e \\\\']);
});

test('a merged cell with a marked width leaves the marker beside it to its neighbor', () => {
  const tree = parseCarve('|a|<|b|c|\n|^|^|d|\n|x|^|e|\n'); const rows = tree.children[0].children[0].children; const marker = { span: 'rowspan', children: [] };
  for (const [row, column, counts] of [[0, 0, { rowspan: 2 }], [0, 2, { rowspan: 3 }], [1, 0, marker], [1, 1, marker], [2, 0, { colspan: 2 }], [2, 1, marker]]) Object.assign(rows[row].children[column], counts);
  assert.ok(tex(readAst(tree)).includes('\\multicolumn{2}{l}{\\multirow{2}{*}{a}} & \\multirow{3}{*}{b} & c \\\\\n &  &  & d \\\\\n\\multicolumn{2}{l}{x} &  & e \\\\'), tex(readAst(tree)));
});

test('counts far beyond a printable table do not grow into cells', () => {
  const tree = parseCarve('|a|\n'.repeat(500));
  Object.assign(tree.children[0].children[0].children[0].children[0], { colspan: 1000, rowspan: 500 });
  assert.ok(tex(readAst(tree)).length < 20_000);
});

test('a head cell sets the vertical alignment of its column', () => {
  const { value } = renderCarve('{widths="30,70" valigns="top,top"}\n|= A |={?v} B |\n| a | b |\n', { standalone: false });
  assert.match(value, /\\begin\{longtable\}\{>\{\\raggedright\\arraybackslash\}p\{0\.3\\linewidth\}>\{\\raggedright\\arraybackslash\}b\{0\.7\\linewidth\}\}/);
  assert.doesNotMatch(value, /\\multicolumn/);
  const changed = parseCarve('{widths="30,70" valigns="top,top"}\n|= A |= B |\n| a | b |\n');
  changed.children[0].columns[1].valign = 'bottom';
  assert.match(tex(readAst(changed)), /b\{0\.7\\linewidth\}/);
});
