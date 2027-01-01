import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { compileAst, parseCarve, renderAst, renderCarve } from '../dist/index.js';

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

test('a highlight in a heading leaves the table of contents, bookmarks and running heads plain', () => {
  assert.equal(tex('= Head {=mark=}\n'), '\\section[{Head mark}]{Head \\hl{mark}}\\label{Head-mark}');
  assert.equal(tex('== *a {=b*=} {=c $`y`=}^[n]\n').split('\\label')[0].match(/\[\{(.*?)\}\]/)[1].includes('\\hl'), false);
  assert.equal(tex('= {=a *b* $`y`=}^[n]\n').split(']{')[0], '\\section[{a \\textbf{b} \\(y\\)}');
  assert.equal(tex('= Head {=mark=}\n', { numberedHeadings: false }), '\\section*{Head \\hl{mark}}\\label{Head-mark}');
});

test('a highlight in a heading builds and prints', { skip }, () => {
  const text = pdfText('= Head {=mark=}\n\n== Sub {=*b* $`y`=}\n\nText </#Head-mark>.\n', { tableOfContents: true });
  assert.match(text, /Contents 1 Head mark 2 1\.1 Sub b y/);
  assert.equal(text.match(/Head mark/g).length, 2);
});

test('a highlighted word keeps its last character when that is past U+00FF', () => {
  const mark = '{\\kern1sp}';
  assert.equal(tex('{=“q” – é=}\n'), `\\hl{“q”${mark} –${mark} é}`);
  assert.equal(tex('{=Łódź x *miś* `č`=}\n'), `\\hl{Łódź${mark} x \\textbf{miś${mark}} \\texttt{č${mark}}}`);
  assert.equal(tex('{=żółw-miś [ż](http://x.y)=}\n'), `\\hl{żółw-miś${mark} \\mbox{\\href{http://x.y}{ż}${mark}}}`);
  assert.equal(tex('“q” – {_ź_}\n'), '“q” – \\uline{ź}');
});

test('a highlight prints quotes, dashes and accented letters at the end of a word', { skip }, () => {
  const text = pdfText('= H {=“q” – x=}\n\nA {=said “hello” now… a – b, *miś*, `Łódź` [ż](http://x.y) “end”=}.\n');
  assert.match(text, /H “q” – x/);
  assert.match(text, /A said “hello” now… a – b, miś, Łódź ż “end”\./);
});

test('a highlight inside a highlight adds no second one', () => {
  assert.equal(tex('{=a {=b=} *{=c $`y`=}*=}\n'), '\\hl{a b \\textbf{c \\mbox{\\(y\\)}}}');
  assert.equal(tex('{=a [b {=c=}](http://x.y)=} {=d=}\n'), '\\hl{a \\mbox{\\href{http://x.y}{b c}}} \\hl{d}');
  assert.equal(tex('{=a^[n {=b=}]=}\n'), '\\hl{a\\mbox{\\textsuperscript{\\ref{fn:inline}}}}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:inline}n \\hl{b}}');
});

test('nested highlights build', { skip }, () => {
  assert.match(pdfText('{=a {=b “q”=} c=} {={=d=}=}\n'), /a b “q” c d/);
});

test('a word deep inside nested spans of a highlight takes no longer than a flat one', () => {
  let node = { type: 'text', value: 'w' };
  for (let depth = 0; depth < 190; depth += 1) node = { type: 'span', children: [node] };
  const started = performance.now();
  const { value } = renderAst({ type: 'document', children: [{ type: 'paragraph', children: [{ type: 'highlight', children: [node] }] }] }, { standalone: false });
  assert.equal(value.trim(), '\\hl{w}');
  assert.ok(performance.now() - started < 500);
});
