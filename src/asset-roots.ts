import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PublishOptions } from './types.js';

/** The directories local images may load from: `assetRoots`, or the base directory alone. */
export function assetRoots(options: PublishOptions): string[] {
  for (const root of options.assetRoots ?? []) {
    if (!isAbsolute(root)) throw new Error(`Asset root must be an absolute path: ${root}`);
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Asset root is not a directory: ${root}`);
  }
  return options.assetRoots ?? [resolve(options.assetRoot ?? process.cwd())];
}

// What graphicx appends to a name it does not find as written.
const EXTENSIONS = ['', ...['pdf', 'png', 'jpg', 'jpeg', 'jbig2', 'jb2', 'mps', 'eps'].flatMap((name) => [`.${name}`, `.${name.toUpperCase()}`])];

/** Whether graphicx finds a readable file by appending an extension, such as `plot.svg.pdf` for `plot.svg`. */
export function hasConvertedFile(path: string, options: PublishOptions): boolean {
  const target = resolve(options.assetRoot ?? process.cwd(), path);
  // It does not look for EPS there.
  return EXTENSIONS.some((extension) => extension !== '' && !/eps/i.test(extension) && existsSync(target + extension));
}

/** Whether the path TeX will open lies inside one of the roots, symlinks followed. */
export function insideAssetRoots(path: string, options: PublishOptions): boolean {
  // TeX's file search expands a leading "~" and "$VAR" itself.
  if (/^[~$]/.test(path)) return false;
  const target = resolve(options.assetRoot ?? process.cwd(), path);
  const roots = assetRoots(options).map(realPath);
  // graphicx opens an existing file with a known extension as it is.
  const exact = EXTENSIONS.includes(extname(target)) && extname(target) !== '' && existsSync(target);
  return (exact ? [''] : EXTENSIONS).every((extension) => {
    const file = realPath(target + extension);
    return roots.some((root) => {
      const local = relative(root, file);
      return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
    });
  });
}

/** The real path, resolving the part that exists when the file itself does not. */
function realPath(path: string): string {
  try { return realpathSync(path); } catch { /* missing: resolve its directory */ }
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), relative(parent, path));
}
