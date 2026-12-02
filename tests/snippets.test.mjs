import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCarve, renderAst, renderCarve } from '../dist/index.js';

const text = (value) => ({ type: 'text', value });
const body = (result) => result.value.slice(result.value.indexOf('\\begin{document}'), result.value.indexOf('\\end{document}'));

// The engine reads named snippets from carve-js 0.2.0; an older pin skips the parsed case.
const readsSnippets = parseCarve('{$v}: x\n').children?.[0]?.type === 'snippet_definition';

test('a leaf extension line prints its label as a paragraph', () => {
  const result = renderAst({ type: 'document', children: [
    { type: 'leaf_extension', name: 'youtube', children: [text('ID')], attrs: { keyValues: [['title', 'Demo']] } },
    { type: 'paragraph', children: [text('After.')] },
  ] });
  assert.match(body(result), /\nID\n\nAfter\./);
  assert.deepEqual(result.report.diagnostics.map((item) => item.code), []);
});

test('a snippet definition prints nothing', () => {
  const result = renderAst({ type: 'document', children: [
    { type: 'snippet_definition', name: 'product', children: [text('Carve')] },
    { type: 'paragraph', children: [text('Before.')] },
  ] });
  assert.doesNotMatch(body(result), /Carve/);
  assert.deepEqual(result.report.diagnostics.map((item) => item.code), []);
});

test('snippet uses print their copy, an unresolved use its spelling', { skip: !readsSnippets && 'engine predates named snippets' }, () => {
  const latex = body(renderCarve('{$product}: Carve\n\nBefore.\n\nUse {{ $product }} here.\n\n{{ $product }}\n\nGone {{ $missing }}.\n'));
  assert.ok(latex.includes('Before.\n\nUse Carve here.\n\nCarve\n\nGone \\{\\{ \\$missing \\}\\}.'), latex);
});
