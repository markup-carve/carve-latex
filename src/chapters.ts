import { safeLabel } from './escape.js';
import type { AstNode } from './types.js';

type Names = Map<string, string>;

/**
 * One document out of chapters that were parsed on their own.
 *
 * A name that several chapters use becomes one name per chapter, and every
 * reference follows its own chapter's. A reference its chapter cannot resolve
 * finds the one chapter that has the name. With several, it stays unresolved,
 * since the old name no longer exists.
 */
export function joinChapters(chapters: AstNode[][]): AstNode[] {
  const ids = renames(chapters, nodeId, safeLabel);
  const footnotes = renames(chapters, (node) => (node.type === 'footnote' ? text(node.key) : undefined));
  const snippets = renames(chapters, (node) => (node.type === 'snippet_definition' ? text(node.name) : undefined));
  const headings = new Map<string, Set<number>>();
  chapters.forEach((chapter, index) => walk(chapter, (node) => {
    const id = node.type === 'heading' ? nodeId(node) : undefined;
    if (id !== undefined) headings.set(id, (headings.get(id) ?? new Set()).add(index));
  }));
  chapters.forEach((chapter, index) => walk(chapter, (node) => {
    const own = ids[index]!;
    const attrs = node.attrs as { id?: unknown } | undefined;
    if (attrs && typeof attrs.id === 'string') node.attrs = { ...attrs, id: own.get(attrs.id) ?? attrs.id };
    if (typeof node.generatedId === 'string') node.generatedId = own.get(node.generatedId) ?? node.generatedId;
    if (node.type === 'footnote' || node.type === 'footnote_ref' || (node.type === 'xref' && node.namespace === 'footnote')) {
      node.key = footnotes[index]!.get(String(node.key)) ?? node.key;
    } else if (node.type === 'snippet_definition' || node.type === 'snippet_use') {
      node.name = snippets[index]!.get(String(node.name)) ?? node.name;
    } else if (node.type === 'xref' && (node.namespace ?? 'heading') === 'heading') {
      const key = String(node.key ?? '');
      if (node.href) { node.key = own.get(key) ?? key; node.href = `#${String(node.key)}`; }
      else if (headings.get(key)?.size === 1 && !ids.some((names) => names.has(key))) node.href = `#${key}`;
    } else if (node.type === 'link') {
      const target = fragment(node.href);
      const renamed = target === undefined ? undefined : own.get(target);
      if (renamed !== undefined) node.href = `#${renamed}`;
    }
  }));
  return chapters.flat();
}

/** The new name, per chapter, of every name more than one chapter uses. */
function renames(chapters: AstNode[][], name: (node: AstNode) => string | undefined, same = (value: string) => value): Names[] {
  const used = chapters.map((chapter) => {
    const names = new Set<string>();
    walk(chapter, (node) => { const value = name(node); if (value !== undefined) names.add(value); });
    return names;
  });
  const count = new Map<string, number>();
  for (const names of used) for (const key of new Set([...names].map(same))) count.set(key, (count.get(key) ?? 0) + 1);
  const taken = new Set(count.keys());
  return used.map((names, index) => {
    const own: Names = new Map(); const suffixes = new Map<string, string>();
    for (const value of names) {
      if ((count.get(same(value)) ?? 0) < 2) continue;
      // Names that become one label share the search, so none starts over.
      const first = same(`${value}-${index + 1}`); let suffix = suffixes.get(first) ?? `-${index + 1}`;
      while (taken.has(same(value + suffix))) suffix += `-${index + 1}`;
      suffixes.set(first, suffix); taken.add(same(value + suffix));
      own.set(value, value + suffix);
    }
    return own;
  });
}

/** The id a `#id` link names, or undefined for any other link. */
export function fragment(href: unknown): string | undefined {
  if (typeof href !== 'string' || !href.startsWith('#')) return undefined;
  try { return decodeURIComponent(href.slice(1)); } catch { return href.slice(1); }
}

export function nodeId(node: AstNode): string | undefined {
  return text((node.attrs as { id?: unknown } | undefined)?.id) ?? text(node.generatedId);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** Calls back for every node, in whatever field it sits (captions, titles, ruby pairs). */
export function walk(value: unknown, callback: (node: AstNode) => void): void {
  if (Array.isArray(value)) { for (const item of value) walk(item, callback); return; }
  if (value === null || typeof value !== 'object') return;
  if (typeof (value as AstNode).type === 'string') callback(value as AstNode);
  for (const [key, item] of Object.entries(value)) if (key !== 'pos' && key !== 'attrs') walk(item, callback);
}
