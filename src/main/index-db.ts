import path from 'path';
import { existsSync, mkdirSync } from 'fs';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

/** A better-sqlite3 db instance (the default export is class+namespace merged,
 *  so use InstanceType to name the instance type unambiguously). */
type DB = InstanceType<typeof Database>;

// P0-2: this module must only be required from the index utilityProcess
// worker (`src/main/index-worker.ts`). Loading it directly in the Electron
// main process would bring the SQLite cache back onto the main event loop,
// defeating the entire migration. The `parentPort` check is the most
// reliable signal: utilityProcess children get a `ParentPort` instance; the
// main process gets `null` (Electron's `NodeJS.Process.parentPort` is a
// `ParentPort` if this is a UtilityProcess, `null` otherwise). Use a truthy
// check so both `null` and a hypothetical `undefined` are caught.
//
// Gated on NODE_ENV === 'production' so unit tests (which import this
// module directly via ts-node) and dev mode both still work. In a packaged
// build, webpack replaces `process.env.NODE_ENV` with the literal string
// `'production'`, so the check is always on in shipped binaries.
if (
  !process.parentPort &&
  process.env.NODE_ENV === 'production'
) {
  throw new Error(
    'index-db.ts must be required from the index utilityProcess worker ' +
      '("src/main/index-worker.ts"), not the Electron main process. ' +
      'Use `request()` from "./index-worker-host" instead of importing ' +
      'this module directly.'
  );
}
import { META_DIR } from '../shared/whale-meta';
import { assertRealMetaPath, metaDirRedirect, metaPathIsReal } from './meta-dir';
import type { CollectionReport } from './indexer';
import type { AdvancedSearchCursor, AdvancedSearchPage, IndexEntry, FulltextHit } from '../shared/ipc-types';
import { checkedAdvancedSearchSort, type AdvancedSearchSort, type SearchQuery } from '../shared/search-query';

/**
 * Per-root SQLite search index at `<root>/.whale/index.db`. Replaces the old
 * `wsi.json` (files table + `files_fts`) and `wsft.jsonl` (`fulltext_fts`).
 *
 * FTS5 with the **trigram** tokenizer gives substring + near-fuzzy filename/
 * tag matching in O(matches) instead of the old O(N) Fuse.js scan; structured
 * filters (ext/size/mtime/tags) run as SQL `WHERE`. Both are far faster than
 * the JSON/JSONL line-scan they replace and need no full in-memory load. See
 * plan §6.6 P2.
 *
 * `better-sqlite3` is synchronous; all of this runs inside the index utility
 * process, never on the Electron main thread, and inside short transactions.
 * DB handles are cached per root (open once, reused).
 */

const INDEX_DB_FILE = 'index.db';
const QUERY_LIMIT = 50;
const ADV_LIMIT = 300;
/**
 * Rows committed per ingest transaction. Each batch is one short synchronous
 * transaction; `ingestFiles`/`insertFulltext`/`deleteFulltextPaths` yield to
 * the event loop between batches so a 100k-file rebuild doesn't freeze the
 * Electron main process
 * (every window, every IPC) inside one giant transaction.
 */
const INGEST_BATCH = 1000;

function dbPath(rootPath: string): string {
  return path.join(rootPath, META_DIR, INDEX_DB_FILE);
}

/**
 * Refuses an index that would be reached through a link. `<root>/.whale` is the
 * app's folder inside the user's, and a junction there would send every index
 * write — into another disk, or into a read-only location — and every read to
 * somebody else's file (meta-dir.ts). The worker has no allowed roots of its
 * own, so this is the only confinement the database gets; it is checked where
 * the file is opened, and no query or ingest can skip that.
 */
function assertIndexIsReal(rootPath: string): void {
  assertRealMetaPath(rootPath, dbPath(rootPath));
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_dir INTEGER NOT NULL,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    ext TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '',
    identity TEXT
  );
  -- Both ordered searches (the 1-2 char LIKE branch and advancedQuery) end in
  -- ORDER BY is_dir DESC, name LIMIT ?, which without an index is a full scan
  -- plus a temp B-tree sort: 7.4 ms on 200k rows, 10.0 ms with an ext filter,
  -- 8.1 ms with a name LIKE -- and advanced search runs on every keystroke.
  -- The DESC is the whole point: SQLite only drops the sort when the index
  -- direction matches every ORDER BY term, and an ascending (is_dir, name)
  -- index made it 2.8x SLOWER (20.4 ms, "USE TEMP B-TREE FOR LAST TERM OF
  -- ORDER BY") because the planner walked the index and still sorted. With
  -- (is_dir DESC, name) the plan is a bare index scan: 0.125 / 0.133 / 1.818 ms.
  -- Cost: ~42 ms once when an existing 200k-row index is first opened (SCHEMA
  -- runs on every getDb), and ~2.1 us per ingested row (50k rows: 92 -> 198 ms).
  -- advancedQuery ends in ORDER BY is_dir DESC, name, rowid: the trailing
  -- rowid only fixes the order of same-named entries (it is the index's own
  -- order for equal keys) and leaves these plans untouched.
  CREATE INDEX IF NOT EXISTS files_dir_name ON files (is_dir DESC, name);
  CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
    name, path, tags, content='files', tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
    INSERT INTO files_fts(rowid, name, path, tags)
      VALUES (new.rowid, new.name, new.path, new.tags);
  END;
  CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, name, path, tags)
      VALUES ('delete', old.rowid, old.name, old.path, old.tags);
  END;
  CREATE TRIGGER IF NOT EXISTS files_au AFTER UPDATE ON files BEGIN
    INSERT INTO files_fts(files_fts, rowid, name, path, tags)
      VALUES ('delete', old.rowid, old.name, old.path, old.tags);
    INSERT INTO files_fts(rowid, name, path, tags)
      VALUES (new.rowid, new.name, new.path, new.tags);
  END;
  CREATE VIRTUAL TABLE IF NOT EXISTS fulltext_fts USING fts5(
    path, name, mtime UNINDEXED, content
  );
  -- P3-20: what each fulltext row was built from, besides its mtime. mtime
  -- alone misses "rewritten in place with the mtime kept" (tools that
  -- preserve timestamps, a same-millisecond overwrite), after which the
  -- incremental rebuild kept serving the stale text. A plain table beside
  -- the virtual one: FTS5 tables cannot be ALTERed to gain a column. Every
  -- row is written and removed in the same transaction as its fulltext row.
  CREATE TABLE IF NOT EXISTS fulltext_sig (
    path TEXT PRIMARY KEY,
    size INTEGER NOT NULL
  );
  -- P3-4: cache of EXIF GPS extraction results so reopening a directory
  -- doesn't re-decode every image. Keyed by absolute path. status is "ok"
  -- (file has GPS) or "none" (no GPS data, definitively — i.e. a
  -- re-extraction attempt would not yield a different result). tried_at
  -- is a millisecond epoch for LRU eviction / debugging; not consulted
  -- by the read path (MVP trusts the cache until the user clicks refresh).
  CREATE TABLE IF NOT EXISTS exif_processed (
    path TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('ok', 'none')),
    lat REAL,
    lng REAL,
    tried_at INTEGER NOT NULL
  );
  -- P2-2: per-root derived counters so the readiness poll (indexStatus) is
  -- O(1) instead of a SELECT count(*) full scan on a large index. Only
  -- files_count is maintained today (set to the walked entry count at the
  -- end of every ingest); other keys are reserved.
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
`;

interface FileRow {
  path: string;
  name: string;
  is_dir: number;
  size: number;
  mtime: number;
  ext: string;
  tags: string;
  identity?: string | null;
}

interface FulltextRecord {
  /** Path relative to root, '/'-separated (portable). */
  path: string;
  name: string;
  mtime: number;
  /** Source file size in bytes — second half of the unchanged-file check. */
  size: number;
  content: string;
}

/** What an existing fulltext row was built from. `size` is null for rows that
 *  predate the signature table: they are trusted on their mtime alone (a
 *  forced re-extraction of every indexed file after an upgrade would be a
 *  silent full rebuild). */
export interface FulltextSignature {
  mtime: number;
  size: number | null;
}

const openDbs = new Map<string, DB>();

// PRAGMA data_version only detects commits by *other* connections. Retire this
// connection's token after each files commit, before yielding between batches.
// Metadata, EXIF and full-text writes do not change the advanced-search order.
const filesRevision = new WeakMap<DB, string>();

// Old indexes remain searchable without a schema write. The first ingest
// adds a nullable column only; untouched rows have no verifiable identity
// until the walker actually visits them. Recheck under the writer lock in
// case another process upgraded this location concurrently.
const identityEnabled = new WeakSet<DB>();
function hasIdentityColumn(db: DB): boolean {
  if (identityEnabled.has(db)) return true;
  const columns = db.pragma('table_info(files)') as { name: string }[];
  if (!columns.some((column) => column.name === 'identity')) return false;
  identityEnabled.add(db);
  return true;
}

function ensureIdentityColumn(db: DB): void {
  if (hasIdentityColumn(db)) return;
  db.transaction(() => {
    if (!hasIdentityColumn(db)) db.exec('ALTER TABLE files ADD COLUMN identity TEXT');
  }).immediate();
  identityEnabled.add(db);
}

/** Opens (creating if needed) and caches the index db for `rootPath`.
 *  Throws `MetaDirRedirectedError` when `.whale` (or the db file) is a link. */
function getDb(rootPath: string): DB {
  let db = openDbs.get(rootPath);
  if (!db) {
    assertIndexIsReal(rootPath);
    db = new Database(dbPath(rootPath));
    db.pragma('journal_mode = WAL');
    // index.db is a rebuildable cache of the indexed files. Under WAL,
    // NORMAL can lose only the commits since the last checkpoint after a
    // power loss (the next scan re-ingests them); FULL would fsync on every
    // batch commit and each per-file EXIF write for data nobody keeps a
    // single copy of.
    db.pragma('synchronous = NORMAL');
    db.exec(SCHEMA);
    openDbs.set(rootPath, db);
  }
  return db;
}

/** Closes one root's db (e.g. when its location is removed). */
export function closeDb(rootPath: string): void {
  const db = openDbs.get(rootPath);
  if (db) {
    db.close();
    openDbs.delete(rootPath);
  }
}

/** Closes every open db (call on app shutdown). */
export function closeAllDbs(): void {
  for (const db of openDbs.values()) db.close();
  openDbs.clear();
}

// P2-3: prepared-statement cache. Compiling a statement (`db.prepare`) walks
// SQLite's parser/planner; doing it on every keystroke of an as-you-type
// search is pure waste. Statements are connection-bound, so the cache is
// keyed by DB instance (WeakMap → entries are reclaimed automatically when a
// closed db is GC'd, and a reopened db gets a fresh cache with no stale
// statements). `advancedQuery` builds its SQL per filter shape, but the same
// shape repeats across keystrokes → the cache hits on everything but the
// param values (which are bound at `.all()` time, not prepare time).
type PreparedStatement = Database.Statement<unknown[], unknown>;
const stmtCache = new WeakMap<DB, Map<string, PreparedStatement>>();

/** Returns a cached `Statement` for `sql` on `db`, preparing it on first use. */
function prepareCached(db: DB, sql: string): PreparedStatement {
  let bySql = stmtCache.get(db);
  if (!bySql) {
    bySql = new Map();
    stmtCache.set(db, bySql);
  }
  let stmt = bySql.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    bySql.set(sql, stmt);
  }
  return stmt;
}

// P2-2: O(1) file count via `meta.files_count` (maintained at the end of every
// `ingestFiles`). For dbs created before this counter existed, fall back to a
// one-time `count(*)` and cache the result so subsequent readiness polls are
// O(1) — the expensive scan runs at most once per root, ever.
function getFileCount(db: DB): number {
  const row = prepareCached(db, "SELECT value FROM meta WHERE key = 'files_count'").get() as
    | { value: number }
    | undefined;
  if (row !== undefined) return row.value;
  const r = prepareCached(db, 'SELECT count(*) AS c FROM files').get() as { c: number };
  prepareCached(
    db,
    `INSERT INTO meta(key, value) VALUES('files_count', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(r.c);
  return r.c;
}

