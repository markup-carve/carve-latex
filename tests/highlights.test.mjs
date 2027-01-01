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

test('a highlight ends in front of display math and starts again behind it', () => {
  assert.equal(tex('{=x $$`y` z=}\n'), '\\hl{x }\\[y\\]\\hl{z}');
  assert.equal(tex('{=$$`y`=}\n'), '\\[y\\]');
  assert.equal(tex('{=x *b $$`\\begin{split}y\\end{split}` c*=}\n'), '\\hl{x }\\textbf{\\hl{b }\\[\\begin{split}y\\end{split}\\]\\hl{c}}');
  assert.equal(tex('{=a {=b $$`y`=} c=}\n'), '\\hl{a }\\hl{b }\\[y\\]\\hl{ c}');
  assert.equal(tex('{=[a $$`y`](http://x.y)=}\n'), '\\href{http://x.y}{\\hl{a }\\[y\\]}');
  assert.equal(tex('$$`y`\n'), '\\[y\\]');
});

test('an equation in a highlight keeps its number and one label', () => {
  assert.equal(tex('{=x $$`y`{#eq}=} [l](#eq)\n'), '\\hl{x }\\begin{equation}\\label{eq}\ny\n\\end{equation} \\hyperref[eq]{l}');
});

test('the space between two font commands with a display in them stays', () => {
  assert.equal(tex('{=*a $$`x` b* /c $$`y` d/=}\n'), '\\textbf{\\hl{a }\\[x\\]\\hl{b}} \\emph{\\hl{c }\\[y\\]\\hl{d}}');
});

test('a highlight ends in front of a display in the fallback of an extension', () => {
  const math = { type: 'math', display: true, value: 'y', attrs: { id: 'eq' } };
  const extension = { type: 'inline_extension', name: 'x', children: [], fallback: [{ type: 'text', value: 'a ' }, math, { type: 'text', value: ' b' }] };
  const ast = { type: 'document', children: [{ type: 'paragraph', children: [{ type: 'highlight', children: [extension] }] }] };
  const { value } = renderAst(ast, { standalone: false });
  assert.match(value, /\\hl\{a \}\\begin\{equation\}\\label\{[^}]*eq\}\ny\n\\end\{equation\}\\hl\{b\}/);
});

test('display math prints inline in a highlight where LaTeX takes no display', () => {
  const boxed = '\\hl{x \\mbox{\\(\\displaystyle \\begin{aligned}y\\end{aligned}\\)}}';
  const highlight = '{=x $$`\\begin{split}y\\end{split}`{#eq}=}';
  for (const source of [`|= H |\n| ${highlight} |\n`, `![a](a.svg)\n^ ${highlight}\n`, `:: ${highlight}\n: d\n`, `::: note "${highlight}"\nd\n:::\n`, `::: theorem "${highlight}"\nd\n:::\n`, `{^${highlight}^}\n`]) {
    const { value, report } = renderCarve(source, { standalone: false });
    assert.ok(value.includes(boxed), value);
    assert.deepEqual(report.diagnostics.filter(({ code }) => code === 'unsupported-inline').map(({ fidelity }) => fidelity), ['degraded']);
  }
  assert.equal(tex('{=x {-$$`y`-}=}\n'), '\\hl{x \\mbox{\\sout{\\(\\displaystyle y\\)}}}');
});

test('highlighted equations build with their numbers', { skip }, () => {
  const document = parseCarve('{=a $$`x`{#eq} b *c $$`\\begin{split}y&=1\\\\z&=2\\end{split}`{#two}*=} </#two>\n\n|= H |\n| {=t $$`\\begin{split}v&=3\\end{split}`=} |\n');
  Object.assign(document.children[0].children.at(-1), { href: '#two' });
  const output = join(mkdtempSync(join(tmpdir(), 'carve-latex-highlight-')), 'a.pdf');
  compileAst(document, {}, { output });
  assert.match(spawnSync('pdftotext', ['-layout', output, '-'], { encoding: 'utf8' }).stdout.replace(/\s+/g, ' '), /a x \(1\) b ?c y=1 \(2\) z=2 eq\. \(?2\)? H t ?v=3/);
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

test('display math in a heading prints inline in the table of contents, without number and label', () => {
  assert.equal(tex('= T {=$$`y`=}\n'), '\\section[{T \\(y\\)}]{T \\[y\\]}\\label{T-y}');
  assert.equal(tex('= T $$`\\begin{split}y\\end{split}`{#eq}\n'), '\\section[{T \\(\\begin{aligned}y\\end{aligned}\\)}]{T \\begin{equation}\\label{eq}\n\\begin{split}y\\end{split}\n\\end{equation}}\\label{T-begin-split-y-end-split}');
  assert.equal(tex('= T $`\\begin{gathered}y\\end{gathered}`\n').split(']{')[0], '\\section[{T \\(\\begin{aligned}y\\end{aligned}\\)}');
  assert.equal(tex('= T $`y`\n'), '\\section{T \\(y\\)}\\label{T-y}');
  assert.equal(tex('= T $$`y`\n', { numberedHeadings: false }), '\\section*{T \\[y\\]}\\label{T-y}');
});

test('a heading with display math builds and prints in the table of contents', { skip }, () => {
  const text = pdfText('= T $$`x`{#eq}\n\n== U {=a $$`\\begin{split}y&=1\\\\z&=2\\end{split}` b=}\n\n== V $$`\\begin{gathered}v\\end{gathered}`\n', { tableOfContents: true });
  assert.match(text, /Contents 1 T ?x .*1 T x \(1\) 1\.1 U ?a /);
});

test('text that an extension, inert math or an unresolved reference prints in a highlight stays outside a box, so it can wrap', () => {
  assert.equal(tex('{=x :foo[a *b* $`y`]=}\n'), '\\hl{x a \\textbf{b} \\mbox{\\(y\\)}}');
  assert.equal(tex('{=x $`\\foo b`=}\n'), '\\hl{x \\texttt{\\textbackslash{}foo b}}');
  assert.equal(tex('{=x $$`\\foo b`=}\n'), '\\hl{x \\texttt{\\textbackslash{}foo b}}');
  assert.equal(tex('{=x </#nope>=}\n'), '\\hl{x </\\#nope>}');
  const fallback = [{ type: 'text', value: 'long text' }];
  const highlight = (child) => renderAst({ type: 'document', children: [{ type: 'paragraph', children: [{ type: 'highlight', children: [child] }] }] }, { standalone: false }).value.trim();
  assert.equal(highlight({ type: 'inline_extension', name: 'foo', fallback }), '\\hl{long text}');
  assert.equal(highlight({ type: 'unknown', value: 'long text' }), '\\hl{long text}');
});

test('display math in a footnote of a highlight stays in the footnote', () => {
  assert.equal(tex('{=x^[n $$`y`{#eq}]=}\n'), '\\hl{x\\mbox{\\textsuperscript{\\ref{fn:inline}}}}\\sbox0{\\footnotemark}\\footnotetext{\\label{fn:inline}n \\begin{equation}\\label{eq}\ny\n\\end{equation}}');
});

test('long extension text in a highlight prints whole', { skip }, () => {
  const text = `${'word '.repeat(40)}last`;
  assert.match(pdfText(`{=x :foo[${text}] y=}\n`), new RegExp(`x ${text} y`));
});
