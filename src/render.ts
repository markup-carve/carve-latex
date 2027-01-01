import { decodeTree, writeWithDiagnostics } from '@markup-carve/carve';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { hasConvertedFile, insideAssetRoots } from './asset-roots.js';
import { fragment, nodeId, walk } from './chapters.js';
import { bibField, bibVerbatim, citationKey, encodeLiteralBlock, escapeIndex, escapeLatex, escapeUrl, safeLabel, texPath } from './escape.js';
import { metadataOptions, readMetadata } from './metadata.js';
import { applyTemplate, DEFAULT_TEMPLATE } from './template.js';
import { CITE_EXTENSION, cslEntries, cslIds } from './citations.js';
import { DIAGRAM_LANGUAGES } from './assets.js';
import { reportFails } from './diagnostics.js';
import { expandSnippets } from './snippets.js';
import type { AstNode, DocumentClass, PublishOptions, PublishingDiagnostic, RenderResult } from './types.js';

type Context = {
  options: Required<Pick<PublishOptions, 'documentClass' | 'paper' | 'margin' | 'numberedHeadings' | 'tableOfContents' | 'index' | 'glossaries'>> & PublishOptions;
  diagnostics: PublishingDiagnostic[];
  notes: Notes;
  /** The LaTeX label of an id, made from `name` where the id itself should not show. */
  label: (id: string, name?: string) => string;
  inFigure?: boolean;
  /** Set inside a footnote, where TeX stops at a float. */
  inNote?: boolean;
  inTable?: boolean;
  /** The BibLaTeX key of each cited key. */
  citations: Map<string, string>;
  /** Names a changed citation key may not take. */
  citationNames: () => Set<string>;
  /** The keys in the generated bibliography, which a citation may take but a numbered key may not. */
  suppliedNames: Set<string>;
  citationDefinitions: Map<string, AstNode>;
  /** The CSL JSON resources, undefined where a file cannot be read. */
  csl: Array<{ file: string; items?: unknown; ids: string[] }>;
  abbreviations: Map<string, AstNode>;
  /** The glossary key of each abbreviation. */
  glossaryKey: (abbreviation: string) => string;
  path: string[];
  /** Labels of the ids that links in the document point at. */
  linked: Set<string>;
  /** The first link written to each of those labels. */
  links: Map<string, AstNode>;
  /** Set inside a heading, caption or term, where the id of an inline cannot carry its own label. */
  moving?: boolean;
  /** Set inside a highlight: the boxes its nodes need where its text is written letter by letter, or that it is in a box. */
  highlighted?: Boxes | 'box';
  /** Set where LaTeX takes no display, as in a caption, a title, a term and struck text. */
  inline?: boolean;
  /** Set where a highlight prints only its text and math prints inline, as in the table of contents. */
  unmarked?: boolean;
  depth: { list: number; itemize: number; enumerate: number };
};

/** The nodes of a highlight that need a box, and whether every node around such a one needs to be in it. */
type Boxes = Map<AstNode, 'own' | 'whole'>;

type Notes = {
  /** Definitions by file and key, and by key alone for a reference its own file cannot resolve. */
  definitions: Map<string, AstNode>;
  /** Definitions with more than one reference, which print once and carry a label. */
  shared: Set<AstNode>;
  labels: Map<AstNode, string>;
  /** Notes whose text prints after the block being rendered. */
  held?: Array<{ note: AstNode; label: string }>;
  /** Inline notes that got a label. */
  inline: number;
  /** Set where TeX loses the text of every footnote: inside another footnote, a float, a table head or a box. */
  boxed: boolean;
  /** References rendered so far, and whether they print nothing, as in the short text of a caption. */
  references: number;
  silent: boolean;
};

// The braces keep a following `*` or `[` out of the command, and \leavevmode
// allows a break that has no text before it.
const LINE_BREAK = '\\leavevmode\\\\{}';

const BLOCK_TYPES = new Set(['document', 'heading', 'paragraph', 'block_quote', 'list', 'definition_list',
  'code_block', 'table', 'figure_group', 'admonition', 'div', 'line_block', 'raw_block', 'section', 'include',
  'thematic_break', 'comment', 'footnote', 'link_reference_definition', 'abbreviation_def', 'citation_definition',
  'directive', 'block_extension', 'leaf_extension', 'snippet_definition']);

export function renderAst(tree: AstNode, supplied: PublishOptions = {}): RenderResult {
  if (tree.type !== 'document') throw new TypeError(`Expected a Carve document AST, got ${tree.type}`);
  const failedSnippets: Array<[AstNode, string, string]> = [];
  const document = { ...tree, children: spliceIncludes(expandSnippets(tree, supplied, (...failure) => failedSnippets.push(failure)).children ?? []) };
  const invalidFrontmatter: AstNode[] = [];
  const metadata = readMetadata(document, (node) => invalidFrontmatter.push(node));
  const options = defaults({ ...metadataOptions(metadata), ...supplied });
  const repeatedNotes: AstNode[] = [];
  const { ids, targets, noteReferences } = survey(document);
  const label = allocateLabels(ids);
  let names: Set<string> | undefined;
  const abbreviations = collect(document, 'abbreviation_def', 'key');
  const context: Context = { options, diagnostics: [], notes: collectNotes(document, noteReferences, repeatedNotes), label,
    citations: new Map(), csl: readCsl(options), citationNames: () => (names ??= citationNames(document, context)), suppliedNames: suppliedKeys(options.generatedBibliography ?? ''), citationDefinitions: citationDefinitions(document),
    abbreviations, glossaryKey: allocateLabels(new Set(abbreviations.keys())), path: [],
    linked: new Set([...targets].filter((target) => ids.has(target)).map((target) => label(target))), links: new Map(), depth: { list: 0, itemize: 0, enumerate: 0 } };
  for (const node of invalidFrontmatter) diagnostic(context, node, 'frontmatter-invalid', 'The frontmatter is not valid YAML and was ignored.', 'dropped');
  for (const node of repeatedNotes) diagnostic(context, node, 'duplicate-footnote-definition', `Footnote ${String(node.key)} is already defined, so this definition is not printed.`, 'dropped');
  const body = settleLinks(renderChildren(document.children ?? [], context, true), context);
  for (const [node, code, message] of failedSnippets) diagnostic(context, node, code, `${message}.`, 'degraded');
  prepareBibliography(context);
  prepareGlossary(context);
  validatePreset(context, document);
  const preset = options.preset ? fileURLToPath(new URL(`../templates/${options.preset}.tex`, import.meta.url)) : undefined;
  const template = options.template ? readFileSync(options.template, 'utf8') : preset ? readFileSync(preset, 'utf8') : DEFAULT_TEMPLATE;
  const value = options.standalone === false ? body : applyTemplate(template, body, options);
  if (options.strict && context.diagnostics.some((item) => item.fidelity === 'degraded' || item.fidelity === 'dropped')) {
    throw new Error('Strict publishing rejected degraded or dropped content.');
  }
  const summary = { preserved: 0, normalized: 0, degraded: 0, dropped: 0 };
  for (const item of context.diagnostics) summary[item.fidelity] += 1;
  const report: RenderResult['report'] = { schemaVersion: 2, sourceFormat: 'carve-ast', targetFormat: 'latex', diagnostics: context.diagnostics, summary };
  if (options.failOn !== undefined && reportFails(report, options.failOn)) throw new Error(`Fidelity threshold ${options.failOn} was reached.`);
  return { value, metadata, report };
}

/** The nodes with the content of every expanded include in its place. An id on an include stays on an empty one next to that content. */
function spliceIncludes(nodes: AstNode[]): AstNode[] {
  return nodes.flatMap((node): AstNode[] => {
    if (!node.children) return [node];
    const children = spliceIncludes(node.children);
    if (node.type !== 'include' || node.caption) return [children.length === node.children.length && children.every((child, index) => child === node.children![index]) ? node : { ...node, children }];
    const content = children.filter((child) => child.type !== 'frontmatter');
    if (nodeId(node) === undefined) return content;
    // Behind an opening heading, which may start a new page or carry the same id.
    const at = content[0]?.type === 'heading' ? 1 : 0;
    return [...content.slice(0, at), { ...node, children: [] }, ...content.slice(at)];
  });
}

/** Whether `spliceIncludes` left this include only for its id. */
function isAnchor(node: AstNode): boolean {
  return node.type === 'include' && !node.caption && node.children?.length === 0;
}

/** The ids, link targets and footnote references of a document, read in one pass. */
function survey(document: AstNode): { ids: Set<string>; targets: Set<string>; noteReferences: AstNode[] } {
  const ids = new Set<string>(); const targets = new Set<string>(); const noteReferences: AstNode[] = [];
  walk(document, (node) => {
    const id = nodeId(node); const target = node.type === 'link' ? fragment(node.href) : undefined;
    if (id !== undefined) ids.add(id);
    if (target !== undefined) targets.add(target);
    if (node.type === 'footnote_ref' || (node.type === 'xref' && node.namespace === 'footnote')) noteReferences.push(node);
  });
  return { ids, targets, noteReferences };
}

/** One label per id. Ids that are labels as written keep their name, and an id that would take the same one gets a number. */
function allocateLabels(ids: Set<string>): Context['label'] {
  const labels = new Map<string, string>(); const taken = new Set<string>(); const next = new Map<string, number>();
  const claim = (id: string, base: string): string => {
    let label = base; let number = next.get(base) ?? 2;
    while (taken.has(label)) { label = `${base}-${number}`; number += 1; }
    next.set(base, number); taken.add(label); labels.set(id, label);
    return label;
  };
  for (const id of ids) if (safeLabel(id) === id) claim(id, id);
  return (id, name = id) => labels.get(id) ?? claim(id, safeLabel(name));
}

/** A footnote key belongs to the file that writes it, so two included files may each define `[^n]`. */
function noteKey(node: AstNode): string { return `${String((node.pos as { file?: string } | undefined)?.file ?? '')}\0${String(node.key ?? '')}`; }

function collectNotes(document: AstNode, references: AstNode[], repeated: AstNode[]): Notes {
  const notes: Notes = { definitions: new Map(), shared: new Set(), labels: new Map(), boxed: false, inline: 0, references: 0, silent: false };
  visit(document, (node) => {
    if (node.type !== 'footnote' || typeof node.key !== 'string') return;
    const known = notes.definitions.get(noteKey(node));
    if (known) {
      // A file included twice brings the same definition again. Without a file name only the content can tell.
      const at = (note: AstNode) => note.pos as { startOffset?: number; file?: string } | undefined;
      const same = at(known)?.startOffset !== undefined && at(known)?.startOffset === at(node)?.startOffset;
      if (!same || (at(node)?.file === undefined && !isDeepStrictEqual(known, node))) repeated.push(node);
      return;
    }
    notes.definitions.set(noteKey(node), node);
    if (!notes.definitions.has(node.key)) notes.definitions.set(node.key, node);
  });
  const seen = new Set<AstNode>();
  for (const node of references) {
    const definition = noteDefinition(node, notes);
    if (definition && seen.has(definition)) notes.shared.add(definition);
    if (definition) seen.add(definition);
  }
  return notes;
}