function rowToEntry(r: FileRow): IndexEntry {
  return {
    path: r.path,
    name: r.name,
    isDir: r.is_dir === 1,
    size: r.size,
    mtime: r.mtime,
    ext: r.ext,
    tags: r.tags ? r.tags.split(' ').filter(Boolean) : [],
  };
}

/** Wraps a query string as an FTS5 phrase (matches a contiguous substring). */
function ftsPhrase(q: string): string {
  return `"${q.replace(/"/g, '""')}"`;
}

/**
 * Match expression for the trigram-indexed `files_fts` (name / path / tags).
 *
 * A trigram phrase matches one contiguous run of characters, the space
 * included, so a multi-word query wrapped as a single phrase found only names
 * holding exactly that run: `quarterly report` missed
 * `quarterly-report-2024.pdf`, and `report 2024` found nothing at all. Words
 * separated by whitespace are matched as words instead — each must appear
 * somewhere in the row (AND), in any order, across separators, and across
 * columns (one word in the name, another in the tags).
 *
 * A word too short for a trigram (under 3 characters, a 2-character CJK word
 * for instance) has no trigram to match. A query containing one keeps the
 * single-phrase form, which is exactly what it matched before.
 */
function ftsWords(q: string): string {
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.some((word) => Array.from(word).length < 3)) {
    return ftsPhrase(q);
  }
  return words.map((word) => ftsPhrase(word)).join(' AND ');
}

/** Escapes `%`/`_`/`\` for a LIKE pattern used with `ESCAPE '\'`. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Returns control to the event loop so other IPC / UI work can run. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

type PriorRow = Pick<FileRow, 'path' | 'mtime' | 'size' | 'tags' | 'identity'>;

/** An atomic replacement can preserve mtime, size and tags. Prefix the
 * identity ahead of the free-form tags so the two cannot alias. */
function signature(mtime: number, size: number, tags: string, identity?: string | null): string {
  return `${identity ? '@' + identity + '|' : ''}${mtime}|${size}|${tags}`;
}

function filesSignature(e: IndexEntry): string {
  // An unreadable sidecar gives us a partial tag view; it can never match a
  // stored signature, so the row is always visited (and its stored tags kept
  // by the upsert below) instead of being skipped as "unchanged".
  if (e.tagsUnreadable) return 'unreadable';
  return signature(e.mtime, e.size, (e.tags ?? []).join(' '), e.identity);
}

function priorSql(db: DB): string {
  return `SELECT path, mtime, size, tags${hasIdentityColumn(db) ? ', identity' : ''} FROM files`;
}

/** Existing files rows as Map<path, signature> — the "prior" state ingestFiles
 *  compares against to skip unchanged upserts. Mirrors `fulltextPrior`. Returns
 *  an empty map when the db doesn't exist yet (first index of this root). */
export function filesPrior(rootPath: string): Map<string, string> {
  if (!existsSync(dbPath(rootPath))) return new Map();
  const db = getDb(rootPath);
  const rows = db.prepare(priorSql(db)).all() as PriorRow[];
  const m = new Map<string, string>();
  for (const r of rows) m.set(r.path, signature(r.mtime, r.size, r.tags, r.identity));
  return m;
}

/** Read prior signatures only for paths in a targeted watcher burst. Batches
 * stay below SQLite's common 999-variable limit and use the files.path primary
 * key instead of materialising every row in the location. */
export function filesPriorForPaths(
  rootPath: string,
  paths: readonly string[]
): Map<string, string> {
  const m = new Map<string, string>();
  const uniquePaths = [...new Set(paths)];
  if (uniquePaths.length === 0 || !existsSync(dbPath(rootPath))) return m;
  const db = getDb(rootPath);
  for (let offset = 0; offset < uniquePaths.length; offset += 900) {
    const batch = uniquePaths.slice(offset, offset + 900);
    const placeholders = batch.map(() => '?').join(',');
    const sql = `${priorSql(db)} WHERE path IN (${placeholders})`;
    // Cache only the fixed full-width statement. Caching every variable-width
    // tail would retain up to 900 SQL shapes per open DB; a one-off tail is
    // cheaper to prepare and release, matching the old filesPrior behaviour.
    const statement = batch.length === 900 ? prepareCached(db, sql) : db.prepare(sql);
    const rows = statement.all(...batch) as PriorRow[];
    for (const r of rows) m.set(r.path, signature(r.mtime, r.size, r.tags, r.identity));
  }
  return m;
}

