import { decodeTree, encodeTree, renderWithDocumentTransforms, type DocumentNode } from '@markup-carve/carve';
import { carveExtensions } from './citations.js';
import type { AstNode, PublishOptions } from './types.js';

const DEFINITIONS = new Set(['footnote', 'snippet_definition', 'abbreviation_def', 'citation_definition', 'link_reference_definition']);

function holds(value: unknown, type: string): boolean {
  if (Array.isArray(value)) return value.some((item) => holds(item, type));
  if (value === null || typeof value !== 'object') return false;
  if ((value as AstNode).type === type) return true;
  return Object.values(value).some((item) => holds(item, type));
}

/** The document without the footnotes that hold a snippet use and never print, so that their uses neither fail nor spend the budget. */
function withoutUnusedNotes(document: AstNode): AstNode {
  const isDefinition = (node: AstNode): boolean => node.type === 'footnote' || node.type === 'snippet_definition';
  const definitions = new Map<string, AstNode[]>(); const reached = new Set<unknown>(); const queue: unknown[] = [];
  const scan = (value: unknown, found: (node: AstNode) => boolean): void => {
    if (value === null || typeof value !== 'object') return;
    if ('type' in value && !found(value as AstNode)) return;
    for (const item of Object.values(value)) scan(item, found);
  };
  const reach = (kind: string, key: unknown): void => {
    for (const node of definitions.get(`${kind} ${String(key)}`) ?? []) if (!reached.has(node)) { reached.add(node); queue.push(node); }
  };
  scan(document, (node) => {
    if (isDefinition(node)) { const id = `${node.type} ${String(node.key ?? node.name)}`; const known = definitions.get(id); if (known) known.push(node); else definitions.set(id, [node]); }
    return true;
  });
  queue.push(document);
  for (const root of queue) scan(root, (node) => {
    if (node.type === 'footnote_ref' || (node.type === 'xref' && node.namespace === 'footnote')) reach('footnote', node.key);
    if (node.type === 'snippet_use') reach('snippet_definition', node.name);
    return node === root || !isDefinition(node);
  });
  const kept = (item: unknown): unknown[] => (item as AstNode | null)?.type === 'footnote' && !reached.has(item) && holds(item, 'snippet_use')
    ? definitionsIn(item).flatMap(kept) : [prune(item)];
  const prune = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.flatMap(kept);
    return value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, prune(item)])) : value;
  };
  return prune(document) as AstNode;
}

/** The definitions an include brought into a footnote. Printed text can use them. */
function definitionsIn(value: unknown): AstNode[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap((item) => DEFINITIONS.has(String((item as AstNode | null)?.type)) ? [item as AstNode] : definitionsIn(item));
}

/** The node a JSON pointer into the tree names. */
function nodeAt(document: AstNode, path: string): AstNode {
  let value: unknown = document;
  for (const segment of path.split('/').slice(1)) value = (value as Record<string, unknown> | undefined)?.[segment];
  return value as AstNode ?? document;
}

/**
 * A snippet use keeps no copy in the tree: the copy exists only in the render
 * view (C2-N-091, C2-A-221). `failed` receives every use that stays as source.
 */
export function expandSnippets(source: AstNode, options: PublishOptions = {}, failed: (node: AstNode, code: string, message: string) => void = () => undefined): AstNode {
  if (!holds(source, 'snippet_use')) return source;
  const document = withoutUnusedNotes(source);
  const extensions = carveExtensions(options);
  let view: DocumentNode | undefined;
  const capture = { name: 'carve-latex-render-view', transform: (tree: DocumentNode) => (view = tree) };
  const { diagnostics } = renderWithDocumentTransforms(decodeTree(JSON.stringify(document), { extensions }), [capture], { extensions, maxLosses: Number.MAX_SAFE_INTEGER });
  for (const item of diagnostics) {
    // The budget covers abbreviations too, and only the message tells which one ran out.
    if (item.code.startsWith('snippet-') || (item.code === 'derived-text-budget' && item.message.startsWith('Wrote a snippet use'))) failed(nodeAt(document, item.path ?? ''), item.code, item.message);
  }
  return view ? JSON.parse(encodeTree(view)) as AstNode : document;
}
