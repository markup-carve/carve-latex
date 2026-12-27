import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { encodeTree, includeDependencies, parseWithDiagnostics, type Diagnostic } from '@markup-carve/carve';
import { fileSystemResolver } from '@markup-carve/carve/node';
import { carveExtensions } from './citations.js';
import { joinChapters } from './chapters.js';
import { compileAst } from './compile.js';
import type { AstNode, CompileOptions, IncludeDiagnostic, ProjectManifest, ProjectOptions, PublishOptions } from './types.js';

export interface Project {
  document: AstNode;
  manifest: ProjectManifest;
  publish: PublishOptions;
  /** Include warnings, in chapter order. Never carries a resolver's raw text. */
  includeWarnings: IncludeDiagnostic[];
  /** Canonical paths of the files expansion read, de-duplicated. */
  includeDependencies: string[];
}

/**
 * The containment root for a project's includes, or undefined when includes are off.
 *
 * A relative `includeRoot` is refused rather than resolved: resolving it would
 * root containment at the process working directory (C2-N clauses of
 * `spec/0.2/includes.md` give the resolver an absolute root), so `..` would
 * root a build at the parent of whatever directory it happened to run in.
 */
function includeRoot(manifest: ProjectManifest, root: string, options: ProjectOptions): string | undefined {
  if (options.includes === false || manifest.includes === false) return undefined;
  const configured = manifest.includeRoot;
  if (configured === undefined) return root;
  if (typeof configured !== 'string' || !isAbsolute(configured)) throw new Error(`Project includeRoot must be an absolute path, got ${JSON.stringify(configured)}.`);
  if (!existsSync(configured) || !statSync(configured).isDirectory()) throw new Error(`Project includeRoot does not exist: ${configured}`);
  return configured;
}

type Located = { file?: string; line: number; column: number };

/**
 * The tree with every include node replaced by what it stands for: an expanded
 * include by its children, a refused one by its directive as literal text (the
 * HTML writer renders it the same way, C2-N include-unresolved). Positions in
 * included content name their file by the resolver id; it becomes an absolute path.
 */
function flattenIncludes(nodes: AstNode[], source: (file: string | undefined) => Buffer, absolute: (file: string | undefined) => string | undefined): AstNode[] {
  return nodes.flatMap((node): AstNode[] => {
    if (node.type === 'include') {
      if (Array.isArray(node.children)) return flattenIncludes(node.children, source, absolute);
      const pos = node.pos as { startOffset?: number; endOffset?: number; file?: string } | undefined;
      const text = pos && typeof pos.startOffset === 'number' && typeof pos.endOffset === 'number'
        ? source(pos.file).subarray(pos.startOffset, pos.endOffset).toString('utf8')
        : `{{ ${String(node.path ?? '')} }}`;
      return [{ type: 'paragraph', children: [{ type: 'text', value: text }], ...(pos ? { pos: relocate(pos, absolute) } : {}) }];
    }
    const copy: AstNode = { ...node };
    if (node.pos) copy.pos = relocate(node.pos as Record<string, unknown>, absolute);
    for (const key of Object.keys(copy)) {
      const value = copy[key];
      if (Array.isArray(value) && value.some((item) => item && typeof item === 'object' && typeof (item as AstNode).type === 'string')) copy[key] = flattenIncludes(value as AstNode[], source, absolute);
      else if (value && typeof value === 'object' && typeof (value as AstNode).type === 'string' && key !== 'pos') copy[key] = flattenIncludes([value as AstNode], source, absolute)[0];
    }
    return [copy];
  });
}

/** Names the file of every position by its absolute path. Includes stay nodes, whose children may hold what only a document may. */
function relocateAll(value: unknown, absolute: (file: string | undefined) => string | undefined): void {
  if (Array.isArray(value)) { for (const item of value) relocateAll(item, absolute); return; }
  if (value === null || typeof value !== 'object') return;
  const { pos, ...rest } = value as AstNode;
  if (pos && typeof pos === 'object') relocate(pos as Record<string, unknown>, absolute);
  for (const child of Object.values(rest)) relocateAll(child, absolute);
}