function noteDefinition(node: AstNode, notes: Notes): AstNode | undefined {
  return notes.definitions.get(noteKey(node)) ?? notes.definitions.get(String(node.key ?? ''));
}

// The first of several equal ids is the target, as in a browser. A link whose
// target printed nothing, such as a footnote definition, keeps its text.
function settleLinks(body: string, context: Context): string {
  const seen = new Set<string>();
  const unique = body.replace(/(?:\\phantomsection)?\\label\{([^}]*)\}/g, (command, label: string) => {
    if (!context.linked.has(label)) return command;
    if (seen.has(label)) return '';
    seen.add(label);
    return command;
  });
  for (const [label, node] of context.links) if (!seen.has(label)) missingTarget(node, context);
  return unique.replace(/\\hyperref\[([^\]]*)\]/g, (command, label: string) => (seen.has(label) || !context.linked.has(label) ? command : ''));
}

function missingTarget(node: AstNode, context: Context): void {
  diagnostic(context, node, 'link-target-missing', `Nothing printed carries the id "${fragment(node.href) ?? ''}", so the link is written as text.`, 'degraded');
}

/** Puts the label a link needs in front of a node that does not write one itself. */
function anchored(node: AstNode, value: string, context: Context): string {
  const id = nodeId(node);
  if (!id || context.moving || !value || !context.linked.has(context.label(id)) || value.includes(`\\label{${context.label(id)}}`)) return value;
  return `\\phantomsection\\label{${context.label(id)}}${value}`;
}

/** Renders inlines of a heading, caption or term, and the labels of the linked ids in them. */
function movingInlines(nodes: AstNode[], context: Context, render: (nodes: AstNode[]) => string = (items) => renderChildren(items, context)): { text: string; labels: string } {
  const outer = context.moving; context.moving = true;
  try {
    const labels = new Set<string>();
    if (!outer) walk(nodes, (node) => { const id = nodeId(node); if (id && context.linked.has(context.label(id))) labels.add(`\\label{${context.label(id)}}`); });
    return { text: render(nodes), labels: [...labels].join('') };
  } finally { if (outer === undefined) delete context.moving; else context.moving = outer; }
}

function validatePreset(context: Context, document: AstNode): void {
  const requirements: Record<string, Array<'title' | 'author'>> = { book: ['title'], thesis: ['title', 'author'], journal: ['title', 'author'], 'technical-report': ['title', 'author'] };
  for (const field of requirements[context.options.preset ?? ''] ?? []) if (!context.options[field]) diagnostic(context, document, 'missing-template-metadata', `The ${context.options.preset} preset requires ${field}.`, 'degraded');
}

function defaults(options: PublishOptions): Context['options'] {
  const { preset: ignoredPreset, citeStyle: ignoredCiteStyle, ...safeOptions } = options;
  const paper = ['a4paper', 'letterpaper'].includes(String(options.paper)) ? options.paper! : 'a4paper';
  const preset = ['article', 'book', 'thesis', 'journal', 'technical-report'].includes(String(options.preset)) ? options.preset : undefined;
  const presetClass = preset ? (JSON.parse(readFileSync(new URL(`../templates/${preset}.manifest.json`, import.meta.url), 'utf8')) as { documentClass: DocumentClass }).documentClass : 'article';
  const documentClass = ['article', 'report', 'book', 'thesis'].includes(String(options.documentClass)) ? options.documentClass! : presetClass;
  const margin = /^\d+(?:\.\d+)?(?:mm|cm|in|pt)$/.test(String(options.margin ?? '')) ? options.margin! : '25mm';
  return {
    ...safeOptions, documentClass, paper, margin, ...(preset ? { preset } : {}),
    lang: /^(?:en|de|fr|es|it|pt)$/.test(String(options.lang ?? 'en')) ? String(options.lang ?? 'en') : 'en',
    ...(/^[A-Za-z0-9_-]+$/.test(String(options.citeStyle ?? '')) ? { citeStyle: options.citeStyle } : {}),
    numberedHeadings: options.numberedHeadings ?? true,
    tableOfContents: options.tableOfContents ?? false, index: options.index ?? Boolean(options.indexes?.length),
    glossaries: options.glossaries ?? false, standalone: options.standalone ?? true,
  };
}

function collect(document: AstNode, type: string, key: string): Map<string, AstNode> {
  const values = new Map<string, AstNode>();
  visit(document, (node) => { if (node.type === type && typeof node[key] === 'string' && !values.has(node[key])) values.set(String(node[key]), node); });
  return values;
}

/**
 * Citation definitions: a core `citation_definition` of a decoded tree, and the
 * entries of a `bibliography` or `references` directive's description list,
 * each term the key and its description the definition (C2-X-058).
 */
function citationDefinitions(document: AstNode): Map<string, AstNode> {
  const values = collect(document, 'citation_definition', 'key');
  visit(document, (node) => {
    if (node.type !== 'directive' || !isBibliography(node)) return;
    for (const list of node.children ?? []) {
      if (list.type !== 'definition_list') continue;
      let keys: string[] = [];
      for (const item of list.children ?? []) {
        if (item.type === 'definition_term') { keys.push(plain(item).trim()); continue; }
        if (item.type !== 'definition_description') continue;
        for (const key of keys) if (key && !values.has(key)) { const own = item.attrs ?? list.attrs; values.set(key, { ...item, type: 'citation_definition', key, ...(own ? { attrs: own } : {}) }); }
        keys = [];
      }
    }
  });
  return values;
}

function isBibliography(node: AstNode): boolean { return node.kind === 'bibliography' || node.kind === 'references'; }

/** The value of an authored `key=value` attribute (C2-A-032 keeps pairs in written order). */
function attr(node: AstNode, name: string): string | undefined {
  const pairs = (node.attrs as { keyValues?: unknown } | undefined)?.keyValues;
  if (!Array.isArray(pairs)) return undefined;
  for (const pair of pairs) if (Array.isArray(pair) && pair[0] === name && typeof pair[1] === 'string') return pair[1];
  return undefined;
}

function attrs(node: AstNode): Record<string, string> {
  const pairs = (node.attrs as { keyValues?: unknown } | undefined)?.keyValues;
  const values: Record<string, string> = {};
  if (Array.isArray(pairs)) for (const pair of pairs) if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && !(pair[0] in values)) values[pair[0]] = pair[1];
  return values;
}

function classes(node: AstNode): string[] {
  const value = (node.attrs as { classes?: unknown } | undefined)?.classes;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** A caption node's inline content: its blocks are paragraphs in practice, joined as one line. */
function captionInlines(value: unknown): AstNode[] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const node = value as AstNode;
  if (Array.isArray(value)) return value as AstNode[];
  const blocks = node.children ?? [];
  const inlines: AstNode[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) inlines.push({ type: 'text', value: ' ' });
    if (block.type === 'paragraph' || block.type === 'cell_paragraph') inlines.push(...(block.children ?? []));
    else inlines.push({ type: 'text', value: plain(block) });
  });
  return inlines;
}

function shortCaption(value: unknown): AstNode[] | undefined {
  const short = value && typeof value === 'object' && !Array.isArray(value) ? (value as AstNode).short : undefined;
  return Array.isArray(short) ? short as AstNode[] : undefined;
}

function visit(node: AstNode, callback: (node: AstNode) => void): void {
  callback(node);
  for (const child of node.children ?? []) visit(child, callback);
}

function renderChildren(nodes: AstNode[], context: Context, blocks = false): string {
  // A line comment inside a paragraph sits between two soft breaks; dropping it
  // must leave one line break, as the HTML writer does.
  const kept = nodes.filter((node, index) => node.type !== 'frontmatter'
    && !(node.type === 'soft_break' && nodes[index - 1]?.type === 'comment' && nodes[index - 1]?.form === 'line'));
  const rendered = kept.map((node, index) => {
    context.path.push(`${node.type}[${index}]`);
    const render = () => anchored(node, blocks || BLOCK_TYPES.has(node.type) ? renderBlock(node, context) : renderInline(node, context), context);
    const value = context.highlighted instanceof Map ? highlightable(node, context, context.highlighted, render) : render();
    context.path.pop();
    return value;
  }).filter(Boolean);
  return blocks ? `${rendered.join('\n\n')}\n` : rendered.join('');
}

function renderBlock(block: AstNode, context: Context): string {
  const node = withImageWidth(block);
  // 0.2 has no figure node: a caption belongs to the block it describes (C2-A
  // caption slots on paragraph, block_quote, code_block, table and include).
  if (node.caption && node.type !== 'table' && node.type !== 'figure_group' && !context.inFigure) return withHeldNotes(context, () => inBox(context, () => figure(node, context)));
  switch (node.type) {
    case 'document': return renderChildren(node.children ?? [], context, true);
    case 'frontmatter': case 'footnote': case 'link_reference_definition': case 'abbreviation_def': case 'citation_definition': case 'snippet_definition': return '';
    case 'heading': return withHeldNotes(context, () => heading(node, context));
    case 'paragraph': case 'cell_paragraph': return renderChildren(node.children ?? [], context);
    case 'include': if (!node.children) return unresolvedInclude(node, context); return renderChildren(node.children, context, true);
    case 'section': return renderChildren(node.children ?? [], context, true);
    case 'block_quote': return nested('quote', node, context, () => openedByHeading(node, renderChildren(node.children ?? [], context, true).trim()));
    case 'list': return list(node, context);
    case 'definition_list': return definitionList(node, context);
    case 'code_block': return codeBlock(node, context);
    case 'table': return withHeldNotes(context, () => table(node, context));
    case 'image': return `\\begin{center}${imageCommand(node, context)}\\end{center}`;
    case 'list_item': return `\\item ${listContent(node, context)}`;
    case 'definition_term': return renderChildren(node.children ?? [], context);
    case 'definition_description': return renderChildren(node.children ?? [], context, true);
    case 'table_row': case 'table_cell': return renderChildren(node.children ?? [], context);
    case 'figure_group': return withHeldNotes(context, () => inBox(context, () => figureGroup(node, context)));
    case 'admonition': return admonition(node, context);
    case 'div': return div(node, context);
    case 'line_block': return nested('verse', node, context, () => (node.children ?? []).filter((line) => line.type === 'line').map((line) => renderLine(line, context) || '\\leavevmode').join('\\\\{}\n'));
    case 'raw_block': return raw(node, context, true);
    case 'thematic_break': return classes(node).includes('page-break') ? '\\clearpage' : '\\par\\noindent\\rule{\\linewidth}{0.4pt}\\par';
    case 'comment': diagnostic(context, node, 'comment-dropped', 'Comments are not printed.', 'dropped'); return '';
    case 'directive': return directive(node, context);
    case 'block_extension': return blockExtension(node, context);
    // A leaf extension line with no renderer is its label as a block (C2-H-218).
    case 'leaf_extension': return renderChildren(node.children ?? [], context);
    default:
      if (!BLOCK_TYPES.has(node.type)) return renderInline(node, context);
      diagnostic(context, node, 'unsupported-block', `Unsupported block ${node.type} was preserved as readable text.`, 'degraded');
      return environment('quote', `\\texttt{${escapeLatex(`[${node.type}]`)}} ${renderChildren(node.children ?? [], context)}`);
  }
}

