import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCarve, renderAst, renderCarve } from '../dist/index.js';

const tex = (source, options = {}) => renderCarve(source, { standalone: false, ...options });
/** The characters a rendered code block prints. */
const printed = (value) => String.fromCodePoint(...[...value.matchAll(/\\char"([0-9A-F]+)\{\}/g)].map((match) => parseInt(match[1], 16)));

test('highlighting keeps every character of the code', () => {
  for (const line of ['const $n = 0xff;', '1e3 + 1_000 - 123UL', '$', 'a$b "$c" 12px', '0b101 é1 1é', 'x="open 9z']) {
    for (const language of ['js', 'py', 'css', 'bash']) {
      assert.equal(printed(tex(`\`\`\`${language}\n${line}\n\`\`\`\n`).value), line, `${language}: ${line}`);
    }
  }
});

test('a number with a suffix or prefix has one color', () => {
  assert.match(tex('```js\na 0xff\n```\n').value, /\\textcolor\{carvenumber\}\{(?:\\char"[0-9A-F]+\{\}){4}\}/);
});

test('only a done task prints a checked box, and other states are reported', () => {
  const result = tex('- [x] Done\n- [X] Also\n- [ ] Todo\n- [?] Open\n- [-] Deferred\n');
  assert.deepEqual(result.value.match(/\$\\(?:boxtimes|square)\$ \w+/g), ['$\\boxtimes$ Done', '$\\boxtimes$ Also', '$\\square$ Todo', '$\\square$ Open', '$\\square$ Deferred']);
  assert.deepEqual(result.report.diagnostics.map((item) => [item.code, item.fidelity, item.source.line]), [['task-state-normalized', 'normalized', 4], ['task-state-normalized', 'normalized', 5]]);
});

test('an ordered list keeps its style and delimiter', () => {
  assert.ok(tex('a. one\nb. two\n').value.startsWith('\\begin{enumerate}\n\\renewcommand{\\labelenumi}{\\alph{enumi}.}\n\\item one'));
  assert.ok(tex('ii) one\niii) two\n').value.includes('\\setcounter{enumi}{1}\n\\renewcommand{\\labelenumi}{\\roman{enumi})}\n'));
  assert.ok(tex('1. a\n\n   1. b\n').value.includes('\\renewcommand{\\labelenumii}{\\arabic{enumii}.}'));
  assert.equal(tex('1. one\n2. two\n').value, '\\begin{enumerate}\n\\item one\n\\item two\n\\end{enumerate}\n');
});

test('an alphabetic list goes on past z', () => {
  const { value } = tex(Array.from({ length: 28 }, () => 'a. x').join('\n'));
  assert.equal(value.match(/\\item x/g).length, 26);
  assert.ok(value.includes('\\item[aa.] x\n\\item[ab.] x\n'), value);
});

test('a list too deep to nest still numbers in its style', () => {
  const { value } = tex('1. a\n\n   1. b\n\n      1. c\n\n         1. d\n\n            iv) e\n            v) f\n');
  assert.ok(value.includes('\\par iv) e\n\\par v) f'), value);
});

test('a list starting at zero, or past the Roman numbers, prints a decimal label', () => {
  const from = (start, style, count = 2) => {
    const tree = parseCarve(Array.from({ length: count }, () => 'i. x').join('\n'));
    Object.assign(tree.children[0].marker, { start, style });
    return renderAst(tree, { standalone: false }).value;
  };
  for (const style of ['a', 'A', 'i', 'I']) assert.match(from(0, style), /\}\n\\item\[0\.\] x\n\\item x\n/, style);
  assert.match(from(3999, 'i'), /\\setcounter\{enumi\}\{3998\}[^]*\\item x\n\\item\[4000\.\] x/);
  assert.ok(from(999999999, 'I').length < 200);
});

test('a width above an image applies to it unless the image has its own', () => {
  assert.match(tex('{width=0.25}\n![A](a.png)\n').value, /\[width=0\.25\\linewidth\]/);
  assert.match(tex('{width=0.25}\n![A](a.png)\n^ Caption\n').value, /\[width=0\.25\\linewidth\]/);
  assert.match(tex('{width=0.25}\n![A](a.png){width=0.5}\n').value, /\[width=0\.5\\linewidth\]/);
  assert.match(tex('{width=0.25}\n![A](a.png) text\n').value, /\[width=\\linewidth\]/);
  assert.match(tex('::: figure\n{width=0.25}\n![A](a.png)\n^ One\n\n![B](b.png)\n^ Two\n:::\n').value, /\[width=0\.25\\linewidth\]/);
});
