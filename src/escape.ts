const TEXT_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&',
  // Braced, because TeX would read a bracket after \item or \\, or inside an
  // optional argument, as that argument's delimiter.
  '[': '{[}', ']': '{]}',
  '#': '\\#', '%': '\\%', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}',
};

export function escapeLatex(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[\\{}$&#%_^~[\]]/g, (character) => TEXT_ESCAPES[character] ?? character);
}

export function escapeUrl(value: string): string {
  return value.replace(/[{}%\\#&_^]/g, (character) => character === '\\' ? '\\%5C' : character === '^' ? '\\%5E' : `\\${character}`);
}

/**
 * A file name as TeX will open it. TeX decodes `^^2e` to a character while it
 * reads, even inside \detokenize, drops quotes and control characters, and
 * expands `$VAR`, so none of those may stay.
 */
export function texPath(value: string): string {
  return value.replaceAll('\\', '/').replace(/[{}%#^$"\u0000-\u001f\u007f]/g, '');
}

/** A BibLaTeX text field. Braces and backslashes are dropped, since a field must stay balanced. */
export function bibField(value: string): string {
  return escapeLatex(value.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim());
}

/** A BibLaTeX url or doi field, which is read verbatim apart from the braces that delimit it. */
export function bibVerbatim(value: string): string {
  return value.replace(/[{}\\\s\u0000-\u001f]/g, '').replaceAll('^', '%5E');
}

export function encodeLiteralBlock(value: string): string {
  return [...value].map((character) => {
    if (character === '\n') return '\\par\n';
    if (character === '\r') return '';
    if (character === '\t') return '\\char32{}\\char32{}\\char32{}\\char32{}';
    return `\\char"${character.codePointAt(0)!.toString(16).toUpperCase()}{}`;
  }).join('');
}

function labelCharacters(value: string): string { return value.replace(/[^\p{L}\p{M}\p{N}:._-]+/gu, '-').replace(/^-+|-+$/g, ''); }

export function safeLabel(value: string): string { return labelCharacters(value) || 'untitled'; }

/** A citation key as BibLaTeX can read it: unchanged unless it holds a character that Biber or TeX refuses. One of only such characters becomes their code points. */
export function citationKey(value: string): string {
  // Biber reads a lone `*` as every entry.
  return value !== '*' && /^[\p{L}\p{M}\p{N}:._+/@*!?;<>|-]+$/u.test(value) ? value
    : labelCharacters(value) || `key-${[...value].map((character) => character.codePointAt(0)!.toString(16)).join('-')}`;
}

export function escapeIndex(value: string): string {
  return escapeLatex(value).replace(/[!@|]/g, (character) => `"${character}`);
}