function renderInline(node: AstNode, context: Context): string {
  const content = () => renderChildren(node.children ?? [], context);
  const boxed = (render: () => string) => withHeldNotes(context, () => inBox(context, () => inline(context, render)));
  switch (node.type) {
    case 'text': return escapeLatex(String(node.value ?? ''));
    case 'emphasis': return command('emph', content());
    case 'strong': return command('textbf', content());
    case 'underline': return boxed(() => command('uline', content()));
    case 'strike': case 'delete': return boxed(() => command('sout', content()));
    case 'highlight': {
      if (context.unmarked || context.highlighted) return content();
      const parts = context.inline || context.inTable ? undefined : aroundDisplays(node.children ?? []);
      if (parts) return renderChildren(parts, context);
      return boxed(() => {
        const inner = movingInlines(node.children ?? [], context, (items) => highlighted(context, boxes(items, context), () => renderChildren(items, context)));
        return `${inner.labels ? `\\phantomsection${inner.labels}` : ''}${command('hl', inner.text)}`;
      });
    }
    case 'insert': return boxed(() => command('uline', content()));
    case 'subscript': return boxed(() => `\\textsubscript{${content()}}`);
    case 'superscript': return boxed(() => `\\textsuperscript{${content()}}`);
    case 'code': case 'literal_inline': return `\\texttt{${escapeLatex(String(node.value ?? plain(node)))}}`;
    case 'math': return math(node, context);
    case 'cell_paragraph': return content();
    case 'link': return withHeldNotes(context, () => link(node, context));
    case 'autolink': return `\\url{${escapeUrl(String(node.href ?? node.value ?? ''))}}`;
    case 'image': return inlineImage(node, context);
    case 'footnote_ref': return footnoteReference(node, context);
    case 'inline_footnote': context.notes.references += 1; return context.notes.silent ? '' : printNote(node, context, false);
    case 'citation': return citation(node, context);
    case 'citation_group': return citationGroup(node, context);
    case 'xref': return xref(node, context);
    case 'caption_number':
      if (typeof node.n === 'number') return String(node.n);
      diagnostic(context, node, 'caption-number-normalized', 'A caption number outside the label position has no counter and was dropped.', 'normalized');
      return '';
    case 'hard_break': return context.inTable ? '\\newline ' : LINE_BREAK;
    case 'soft_break': return '\n';
    case 'raw_inline': return raw(node, context, false);
    case 'comment': case 'critic_comment': diagnostic(context, node, 'comment-dropped', 'Comments are not printed.', 'dropped'); return '';
    case 'mention': return `@${escapeLatex(String(node.target ?? ''))}`;
    case 'tag': {
      const name = String(node.name ?? '');
      const range = attr(node, 'indexRange'); const see = attr(node, 'see'); const indexName_ = attr(node, 'indexName');
      const action = range === 'start' ? '|(' : range === 'end' ? '|)' : see !== undefined ? `|see{${escapeIndex(see)}}` : '';
      const indexName = indexName_ !== undefined && context.options.indexes?.includes(indexName_) ? `[${safeLabel(indexName_)}]` : '';
      return `\\#${escapeLatex(name)}${context.options.index ? `\\index${indexName}{${escapeIndex(name)}${action}}` : ''}`;
    }
    // A symbol name has no glyph without a host symbol table, so it keeps its source spelling.
    case 'symbol': return escapeLatex(`:${String(node.name ?? '')}:`);
    case 'abbreviation': {
      const abbr = String(node.key ?? '');
      return context.options.glossaries && context.abbreviations.has(abbr) ? `\\gls{${context.glossaryKey(abbr)}}` : `\\textsc{${escapeLatex(abbr)}}`;
    }
    case 'span': return content();
    case 'inline_extension': return inlineExtension(node, context);
    case 'small_caps': return command('textsc', content());
    case 'ruby': return boxed(() => ruby(node, context));
    case 'smart_punctuation': return escapeLatex(String(node.glyph ?? ''));
    case 'non_breaking_space': return '~';
    default:
      diagnostic(context, node, 'unsupported-inline', `Unsupported inline ${node.type} was flattened.`, 'degraded');
      return content() || escapeLatex(String(node.value ?? ''));
  }
}

// What soul cannot read inside \hl. Anything else is characters, or font commands around them.
const BOXED = new Set(['image', 'citation', 'citation_group', 'superscript', 'subscript', 'tag', 'abbreviation', 'ruby']);
const WHOLE = new Set(['link', 'autolink', 'underline', 'insert', 'strike', 'delete']);

// soul measures each word in an 8-bit font and stops at the width of the whole word, so a character past U+00FF, which
// has no width in that font, is lost at the end of a word unless something with a width follows it.
const WIDE = /[^\0-\xff]/u;
const WIDE_END = /[^\0-\xff](?=[\s}-]|$)/gu;
const WIDTH = '{\\kern1sp}';

// soul reads \hl's argument letter by letter and breaks everything else apart, unless a box holds it.
function boxes(nodes: AstNode[], context: Context, found: Boxes = new Map()): Boxes {
  for (const node of nodes) {
    const children = inlines(node);
    boxes(children, context, found);
    if (WHOLE.has(node.type) || (!context.notes.silent && (isFootnote(node) || rubyHasFootnote(node))) || children.some((child) => found.get(child) === 'whole')) found.set(node, 'whole');
    // A box cannot wrap, so a font command stays outside where only a part of its content needs one.
    else if (isBoxed(node) || (children.length > 0 && children.every((child) => found.has(child)))) found.set(node, 'own');
  }
  return found;
}

// A highlight cannot hold a display, so it ends in front of one and starts again behind it. Undefined where it has none.
function aroundDisplays(nodes: AstNode[]): AstNode[] | undefined {
  const parts: AstNode[] = []; let run: AstNode[] = []; let found = false;
  const flush = (next?: AstNode) => {
    if (run.some((node) => !isBlank(node))) parts.push({ type: 'highlight', children: run });
    // A space between two font commands stays, one beside a display does not.
    else if (next?.type !== 'math' && parts.at(-1)?.type !== 'math') parts.push(...run);
    run = [];
  };
  for (let node of nodes) {
    const display = node.type === 'math' && node.display === true && !isUnsafeMath(node);
    const children = node.type === 'link' || !(WHOLE.has(node.type) || isFootnote(node) || isBoxed(node)) ? aroundDisplays(inlines(node)) : undefined;
    if (!display && !children) {
      // TeX drops a space behind a display, but not one in a highlight.
      if (run.length === 0 && parts.at(-1)?.type === 'math' && node.type === 'text') node = { ...node, value: String(node.value ?? '').trimStart() };
      run.push(node); continue;
    }
    flush(node); found = true;
    parts.push(children ? { ...node, type: node.type === 'highlight' ? 'span' : node.type, [node.children?.length ? 'children' : 'fallback']: children } : node);
  }
  flush();
  return found ? parts : undefined;
}

function isBlank(node: AstNode): boolean { return node.type === 'soft_break' || (node.type === 'text' && !String(node.value ?? '').trim()); }

/** The inlines a node prints. An extension without content prints its fallback. */
function inlines(node: AstNode): AstNode[] {
  return node.children?.length ? node.children : node.type === 'inline_extension' && Array.isArray(node.fallback) ? node.fallback as AstNode[] : [];
}

function isBoxed(node: AstNode): boolean {
  if (node.type === 'math') return !isUnsafeMath(node);
  if (node.type === 'xref') return Boolean(node.href) || node.namespace === 'citation';
  return BOXED.has(node.type) || (node.type === 'inline_extension' && (node.name === CITE_EXTENSION || node.name === 'cite'));
}

function highlightable(node: AstNode, context: Context, needed: Boxes, render: () => string): string {
  if (!needed.has(node)) return inlines(node).length === 0 && node.type !== 'raw_inline' ? render().replace(WIDE_END, `$&${WIDTH}`) : render();
  const value = highlighted(context, 'box', render);
  return value && `\\mbox{${value}${WIDE.test(value) ? WIDTH : ''}}`;
}

function highlighted(context: Context, state: Boxes | 'box', render: () => string): string {
  const outer = context.highlighted; context.highlighted = state;
  try { return render(); } finally { if (outer === undefined) delete context.highlighted; else context.highlighted = outer; }
}

function inline(context: Context, render: () => string): string {
  const outer = context.inline ?? false; context.inline = true;
  try { return render(); } finally { context.inline = outer; }
}

function link(node: AstNode, context: Context): string {
  const content = renderChildren(node.children ?? [], context);
  // A reference link without a definition prints as its source, as in HTML.
  if (typeof node.href !== 'string' && node.refForm !== undefined) {
    diagnostic(context, node, 'link-unresolved', `No link definition carries the name "${String(node.key ?? '')}", so the link is written as text.`, 'degraded');
    const tail = node.refForm === 'full' ? `[${String(node.key ?? '')}]` : node.refForm === 'collapsed' ? '[]' : '';
    return `${escapeLatex('[')}${content}${escapeLatex(`]${tail}`)}`;
  }
  const target = fragment(node.href);
  if (target === undefined) return `\\href{${escapeUrl(String(node.href ?? ''))}}{${content}}`;
  const label = context.label(target);
  if (context.linked.has(label)) {
    if (!context.links.has(label)) context.links.set(label, node);
    return `\\hyperref[${label}]{${content}}`;
  }
  missingTarget(node, context);
  return content;
}