function relocate(pos: Record<string, unknown>, absolute: (file: string | undefined) => string | undefined): Record<string, unknown> {
  const file = absolute(typeof pos.file === 'string' ? pos.file : undefined);
  if (file !== undefined) pos.file = file;
  return pos;
}

/** The include warning a 0.2 parse diagnostic stands for, with the chain of include sites that reached it. */
function includeWarning(diagnostic: Diagnostic, document: AstNode, chapter: string, absolute: (file: string | undefined) => string | undefined): IncludeDiagnostic {
  const chain: AstNode[] = [];
  let node: AstNode | undefined = document;
  for (const segment of (diagnostic.path ?? '').split('/').slice(1)) {
    const next: unknown = node?.[segment] ?? (Array.isArray(node) ? node[Number(segment)] : undefined);
    node = next as AstNode | undefined;
    if (node && !Array.isArray(node) && node.type === 'include') chain.push(node);
  }
  const site = (include: AstNode | undefined): Located => {
    const pos = include?.pos as { startLine?: number; startColumn?: number; file?: string } | undefined;
    return { file: absolute(pos?.file) ?? chapter, line: pos?.startLine ?? 1, column: pos?.startColumn ?? 1 };
  };
  const own = site(chain.at(-1));
  const includedBy = chain.slice(0, -1).map(site);
  return { rule: diagnostic.code, message: diagnostic.message, line: own.line, column: own.column, file: own.file ?? chapter,
    ...(includedBy.length ? { includedBy } : {}) };
}

type ReadFile = Pick<Project, 'document' | 'includeWarnings' | 'includeDependencies'>;

/** Parses one source file and expands its includes. A `chapter` names its file in every position and has its includes replaced by their content. */
function readFile(path: string, extensions: ReturnType<typeof carveExtensions>, containment: string | undefined, resolver: ReturnType<typeof fileSystemResolver> | undefined, chapter: boolean): ReadFile {
  const source = readFileSync(path, 'utf8');
  const absolute = (file: string | undefined) => (file === undefined || containment === undefined ? undefined : resolve(containment, file));
  const buffers = new Map<string, Buffer>();
  const readSource = (file: string | undefined): Buffer => {
    const target = absolute(file) ?? path;
    let buffer = buffers.get(target);
    if (!buffer) {
      try { buffer = Buffer.from(target === path ? source : readFileSync(target, 'utf8')); } catch { buffer = Buffer.alloc(0); }
      buffers.set(target, buffer);
    }
    return buffer;
  };
  const parsed = parseWithDiagnostics(source, { extensions,
    ...(resolver && containment !== undefined ? { includes: { resolver, file: relative(containment, path) } } : {}) });
  const document = JSON.parse(encodeTree(parsed.tree)) as AstNode;
  // A warning carries the path the directive wrote and the engine's own
  // message, never the resolver's host path (C2-N include diagnostics).
  const includeWarnings = resolver ? parsed.diagnostics.filter((item) => item.code.startsWith('include-')).map((item) => includeWarning(item, document, path, absolute)) : [];
  const dependencies = resolver ? includeDependencies_(parsed.tree).flatMap((file) => absolute(file) ?? []) : [];
  if (chapter) document.children = flattenIncludes(document.children ?? [], readSource, (file) => absolute(file) ?? path);
  else relocateAll(document.children, absolute);
  return { document, includeWarnings, includeDependencies: [...new Set(dependencies)] };
}

/** A single source file with its includes expanded below its own directory. */
export function readDocument(path: string, options: PublishOptions & ProjectOptions = {}): ReadFile {
  const absolute = resolve(path); const root = dirname(absolute);
  const expand = options.includes !== false;
  return readFile(absolute, carveExtensions(options), expand ? root : undefined, expand ? fileSystemResolver(root) : undefined, false);
}

