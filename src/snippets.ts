import { decodeTree, encodeTree, renderWithDocumentTransforms, type DocumentNode } from '@markup-carve/carve';
import { carveExtensions } from './citations.js';
import { walk } from './chapters.js';
import type { AstNode, PublishOptions } from './types.js';

function holdsUse(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsUse);
  if (value === null || typeof value !== 'object') return false;
  if ((value as AstNode).type === 'snippet_use') return true;
  return Object.values(value).some(holdsUse);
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
export function expandSnippets(document: AstNode, options: PublishOptions = {}, failed: (node: AstNode, code: string, message: string) => void = () => undefined): AstNode {
  if (!holdsUse(document)) return document;
  const extensions = carveExtensions(options);
  let view: DocumentNode | undefined;
  const capture = { name: 'carve-latex-render-view', transform: (tree: DocumentNode) => (view = tree) };
  const { diagnostics } = renderWithDocumentTransforms(decodeTree(JSON.stringify(document), { extensions }), [capture], { extensions, maxLosses: Number.MAX_SAFE_INTEGER });
  const used = new Set<unknown>();
  walk(document, (node) => { if (node.type === 'footnote_ref' || (node.type === 'xref' && node.namespace === 'footnote')) used.add(node.key); });
  for (const item of diagnostics) {
    // A footnote that nothing refers to is not printed.
    const block = nodeAt(document, (item.path ?? '').split('/').slice(0, 3).join('/'));
    if (block.type === 'footnote' && !used.has(block.key)) continue;
    // The budget covers abbreviations too, and only the message tells which one ran out.
    if (item.code.startsWith('snippet-') || (item.code === 'derived-text-budget' && item.message.startsWith('Wrote a snippet use'))) failed(nodeAt(document, item.path ?? ''), item.code, item.message);
  }
  return view ? JSON.parse(encodeTree(view)) as AstNode : document;
}