// No `href` means the name resolved to nothing. Names compare case exactly,
// so a reference whose case differs from its target lands here, and `\cref`
// to a label never written compiles to `??` with only a LaTeX warning; it is
// written as its own source text instead, as the HTML writer does.
function xref(node: AstNode, context: Context): string {
  const key = String(node.key ?? '');
  const namespace = String(node.namespace ?? 'heading');
  if (namespace === 'footnote') return footnoteReference(node, context);
  if (namespace === 'citation') return citation(node, context);
  if (!String(node.href ?? '')) {
    diagnostic(context, node, 'crossref-unresolved',
      `No single target carries the id "${key}", so the reference is written as text. Names compare case exactly.`,
      'degraded');
    return escapeLatex(`</#${key}>`);
  }
  return `\\cref{${context.label(key)}}`;
}

// The host-registered `:cite[key]` extension prints as a citation; any other
// extension this renderer does not implement prints the fallback it promised
// (C2-X-023), or its children when it has none.
function inlineExtension(node: AstNode, context: Context): string {
  // A tree from an engine that did not register the matcher (`carve ast`)
  // carries the unclaimed `cite` inline with the key as its text.
  const props = node.name === 'cite' ? { ...attrs(node), key: plain(node).trim() } : (node.props as Record<string, unknown> | undefined) ?? {};
  if ((node.name === CITE_EXTENSION || node.name === 'cite') && typeof props.key === 'string' && props.key) {
    const words = (value: unknown) => (typeof value === 'string' && value ? [{ type: 'text', value }] : undefined);
    const mode = props.mode === 'author-in-text' || props.mode === 'suppress-author' ? props.mode : undefined;
    return citation({ type: 'citation', key: props.key, ...(words(props.prefix) ? { prefix: words(props.prefix) } : {}),
      ...(words(props.locator) ? { locator: { children: words(props.locator) } } : {}),
      ...(words(props.suffix) ? { suffix: words(props.suffix) } : {}), ...(mode ? { mode } : {}), pos: node.pos }, context);
  }
  if ((node.children ?? []).length > 0) return renderChildren(node.children ?? [], context);
  const fallback = node.fallback as AstNode[] | undefined;
  if (Array.isArray(fallback) && fallback.length > 0) {
    if (node.name !== 'abbr') diagnostic(context, node, 'inline-extension-fallback-rendered', `Inline extension ${String(node.name ?? 'unknown')} rendered its fallback.`, 'degraded');
    return renderChildren(fallback, context);
  }
  diagnostic(context, node, 'unsupported-inline', `Inline extension ${String(node.name ?? 'unknown')} has no fallback and was dropped.`, 'dropped');
  return '';
}

// A line keeps its leading spaces as text (C2-A line_block); each prints as a
// non-breaking space so the indentation survives TeX's space collapsing.
function renderLine(line: AstNode, context: Context): string {
  // A backslash at the end of a line is the break the line already has.
  const children = line.children ?? [];
  const [first, ...rest] = children.at(-1)?.type === 'hard_break' ? children.slice(0, -1) : children;
  if (first?.type !== 'text') return renderChildren(first ? [first, ...rest] : [], context);
  const value = String(first.value ?? '');
  const indent = value.length - value.trimStart().length;
  return '~'.repeat(indent) + renderChildren([{ ...first, value: value.slice(indent) }, ...rest], context);
}

// A kernel-only stack, so the preamble needs nothing: the CTAN `ruby` package
// belongs to the CJK bundle and does not run under the LuaLaTeX templates.
function ruby(node: AstNode, context: Context): string {
  const pairs = (node.pairs as RubyPair[] | undefined) ?? [];
  return pairs.map((pair) => {
    const base = renderChildren(pair.base ?? [], context);
    const annotation = renderChildren(pair.annotation ?? [], context);
    return annotation ? `\\shortstack{{\\scriptsize ${annotation}}\\\\${base}}` : base;
  }).join('');
}

function heading(node: AstNode, context: Context): string {
  const level = Math.max(1, Math.min(6, Number(node.level ?? 1)));
  const book = context.options.documentClass === 'book' || context.options.documentClass === 'report' || context.options.documentClass === 'thesis';
  const names = book ? ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'] : ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
  const name = names[level - 1] ?? 'paragraph';
  const star = context.options.numberedHeadings ? '' : '*';
  const id = nodeId(node);
  const label = id ? `\\label{${context.label(id)}}` : '';
  const nodes = node.children ?? [];
  const inner = movingInlines(nodes, context);
  // A starred heading takes no short text and prints nowhere else.
  const short = star ? inner.text : navigationText(nodes, context);
  return `\\${name}${star}${short === inner.text ? '' : `[{${short}}]`}{${inner.text}}${label}${inner.labels}`;
}

/** The text of a heading for the table of contents, bookmarks and running heads, where a footnote, a highlight or a display stops the build. */
function navigationText(nodes: AstNode[], context: Context): string {
  const { notes, diagnostics } = context; const outer = notes.silent; const reported = diagnostics.length;
  notes.silent = true; context.unmarked = true;
  try { return movingInlines(nodes, context).text; } finally { notes.silent = outer; delete context.unmarked; diagnostics.length = reported; }
}

// LaTeX stops with "Too deeply nested" past six nested lists, or four of one
// kind, and its quotes, verses and descriptions are lists too. A deeper one
// prints its content without further indentation.
function nested(name: 'quote' | 'verse' | 'description' | 'itemize' | 'enumerate', node: AstNode, context: Context, body: (flat: boolean) => string): string {
  const kind = name === 'itemize' || name === 'enumerate' ? name : undefined;
  if (context.depth.list >= 6 || (kind && context.depth[kind] >= 4)) {
    diagnostic(context, node, 'nesting-flattened', 'LaTeX cannot nest blocks this deep, so the block prints without further indentation.', 'normalized');
    return body(true).trim();
  }
  context.depth.list += 1; if (kind) context.depth[kind] += 1;
  try {
    return environment(name, body(false));
  } finally { context.depth.list -= 1; if (kind) context.depth[kind] -= 1; }
}

// What the standard classes print at each depth: "1.", "(a)", "i.", "A.".
const DEFAULT_LABELS = ['1.', '(a)', 'i.', 'A.'];
const COUNTER_FORMATS: Record<string, string> = { a: '\\alph', A: '\\Alph', i: '\\roman', I: '\\Roman' };
const ROMAN: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

/** The number of an ordered item in its list's style: 28 is "ab" or "xxviii"; 0 has no letters and stays "0". */
function orderedNumber(value: number, style: string): string {
  let text = '';
  let rest = value;
  if (/^a$/i.test(style)) for (; rest > 0; rest = Math.floor((rest - 1) / 26)) text = String.fromCharCode(97 + (rest - 1) % 26) + text;
  else if (/^i$/i.test(style) && value < 4000) for (const [size, letters] of ROMAN) for (; rest >= size; rest -= size) text += letters;
  return (/^[AI]$/.test(style) ? text.toUpperCase() : text) || String(value);
}

function list(node: AstNode, context: Context): string {
  const listMarker = (node.marker as { kind?: string; start?: number; style?: string; delimiter?: string } | undefined) ?? {};
  const ordered = listMarker.kind === 'ordered';
  const first = ordered && typeof listMarker.start === 'number' ? listMarker.start : 1;
  const style = String(listMarker.style ?? '1'); const delimiter = String(listMarker.delimiter ?? '.');
  // \alph stops the build past 26, and 0 or a Roman number past 3999 needs a decimal label.
  const last = /^a$/i.test(style) ? 26 : /^i$/i.test(style) ? 3999 : Infinity;
  const explicit = (value: number): boolean => last !== Infinity && (value < 1 || value > last);
  return nested(ordered ? 'enumerate' : 'itemize', node, context, (flat) => {
    const counter = ['enumi', 'enumii', 'enumiii', 'enumiv'][context.depth.enumerate - 1];
    // An explicit label does not step the counter.
    const start = !flat && first !== 1 && !explicit(first) ? `\\setcounter{${counter}}{${first - 1}}\n` : '';
    const label = !flat && ordered && `${style}${delimiter}` !== DEFAULT_LABELS[context.depth.enumerate - 1]
      ? `\\renewcommand{\\label${counter}}{${COUNTER_FORMATS[style] ?? '\\arabic'}{${counter}}${delimiter}}\n` : '';
    return start + label + (node.children ?? []).map((item, index) => {
      const task = item.task as { mark?: string } | undefined;
      const mark = task?.mark?.trim();
      if (mark && mark !== 'x') diagnostic(context, item, 'task-state-normalized', `The task state "${mark}" prints as an open box.`, 'normalized');
      const marker = task ? (mark === 'x' ? '$\\boxtimes$ ' : '$\\square$ ') : '';
      const content = `${marker}${listContent(item, context)}`;
      const number = (): string => `${orderedNumber(first + index, style)}${delimiter}`;
      if (flat) return `\\par ${ordered ? `${number()} ` : '$\\bullet$ '}${content}`;
      return ordered && explicit(first + index) ? `\\item[${number()}] ${content}` : `\\item ${content}`;
    }).join('\n');
  });
}

function listContent(node: AstNode, context: Context): string {
  return anchored(node, openedByHeading(node, renderChildren(node.children ?? [], context, true).trim()), context);
}

// A heading drops the bullet of the item it opens, and leaves a quote "without
// an \item". An empty line of no height in front of it avoids both.
function openedByHeading(node: AstNode, value: string): string {
  return node.children?.find((child) => !isAnchor(child))?.type === 'heading' ? `\\leavevmode\\par\\nobreak\\kern-\\baselineskip\n${value}` : value;
}

function definitionList(node: AstNode, context: Context): string {
  const children = (node.children ?? []).filter((item) => item.type !== 'comment');
  return nested('description', node, context, (flat) => {
    const lines: string[] = [];
    let terms: AstNode[] = [];
    const flush = (item?: AstNode) => {
      const head = withHeldNotes(context, () => {
        const inner = terms.map((term) => movingInlines([term], context, () => inBox(context, () => inline(context, () => renderChildren(term.children ?? [], context)))));
        const label = inner.map((term) => term.text).join('; ');
        const labels = inner.map((term) => term.labels).join('');
        terms = [];
        return `${flat ? `\\par \\textbf{${label}}` : `\\item[${label}]`}${labels ? `\\phantomsection${labels}` : ''}`;
      }, '\\leavevmode');
      lines.push(`${head} ${item ? listContent(item, context) : ''}`.trimEnd());
    };
    for (const item of children) {
      if (item.type === 'definition_term') terms.push(item);
      else flush(item);
    }
    for (const term of terms.splice(0)) { terms = [term]; flush(); }
    return lines.join('\n');
  });
}

