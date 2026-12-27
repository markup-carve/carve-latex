import { decodeTree, encodeTree, renderWithDocumentTransforms, type DocumentNode } from '@markup-carve/carve';
import { carveExtensions } from './citations.js';
import type { AstNode, PublishOptions } from './types.js';

function holdsUse(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsUse);
  if (value === null || typeof value !== 'object') return false;
  if ((value as AstNode).type === 'snippet_use') return true;
  return Object.values(value).some(holdsUse);
}

/** The document without the snippet uses in footnotes that never print, so that they neither fail nor spend the budget. */
function withoutUnprintedUses(document: AstNode): AstNode {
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
  // Only the uses go: links, citations and printed snippets may rely on everything else in the note.
  const blank = (value: unknown, unused: boolean): unknown => {
    if (Array.isArray(value)) return value.map((item) => blank(item, unused));
    if (value === null || typeof value !== 'object') return value;
    const node = value as AstNode;
    if (unused && node.type === 'snippet_use') return node.mode === 'block' ? { type: 'paragraph', children: [] } : { type: 'text', value: '' };
    // A snippet or a bibliography entry that an include brought into the note can still print elsewhere.
    if (unused && node.type === 'directive' && (node.kind === 'bibliography' || node.kind === 'references')) {
      const entries = (child: AstNode): unknown => child.type === 'include' && child.children && !child.caption ? { ...child, children: child.children.map(entries) } : blank(child, child.type !== 'definition_list');
      return { ...node, children: (node.children ?? []).map(entries) };
    }
    const inside = node.type === 'footnote' ? !reached.has(node) : unused && node.type !== 'snippet_definition' && node.type !== 'citation_definition';
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blank(item, inside)]));
  };
  return blank(document, false) as AstNode;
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
  if (!holdsUse(source)) return source;
  const document = withoutUnprintedUses(source);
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
