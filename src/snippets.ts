import { decodeTree, encodeTree, renderWithDocumentTransforms, type DocumentNode } from '@markup-carve/carve';
import { carveExtensions } from './citations.js';
import type { AstNode, PublishOptions } from './types.js';

function holdsUse(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsUse);
  if (value === null || typeof value !== 'object') return false;
  if ((value as AstNode).type === 'snippet_use') return true;
  return Object.values(value).some(holdsUse);
}

/** A snippet use keeps no copy in the tree: the copy exists only in the render view (C2-N-091, C2-A-221). */
export function expandSnippets(document: AstNode, options: PublishOptions = {}): AstNode {
  if (!holdsUse(document)) return document;
  const extensions = carveExtensions(options);
  let view: DocumentNode | undefined;
  const capture = { name: 'carve-latex-render-view', transform: (tree: DocumentNode) => (view = tree) };
  renderWithDocumentTransforms(decodeTree(JSON.stringify(document), { extensions }), [capture], { extensions });
  return view ? JSON.parse(encodeTree(view)) as AstNode : document;
}
