/**
 * Normalize an MCP-supplied, root-relative directory scope to the `/` form
 * stored in the index. Absolute paths and traversal are rejected even though
 * this value is only a SQL filter: accepting them would make the tool contract
 * ambiguous and could silently select a different subtree than the caller meant.
 */
export function normalizePathPrefix(raw = ''): string {
  if (raw.includes('\0')) throw new Error('pathPrefix must not contain NUL');
  const value = raw.replace(/\\/g, '/');
  if (!value) return '';
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new Error('pathPrefix must be relative to the location root');
  }
  const parts = value.split('/').filter(Boolean);
  if (parts.some((part) => part === '.' || part === '..')) {
    throw new Error('pathPrefix must not contain . or .. segments');
  }
  return parts.join('/');
}

export interface PathScope {
  clause: string;
  params: string[];
}

/**
 * Match the directory row itself plus everything below `prefix/`. The upper
 * bound `prefix + "0"` works because `0` is the next ASCII character after
 * `/`. A BINARY range keeps the scope case-sensitive on every platform and
 * lets SQLite use the files(path) index instead of a post-LIMIT JS filter.
 */
export function pathScope(column: string, rawPrefix = ''): PathScope | null {
  const prefix = normalizePathPrefix(rawPrefix);
  if (!prefix) return null;
  return exactScope(column, prefix);
}

export function exactScope(column: string, prefix: string): PathScope {
  return {
    clause: `(${column} = ? OR (${column} >= ? AND ${column} < ?))`,
    params: [prefix, `${prefix}/`, `${prefix}0`],
  };
}

/** A burst often names both a folder and several of its children. Only
 * enumerate the outermost stale subtrees. These are exact index keys. */
export function topLevelPrefixes(paths: readonly string[]): string[] {
  const all = new Set(paths);
  return [...all].filter((p) => {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
      if (all.has(p.slice(0, i))) return false;
    }
    return true;
  });
}