/**
 * Incrementally upserts `entries` (the full current set for the root) into the
 * files index, and deletes any file no longer present. FTS stays in sync via
 * the triggers.
 *
 * Incremental (docs/15 P0-1): rows whose identity, mtime, size and tags are
 * unchanged since the last build are skipped entirely. `ON CONFLICT DO UPDATE`
 * always runs the UPDATE branch — which fires the `files_au` trigger (an FTS
 * delete+insert) — even for byte-identical rows, so a no-op re-index of a
 * 100k-file root used to pay 100k FTS delete+inserts. Now only changed/new rows
 * are upserted and only removed rows are deleted (mirrors the fulltext side's
 * `fulltextPrior` skip). `cur_paths` temp table is gone — `seen` is tracked in
 * JS and `removed` = prior paths not walked this run.
 *
 * The work is split into `INGEST_BATCH`-sized transactions with an event-loop
 * yield between each, so the synchronous better-sqlite3 calls never block the
 * worker for long. A 100k-file rebuild becomes many sub-10ms hiccups instead of
 * one multi-second freeze. The index is a rebuildable cache, so the loss of
 * single-transaction atomicity is acceptable.
 */
/** True when `target` sits inside (or equals) one of the unreadable paths. */
function isUnderAnyUnreadable(target: string, unreadable: string[]): boolean {
  for (const dir of unreadable) {
    if (target === dir) return true;
    const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
    if (target.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * The upsert half shared by `ingestFiles` and `ingestTouchedPaths`: writes the
 * rows that actually changed, `INGEST_BATCH` per transaction with an
 * event-loop yield between batches (see `ingestFiles`). Reports
 * `(writtenInThisBatch, totalToWrite)` after each batch.
 *
 * `tagsUnreadable` rows keep the tags already stored (`@keep_tags`): the walk
 * could not read the sidecar, which is no reason to forget what it said.
 */
async function upsertEntries(
  db: DB,
  changed: readonly IndexEntry[],
  onProgress?: (written: number, total: number) => void
): Promise<void> {
  const upsert = prepareCached(
    db,
    `INSERT INTO files (path, name, is_dir, size, mtime, ext, tags, identity)
     VALUES (@path, @name, @is_dir, @size, @mtime, @ext, @tags, @identity)
     ON CONFLICT(path) DO UPDATE SET
       name=excluded.name, is_dir=excluded.is_dir, size=excluded.size,
       mtime=excluded.mtime, ext=excluded.ext, identity=excluded.identity,
       tags=CASE WHEN @keep_tags THEN files.tags ELSE excluded.tags END`
  );
  const upsertBatch = db.transaction((rows: readonly IndexEntry[]) => {
    for (const e of rows) {
      upsert.run({
        path: e.path,
        name: e.name,
        is_dir: e.isDir ? 1 : 0,
        size: e.size,
        mtime: e.mtime,
        ext: e.ext,
        tags: (e.tags ?? []).join(' '),
        // Kept tags may belong to a previous occupant. Do not associate
        // them with the current object for editing until a complete read.
        identity: e.tagsUnreadable ? null : e.identity ?? null,
        keep_tags: e.tagsUnreadable ? 1 : 0,
      });
    }
  });
  for (let i = 0; i < changed.length; i += INGEST_BATCH) {
    upsertBatch(changed.slice(i, i + INGEST_BATCH));
    filesRevision.delete(db);
    onProgress?.(Math.min(INGEST_BATCH, changed.length - i), changed.length);
    await yieldToEventLoop();
  }
}

export async function ingestFiles(
  rootPath: string,
  entries: IndexEntry[],
  onProgress?: (done: number, total: number) => void,
  options: { complete?: boolean; unreadable?: string[] } = {}
): Promise<void> {
  // `complete === false` means the walk could not read part of the tree
  // (EPERM/EACCES on a subdirectory). Entries missing from `entries` may
  // still exist on disk, so dropping their rows would erase a whole subtree
  // from the index on a transient error — keep them until a complete walk.
  const complete = options.complete !== false;
  // On a new location the first build may precede any sidecar or thumbnail.
  // Only create this one child, never the location itself if it went offline.
  // getDb rechecks the metadata path after a competing creator wins.
  const meta = path.join(rootPath, META_DIR);
  if (!openDbs.has(rootPath) && !existsSync(meta)) {
    assertIndexIsReal(rootPath);
    try {
      mkdirSync(meta);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const db = getDb(rootPath);

  ensureIdentityColumn(db);
  const prior = filesPrior(rootPath);
  const seen = new Set<string>();
  const changed: IndexEntry[] = [];
  for (const e of entries) {
    seen.add(e.path);
    const prevSig = prior.get(e.path);
    if (prevSig !== undefined && prevSig === filesSignature(e)) continue;
    changed.push(e);
  }

  // Drop rows for files no longer on disk (in the db but not walked this run).
  const removed: string[] = [];
  for (const p of prior.keys()) if (!seen.has(p)) removed.push(p);
  // A partial walk must not drop the subtree it could not read — but it CAN
  // still drop everything else. The old all-or-nothing gate meant one
  // permanently unreadable directory (a root-owned folder, a disconnected
  // junction) froze the delete pass FOREVER: files deleted elsewhere stayed in
  // the index and kept matching searches. Keep exactly the rows under the
  // unreadable paths and delete the rest.
  const unreadable = options.unreadable ?? [];
  // Stored paths are root-relative; the walker reports unreadable directories
  // as absolute paths. Resolve before comparing or the filter never matches
  // and every row under an unreadable subtree would be deleted anyway.
  //
  // An incomplete walk with NO unreadable report (legacy callers) keeps every
  // row: without knowing which subtree failed, "everything else vanished" is
  // not evidence of deletion.
  const toDelete =
    complete || unreadable.length === 0
      ? complete
        ? removed
        : []
      : removed.filter(
          (p) => !isUnderAnyUnreadable(path.resolve(rootPath, p), unreadable)
        );

  // docs/04 §10 progress: one counter across the delete + upsert loops; the
  // worker throttles the events, so reporting every batch is fine.
  const total = toDelete.length + changed.length;
  let done = 0;

  const delStmt = db.prepare('DELETE FROM files WHERE path = ?');
  const delBatch = db.transaction((paths: string[]) => {
    let deleted = 0;
    for (const p of paths) deleted += delStmt.run(p).changes;
    return deleted;
  });
  for (let i = 0; i < toDelete.length; i += INGEST_BATCH) {
    if (delBatch(toDelete.slice(i, i + INGEST_BATCH))) filesRevision.delete(db);
    done += Math.min(INGEST_BATCH, toDelete.length - i);
    onProgress?.(done, total);
    await yieldToEventLoop();
  }

  // Already filtered against `prior` above; the shared helper batches it.
  await upsertEntries(db, changed, (written) => {
    onProgress?.(done + written, total);
  });

  // P2-2: the files table now holds exactly `seen` (every current entry —
  // unchanged rows stay, changed/new are upserted, removed are deleted), so
  // cache that count for O(1) readiness polls. Self-healing: every ingest
  // rewrites it, so any drift is corrected on the next walk. When the walk
  // was incomplete the delete pass was skipped, so recount instead of
  // trusting `seen.size`.
  let fileCount = seen.size;
  if (!complete) {
    const row = db.prepare('SELECT COUNT(*) AS c FROM files').get() as { c: number };
    fileCount = row.c;
  }
  prepareCached(
    db,
    `INSERT INTO meta(key, value) VALUES('files_count', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(fileCount);
}

/** The part of `indexer.TouchReport` the ingester reads. Declared here as a
 *  plain shape so the store does not have to import the walker. */
export interface TouchedPaths {
  entries: readonly IndexEntry[];
  replaced: readonly string[];
  removed: readonly string[];
  unreadable: readonly string[];
}

/**
 * Targeted counterpart of {@link ingestFiles}, fed by
 * `indexer.buildTouchReport`: applies what one directory-watcher burst
 * touched instead of walking the whole location again.
 *
 * Every row at or under a `removed` or `replaced` prefix is dropped — except
 * under an `unreadable` path, whose rows stay exactly as with an incomplete
 * walk — and the fresh entries are upserted with the same signature skip as
 * `ingestFiles` (FTS follows through the triggers). A touched directory that
 * could only partly be listed therefore keeps the rows of the part it could
 * not read and refreshes the rest.
 */
export async function ingestTouchedPaths(
  rootPath: string,
  report: TouchedPaths
): Promise<void> {
  const db = getDb(rootPath);
  ensureIdentityColumn(db);
  const unreadable = report.unreadable.map((p) => path.resolve(p));
  const delStmt = db.prepare('DELETE FROM files WHERE path = ?');
  const selectAtOrUnder = db.prepare(
    "SELECT path FROM files WHERE path = ? OR path LIKE ? ESCAPE '\\'"
  );
  const purge = db.transaction((prefixes: readonly string[]) => {
    let deleted = 0;
    for (const prefix of prefixes) {
      const rows = selectAtOrUnder.all(prefix, `${escapeLike(prefix)}/%`) as {
        path: string;
      }[];
      for (const { path: stale } of rows) {
        if (isUnderAnyUnreadable(path.resolve(rootPath, stale), unreadable)) continue;
        deleted += delStmt.run(stale).changes;
      }
    }
    return deleted;
  });
  // The watcher caps a targeted burst, so the stale set is small: one
  // transaction keeps "drop stale, insert fresh" from being seen half-way.
  if (purge([...report.removed, ...report.replaced])) filesRevision.delete(db);

  // Read AFTER the purge: the rows of a replaced subtree are gone, so every
  // entry under it is new; touched files keep their signature skip.
  const prior = filesPriorForPaths(
    rootPath,
    report.entries.map((entry) => entry.path)
  );
  const changed: IndexEntry[] = [];
  for (const e of report.entries) {
    const prevSig = prior.get(e.path);
    if (prevSig !== undefined && prevSig === filesSignature(e)) continue;
    changed.push(e);
  }
  await upsertEntries(db, changed);

  // A touch never sees the whole root, so the cached count is recounted
  // instead of derived (`ingestFiles` derives it from what it walked).
  const row = db.prepare('SELECT COUNT(*) AS c FROM files').get() as { c: number };
  prepareCached(
    db,
    `INSERT INTO meta(key, value) VALUES('files_count', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(row.c);
}

const UNIDENTIFIED = "(identity IS NULL OR identity = '')";

/** Only inspect existing, unidentified rows of one collection page. The
 * ordinary refresh operation accepts a blanket marker and recursive paths,
 * neither of which is meaningful here. Do not create or migrate a database
 * merely to discover that there is nothing to refresh. */
export function collectionCandidates(rootPath: string, paths: readonly string[]): string[] {
  if (paths.length > ADV_LIMIT || paths.includes('')) throw new Error('Invalid collection page');
  if (!paths.length || !existsSync(dbPath(rootPath))) return [];
  assertIndexIsReal(rootPath);
  const db = getDb(rootPath);
  const pending = hasIdentityColumn(db) ? ` AND ${UNIDENTIFIED}` : '';
  const rows = db.prepare(`SELECT path FROM files WHERE path IN (${paths.map(() => '?').join(',')})${pending}`)
    .all(...paths) as { path: string }[];
  return rows.map(({ path }) => path);
}

/** Never patch the identity onto a stale snapshot. Replace all searchable
 * fields atomically, conditional on the row still having no identity. This
 * protects a newer walk in another process during the filesystem reads.
 * A vanished directory invalidates only its own row in this bounded pass. */
export function ingestCollectionPaths(
  rootPath: string,
  { entries, removed, unreadable, conflicts }: CollectionReport
): { count: number; changed: boolean; incomplete?: boolean; conflicts?: string[] } {
  let count = 0;
  let deleted = 0;
  if (entries.length || removed.length) {
    if (!existsSync(dbPath(rootPath))) return { count, changed: false, incomplete: true };
    assertIndexIsReal(rootPath);
    const db = getDb(rootPath);
    ensureIdentityColumn(db);
    const update = prepareCached(db, `UPDATE files SET name=?, is_dir=?, size=?, mtime=?, ext=?, tags=?, identity=?
      WHERE path=? AND ${UNIDENTIFIED}`);
    const remove = prepareCached(db, `DELETE FROM files WHERE path=? AND ${UNIDENTIFIED}`);
    db.transaction(() => {
      for (const e of entries) {
        if (!e.identity || e.tagsUnreadable) continue;
        count += update.run(e.name, e.isDir ? 1 : 0, e.size, e.mtime, e.ext,
          e.tags.join(' '), e.identity, e.path).changes;
      }
      for (const rel of removed) deleted += remove.run(rel).changes;
      if (deleted) {
        prepareCached(db, "UPDATE meta SET value = MAX(0, value - ?) WHERE key = 'files_count'").run(deleted);
      }
    })();
    if (count || deleted) filesRevision.delete(db);
  }
  return {
    count, changed: count > 0 || deleted > 0,
    ...(unreadable.length || conflicts.length ? { incomplete: true } : {}),
    ...(conflicts.length ? { conflicts } : {}),
  };
}

/**
 * Normalize an MCP-supplied, root-relative directory scope to the `/` form
 * stored in the index. Absolute paths and traversal are rejected even though
 * this value is only a SQL filter: accepting them would make the tool contract
 * ambiguous and could silently select a different subtree than the caller meant.
 */
function normalizePathPrefix(raw = ''): string {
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

interface PathScope {
  clause: string;
  params: string[];
}

/**
 * Match the directory row itself plus everything below `prefix/`. The upper
 * bound `prefix + "0"` works because `0` is the next ASCII character after
 * `/`. A BINARY range keeps the scope case-sensitive on every platform and
 * lets SQLite use the files(path) index instead of a post-LIMIT JS filter.
 */
function pathScope(column: string, rawPrefix = ''): PathScope | null {
  const prefix = normalizePathPrefix(rawPrefix);
  if (!prefix) return null;
  return {
    clause: `(${column} = ? OR (${column} >= ? AND ${column} < ?))`,
    params: [prefix, `${prefix}/`, `${prefix}0`],
  };
}

/** Filename/path/tags fuzzy search via FTS5 trigram (>=3 chars) or LIKE (<3). */
export function queryFiles(rootPath: string, q: string, pathPrefix = ''): IndexEntry[] {
  // Validate before the empty-query short-circuit or opening/creating the DB.
  normalizePathPrefix(pathPrefix);
  const term = q.trim();
  if (!term) return [];
  const db = getDb(rootPath);
  let rows: FileRow[];
  if (term.length >= 3) {
    const scope = pathScope('f.path', pathPrefix);
    rows = prepareCached(
      db,
      `SELECT f.* FROM files_fts
         JOIN files f ON f.rowid = files_fts.rowid
         WHERE files_fts MATCH ? ${scope ? `AND ${scope.clause}` : ''}
         ORDER BY rank LIMIT ?`
    ).all(ftsWords(term), ...(scope?.params ?? []), QUERY_LIMIT) as FileRow[];
  } else {
    // Escape the LIKE wildcards too: without this a one/two-character term
    // like `%`, `_` or a path fragment containing them matched every row.
    const like = `%${escapeLike(term)}%`;
    const scope = pathScope('path', pathPrefix);
    rows = prepareCached(
      db,
      `SELECT * FROM files
         WHERE (name LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')
         ${scope ? `AND ${scope.clause}` : ''}
         ORDER BY is_dir DESC, name LIMIT ?`
    ).all(like, like, ...(scope?.params ?? []), QUERY_LIMIT) as FileRow[];
  }
  return rows.map(rowToEntry);
}

// ---------------------------------------------------------------------------
// Tag index for advanced search
// ---------------------------------------------------------------------------

/** Layout version of the tag index. Bump it when the table or a trigger body
 *  below changes: an index storing another version is rebuilt from `files`
 *  (the old triggers then need a `DROP TRIGGER IF EXISTS` in front of the
 *  `CREATE TRIGGER IF NOT EXISTS` here, which alone never replaces one). */
const TAG_INDEX_VERSION = 1;
const TAG_INDEX_BUILT_KEY = 'tag_index_built';

/**
 * Widest candidate set a tag search may be driven from the tag index with.
 *
 * Driving costs about 0.4 us per candidate (one `files` lookup by path, plus
 * the final sort) whatever the index size. The scan it replaces walks the
 * whole ordering index when matches are sparse and stops early when they are
 * not. Measured on 200k rows through `advancedQuery`: 100 candidates 53 ms ->
 * 0.11 ms, 2 000: 6.1 -> 1.0 ms, 4 000: 3.2 -> 1.9 ms. Forced past the limit,
 * driving cost 3.3 ms for 8 000 candidates where the scan takes 1.8, and
 * 14.6 ms for 40 000 where it takes 0.4. Up to 4 000 the index loses at most
 * about 0.8 ms against the scan's best case (0.27 us per candidate: the
 * matches sit at the front of the ordering) and saves up to 50 ms against its
 * worst.
 */
const TAG_DRIVE_LIMIT = 4000;

/**
 * `WITH RECURSIVE` select over the space-separated tokens of a `files.tags`
 * expression. `rest` is the unread tail and `token` the token that starts it;
 * the seed row's token is NULL and empty tokens are dropped, so this is the
 * split `rowToEntry` does (`tags.split(' ').filter(Boolean)`).
 *
 * @param srcPath SQL expression for the owning path, carried through unchanged
 * @param srcTags SQL expression for the stored tags string
 * @param select final projection over `split(path, rest, token)`
 * @param from optional tail of the seed row's SELECT (`FROM files WHERE ...`)
 */
function tagSplitSql(srcPath: string, srcTags: string, select: string, from = ''): string {
  return `WITH RECURSIVE split(path, rest, token) AS (
      SELECT ${srcPath}, ${srcTags}, NULL${from}
      UNION ALL
      SELECT path,
             CASE WHEN instr(rest, ' ') > 0 THEN substr(rest, instr(rest, ' ') + 1) ELSE NULL END,
             CASE WHEN instr(rest, ' ') > 0 THEN substr(rest, 1, instr(rest, ' ') - 1) ELSE rest END
      FROM split WHERE rest IS NOT NULL AND rest != ''
    )
    SELECT ${select} FROM split WHERE token IS NOT NULL AND token != ''`;
}

/**
 * One `(tag, path)` row per token of `files.tags`, maintained by triggers like
 * the trigram FTS table. `files.tags` is a single string, so "has tag T" was a
 * padded LIKE evaluated on every row of the scan; here it is a primary-key
 * search.
 *
 * NOCASE folds the 26 ASCII letters and nothing else — exactly what LIKE folds
 * — so `tag = 'WORK'` finds the row stored as `work` whenever
 * `(' ' || tags || ' ') LIKE '% WORK %'` would. The tag predicate stays in the
 * driven query as the arbiter (see `tagDrive`); this table only narrows.
 *
 * No index on `path`: the triggers remove a path's rows through the primary
 * key by re-splitting the OLD tags, and nothing else looks a path up here.
 * The secondary index cost 20% more on a first full ingest for nothing
 * (two B-tree inserts per token instead of one).
 *
 * The table lives outside SCHEMA on purpose. It is an optional accelerator:
 * `ensureTagIndex` builds it lazily, and a database that refuses it — read-only,
 * or holding a leftover object of the same name that does not fit — keeps
 * answering with the scan.
 */
const TAG_INDEX_SCHEMA = `
  CREATE TABLE IF NOT EXISTS file_tags (
    tag TEXT NOT NULL COLLATE NOCASE,
    path TEXT NOT NULL,
    PRIMARY KEY (tag, path)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS file_tags_ai AFTER INSERT ON files WHEN new.tags != '' BEGIN
    INSERT OR IGNORE INTO file_tags (tag, path) ${tagSplitSql('new.path', 'new.tags', 'token, path')};
  END;
  -- Skips the rows whose tags and path stayed as they were (an mtime-only
  -- change, and the keep_tags upsert that keeps the stored tags). The path is
  -- in the WHEN because the rows are keyed by it: were a row ever renamed in
  -- place (no statement here does; a renamed folder is deleted and inserted
  -- again), its rows have to move with it or the file stops being found by
  -- its tags.
  CREATE TRIGGER IF NOT EXISTS file_tags_au AFTER UPDATE ON files
  WHEN old.tags IS NOT new.tags OR old.path IS NOT new.path BEGIN
    DELETE FROM file_tags WHERE path = old.path AND tag IN (${tagSplitSql('old.path', 'old.tags', 'token')});
    INSERT OR IGNORE INTO file_tags (tag, path) ${tagSplitSql('new.path', 'new.tags', 'token, path')};
  END;
  CREATE TRIGGER IF NOT EXISTS file_tags_ad AFTER DELETE ON files WHEN old.tags != '' BEGIN
    DELETE FROM file_tags WHERE path = old.path AND tag IN (${tagSplitSql('old.path', 'old.tags', 'token')});
  END;`;

/** Fills an empty tag index from every tagged row of `files` in one statement
 *  (150 to 180 ms for 200k rows). The triggers own it from then on. */
const TAG_INDEX_BACKFILL = `INSERT OR IGNORE INTO file_tags (tag, path) ${tagSplitSql(
  'path',
  'tags',
  'token, path',
  " FROM files WHERE tags != ''"
)}`;

const tagIndexReady = new WeakMap<DB, boolean>();

/**
 * Makes the tag index usable on `db`, or finds it unbuildable. Once per
 * connection: installs the table and triggers and, when this database never
 * had the tag index (or had another layout version), fills it from `files` in
 * one transaction. Every write made before that point is covered by the fill.
 *
 * A failure is logged, not raised: the table only accelerates, the scan needs
 * nothing from it, and raising would turn a searchable index into an unopenable
 * one. The connection stays on the scan and the next one tries again.
 */
function ensureTagIndex(db: DB): boolean {
  const known = tagIndexReady.get(db);
  if (known !== undefined) return known;
  let ready = false;
  try {
    db.exec(TAG_INDEX_SCHEMA);
    const built = prepareCached(db, 'SELECT value FROM meta WHERE key = ?').get(
      TAG_INDEX_BUILT_KEY
    ) as { value: number } | undefined;
    if (built === undefined || built.value !== TAG_INDEX_VERSION) {
      db.transaction(() => {
        prepareCached(db, 'DELETE FROM file_tags').run();
        prepareCached(db, TAG_INDEX_BACKFILL).run();
        prepareCached(
          db,
          `INSERT INTO meta(key, value) VALUES('${TAG_INDEX_BUILT_KEY}', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).run(TAG_INDEX_VERSION);
      })();
    }
    ready = true;
  } catch (error) {
    console.warn('[index-db] tag index unavailable, advanced tag search uses the scan:', error);
  }
  tagIndexReady.set(db, ready);
  return ready;
}

/** A query tag the index can look up as one token: non-empty and without a
 *  space. `"a b"` is two adjacent tokens to the LIKE — two tags in a row, or
 *  one two-word tag — and `file_tags` holds a row per token, never for the
 *  pair, so it stays on the scan. */
function isDrivableTag(tag: string): boolean {
  return tag !== '' && !tag.includes(' ');
}

/**
 * The query tags an advanced search is driven from, or null to scan `files`.
 * Calls {@link ensureTagIndex}; null also when the tag index is unavailable,
 * a tag cannot be looked up, or the candidates are too many to be cheaper than
 * the scan (see {@link TAG_DRIVE_LIMIT}).
 *
 * The driven query keeps the scan's whole WHERE, so the candidates only have
 * to be a superset of the scan's rows:
 *  - `all`: the rarest drivable tag is enough, the predicate applies the rest.
 *  - `any`: every tag has to be drivable (one that is not may be the only tag
 *    a file carries) and their sets together have to stay under the limit.
 * A tag given twice is one set: looked up and counted once.
 */
function tagDrive(db: DB, q: SearchQuery): string[] | null {
  if (!ensureTagIndex(db)) return null;
  const drivable = [...new Set(q.tags.filter(isDrivableTag))];
  if (drivable.length === 0) return null;
  // Only "at most `bound`" is ever needed, so no probe reads past its bound.
  const count = prepareCached(
    db,
    'SELECT count(*) AS c FROM (SELECT 1 FROM file_tags WHERE tag = ? LIMIT ?)'
  );
  const atMost = (tag: string, bound: number): number =>
    (count.get(tag, bound) as { c: number }).c;

  if (q.tagMatch === 'any') {
    if (!q.tags.every(isDrivableTag)) return null;
    let room = TAG_DRIVE_LIMIT;
    for (const tag of drivable) {
      room -= atMost(tag, room + 1);
      if (room < 0) return null;
    }
    return drivable;
  }
  let rarest: string | null = null;
  let bound = TAG_DRIVE_LIMIT + 1;
  for (const tag of drivable) {
    const found = atMost(tag, bound);
    if (found < bound) {
      rarest = tag;
      bound = found + 1;
    }
  }
  return rarest === null ? null : [rarest];
}

// Test seam: the tags the most recent advancedQuery was driven from, null when
// it scanned `files`.
let lastTagDriveForTest: string[] | null = null;

/** Test seam: tags the most recent `advancedQuery` was driven from; null when
 *  it scanned `files` (no tags, nothing the tag index could use, too many
 *  candidates, or no tag index). */
export function _lastTagDriveForTest(): string[] | null {
  return lastTagDriveForTest;
}

type AdvancedRow = FileRow & { rowid: number };
type SearchAnchor = Pick<AdvancedRow, 'rowid' | 'is_dir' | 'name' | 'size' | 'mtime' | 'ext'>;
const DEFAULT_SEARCH_SORT: AdvancedSearchSort = { key: 'name', dir: 'asc' };
const SEARCH_COLUMNS = { name: 'name', extension: 'ext', size: 'size', modified: 'mtime' } as const;

/** Structured (advanced) search — the SearchQuery compiled to SQL WHERE. */
function advancedQueryRows(
  db: DB,
  q: SearchQuery,
  scope: PathScope | null,
  limit: number,
  after?: SearchAnchor,
  sort = DEFAULT_SEARCH_SORT
): AdvancedRow[] {
  const where: string[] = [];
  const params: unknown[] = [];
  const column = SEARCH_COLUMNS[sort.key];
  const direction = sort.dir === 'desc' ? 'DESC' : 'ASC';
  // Folders first. Only the chosen column reverses: ties always ascend by
  // name, then rowid (also when the tag-driven plan visits files out of order).
  const ties = column === 'name' ? 'rowid' : 'name, rowid';

  if (scope) {
    where.push(scope.clause);
    params.push(...scope.params);
  }
  if (after) {
    const slots = column === 'name' ? '?' : '?, ?';
    const next = direction === 'ASC'
      ? `(${column}, ${ties}) > (?, ${slots})`
      : `(${column} < ? OR (${column} = ? AND (${ties}) > (${slots})))`;
    where.push(after.is_dir ? `(is_dir = 0 OR ${next})` : `is_dir = 0 AND ${next}`);
    params.push(after[column]);
    if (direction === 'DESC') params.push(after[column]);
    if (column !== 'name') params.push(after.name);
    params.push(after.rowid);
  }

  const text = q.text.trim();
  if (text) {
    if (text.length >= 3) {
      where.push('rowid IN (SELECT rowid FROM files_fts WHERE files_fts MATCH ?)');
      params.push(ftsWords(text));
    } else {
      // ESCAPE must be a single-quoted SQL string literal: better-sqlite3 is
      // built with SQLITE_DQS=0, so the former `ESCAPE "\"` was parsed as an
      // identifier ("no such column") and every 1–2 char advanced search threw.
      where.push(`name LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(text)}%`);
    }
  }
  if (q.type === 'files') where.push('is_dir = 0');
  if (q.type === 'folders') where.push('is_dir = 1');
  if (q.extensions.length > 0) {
    where.push(`ext IN (${q.extensions.map(() => '?').join(',')})`);
    params.push(...q.extensions);
  }
  if (q.sizeMinBytes !== null) {
    where.push('is_dir = 0 AND size >= ?');
    params.push(q.sizeMinBytes);
  }
  if (q.sizeMaxBytes !== null) {
    where.push('is_dir = 0 AND size <= ?');
    params.push(q.sizeMaxBytes);
  }
  if (q.modifiedAfter !== null) {
    where.push('mtime >= ?');
    params.push(q.modifiedAfter);
  }
  if (q.modifiedBefore !== null) {
    where.push('mtime <= ?');
    params.push(q.modifiedBefore);
  }
  if (q.tags.length > 0) {
    const cond = q.tags.map(() => `(' ' || tags || ' ') LIKE ? ESCAPE '\\'`);
    params.push(...q.tags.map((t) => `% ${escapeLike(t)} %`));
    where.push(`(${cond.join(q.tagMatch === 'all' ? ' AND ' : ' OR ')})`);
  }
  if (q.excludeTags.length > 0) {
    const cond = q.excludeTags.map(() => `(' ' || tags || ' ') LIKE ? ESCAPE '\\'`);
    params.push(...q.excludeTags.map((t) => `% ${escapeLike(t)} %`));
    where.push(`NOT (${cond.join(' OR ')})`);
  }

  const order = `is_dir DESC, ${column} ${direction}, ${ties}`;
  const tail = `${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ?`;
  params.push(limit);

  const drive = q.tags.length > 0 ? tagDrive(db, q) : null;
  lastTagDriveForTest = drive;
  // P2-3: cache by the assembled SQL string. The same filter shape (same set
  // of active filters) produces identical SQL across keystrokes → cache hit;
  // only the param values differ, and those bind at .all() time.
  let rows: AdvancedRow[];
  if (drive) {
    // CROSS JOIN pins the loop order: the candidate paths drive and each looks
    // its row up by primary key. Spelled `path IN (subquery)`, the planner
    // turned it back into a scan of files (42.8 ms where this takes 0.026).
    // The subquery sits in FROM, so its parameters come before the WHERE's.
    rows = prepareCached(
      db,
      `SELECT files.rowid, files.* FROM (
         SELECT DISTINCT path AS tagged_path FROM file_tags WHERE tag ${
           drive.length === 1 ? '= ?' : `IN (${drive.map(() => '?').join(',')})`
         }
       ) AS tagged CROSS JOIN files ON files.path = tagged.tagged_path ${tail}`
    ).all(...drive, ...params) as AdvancedRow[];
  } else {
    rows = prepareCached(db, `SELECT rowid, * FROM files ${tail}`).all(...params) as AdvancedRow[];
  }
  return rows;
}

/** Advanced query over the writable application connection. */
export function advancedQuery(
  rootPath: string,
  q: SearchQuery,
  pathPrefix = ''
): IndexEntry[] {
  const scope = pathScope('path', pathPrefix);
  return advancedQueryRows(getDb(rootPath), q, scope, ADV_LIMIT).map(rowToEntry);
}

/** Bind the anchor to one connection, files snapshot and search. Object key
 *  order may differ after an IPC round trip; use the normalized SQL scope. */
function pageCursor(
  db: DB,
  q: SearchQuery,
  scope: PathScope | null,
  sort: AdvancedSearchSort,
  rowid: number
): AdvancedSearchCursor {
  let revision = filesRevision.get(db);
  if (!revision) {
    revision = randomUUID();
    filesRevision.set(db, revision);
  }
  const { data_version } = prepareCached(db, 'PRAGMA data_version').get() as { data_version: number };
  const query = JSON.stringify(q, Object.keys(q).sort());
  const version = createHash('sha256')
    .update(JSON.stringify([revision, data_version, scope?.params, query, sort.key, sort.dir, rowid]))
    .digest('hex');
  return { rowid, version };
}

/** Read the anchor, version and one extra match under a single snapshot.
 *  No transaction or per-search state survives the call. */
export function advancedQueryPage(
  rootPath: string,
  q: SearchQuery,
  pathPrefix = '',
  cursor?: AdvancedSearchCursor,
  requestedSort?: AdvancedSearchSort
): AdvancedSearchPage {
  const sort = requestedSort === undefined ? DEFAULT_SEARCH_SORT : checkedAdvancedSearchSort(requestedSort);
  const scope = pathScope('path', pathPrefix);
  const db = getDb(rootPath);
  // Its first use can install triggers and backfill rows. Keep those writes
  // out of the short read transaction below.
  if (q.tags.length) ensureTagIndex(db);
  return db.transaction((): AdvancedSearchPage => {
    let after: SearchAnchor | undefined;
    if (cursor) {
      after = prepareCached(db, 'SELECT rowid, name, is_dir, size, mtime, ext FROM files WHERE rowid = ?')
        .get(cursor.rowid) as SearchAnchor | undefined;
      if (!after || pageCursor(db, q, scope, sort, after.rowid).version !== cursor.version) {
        return { entries: [], hasMore: false, nextCursor: null, indexChanged: true };
      }
    }
    const rows = advancedQueryRows(db, q, scope, ADV_LIMIT + 1, after, sort);
    const hasMore = rows.length > ADV_LIMIT;
    if (hasMore) rows.pop();
    const nextCursor = hasMore ? pageCursor(db, q, scope, sort, rows[ADV_LIMIT - 1].rowid) : null;
    // Only the app's paged results carry write snapshots. Leave quick
    // search and MCP's non-paged query free of filesystem identifiers.
    const entries = rows.map((row) => {
      const entry = rowToEntry(row);
      if (typeof row.identity === 'string' && /^[a-f0-9]{64}$/.test(row.identity)) {
        entry.identity = row.identity;
      }
      return entry;
    });
    return { entries, hasMore, nextCursor, indexChanged: false };
  })();
}

function distinctTagsWithDb(db: DB): string[] {
  const rows = prepareCached(db, "SELECT tags FROM files WHERE tags != ''").all() as Pick<
    FileRow,
    'tags'
  >[];
  const set = new Set<string>();
  for (const r of rows) {
    for (const t of r.tags.split(' ')) {
      if (t) set.add(t);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** All distinct tags across the index (for the advanced-search tag picker). */
export function distinctTags(rootPath: string): string[] {
  return distinctTagsWithDb(getDb(rootPath));
}

/** Prior fulltext signatures (path → { mtime, size }) for incremental rebuild.
 *  Only those are needed to detect unchanged files; their content stays in
 *  the DB untouched and is NEVER loaded into JS memory. (Previously this
 *  selected `content` too, pulling every indexed document body — up to
 *  MAX_TEXT_PER_FILE each — into one synchronous Map, which froze the main
 *  process on large corpora.) */
export function fulltextPrior(rootPath: string): Map<string, FulltextSignature> {
  if (!existsSync(dbPath(rootPath))) return new Map();
  const db = getDb(rootPath);
  const rows = db
    .prepare(
      `SELECT f.path AS path, f.mtime AS mtime, s.size AS size
         FROM fulltext_fts f LEFT JOIN fulltext_sig s ON s.path = f.path`
    )
    .all() as { path: string; mtime: number; size: number | null }[];
  const m = new Map<string, FulltextSignature>();
  for (const r of rows) m.set(r.path, { mtime: r.mtime, size: r.size });
  return m;
}

/**
 * Batched fulltext upsert. The serialized walker may supply a per-batch set
 * of paths known to be absent. Each exemption is consumed once, including
 * across transaction boundaries. Other callers always get replacement.
 */
export async function insertFulltext(
  rootPath: string,
  records: FulltextRecord[],
  freshPaths?: Set<string>
): Promise<void> {
  if (records.length === 0) return;
  const db = getDb(rootPath);
  const ins = db.prepare(
    'INSERT INTO fulltext_fts(path, name, mtime, content) VALUES (?, ?, ?, ?)'
  );
  // FTS5 has no UNIQUE constraint. A DELETE by path scans the virtual table,
  // so reserve it for replacements and paths whose history is unknown.
  const del = db.prepare('DELETE FROM fulltext_fts WHERE path = ?');
  // P3-20: the signature row travels with its fulltext row (same transaction).
  const sig = db.prepare('INSERT OR REPLACE INTO fulltext_sig(path, size) VALUES (?, ?)');
  const insBatch = db.transaction((recs: FulltextRecord[]) => {
    for (const r of recs) {
      if (!freshPaths?.delete(r.path)) del.run(r.path);
      ins.run(r.path, r.name, r.mtime, r.content);
      sig.run(r.path, r.size);
    }
  });
  for (let i = 0; i < records.length; i += INGEST_BATCH) {
    insBatch(records.slice(i, i + INGEST_BATCH));
    await yieldToEventLoop();
  }
}

/**
 * Batched DELETE of fulltext rows by path. Used by the incremental rebuild to
 * drop files removed from disk and stale rows for changed files. FTS5 supports
 * DELETE on a non-rowid column (verified empirically against better-sqlite3).
 */
export async function deleteFulltextPaths(
  rootPath: string,
  paths: string[]
): Promise<void> {
  if (paths.length === 0) return;
  const db = getDb(rootPath);
  const del = db.prepare('DELETE FROM fulltext_fts WHERE path = ?');
  const delSig = db.prepare('DELETE FROM fulltext_sig WHERE path = ?');
  const delBatch = db.transaction((ps: string[]) => {
    for (const p of ps) {
      del.run(p);
      delSig.run(p);
    }
  });
  for (let i = 0; i < paths.length; i += INGEST_BATCH) {
    delBatch(paths.slice(i, i + INGEST_BATCH));
    await yieldToEventLoop();
  }
}

/**
 * Scripts that FTS5's default `unicode61` tokenizer cannot split into words:
 * Han (CJK), kana, Hangul. `unicode61` treats a contiguous run of such
 * characters as ONE token, so the run `用于验证全文检索` is a single token and a
 * phrase query for `全文检索` can never match it.
 */
const CJK_RE =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/;

/** Characters either side of the match in a content snippet. */
const SNIPPET_RADIUS = 60;
const FULLTEXT_LIMIT = 100;

/**
 * Index of the first occurrence of `term` in `content`, case-insensitively for
 * the letters SQLite's `LIKE` folds (ASCII). Returns -1 when a case-folded
 * hit cannot be located on the ORIGINAL string (a few letters change length
 * when lower-cased) — the caller then just omits the highlight.
 */
function findLikeMatch(content: string, term: string): number {
  const exact = content.indexOf(term);
  if (exact !== -1) return exact;
  const folded = content.toLowerCase();
  const needle = term.toLowerCase();
  const idx = folded.indexOf(needle);
  // Guard against offset drift when lower-casing changed the string length.
  if (idx !== -1 && content.slice(idx, idx + term.length).toLowerCase() === needle) {
    return idx;
  }
  return -1;
}

/**
 * Builds the `<mark>`-wrapped excerpt for a `LIKE` hit. FTS5's `snippet()`
 * only works for `MATCH` queries, so substring hits from the CJK fallback get
 * the same markup built here (the renderer highlights both the same way).
 */
function makeLikeSnippet(content: string, term: string): string {
  const idx = findLikeMatch(content, term);
  const start = idx === -1 ? 0 : Math.max(0, idx - SNIPPET_RADIUS);
  const end =
    idx === -1
      ? Math.min(content.length, SNIPPET_RADIUS)
      : Math.min(content.length, idx + term.length + SNIPPET_RADIUS);
  const body =
    idx === -1
      ? content.slice(start, end)
      : `${content.slice(start, idx)}<mark>${content.slice(
          idx,
          idx + term.length
        )}</mark>${content.slice(idx + term.length, end)}`;
  return `${start > 0 ? '…' : ''}${body.replace(/\s+/g, ' ')}${
    end < content.length ? '…' : ''
  }`;
}

/**
 * Full-text search: returns hits with a snippet excerpt. Hit paths are absolute
 * (root + the stored relative path).
 *
 * Two matchers, picked by the query:
 *  - default: FTS5 `MATCH` phrase over `unicode61` tokens (word / whole-run
 *    match, ranked). Queries shorter than 3 characters are refused — they
 *    would hit nearly every document.
 *  - CJK fallback: a query that contains Han / kana / Hangul characters
 *    cannot be answered by `unicode61` tokens (see `CJK_RE`), so it is run as
 *    a case-insensitive `LIKE` substring scan over the stored content,
 *    ordered by where the match first appears. A 2-character CJK query is
 *    accepted here because two characters are a whole word in Chinese
 *    (文件 / 设计), and the filename search already allows them via `LIKE`.
 *    The scan costs ≈1 ms per MB of indexed text in the index worker, so it
 *    stays off the UI thread; a trigram `fulltext_fts` would make it
 *    index-backed but needs a one-time rebuild of every existing index and
 *    still cannot answer 2-character queries (docs/04 已知取舍).
 */
export function queryFulltext(rootPath: string, q: string, pathPrefix = ''): FulltextHit[] {
  // Reject an invalid scope even when a short query would otherwise return [].
  normalizePathPrefix(pathPrefix);
  const term = q.trim();
  const cjk = CJK_RE.test(term);
  if (term.length < 3 && !(cjk && term.length >= 2)) return [];
  const db = getDb(rootPath);
  const scope = pathScope('path', pathPrefix);

  const hits = new Map<string, FulltextHit>();
  const add = (r: { path: string; name: string; snippet: string }): void => {
    if (!hits.has(r.path)) {
      hits.set(r.path, {
        path: path.join(rootPath, ...r.path.split('/')),
        name: r.name,
        snippet: r.snippet,
      });
    }
  };

  // Word match (ranked). Its hits are a subset of the substring scan for CJK
  // queries except for Latin diacritic folding, so both are merged.
  if (term.length >= 3) {
    const ranked = prepareCached(
      db,
      `SELECT path, name,
          snippet(fulltext_fts, 3, '<mark>', '</mark>', '…', 12) AS snippet
       FROM fulltext_fts WHERE fulltext_fts MATCH ?
       ${scope ? `AND ${scope.clause}` : ''}
       ORDER BY rank LIMIT ?`
    ).all(ftsPhrase(term), ...(scope?.params ?? []), FULLTEXT_LIMIT) as {
      path: string;
      name: string;
      snippet: string;
    }[];
    ranked.forEach(add);
  }

  if (cjk) {
    const like = `%${escapeLike(term)}%`;
    const substr = prepareCached(
      db,
      `SELECT path, name, content FROM fulltext_fts
       WHERE content LIKE ? ESCAPE '\\'
       ${scope ? `AND ${scope.clause}` : ''}
       ORDER BY instr(content, ?), rowid LIMIT ?`
    ).all(like, ...(scope?.params ?? []), term, FULLTEXT_LIMIT) as {
      path: string;
      name: string;
      content: string;
    }[];
    for (const r of substr) add({ ...r, snippet: makeLikeSnippet(r.content, term) });
  }
  return [...hits.values()].slice(0, FULLTEXT_LIMIT);
}


/** True if the root has full-text content indexed, or had it built at least
 *  once. `meta.fulltext_initialized` is the load-bearing half: a built index
 *  that currently holds no rows (every text file removed) used to look exactly
 *  like "never built", so the watcher stopped rebuilding it and new text files
 *  never became searchable. The row probe stays for dbs built before the flag. */
export function hasFulltext(rootPath: string): boolean {
  // A redirected index counts as "no index": the watcher then leaves this root
  // alone instead of retrying a build that can only fail.
  if (!metaPathIsReal(rootPath, dbPath(rootPath))) return false;
  if (!existsSync(dbPath(rootPath))) return false;
  const db = getDb(rootPath);
  const flag = prepareCached(
    db,
    "SELECT value FROM meta WHERE key = 'fulltext_initialized'"
  ).get();
  if (flag !== undefined) return true;
  const row = prepareCached(db, 'SELECT 1 FROM fulltext_fts LIMIT 1').get();
  return row !== undefined;
}

/** Records that the full-text index was built at least once, so an empty index
 *  stays distinguishable from a never-built one (see `hasFulltext`). */
export function markFulltextInitialized(rootPath: string): void {
  const db = getDb(rootPath);
  prepareCached(
    db,
    `INSERT INTO meta(key, value) VALUES('fulltext_initialized', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(1);
}

/** Index status: how many files are indexed, and whether one exists at all.
 *  O(1) via `meta.files_count` (see `getFileCount`).
 *
 *  `ready` means "has content" (what the UI shows); `exists` means "an index
 *  was built for this root" and is the flag the incremental watcher must gate
 *  on — gating on `ready` made an EMPTY index look unbuilt, so a root whose
 *  files were all deleted never picked up the ones added afterwards.
 *
 *  A `.whale` that is a link reports `exists: false` plus `error`: to the
 *  watcher that is "never indexed" (no rebuild, no retry loop), to the UI and
 *  `whale_roots` it explains what to fix. */
export function indexStatus(rootPath: string): {
  count: number;
  ready: boolean;
  exists: boolean;
  error?: string;
} {
  const redirect = metaDirRedirect(rootPath, dbPath(rootPath));
  if (redirect) {
    return { count: 0, ready: false, exists: false, error: redirect.message };
  }
  if (!existsSync(dbPath(rootPath))) return { count: 0, ready: false, exists: false };
  const db = getDb(rootPath);
  const count = getFileCount(db);
  return { count, ready: count > 0, exists: true };
}

/** Best-effort removal of the legacy wsi.json (now superseded by index.db). */
export function removeLegacyWsi(rootPath: string): void {
  const legacy = path.join(rootPath, META_DIR, 'wsi.json');
  // Not through a link: the file it would remove is somebody else's.
  if (!metaPathIsReal(rootPath, legacy)) return;
  const { rmSync } = require('fs');
  try {
    rmSync(legacy, { force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// P3-4: EXIF GPS extraction cache. Persists "we already tried this file"
// results so reopening a directory doesn't re-decode every image.
// ---------------------------------------------------------------------------

/** One cached EXIF GPS extraction result. */
export interface ExifProcessedRecord {
  path: string;
  /** 'ok' = file has GPS; 'none' = no GPS data (definitively). */
  status: 'ok' | 'none';
  /** Populated only when status === 'ok'. */
  lat: number | null;
  lng: number | null;
  /** Millisecond epoch when the result was recorded. */
  triedAt: number;
}

interface ExifProcessedRow {
  path: string;
  status: string;
  lat: number | null;
  lng: number | null;
  tried_at: number;
}

function rowToExifRecord(r: ExifProcessedRow): ExifProcessedRecord {
  return {
    path: r.path,
    status: r.status === 'ok' ? 'ok' : 'none',
    lat: r.lat,
    lng: r.lng,
    triedAt: r.tried_at,
  };
}

/** Load all cached EXIF records for the given root. Returns `[]` when the
 *  db doesn't exist yet (the table is created lazily on first open). */
export function loadExifProcessed(rootPath: string): ExifProcessedRecord[] {
  if (!existsSync(dbPath(rootPath))) return [];
  const db = getDb(rootPath);
  const rows = db
    .prepare(
      'SELECT path, status, lat, lng, tried_at FROM exif_processed'
    )
    .all() as ExifProcessedRow[];
  return rows.map(rowToExifRecord);
}

/** Upsert a single EXIF extraction result. Idempotent: re-marking with the
 *  same path overwrites the prior record (tried_at updates). */
export function markExifProcessed(
  rootPath: string,
  record: ExifProcessedRecord
): void {
  const db = getDb(rootPath);
  db.prepare(
    `INSERT INTO exif_processed (path, status, lat, lng, tried_at)
     VALUES (@path, @status, @lat, @lng, @tried_at)
     ON CONFLICT(path) DO UPDATE SET
       status=excluded.status,
       lat=excluded.lat,
       lng=excluded.lng,
       tried_at=excluded.tried_at`
  ).run({
    path: record.path,
    status: record.status,
    lat: record.lat,
    lng: record.lng,
    tried_at: record.triedAt,
  });
}

/** Upsert MANY EXIF results in ONE transaction (one WAL fsync) instead of one
 *  per row. The Mapique batch extractor processes a folder of N photos; without
 *  this it fired N separate IPCs → N autocommit transactions → N fsyncs on the
 *  main thread. Empty input is a no-op. */
export function markExifProcessedMany(
  rootPath: string,
  records: readonly ExifProcessedRecord[]
): void {
  if (records.length === 0) return;
  const db = getDb(rootPath);
  const stmt = db.prepare(
    `INSERT INTO exif_processed (path, status, lat, lng, tried_at)
     VALUES (@path, @status, @lat, @lng, @tried_at)
     ON CONFLICT(path) DO UPDATE SET
       status=excluded.status,
       lat=excluded.lat,
       lng=excluded.lng,
       tried_at=excluded.tried_at`
  );
  const insertMany = db.transaction((recs: readonly ExifProcessedRecord[]) => {
    for (const r of recs) {
      stmt.run({
        path: r.path,
        status: r.status,
        lat: r.lat,
        lng: r.lng,
        tried_at: r.triedAt,
      });
    }
  });
  insertMany(records);
}

/** Wipe the EXIF cache for `rootPath`. Used by the "Refresh EXIF" button to
 *  force a full re-extraction. */
export function clearExifProcessed(rootPath: string): void {
  if (!existsSync(dbPath(rootPath))) return;
  const db = getDb(rootPath);
  db.exec('DELETE FROM exif_processed');
}
