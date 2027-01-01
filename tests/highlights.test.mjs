import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { compileAst, parseCarve, renderCarve } from '../dist/index.js';

const tex = (source, options = {}) => renderCarve(source, { standalone: false, ...options }).value.trim();
const skip = ['lualatex', 'pdftotext'].some((tool) => spawnSync(tool, ['-v']).error);
const pdfText = (source, options = {}) => {
  const output = join(mkdtempSync(join(tmpdir(), 'carve-latex-highlight-')), 'a.pdf');
  compileAst(parseCarve(source), options, { output });
  return spawnSync('pdftotext', ['-layout', output, '-'], { encoding: 'utf8' }).stdout.replace(/\s+/g, ' ');
};

test('whatever soul cannot read letter by letter sits in a box', () => {
  assert.equal(tex('{=x $`y`=}\n'), '\\hl{x \\mbox{\\(y\\)}}');
  assert.equal(tex('{=x :cite[k]=}\n'), '\\hl{x \\mbox{\\autocite{k}}}');
  assert.equal(tex('{=a {^b^} {,c,} #t=}\n'), '\\hl{a \\mbox{\\textsuperscript{b}} \\mbox{\\textsubscript{c}} \\mbox{\\#t}}');
  assert.match(tex('{=a ![b](c.png)=}\n'), /\\hl\{a \\mbox\{\\includegraphics/);
  assert.match(tex('{#t}\n= T\n\n{=see </#t>=}\n'), /\\hl\{see \\mbox\{\\cref\{t\}\}\}/);
  assert.equal(tex('{=a *b* /c/ `d`=}\n'), '\\hl{a \\textbf{b} \\emph{c} \\texttt{d}}');
});

test('only the math in highlighted bold text sits in a box, so the text can wrap', () => {
  assert.equal(tex('{=*long text $`y`*=}\n'), '\\hl{\\textbf{long text \\mbox{\\(y\\)}}}');
  assert.equal(tex('{=*$`y`*=}\n'), '\\hl{\\mbox{\\textbf{\\(y\\)}}}');
});

test('display math in a highlight fits into its box', () => {
  assert.equal(tex('{=x $$`y`=}\n'), '\\hl{x \\mbox{\\(\\displaystyle y\\)}}');
  assert.equal(tex('$$`y`\n'), '\\[y\\]');
});

test('a highlight with math, scripts, an image and a reference builds', { skip }, () => {
  assert.match(pdfText('{=x $`y`=} {=*b $`z`*=} {=a {^up^} {,dn,} ![alt](a.svg) </#t>=} {=w $$`v`=}\n\n{#t}\n= T\n'), /x y b z a up dn alt section 1 w v/);
});
