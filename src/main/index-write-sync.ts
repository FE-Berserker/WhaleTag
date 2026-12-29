import path from 'path';
import { existsSync, realpathSync } from 'fs';
import { request } from './index-worker-host';
import { isSameOrDescendantPath } from './path-fold';

/** One location's file/tag index state after a metadata or file write. */
export interface IndexWriteSync {
  rootPath: string;
  status: 'refreshed' | 'error';
  paths: number;
  error?: string;
}

export function fileIndexExists(rootPath: string): boolean {
  return existsSync(path.join(rootPath, '.whale', 'index.db'));
}

/**
 * Return the root-relative spelling used by the full index walk. The parent
 * is resolved, but the final name is not: linked files are indexed under the
 * link's own name and linked folders are never descended into.
 */
export function relativeIndexPath(root: string, target: string): string | null {
  const real = (value: string): string => {
    try {
      return realpathSync.native(value);
    } catch {
      return value;
    }
  };
  const resolvedTarget = path.join(real(path.dirname(target)), path.basename(target));
  for (const [resolvedRoot, candidate] of [
    [real(root), resolvedTarget],
    [root, target],
  ]) {
    if (!isSameOrDescendantPath(resolvedRoot, candidate)) continue;
    const rel = path.relative(resolvedRoot, candidate);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  return null;
}

/**
 * Re-check only the paths a write touched, and only where the user already
 * has an index. In particular this covers `.whale/wsd.json` writes, whose
 * filesystem events the directory watcher deliberately ignores.
 */
export async function syncIndexAfterWrite(
  touched: readonly string[],
  roots: readonly string[]
): Promise<IndexWriteSync[]> {
  const out: IndexWriteSync[] = [];
  if (touched.length === 0) return out;
  for (const rootPath of roots) {
    if (!fileIndexExists(rootPath)) continue;
    const rels: string[] = [];
    for (const target of touched) {
      const rel = relativeIndexPath(rootPath, target);
      if (rel) rels.push(rel);
    }
    if (rels.length === 0) continue;
    try {
      const result = await request('index:refreshPaths', { rootPath, paths: rels });
      if (result.incomplete) throw new Error('Index refresh could not read all affected paths or tags');
      out.push({ rootPath, status: 'refreshed', paths: rels.length });
    } catch (error) {
      console.warn(`[index] refresh after write failed for ${rootPath}:`, error);
      out.push({
        rootPath,
        status: 'error',
        paths: rels.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return out;
}