export function readProject(path: string, options: ProjectOptions = {}): Project {
  const absolute = resolve(path); const root = dirname(absolute);
  const manifest = parseYaml(readFileSync(absolute, 'utf8')) as ProjectManifest;
  if (manifest?.version !== 1 || !Array.isArray(manifest.chapters) || !manifest.chapters.every((item) => typeof item === 'string')) throw new Error('Project manifest requires version: 1 and a chapters string array.');
  const chapterPaths = manifest.chapters.map((chapter) => {
    const path = resolve(root, chapter); const local = relative(root, path);
    if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error(`Chapter must stay inside the project root: ${chapter}`);
    return path;
  });
  const containment = includeRoot(manifest, root, options);
  let resolver: ReturnType<typeof fileSystemResolver> | undefined;
  try {
    resolver = containment === undefined ? undefined : fileSystemResolver(containment);
  } catch (error) {
    throw new Error(`Project includeRoot: ${error instanceof Error ? error.message : String(error)}`);
  }
  const extensions = carveExtensions({ ...(manifest.publish ?? {}), assetRoot: root });
  const chapters = chapterPaths.map((chapter) => readFile(chapter, extensions, containment, resolver, true));
  const children = joinChapters(chapters.map((chapter) => chapter.document.children ?? []));
  const includeWarnings = chapters.flatMap((chapter) => chapter.includeWarnings);
  const includeDependencies = [...new Set(chapters.flatMap((chapter) => chapter.includeDependencies))];
  const declared = new Map(chapters.flatMap((chapter) => (chapter.document.extensions as Array<{ name: string }> | undefined) ?? []).map((item) => [item.name, item]));
  return { document: { type: 'document', astVersion: '3.0', ...(declared.size ? { extensions: [...declared.values()] } : {}), children }, manifest, publish: { ...(manifest.publish ?? {}), assetRoot: root, assetRoots: manifest.publish?.assetRoots ?? [...new Set([root, ...(containment === undefined ? [] : [containment])])] }, includeWarnings, includeDependencies };
}

function includeDependencies_(document: Parameters<typeof includeDependencies>[0]): string[] {
  return includeDependencies(document).flatMap((dependency) => (dependency.read && typeof dependency.file === 'string' ? [dependency.file] : []));
}

export function publishBundle(document: AstNode, publish: PublishOptions, compile: CompileOptions, directory: string) {
  const root = resolve(directory); const workDir = resolve(root, 'build'); mkdirSync(workDir, { recursive: true });
  const output = resolve(root, 'publication.pdf');
  const result = compileAst(document, publish, { ...compile, output, workDir, keepIntermediate: true });
  const tex = resolve(root, 'publication.tex'); copyFileSync(result.texPath, tex);
  const report = resolve(root, 'fidelity.json'); writeFileSync(report, `${JSON.stringify(result.report, null, 2)}\n`);
  const files = [output, tex, report, ...walkFiles(join(workDir, 'assets'))];
  const manifest = { schemaVersion: 1, files: files.map((file) => ({ path: relative(root, file), sha256: createHash('sha256').update(readFileSync(file)).digest('hex') })), quality: result.quality, commands: result.commands };
  writeFileSync(resolve(root, 'publication-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { ...result, bundlePath: root, manifest };
}

function walkFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((name) => { const path = join(directory, name); return statSync(path).isDirectory() ? walkFiles(path) : [path]; });
}

export function watchProject(path: string, rebuild: () => void, options: ProjectOptions = {}): () => void {
  const absolute = resolve(path); const root = dirname(absolute); let timer: NodeJS.Timeout | undefined;
  const watchers = new Map<string, FSWatcher>(); const included = new Set<string>();
  // Included files are rebuild inputs like the chapters that pull them in.
  // Only the targets that resolved can be watched: a refused one reaches the
  // host as the path the directive wrote, with no directory behind it, so
  // creating a missing target still needs a manual rebuild.
  const refresh = (): void => {
    const current = readProject(absolute, options);
    const files = new Set([absolute, ...current.manifest.chapters.map((chapter) => resolve(root, chapter)), ...current.includeDependencies]);
    // An include missing from the list may only be unreadable right now, so it stays watched.
    for (const file of current.includeDependencies) included.add(file);
    for (const [file, watcher] of watchers) if (!files.has(file) && !included.has(file)) { watcher.close(); watchers.delete(file); }
    for (const file of files) if (!watchers.has(file)) watchers.set(file, watch(file, changed));
  };
  const changed = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      // A project that does not read right now keeps its watchers; the rebuild reports why.
      try { refresh(); } catch { /* reported by the rebuild */ }
      rebuild();
    }, 100);
  };
  refresh();
  return () => { if (timer) clearTimeout(timer); for (const watcher of watchers.values()) watcher.close(); };
}
