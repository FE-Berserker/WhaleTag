import type Database from 'better-sqlite3';
import type { IndexEntry } from '../shared/ipc-types';

type DB = InstanceType<typeof Database>;

export interface FileRow {
  path: string;
  name: string;
  is_dir: number;
  size: number;
  mtime: number;
  ext: string;
  tags: string;
  tag_list?: string | null;
  identity?: string | null;
}

// Old indexes remain searchable without a schema write. The first ingest
// adds nullable columns without inventing missing identities or tag lists.
// Recheck under the writer lock in case another process upgraded the DB.
const identityEnabled = new WeakSet<DB>();
export function hasIdentityColumn(db: DB): boolean {
  if (identityEnabled.has(db)) return true;
  const columns = db.pragma('table_info(files)') as { name: string }[];
  if (!columns.some((column) => column.name === 'identity')) return false;
  identityEnabled.add(db);
  return true;
}

const listEnabled = new WeakSet<DB>();
export function hasTagList(db: DB): boolean {
  if (listEnabled.has(db)) return true;
  const columns = db.pragma('table_info(files)') as { name: string }[];
  if (!columns.some((column) => column.name === 'tag_list')) return false;
  listEnabled.add(db);
  return true;
}

export function ensureSnapshotColumns(db: DB): void {
  if (hasIdentityColumn(db) && hasTagList(db)) return;
  db.transaction(() => {
    if (!hasIdentityColumn(db)) db.exec('ALTER TABLE files ADD COLUMN identity TEXT');
    if (!hasTagList(db)) db.exec('ALTER TABLE files ADD COLUMN tag_list TEXT');
  }).immediate();
  identityEnabled.add(db);
  listEnabled.add(db);
}

// Keep the FTS column and its token accelerator intact. A flattened string
// containing spaces needs a second, lossless representation for exact edits.
export function tagList(tags: readonly string[]): string | null {
  return tags.length > 1 || tags[0]?.includes(' ') ? JSON.stringify(tags) : null;
}

export function rowTags(row: Pick<FileRow, 'tags' | 'tag_list'>): string[] {
  if (row.tag_list == null) return row.tags.split(' ').filter(Boolean);
  const tags: unknown = JSON.parse(row.tag_list);
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) {
    throw new Error('Invalid indexed tags');
  }
  return tags.filter(Boolean) as string[];
}

/** Ambiguous legacy rows are readable, but require a real sidecar refresh
 * before their tag snapshots can authorize a collection write. */
export function needsSnapshot(db: DB): string {
  if (!hasIdentityColumn(db)) return '1';
  const legacy = hasTagList(db) ? 'tag_list IS NULL AND ' : '';
  return "(identity IS NULL OR identity = '' OR (" + legacy + "instr(tags, ' ') > 0))";
}

export function rowToEntry(r: FileRow): IndexEntry {
  return {
    path: r.path,
    name: r.name,
    isDir: r.is_dir === 1,
    size: r.size,
    mtime: r.mtime,
    ext: r.ext,
    tags: rowTags(r),
  };
}
