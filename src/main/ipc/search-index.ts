import { typedHandle } from './typed';
import { extractGps } from '../exif';
import { request } from '../index-worker-host';
import { collectionPage } from '../collection-page';
import { noteManualFulltextRebuild, noteManualRebuild, setFulltextRoots } from '../dir-watcher';
import { assertWithinAllowedRoot } from '../allowed-roots';
import { checkedAdvancedSearchSort, type SearchQuery } from '../../shared/search-query';
import type { ExifProcessedRecord } from '../../shared/ipc-types';

/**
 * Search-index + EXIF handlers: thin forwarders to the index utilityProcess
 * (P0-2) plus the local EXIF probes. Split out of the old god-registrar
 * `ipc.ts` (docs/01 §13) — behavior is verbatim.
 *
 * `assertWithinAllowedRoot` stays in the main process — never trust the
 * renderer with path validation, and never duplicate the check downstream.
 * The worker trusts the inputs it receives from main.
 */

export function registerSearchIndexHandlers(): void {
  // ---- EXIF / GPS (Mapique perspective) ----
  typedHandle('exif:extractGps', (_event, filePath: string) => {
    assertWithinAllowedRoot(filePath); // reads the full file's bytes
    return extractGps(filePath);
  });

  // P3-4: persisted EXIF extraction cache. Reads return the full record set
  // for the current root; writes are batched below. The renderer reads
  // on directory mount to skip files already known to lack GPS, and writes
  // back after each folder's extraction pass.
  typedHandle('exif:load-processed', (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('exif:load-processed', { rootPath });
  });
  // Batched write — one IPC + one transaction (fsync) per batch instead of
  // per image. Used by the Mapique EXIF extractor for a whole folder at once.
  // P0-2: forwarded to the worker; the worker keeps the single-transaction
  // property (one WAL fsync per call, not per record).
  typedHandle(
    'exif:mark-processed-many',
    (
      _event,
      rootPath: string,
      records: ExifProcessedRecord[]
    ) => {
      assertWithinAllowedRoot(rootPath);
      return request('exif:mark-processed-many', { rootPath, records });
    }
  );
  typedHandle('exif:clear-processed', (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('exif:clear-processed', { rootPath });
  });

  // ---- Index (SQLite, plan §6.6 P2) ----
  typedHandle('index:build', async (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath); // writes <root>/.whale/index.db
    const count = await request('index:build', { rootPath });
    // A full rebuild by hand clears a failing-rebuild state the dir-watcher
    // may hold for this root (docs/04 §10).
    noteManualRebuild(rootPath);
    return count;
  });

  // Filename/path/tags fuzzy search (FTS5 trigram) — replaces the old in-memory
  // Fuse load+search. Returns IndexEntry[]; the renderer highlights client-side.
  typedHandle('index:query', (_event, rootPath: string, q: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('index:query', { rootPath, q });
  });

  // Structured (advanced) search — the SearchQuery compiled to a SQL WHERE.
  typedHandle('index:advanced', (_event, rootPath: string, q: SearchQuery) => {
    assertWithinAllowedRoot(rootPath);
    return request('index:advanced', { rootPath, q });
  });

  typedHandle('index:advancedPage', (_event, rootPath, q, cursor, sort, collection) => {
    assertWithinAllowedRoot(rootPath);
    const args = sort === undefined
      ? { rootPath, q }
      : { rootPath, q, sort: checkedAdvancedSearchSort(sort) };
    // Only the worker can determine whether a well-formed cursor is still current.
    if (cursor !== undefined && (
      !cursor || typeof cursor !== 'object' || Array.isArray(cursor) ||
      !Number.isSafeInteger(cursor.rowid) || cursor.rowid < 1 ||
      typeof cursor.version !== 'string' || !/^[0-9a-f]{64}$/.test(cursor.version)
    )) {
      throw new Error('Refused: invalid advanced search cursor');
    }
    const payload = cursor === undefined ? args : {
      ...args, cursor: { rowid: cursor.rowid, version: cursor.version },
    };
    const query = () => request('index:advancedPage', payload);
    return collection === true ? collectionPage(rootPath, !!cursor, query) : query();
  });

  typedHandle('index:tags', (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('index:tags', { rootPath });
  });

  typedHandle('index:status', (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('index:status', { rootPath });
  });

  // ---- Full-text index (SQLite FTS5, plan §6.6 P2) ----
  // buildFulltextIndex applies an incremental delta (insert changed/new, delete
  // removed, leave unchanged rows untouched), so there's no stale-incremental
  // state to clear first.
  typedHandle('fulltext:build', async (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    const count = await request('fulltext:build', { rootPath });
    noteManualFulltextRebuild(rootPath);
    return count;
  });

  typedHandle('fulltext:search', (_event, rootPath: string, query: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('fulltext:search', { rootPath, q: query });
  });

  typedHandle('fulltext:has', (_event, rootPath: string) => {
    assertWithinAllowedRoot(rootPath);
    return request('fulltext:has', { rootPath });
  });

  // docs/04 §10: the renderer pushes `settings.fulltextPaths` here so the
  // dir-watcher can schedule incremental `fulltext:build`s when the location
  // watchers see changes inside these roots.
  typedHandle('fulltext:syncPaths', (_event, paths: string[]) => {
    for (const p of paths ?? []) assertWithinAllowedRoot(p);
    setFulltextRoots(paths ?? []);
  });
}