function codeBlock(node: AstNode, context: Context): string {
  // The payload's terminating newline is part of `value`, and the
  // template below supplies the newline before \end. Drop exactly that one byte:
  // a code payload's other bytes are meaningful, so an authored blank final line
  // survives. Only code_block changed; raw_block and math still end at the last
  // payload character.
  const payload = String(node.value ?? plain(node));
  const value = payload.endsWith('\n') ? payload.slice(0, -1) : payload;
  const languageName = String(node.syntax ?? '').toLowerCase();
  const diagram = DIAGRAM_LANGUAGES.includes(languageName);
  if (diagram) {
    diagnostic(context, node, 'diagram-source-degraded', `${languageName} is printed as source; pre-render it to an image for publication.`, 'degraded');
  }
  const label = languageName ? `\\carvecodelabel{${escapeLatex(languageName)}}\n` : '';
  return `${label}\\begin{carvecode}\n${highlightCode(value, languageName)}\n\\end{carvecode}`;
}

function highlightCode(value: string, language: string): string {
  if (language === 'csv' || language === 'tsv') return highlightDelimited(value, language === 'csv' ? ',' : '\t');
  const supported = new Set(['javascript', 'js', 'typescript', 'ts', 'rust', 'python', 'py', 'java', 'c', 'cpp', 'css', 'html', 'xml', 'json', 'bash', 'sh', 'sql']);
  if (!supported.has(language)) return encodeLiteralBlock(value);
  const keywords = new Set(['as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'do', 'else', 'enum', 'export', 'false', 'fn', 'for', 'from', 'function', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match', 'mod', 'new', 'null', 'pub', 'return', 'self', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'trait', 'true', 'try', 'type', 'use', 'var', 'void', 'where', 'while', 'yield']);
  return value.split('\n').map((line) => {
    const tokens = line.match(/\/\/.*|#.*|--.*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b|[^A-Za-z0-9_$]+|[\w$]+/g) ?? [line];
    return tokens.map((token) => {
      const encoded = encodeLiteralBlock(token);
      if (/^(?:\/\/|#|--|\/\*)/.test(token)) return `\\textcolor{carvecomment}{${encoded}}`;
      if (/^["']/.test(token)) return `\\textcolor{carvestring}{${encoded}}`;
      if (/^\d/.test(token)) return `\\textcolor{carvenumber}{${encoded}}`;
      if (keywords.has(token)) return `\\textcolor{carvekeyword}{${encoded}}`;
      return encoded;
    }).join('');
  }).join('\\par\n');
}

function highlightDelimited(value: string, separator: string): string {
  const parts: string[] = [];
  let header = true;
  const field = (text: string, color: string) => {
    if (!text) return;
    const colored = `\\textcolor{${color}}{${encodeLiteralBlock(text)}}`;
    parts.push(header ? `\\textbf{${colored}}` : colored);
  };
  let i = 0;
  while (i < value.length) {
    const ch = value[i];
    if (ch === separator) {
      field(ch, 'carveseparator');
      i += 1;
      continue;
    }
    if (ch === '\n') {
      parts.push(encodeLiteralBlock(ch));
      header = false;
      i += 1;
      continue;
    }
    const start = i;
    let color = 'carvevalue';
    if (ch === '"') {
      color = 'carvestring';
      i += 1;
      while (i < value.length) {
        if (value[i] !== '"') { i += 1; continue; }
        if (value[i + 1] === '"') { i += 2; continue; }
        i += 1;
        break;
      }
    }
    while (i < value.length && value[i] !== separator && value[i] !== '\n') i += 1;
    field(value.slice(start, i), color);
  }
  return parts.join('');
}

// `^ Figure #: A plot` asks the host to number the caption, and \caption
// already supplies "Figure 1:". Rendering the authored label too gives
// "Figure 1: Figure : A plot", so the label prefix is dropped and LaTeX's own
// counter is left to it.
//
// The auto-number form is a `caption_number` in the label position with the
// text right after it opening on a colon. A `#` anywhere else is the author's
// own character and the caption is rendered verbatim, so `A plot # of values`
// and `Figure: A plot` both survive untouched.
function caption(nodes: AstNode[], context: Context): string {
  return inline(context, () => renderChildren(withoutNumberLabel(nodes), context));
}

// The list of figures takes the short text. A footnote there breaks the build,
// so a caption that has one gets a short text without it.
function captionCommand(value: unknown, context: Context): string {
  const nodes = captionInlines(value) ?? []; const { notes } = context;
  const before = notes.references;
  const inner = movingInlines(nodes, context, (items) => caption(items, context));
  const short = shortCaption(value) ?? (notes.references > before ? nodes : undefined);
  const outer = notes.silent; notes.silent = true;
  try {
    return `\\caption${short ? `[{${movingInlines(short, context, (items) => caption(items, context)).text}}]` : ''}{${inner.text}}${inner.labels}`;
  } finally { notes.silent = outer; }
}

function isFootnote(node: AstNode): boolean { return node.type === 'inline_footnote' || node.type === 'footnote_ref'; }
type RubyPair = { base?: AstNode[]; annotation?: AstNode[] };
function rubyHasFootnote(node: AstNode): boolean { return ((node.pairs as RubyPair[] | undefined) ?? []).some(({ base = [], annotation = [] }) => [...base, ...annotation].some(hasFootnote)); }
function hasFootnote(node: AstNode): boolean { return isFootnote(node) || rubyHasFootnote(node) || (node.children ?? []).some(hasFootnote); }
function figureLabel(node: AstNode, context: Context): string {
  const id = nodeId(node) ?? nodeId(node.caption as AstNode ?? { type: 'caption' });
  return id ? `\n\\label{${context.label(id)}}` : '';
}

function withoutNumberLabel(nodes: AstNode[]): AstNode[] {
  const at = nodes[0]?.type === 'caption_number' ? 0 : nodes[0]?.type === 'text' && nodes[1]?.type === 'caption_number' ? 1 : -1;
  if (at < 0) return nodes;
  const after = nodes[at + 1];
  if (after?.type !== 'text' || !String(after.value ?? '').startsWith(':')) return nodes;
  const remainder = String(after.value ?? '').slice(1).replace(/^ /, '');
  const tail = nodes.slice(at + 2);
  return remainder ? [{ ...after, value: remainder }, ...tail] : tail;
}

function table(node: AstNode, context: Context): string {
  // C2-A table: head, body and foot groups hold the rows; the head group is the repeated header.
  const groups = (node.children ?? []).filter((group) => group.type === 'table_head' || group.type === 'table_body' || group.type === 'table_foot');
  const rows = groups.flatMap((group) => withSpanMarkers((group.children ?? []).filter((row) => row.type === 'table_row')));
  for (const item of [...(node.children ?? []), ...groups.flatMap((group) => group.children ?? [])]) if (item.type === 'comment') renderBlock(item, context);
  const columns = Math.max(1, ...rows.map((row) => (row.children ?? []).length));
  const columnsMetadata = ((node.columns as Array<Record<string, unknown>> | undefined) ?? []).map((column) => ({ ...column, align: column.align ?? column.resolvedAlign, valign: column.valign ?? column.resolvedValign }));
  const headRows = groups.filter((group) => group.type === 'table_head').reduce((count, group) => count + (group.children ?? []).filter((row) => row.type === 'table_row').length, 0);
  // CARVE-P12-040: only a head-row header cell, or an aligned placeholder in a
  // head row, sets its own physical column's default; a body cell's symbols stay local.
  const alignmentNames = Array.from({ length: columns }, (_, index) => alignmentName(columnsMetadata[index]?.align));
  rows.slice(0, headRows).forEach((row) => (row.children ?? []).forEach((cell, index) => {
    const align = alignmentName(cell.align);
    if (align && index < columns && (cell.header === true || cell.span !== undefined)) alignmentNames[index] = align;
    if (cell.valign !== undefined && columnsMetadata[index] && (cell.header === true || cell.span !== undefined)) columnsMetadata[index]!.valign = cell.valign;
  }));
  const columnSpecs = alignmentNames.map((name, index) => columnSpec(name, columnsMetadata[index]));
  const spans = resolveSpans(rows);
  // The caption prints first, so its notes come first.
  const id = nodeId(node) ?? nodeId(node.caption as AstNode ?? { type: 'caption' });
  const label = id ? `\\label{${context.label(id)}}` : '';
  const captionText = node.caption ? `${inBox(context, () => captionCommand(node.caption, context))}${label} \\\\\n` : '';
  const outerTable = context.inTable === true;
  context.inTable = true;
  const renderRow = (row: AstNode, rowIndex: number): string => {
    const cells = row.children ?? [];
    const values: string[] = [];
    for (let column = 0; column < cells.length; column += 1) {
      const cell = cells[column]!;
      const span = spans[rowIndex]![column]!;
      if (span.covered === 'row') { values.push(''); continue; }
      if (span.covered === 'column') continue;
      const { colspan, rowspan } = span;
      const content = (): string => (cell.children ?? []).map((block) => block.type === 'cell_paragraph' || block.type === 'paragraph' ? renderChildren(block.children ?? [], context) : renderBlock(block, context)).join(' ');
      let rendered = rowspan > 1 ? inBox(context, content) : content();
      rendered = anchored(cell, rendered, context);
      if (rowspan > 1) rendered = `\\multirow{${rowspan}}{*}{${rendered}}`;
      const align = alignmentName(cell.align) ?? alignmentNames[column];
      if (colspan > 1) rendered = `\\multicolumn{${colspan}}{${columnSpec(align, undefined)}}{${rendered}}`;
      else {
        const spec = columnSpec(align, columnsMetadata[column], cell.valign);
        if (spec !== columnSpecs[column]) rendered = `\\multicolumn{1}{${spec}}{${rendered}}`;
      }
      // \\\\* is a command of its own, so a row may not start with a star.
      values.push(rendered.startsWith('*') ? `{}${rendered}` : rendered); column += colspan - 1;
    }
    const ruled = headRows > 0 ? rowIndex === headRows - 1 : rowIndex === 0 && cells.some((cell) => cell.header === true);
    return `${values.join(' & ')} \\\\${ruled ? ' \\midrule' : ''}`;
  };
  // longtable keeps its repeated head in a box.
  const lines = rows.map((row, rowIndex) => (rowIndex < headRows ? inBox(context, () => renderRow(row, rowIndex)) : renderRow(row, rowIndex)));
  context.inTable = outerTable;
  const repeatedHead = headRows > 0 ? `\\toprule\n${lines.slice(0, headRows).join('\n')}\n\\endfirsthead\n\\toprule\n${lines.slice(0, headRows).join('\n').replace(/\\phantomsection\\label\{[^}]*\}/g, '')}\n\\endhead\n${lines.slice(headRows).join('\n')}` : `\\toprule\n${lines.join('\n')}`;
  const tableNote = attr(node, 'note');
  const note = tableNote !== undefined ? `\n\\multicolumn{${columns}}{l}{\\footnotesize ${escapeLatex(tableNote)}} \\\\` : '';
  const renderedTable = `\\begin{longtable}{${columnSpecs.join('')}}\n${captionText}${repeatedHead}${note}\n\\bottomrule\n\\end{longtable}`;
  return attr(node, 'landscape') === 'true' || classes(node).includes('landscape') ? environment('landscape', renderedTable) : renderedTable;
}

function alignmentName(value: unknown): 'left' | 'center' | 'right' | undefined {
  return value === 'left' || value === 'center' || value === 'right' ? value : undefined;
}

function columnSpec(align: string | undefined, column: Record<string, unknown> | undefined, valign = column?.valign): string {
  if (typeof column?.width !== 'number' || column.width <= 0) return ({ center: 'c', right: 'r' } as Record<string, string>)[align ?? ''] ?? 'l';
  const family = valign === 'middle' ? 'm' : valign === 'bottom' ? 'b' : 'p';
  const alignment = align === 'right' ? '>{\\raggedleft\\arraybackslash}' : align === 'center' ? '>{\\centering\\arraybackslash}' : '>{\\raggedright\\arraybackslash}';
  return `${alignment}${family}{${Math.max(0.01, Math.min(1, column.width))}\\linewidth}`;
}

type SpanSlot = { rowspan: number; colspan: number; covered?: 'row' | 'column' };

/** The widest span HTML allows, and the most cells the spans of one row group may add. */
const MAX_COLSPAN = 1000; const MAX_SPAN_CELLS = 100_000;

/**
 * The rows of one group with a marker cell for every slot an imported span
 * covers. Such a table has counts and no markers (C2-A-093); with them, each
 * cell stands at its own column. Rows with markers of their own stay as they are.
 */
function withSpanMarkers(rows: AstNode[]): AstNode[] {
  const all = rows.flatMap((row) => row.children ?? []);
  if (all.some((cell) => cell.span !== undefined) || !all.some((cell) => Number(cell.colspan ?? 1) > 1 || Number(cell.rowspan ?? 1) > 1)) return rows;
  let added = 0;
  // Spans from above by first column.
  const above: Array<{ rows: number; width: number } | undefined> = [];
  const result: AstNode[] = [];
  for (const row of rows) {
    const cells: AstNode[] = []; const started: typeof above = [];
    const fill = (count: number, span?: 'rowspan' | 'colspan') => {
      added += count;
      for (let index = 0; index < count && added <= MAX_SPAN_CELLS; index += 1) cells.push({ type: 'table_cell', children: [], ...(span && { span }) });
    };
    const pass = (column: number) => {
      const held = above[column];
      if (held && (held.rows -= 1) === 0) above[column] = undefined;
      return held;
    };
    const cover = () => {
      for (let held = pass(cells.length); held && added <= MAX_SPAN_CELLS; held = pass(cells.length)) fill(held.width, 'rowspan');
    };
    for (const cell of row.children ?? []) {
      cover();
      const column = cells.length; const width = Math.min(MAX_COLSPAN, Number(cell.colspan ?? 1));
      cells.push(cell);
      fill(width - 1, 'colspan');
      // A span from above that this cell lies over ends no later for it.
      for (let next = column + 1; next < cells.length; next += 1) pass(next);
      if (Number(cell.rowspan ?? 1) > 1) started[column] = { rows: Number(cell.rowspan) - 1, width };
    }
    while (cells.length < above.length && added <= MAX_SPAN_CELLS) { if (above[cells.length]) cover(); else fill(1); }
    if (added > MAX_SPAN_CELLS) return rows;
    started.forEach((held, column) => { above[column] = held; });
    while (above.length > 0 && !above[above.length - 1]) above.length -= 1;
    result.push({ ...row, children: cells });
  }
  return result;
}

// The PART 9 §13 T5 walk as carve-js runs it: a marker with no origin, or whose span would cover another cell, stays a cell.
function resolveSpans(rows: AstNode[]): SpanSlot[][] {
  const grid = rows.map((row) => (row.children ?? []).map((): SpanSlot => ({ rowspan: 1, colspan: 1 })));
  const cover: Array<Array<[number, number] | undefined>> = [];
  rows.forEach((row, r) => {
    const cells = row.children ?? [];
    const own: Array<[number, number] | undefined> = (cover[r] = []);
    cells.forEach((cell, c) => {
      const slot = grid[r]![c]!;
      if (slot.covered) return;
      if (cell.span === 'colspan' && c > 0) {
        const at = own[c - 1];
        if (at && at[0] === r) { grid[r]![at[1]]!.colspan += 1; slot.covered = 'column'; own[c] = at; return; }
      } else if (cell.span === 'rowspan' && r > 0) {
        const at = cover[r - 1]?.[c];
        const origin = at && at[1] === c ? grid[at[0]]![at[1]]! : undefined;
        const stripFree = origin !== undefined && cells.slice(c + 1, c + origin.colspan).every((next, k) => grid[r]![c + 1 + k]!.covered === undefined && next.span !== undefined);
        if (origin && stripFree) {
          origin.rowspan += 1;
          for (let k = c; k < c + origin.colspan; k += 1) { own[k] = at; if (grid[r]![k]) grid[r]![k]!.covered = 'row'; }
          return;
        }
      }
      own[c] = [r, c];
    });
  });
  return grid;
}

/** An image paragraph whose width moved to the images that have none of their own. */
function withImageWidth(node: AstNode): AstNode {
  const width = node.type === 'paragraph' && node.role === 'image' ? attr(node, 'width') : undefined;
  if (width === undefined) return node;
  return { ...node, children: (node.children ?? []).map((child) => (child.type !== 'image' || attr(child, 'width') !== undefined ? child
    : { ...child, attrs: { ...child.attrs, keyValues: [...Object.entries(attrs(child)), ['width', width]] } })) };
}

// A captioned block: an image paragraph (C2-A `role: "image"`) prints its
// images, any other block prints itself, inside one floating figure.
function figureBody(node: AstNode, context: Context): string {
  if (node.type === 'paragraph' && node.role === 'image') {
    return (node.children ?? []).filter((child) => child.type === 'image').map((image) => imageCommand(image, context)).join('\n');
  }
  context.inFigure = true;
  try { return renderBlock(node, context); } finally { context.inFigure = false; }
}

function figure(node: AstNode, context: Context): string {
  const rendered = figureBody(node, context);
  const captionText = node.caption ? `\n${captionCommand(node.caption, context)}` : '';
  const label = figureLabel(node, context);
  const placementValue = attr(node, 'placement') ?? '';
  const placement = /^(?:h|t|b|p|!)+$/.test(placementValue) ? placementValue : 'htbp';
  return figureEnvironment(`${rendered}${captionText}${label}`, placement, context);
}

/** A figure that floats, or one that stays in its place inside a footnote. */
function figureEnvironment(content: string, placement: string, context: Context): string {
  if (context.inNote) return `\\begin{center}\\captionsetup{type=figure}\n${content}\n\\end{center}`;
  return `\\begin{figure}[${placement}]\n\\centering\n${content}\n\\end{figure}`;
}

function figureGroup(node: AstNode, context: Context): string {
  // Definitions and comments print nothing, so they get no panel.
  let anchors = '';
  const panels: string[] = [];
  for (const panel of node.children ?? []) {
    const value = figureTarget(panel, context).trim();
    if (isAnchor(panel)) anchors += value;
    else if (value) { panels.push(`${anchors}\\begin{minipage}{0.48\\linewidth}\n\\centering\n${value}\n\\end{minipage}`); anchors = ''; }
  }
  const rendered = panels.join('\\hfill\n') + anchors;
  const captionText = node.caption ? `\n${captionCommand(node.caption, context)}` : '';
  return figureEnvironment(`${rendered}${captionText}${captionText ? figureLabel(node, context) : ''}`, 'htbp', context);
}

function figureTarget(target: AstNode, context: Context): string {
  const node = withImageWidth(target);
  const body = figureBody(node, context);
  const captionNodes = captionInlines(node.caption);
  if (!captionNodes) return anchored(node, body, context);
  // The command numbers the panel itself, so a caption that brings its own
  // "(a)" takes the form without a number.
  const { text, labels } = movingInlines(captionNodes, context, (items) => caption(items, context));
  const captionText = `\n\\subcaption${/^\([A-Za-z0-9]{1,3}\)/.test(text) ? '*' : ''}{${text}}${labels}${figureLabel(node, context)}`;
  return `${body}${captionText}`;
}

// 0.2 makes the eight notice kinds an admonition; every other `::: word` is a
// div whose first class is the word, so theorem and structural containers
// arrive through `div`.
const THEOREM_KINDS = ['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'proof', 'remark'];
const NOTICE_KINDS = ['note', 'tip', 'warning', 'danger', 'info', 'success', 'example', 'quote'];
const STRUCTURAL_KINDS = ['abstract', 'acknowledgements', 'epigraph', 'appendix', 'appendices'];

function admonition(node: AstNode, context: Context): string {
  const kind = String(node.kind ?? 'remark').toLowerCase();
  const title = Array.isArray(node.title) ? inline(context, () => renderChildren(node.title as AstNode[], context)).trim() : '';
  // A notice kind gets its own environment so a warning does not print
  // "Remark". Theorem kinds keep the names the templates already declare.
  const name = THEOREM_KINDS.includes(kind) ? kind : NOTICE_KINDS.includes(kind) ? `carve${kind}` : undefined;
  if (!name) diagnostic(context, node, 'admonition-normalized', `Admonition ${kind} uses the remark environment.`, 'normalized');
  // Braced, because an amsthm optional argument ends at the first unbraced `]`
  // and a title may legitimately contain one.
  const argument = title ? `[{${title}}]` : '';
  return environment(name ?? 'remark', renderChildren(node.children ?? [], context, true), argument);
}

function div(node: AstNode, context: Context): string {
  const name = (classes(node)[0] ?? '').toLowerCase();
  const title = () => (Array.isArray(node.title) ? inline(context, () => renderChildren(node.title as AstNode[], context)).trim() : '');
  const body = () => renderChildren(node.children ?? [], context, true);
  if (STRUCTURAL_KINDS.includes(name)) {
    // \begin{abstract} and \appendix take no title, so say so rather than
    // dropping the author's words in silence.
    if (Array.isArray(node.title) && node.title.length > 0) diagnostic(context, node, 'admonition-title-dropped', `The ${name} container cannot carry a title.`, 'dropped');
    if (name === 'appendix' || name === 'appendices') return `\\appendix\n${body()}`;
    if (name === 'abstract' || name === 'acknowledgements') return environment(name === 'abstract' ? 'abstract' : 'quote', body());
    return `\\begin{flushright}\\itshape\n${body()}\\end{flushright}`;
  }
  // Braced, because an amsthm optional argument ends at the first unbraced `]`
  // and a title may legitimately contain one.
  if (THEOREM_KINDS.includes(name)) {
    const argument = title();
    return environment(name, body(), argument ? `[{${argument}}]` : '');
  }
  diagnostic(context, node, 'container-flattened', `Container ${name || 'div'} was flattened without its visual wrapper.`, 'degraded');
  return body();
}

/** An include nothing expanded prints as its directive, as the HTML writer does. */
function unresolvedInclude(node: AstNode, context: Context): string {
  diagnostic(context, node, 'include-unresolved', `The include "${String(node.path ?? '')}" was not expanded, so its directive is written as text.`, 'degraded');
  const directive = Object.fromEntries(['type', 'path', 'section', 'options', 'invalid'].filter((key) => node[key] !== undefined).map((key) => [key, node[key]]));
  return escapeLatex(writeWithDiagnostics(decodeTree(JSON.stringify({ type: 'document', astVersion: '3.0', children: [directive] }))).source.trim());
}

// A generated-content placement (`::: toc`, `::: footnotes`, ...). Footnotes
// already print at their references, and the other kinds at the template's slot.
function directive(node: AstNode, context: Context): string {
  const kind = String(node.kind ?? '').toLowerCase();
  if (Array.isArray(node.title) && node.title.length > 0) {
    diagnostic(context, node, 'directive-title-dropped', `The ${kind} placement cannot carry a title.`, 'dropped');
  }
  const children = isBibliography(node) ? (node.children ?? []).filter((child) => child.type !== 'definition_list') : node.children ?? [];
  const body = children.length > 0 ? renderChildren(children, context, true) : '';
  if (kind === 'toc') {
    // Printed here instead of at the template's slot, never twice.
    context.options.tableOfContents = false;
    return `\\tableofcontents\n${body}`.trim();
  }
  if (kind === 'footnotes') {
    diagnostic(context, node, 'directive-normalized', 'Footnotes print at their references, so the footnotes placement adds nothing.', 'normalized');
  } else {
    diagnostic(context, node, 'directive-normalized', `The ${kind} placement is not honored; the template places generated ${kind} content.`, 'normalized');
  }
  return body;
}

// An extension block this renderer does not know: its fallback is the content
// the extension promised every renderer that does not implement it.
function blockExtension(node: AstNode, context: Context): string {
  const name = String(node.name ?? 'unknown');
  const fallback = node.fallback as AstNode[] | undefined;
  if (Array.isArray(fallback) && fallback.length > 0) {
    diagnostic(context, node, 'block-extension-fallback-rendered', `Block extension ${name} rendered its fallback.`, 'degraded');
    return renderChildren(fallback, context, true).trim();
  }
  const payload = node.payload as Array<{ value?: unknown }> | undefined;
  const value = Array.isArray(payload) ? payload.map((item) => (typeof item?.value === 'string' ? item.value : '')).join('') : '';
  if (!value) {
    diagnostic(context, node, 'block-extension-dropped', `Block extension ${name} has no fallback and was dropped.`, 'dropped');
    return '';
  }
  diagnostic(context, node, 'block-extension-degraded', `Block extension ${name} has no fallback; its payload is shown as text.`, 'degraded');
  return literalBlock(value);
}

function raw(node: AstNode, context: Context, block: boolean): string {
  const format = String(node.format ?? '').toLowerCase();
  const value = String(node.value ?? '');
  if ((format === 'latex' || format === 'tex') && context.options.allowRawLatex) return value;
  if (format === 'latex' || format === 'tex') {
    diagnostic(context, node, 'raw-latex-disabled', 'Raw LaTeX is visible but inert; enable it explicitly only for trusted input.', 'degraded');
    return block ? literalBlock(value) : `\\texttt{${escapeLatex(value)}}`;
  }
  diagnostic(context, node, 'raw-format-degraded', `Raw ${format || 'unknown'} content cannot be executed in LaTeX.`, 'degraded');
  return block ? literalBlock(value) : `\\texttt{${escapeLatex(value)}}`;
}

const MATH_COMMANDS = new Set(['frac', 'dfrac', 'tfrac', 'sqrt', 'sum', 'prod', 'int', 'iint', 'iiint', 'oint', 'lim', 'log', 'ln', 'exp', 'sin', 'cos', 'tan', 'min', 'max', 'inf', 'sup', 'det', 'gcd', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'mathfrak', 'operatorname', 'text', 'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'cdot', 'times', 'div', 'pm', 'mp', 'le', 'leq', 'ge', 'geq', 'ne', 'neq', 'approx', 'equiv', 'in', 'notin', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap', 'land', 'lor', 'neg', 'forall', 'exists', 'partial', 'nabla', 'infty', 'ell', 'hbar', 'prime', 'dots', 'ldots', 'cdots', 'vdots', 'ddots', 'overline', 'underline', 'hat', 'widehat', 'bar', 'vec', 'dot', 'ddot', 'binom']);

function isUnsafeMath(node: AstNode): boolean {
  const value = mathText(node);
  const permittedEnvironments = /\\(?:begin|end)\{(?:matrix\*?|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|cases|aligned|gathered|split)\}/g;
  const commands = [...value.replace(permittedEnvironments, '').matchAll(/\\([A-Za-z@]+|.)/g)].map((match) => match[1]!);
  return /[%#]|\^\^|\$/.test(value) || commands.some((name) => /^[A-Za-z@]+$/.test(name) && !MATH_COMMANDS.has(name));
}

function mathText(node: AstNode): string { return String(node.value ?? plain(node)); }

function math(node: AstNode, context: Context): string {
  const value = mathText(node);
  if (isUnsafeMath(node)) {
    diagnostic(context, node, 'unsafe-math-degraded', 'Potentially executable TeX in math was rendered as inert text.', 'degraded');
    return `\\texttt{${escapeLatex(value)}}`;
  }
  const id = nodeId(node);
  // Only a display takes split, and a bookmark stops the build at gathered.
  if (context.unmarked) return `\\(${value.replace(/\\(begin|end)\{(?:split|gathered)\}/g, '\\$1{aligned}')}\\)`;
  if (node.display === true && context.highlighted) {
    if (id && !context.notes.silent) diagnostic(context, node, 'unsupported-inline', `The equation "${id}" stands in a highlight that cannot hold a display, so it prints without its number.`, 'degraded');
    return `\\(\\displaystyle ${value.replace(/\\(begin|end)\{split\}/g, '\\$1{aligned}')}\\)`;
  }
  if (node.display === true && id) return `\\begin{equation}\\label{${context.label(id)}}\n${value}\n\\end{equation}`;
  return node.display === true ? `\\[${value}\\]` : `\\(${value}\\)`;
}

function literalBlock(value: string): string { return `\\begin{carvecode}\n${encodeLiteralBlock(value)}\n\\end{carvecode}`; }

function inlineImage(node: AstNode, context: Context): string { return imageCommand(node, context); }
/** Web formats that stop the build with "Unknown graphics extension". */
const UNREADABLE_IMAGE = /\.(svgz?|gif|webp|avif|bmp|tiff?|ico)$/i;

function imageCommand(node: AstNode, context: Context): string {
  const source = String(node.src ?? '');
  if (/^(?:https?:|data:)/i.test(source)) {
    diagnostic(context, node, 'remote-image-dropped', `Remote image ${source} must be downloaded explicitly.`, 'dropped');
    return `\\fbox{${escapeLatex(String(node.alt ?? 'image'))}}`;
  }
  const path = context.options.assetRoot && !isAbsolute(source) ? resolve(context.options.assetRoot, source) : source;
  const safePath = texPath(path);
  // Checked after the characters are removed: `.{}./` becomes `../`.
  if (!insideAssetRoots(safePath, context.options)) {
    diagnostic(context, node, 'image-outside-root', `Image ${source} is outside the asset roots.`, 'dropped');
    return `\\fbox{${escapeLatex(String(node.alt ?? 'image'))}}`;
  }
  const format = UNREADABLE_IMAGE.exec(safePath)?.[1];
  if (format && !hasConvertedFile(safePath, context.options)) {
    diagnostic(context, node, 'image-format-unsupported', `LuaLaTeX cannot read ${format.toUpperCase()} images, so ${source} is not printed. Convert it to PDF, PNG or JPEG.`, 'dropped');
    return `\\fbox{${escapeLatex(String(node.alt ?? 'image'))}}`;
  }
  if (safePath !== path) diagnostic(context, node, 'image-path-normalized', 'TeX-special characters were removed from the local image path.', 'normalized');
  const authoredWidth = attr(node, 'width') ?? '';
  const fraction = /^(?:0?\.\d+|1(?:\.0+)?|0)$/.test(authoredWidth) ? Number(authoredWidth) : NaN;
  const width = fraction > 0 && fraction <= 1 ? `${fraction}\\linewidth` : /^\d+(?:\.\d+)?(?:mm|cm|in|pt)$/.test(authoredWidth) ? authoredWidth : '\\linewidth';
  const graphic = `\\includegraphics[width=${width}]{\\detokenize{${safePath}}}`;
  return context.options.taggedPdf ? `\\tagstructbegin[tag=Figure,alttext={${escapeLatex(String(node.alt ?? ''))}}]${graphic}\\tagstructend` : graphic;
}

function footnoteReference(node: AstNode, context: Context): string {
  const { notes } = context; const definition = noteDefinition(node, notes);
  notes.references += 1;
  if (notes.silent) return '';
  if (!definition) { const key = String(node.key ?? ''); diagnostic(context, node, 'footnote-unresolved', `Footnote ${key} has no definition.`, 'degraded'); return escapeLatex(`[^${key}]`); }
  const placed = notes.labels.get(definition);
  return placed ? noteMark(placed) : printNote(definition, context, notes.shared.has(definition));
}

/** Whether a note is one paragraph, the most that fits into the argument of a heading or link. */
function isShortNote(note: AstNode): boolean {
  const [first, ...rest] = note.children ?? [];
  return note.type !== 'footnote' || (rest.length === 0 && first?.type === 'paragraph' && !first.caption);
}

function noteMark(label: string): string { return `\\textsuperscript{\\ref{${label}}}`; }

/** The first reference to a note, with its text, or with only its mark where the text has to follow the block. */
function printNote(note: AstNode, context: Context, shared: boolean): string {
  const { notes } = context;
  // Once a note is held, the later ones of its block are too, so that the numbers follow the text.
  const hold = notes.held && (shared || notes.boxed || notes.held.length > 0 || !isShortNote(note));
  if (!hold && !shared) return withHeldNotes(context, () => `\\footnote{${noteText(note, context)}}`);
  const label = note.type === 'footnote' ? context.label(noteKey(note), `fn:${String(note.key)}`) : context.label(`\0\0${notes.inline++}`, 'fn:inline');
  if (note.type === 'footnote') notes.labels.set(note, label);
  if (!hold) return withHeldNotes(context, () => `\\footnote{\\label{${label}}${noteText(note, context)}}`);
  notes.held!.push({ note, label });
  return noteMark(label);
}

function noteText(note: AstNode, context: Context): string {
  const outer = context.inNote ?? false; context.inNote = true;
  try { return inBox(context, () => renderChildren(note.children ?? [], context, note.type === 'footnote').trim()); } finally { context.inNote = outer; }
}

function inBox(context: Context, render: () => string): string {
  const { notes } = context; const outer = notes.boxed;
  notes.boxed = true;
  try { return render(); } finally { notes.boxed = outer; }
}

/** TeX loses the text of a footnote inside a float, a table or another footnote, so a note held back there follows the block, after `lead`. */
function withHeldNotes(context: Context, render: () => string, lead = ''): string {
  const { notes } = context;
  if (notes.held) return render();
  const held: Notes['held'] = notes.held = [];
  try {
    let value = render();
    if (held.length > 0) value += lead;
    // The boxed mark is never printed; it steps the counter and gives the note its own hyperref destination.
    for (const { note, label } of held) value += `\\sbox0{\\footnotemark}\\footnotetext{\\label{${label}}${noteText(note, context)}}`;
    return value;
  } finally { delete notes.held; }
}

function citation(node: AstNode, context: Context): string {
  const key = bibKey(String(node.key ?? 'citation'), context);
  const prefixValue = Array.isArray(node.prefix) ? renderChildren(node.prefix as AstNode[], context) : '';
  const locatorNode = node.locator as { label?: string; children?: AstNode[] } | undefined;
  const locatorText = Array.isArray(locatorNode?.children) ? renderChildren(locatorNode.children, context) : '';
  const locator = locatorText && locatorNode?.label ? `${escapeLatex(locatorNode.label)} ${locatorText}` : locatorText;
  const suffixValue = Array.isArray(node.suffix) ? renderChildren(node.suffix as AstNode[], context) : '';
  const prefix = prefixValue ? `[${prefixValue}]` : '';
  // A single optional argument is the postnote, so a prefix needs both.
  const suffix = locator || suffixValue || prefix ? `[${[locator, suffixValue].filter(Boolean).join(', ')}]` : '';
  const mode = node.mode === 'author-in-text' ? 'textcite' : node.mode === 'suppress-author' ? 'autocite*' : 'autocite';
  return `\\${mode}${prefix}${suffix}{${key}}`;
}

/** Every name the document may cite, which a changed key must stay clear of. */
function citationNames(document: AstNode, context: Context): Set<string> {
  const names = new Set([...context.citationDefinitions.keys(), ...context.csl.flatMap(({ ids }) => ids)]);
  walk(document, (node) => {
    const key = node.name === 'cite' ? plain(node).trim() : node.name === CITE_EXTENSION ? (node.props as { key?: unknown } | undefined)?.key : node.type === 'citation' || (node.type === 'xref' && node.namespace === 'citation') ? node.key : undefined;
    if (typeof key === 'string') names.add(key);
  });
  return names;
}

function readCsl(options: PublishOptions): Context['csl'] {
  return (options.cslBibliography ?? []).map((file) => {
    const path = options.assetRoot && !isAbsolute(file) ? resolve(options.assetRoot, file) : file;
    try { const items: unknown = JSON.parse(readFileSync(path, 'utf8')); return { file, items, ids: cslIds(items) }; } catch { return { file, ids: [] }; }
  });
}

/** The keys of the records in BibLaTeX source. A record inside a comment, a field or an unfinished entry is none. */
function suppliedKeys(source: string): Set<string> {
  const keys = new Set<string>(); const entry = /%[^\r\n]*|@\s*(\w+)\s*([{(])/g; const name = /\s*([^\s,={}]+)\s*,/y;
  for (let match = entry.exec(source); match; match = entry.exec(source)) {
    if (!match[1]) continue;
    const kind = match[1].toLowerCase(); const record = !['comment', 'string', 'preamble'].includes(kind);
    name.lastIndex = entry.lastIndex;
    const key = record ? name.exec(source)?.[1] : undefined;
    let at = entry.lastIndex, depth = 0, round = 0, quoted = false;
    for (; at < source.length; at += 1) {
      const character = source[at];
      if (character === '"' && depth === 0 && kind !== 'comment') quoted = !quoted;
      else if (character === '{') depth += 1;
      else if (character === '}') { if (depth === 0 && !quoted && match[2] === '{') break; depth -= 1; }
      else if (match[2] === '(' && depth === 0 && !quoted) {
        if (character === '(') round += 1;
        else if (character === ')') { if (round === 0) break; round -= 1; }
      }
    }
    if (at === source.length) break;
    if (key) keys.add(key);
    entry.lastIndex = at + 1;
  }
  return keys;
}

/** The BibLaTeX key for a cited one: itself where BibLaTeX can read it, else a changed key no other citation has. */
function bibKey(authored: string, context: Context): string {
  const known = context.citations.get(authored);
  if (known !== undefined) return known;
  const base = citationKey(authored); let key = base;
  if (key !== authored) {
    for (let number = 2; context.citationNames().has(key) || (key !== base && context.suppliedNames.has(key)); number += 1) key = `${base}-${number}`;
    context.citationNames().add(key);
  }
  context.citations.set(authored, key);
  return key;
}

function citationGroup(node: AstNode, context: Context): string {
  const citations = (node.children ?? []).filter((child) => child.type === 'citation');
  if (citations.length === 0) return renderChildren(node.children ?? [], context);
  return citations.map((item) => citation(item, context)).join('');
}

function prepareBibliography(context: Context): void {
  const entries: string[] = [];
  const cited = [...context.citations];
  for (const { file, items } of context.csl) {
    try {
      if (items === undefined) throw new Error('unreadable');
      entries.push(cslEntries(items, (id) => bibKey(id, context)));
    }
    catch { diagnostic(context, { type: 'citation_definition' }, 'csl-import-degraded', `Could not import CSL JSON resource ${file}.`, 'degraded'); }
  }
  const supplied = [context.options.generatedBibliography ?? '', ...entries].join('\n\n');
  const known = suppliedKeys(supplied);
  if (cited.length === 0 && entries.length === 0 && !context.options.generatedBibliography) return;
  for (const [authored, key] of cited) {
    const definition = context.citationDefinitions.get(authored);
    if (!definition && known.has(key)) continue;
    if (!definition) {
      if ((context.options.bibliography?.length ?? 0) === 0) {
        diagnostic(context, { type: 'citation' }, 'citation-unresolved', `Citation ${key} needs a definition or bibliography resource.`, 'degraded');
        entries.push(`@misc{${key},\n  author = {Unknown},\n  year = {n.d.},\n  note = {Unresolved Carve citation}\n}`);
      } else if (key !== authored) {
        diagnostic(context, { type: 'citation' }, 'citation-key-changed', `BibLaTeX cannot read the citation key "${authored}", so it is written as "${key}".`, 'degraded');
      }
      continue;
    }
    const values = attrs(definition) as Record<string, string>;
    const author = bibField(values?.author ?? 'Unknown'); const year = bibField(values?.year ?? 'n.d.');
    const note = bibField(plain(definition));
    const type = ['article', 'book', 'inproceedings', 'incollection', 'thesis', 'report', 'online', 'misc'].includes(String(values.type)) ? values.type : 'misc';
    const fields = { author, year, title: values?.title === undefined ? note : bibField(values.title), journal: bibField(values?.journal ?? ''), publisher: bibField(values?.publisher ?? ''), doi: bibVerbatim(values?.doi ?? ''), url: bibVerbatim(values?.url ?? ''), note };
    entries.push(`@${type}{${key},\n${Object.entries(fields).filter(([, value]) => value).map(([name, value]) => `  ${name} = {${value}}`).join(',\n')}\n}`);
  }
  if (entries.length > 0) {
    context.options.generatedBibliography = [context.options.generatedBibliography, ...entries].filter(Boolean).join('\n\n');
  }
  if (context.options.generatedBibliography && !(context.options.bibliography ?? []).includes('carve-generated.bib')) context.options.bibliography = [...(context.options.bibliography ?? []), 'carve-generated.bib'];
}

function prepareGlossary(context: Context): void {
  if (!context.options.glossaries || context.abbreviations.size === 0) return;
  context.options.generatedGlossary = [...context.abbreviations].map(([abbr, node]) => `\\newacronym{${context.glossaryKey(abbr)}}{${escapeLatex(abbr)}}{${escapeLatex(String(node.expansion ?? ''))}}`).join('\n');
}

function diagnostic(context: Context, node: AstNode, code: string, message: string, fidelity: PublishingDiagnostic['fidelity']): void {
  const pos = node.pos as { file?: string; startLine?: number; startColumn?: number; startOffset?: number } | undefined;
  // `startOffset` counts UTF-8 bytes in 0.2 (C2-A positions).
  const start = typeof pos?.startLine === 'number'
    ? { ...(typeof pos.file === 'string' && pos.file ? { file: pos.file } : {}), line: pos.startLine, ...(typeof pos.startColumn === 'number' ? { column: pos.startColumn } : {}), ...(typeof pos.startOffset === 'number' ? { offset: pos.startOffset } : {}) }
    : undefined;
  context.diagnostics.push({ code, message, severity: fidelity === 'dropped' ? 'warning' : 'info', fidelity,
    confidence: 'exact', path: context.path.join('/') || node.type, ...(start ? { source: start } : {}) });
}

function command(name: string, value: string): string { return `\\${name}{${value}}`; }
function environment(name: string, value: string, argument = ''): string { return `\\begin{${name}}${argument}\n${value.trim()}\n\\end{${name}}`; }
function plain(node: AstNode): string { return (node.children ?? []).map((child) => String(child.value ?? plain(child))).join(''); }
function find(node: AstNode, type: string): AstNode | undefined {
  if (node.type === type) return node;
  for (const child of node.children ?? []) { const match = find(child, type); if (match) return match; }
  return undefined;
}
