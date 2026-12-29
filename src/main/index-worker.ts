/**
 * Index utilityProcess entry point. Spawned via `utilityProcess.fork()` from
 * `src/main/index-worker-host.ts`. All SQLite + FTS5 + pdfjs + EXIF work
 * runs here, off the Electron main event loop — see
 * `docs/15-perf-audit.md` §P0-2 for the design rationale.
 *
 * The worker re-exports `index-db.ts`, `fulltext.ts`, and `indexer.ts`
 * verbatim. `index-db.ts` owns the module-level `openDbs: Map<rootPath, DB>`
 * cache; that map is now scoped to this process, which is the whole point
 * of moving the DB off main. Batch boundaries (`INGEST_BATCH=1000`,
 * `setImmediate` yield, `mapWithConcurrency(8/16)`) are preserved by
 * the re-imported modules — this file only translates the wire protocol.
 */

import type { ExifProcessedRecord } from '../shared/ipc-types';
import type { SearchQuery } from '../shared/search-query';
import type {
  IndexWorkerArg,
  IndexWorkerMessage,
  IndexWorkerRequest,
  IndexWorkerEvent,
} from './index-protocol';
import * as db from './index-db';
import * as fulltext from './fulltext';
import * as indexer from './indexer';

// In a utilityProcess child the parent port lives on `process` —
// `require('electron').parentPort` is undefined at runtime in Electron 42
// (the type is declared on the electron module export, the value is not
// there), so importing it from 'electron' yields undefined and the guard
// below would always throw. `process.parentPort` is `null` in the main
// process, so this guard still catches accidental main-process use.
const parentPort = process.parentPort;
if (!parentPort) {
  // This file is meant to run inside a `utilityProcess.fork()` child. If
  // it's somehow required from the main process, fail loudly so a future
  // refactor that re-imports the index pipeline into main throws on
  // boot rather than silently freezing the UI again.
  throw new Error('index-worker.ts must run inside a utilityProcess child');
}

// Re-bind type aliases to satisfy the discriminated-union narrowing in
// `dispatch`. Both refer to the same type but live in different files;
// `advancedQuery`'s signature uses one, our protocol types use the other.

function post(message: unknown): void {
  parentPort!.postMessage(message);
}

/**
 * docs/04 §10: per-request progress poster, time-throttled so a 100k-file
 * build doesn't flood the worker port with one message per file. The final
 * state is implicit — the request's own response resolves the awaiter, and
 * `done: true` is emitted once at completion for passive observers.
 */
function makeProgressPoster(
  op: 'index:build' | 'fulltext:build',
  rootPath: string
): (phase: 'scan' | 'ingest' | 'extract' | 'delete', processed: number, total: number | null) => void {
  let lastAt = 0;
  return (phase, processed, total) => {
    const now = Date.now();
    if (now - lastAt < 100) return;
    lastAt = now;
    const ev: IndexWorkerEvent = {
      kind: 'progress',
      op,
      rootPath,
      phase,
      processed,
      total,
    };
    post(ev);
  };
}

function fail(reqId: string, err: unknown): void {
  const name = err instanceof Error ? err.name : 'Error';
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  post({
    reqId,
    ok: false,
    error: {
      name,
      message,
      // Strip stack in prod to avoid leaking build-machine paths through
      // IPC. The renderer can still surface name + message.
      ...(process.env.NODE_ENV !== 'production' && stack
        ? { stack }
        : {}),
    },
  });
}

/**
 * Per-root serialization for the heavy build passes.
 *
 * `index:build` snapshots the stored rows (prior) and then deletes everything
 * the walk did not see; `fulltext:build` does the same for the full-text
 * table. Two overlapping builds for one root can interleave as
 * "read prior → other build writes → delete against the older prior", which
 * drops rows the newer pass just inserted (FTS5 has no unique constraint to
 * absorb the duplicate either). Dispatch used to fire every request
 * immediately, so a watcher rebuild could land on top of a user-triggered one.
 * Chaining makes them run in submission order; the map entry is dropped once
 * the chain drains so it does not leak one promise per location.
 */
const buildChains = new Map<string, Promise<void>>();

function enqueueBuild(rootPath: string, task: () => Promise<void>): Promise<void> {
  const prev = buildChains.get(rootPath) ?? Promise.resolve();
  const run = prev.then(task, task);
  const tail: Promise<void> = run
    .then(
      () => undefined,
      () => undefined
    )
    .then(() => {
      if (buildChains.get(rootPath) === tail) buildChains.delete(rootPath);
    });
  buildChains.set(rootPath, tail);
  return run;
}

/**
 * The full walk behind `index:build` (and behind an `index:refreshPaths` that
 * carries the blanket marker — see `dispatch`). Runs inside the root's build
 * chain; posts progress and the reply itself.
 */
async function fullBuild(rootPath: string, reqId: string): Promise<void> {
  const progress = makeProgressPoster('index:build', rootPath);
  const report = await indexer.buildIndexReport(rootPath, (n) =>
    progress('scan', n, null)
  );
  if (!report.complete) {
    // Keep the stored rows for what we could not read this pass: deleting
    // them would erase a whole subtree on a transient EACCES/EPERM.
    console.warn(
      '[index-worker] index:build walk incomplete; keeping stored rows for',
      report.unreadable.length,
      'unreadable path(s):',
      report.unreadable.slice(0, 5)
    );
  }
  const entries = report.entries;
  await db.ingestFiles(
    rootPath,
    entries,
    (d, t) => progress('ingest', d, t),
    // `unreadable` tells the ingester exactly which subtrees to keep —
    // everything else that vanished is a real deletion (docs/04).
    { complete: report.complete, unreadable: report.unreadable }
  );
  db.removeLegacyWsi(rootPath);
  post({
    kind: 'progress',
    op: 'index:build',
    rootPath,
    phase: 'ingest',
    processed: entries.length,
    total: entries.length,
    done: true,
  });
  post({ reqId, ok: true, result: { count: entries.length } });
}

/**
 * Dispatch a single request to the right handler. Wrapped in try/catch
 * via the caller so any throw becomes an `IndexWorkerErr` reply.
 */
async function dispatch(req: IndexWorkerRequest): Promise<void> {
  switch (req.op) {
    // -------- writes / builds --------
    case 'index:build': {
      const { rootPath } = req.arg as { rootPath: string };
      await enqueueBuild(rootPath, () => fullBuild(rootPath, req.reqId));
      return;
    }
    case 'index:refreshPaths': {
      const { rootPath, paths, collectionOnly } = req.arg as Extract<
        IndexWorkerArg, { op: 'index:refreshPaths' }
      >['arg'];
      if (collectionOnly) {
        await enqueueBuild(rootPath, async () => {
          if (collectionOnly === 'verify') {
            if (!paths.length || paths.length > 300 || paths.includes('')) throw new Error('Invalid verification paths');
            const report = await indexer.buildCollectionReport(rootPath, paths);
            if (!db.indexStatus(rootPath).exists) throw new Error('The collection index is missing');
            // Recovery can refresh an existing identified row. Never purge a
            // missing subtree or manufacture an empty index on this path.
            if (report.entries.length) await db.ingestTouchedPaths(rootPath, {
              entries: report.entries, removed: [], replaced: [], unreadable: [],
            });
            const count = report.entries.length;
            const incomplete = count !== paths.length;
            post({ reqId: req.reqId, ok: true, result: {
              count, incomplete, ...(incomplete && { refreshed: report.entries.map((entry) => entry.path) }),
            } });
            return;
          }
          const candidates = db.collectionCandidates(rootPath, paths);
          const report = await indexer.buildCollectionReport(rootPath, candidates);
          const result = db.ingestCollectionPaths(rootPath, report);
          post({ reqId: req.reqId, ok: true, result });
        });
        return;
      }
      // The watcher turns a blanket "anything may have changed" marker into
      // an `index:build` itself; this keeps any other caller honest.
      if (paths.includes('')) {
        await enqueueBuild(rootPath, () => fullBuild(rootPath, req.reqId));
        return;
      }
      await enqueueBuild(rootPath, async () => {
        const report = await indexer.buildTouchReport(rootPath, paths);
        if (report.unreadable.length) {
          console.warn(
            '[index-worker] index:refreshPaths could not read',
            report.unreadable.length,
            'path(s); keeping their stored rows:',
            report.unreadable.slice(0, 5)
          );
        }
        await db.ingestTouchedPaths(rootPath, report);
        const incomplete = report.unreadable.length > 0 || report.entries.some((entry) => entry.tagsUnreadable);
        post({ reqId: req.reqId, ok: true, result: {
          count: report.entries.length, ...(incomplete && { incomplete }),
        } });
      });
      return;
    }
    case 'fulltext:build': {
      const { rootPath } = req.arg as { rootPath: string };
      await enqueueBuild(rootPath, async () => {
        const progress = makeProgressPoster('fulltext:build', rootPath);
        const { count } = await fulltext.buildFulltextIndex(rootPath, (n) =>
          progress('extract', n, null)
        );
        post({
          kind: 'progress',
          op: 'fulltext:build',
          rootPath,
          phase: 'extract',
          processed: count,
          total: count,
          done: true,
        });
        post({ reqId: req.reqId, ok: true, result: { count } });
      });
      return;
    }
    case 'exif:mark-processed': {
      const { rootPath, record } = req.arg as {
        rootPath: string;
        record: ExifProcessedRecord;
      };
      db.markExifProcessed(rootPath, record);
      post({ reqId: req.reqId, ok: true, result: undefined });
      return;
    }
    case 'exif:mark-processed-many': {
      const { rootPath, records } = req.arg as {
        rootPath: string;
        records: ExifProcessedRecord[];
      };
      // Single-transaction batch — one WAL fsync for the whole array,
      // not one per record. This is the perf-critical property that
      // `markExifProcessedMany` was written for; do NOT split it.
      db.markExifProcessedMany(rootPath, records);
      post({ reqId: req.reqId, ok: true, result: undefined });
      return;
    }
    case 'exif:clear-processed': {
      const { rootPath } = req.arg as { rootPath: string };
      db.clearExifProcessed(rootPath);
      post({ reqId: req.reqId, ok: true, result: undefined });
      return;
    }

    // -------- reads --------
    case 'index:query': {
      const { rootPath, q, pathPrefix } = req.arg as {
        rootPath: string;
        q: string;
        pathPrefix?: string;
      };
      post({
        reqId: req.reqId,
        ok: true,
        result: db.queryFiles(rootPath, q, pathPrefix),
      });
      return;
    }
    case 'index:advanced': {
      const { rootPath, q, pathPrefix } = req.arg as {
        rootPath: string;
        q: SearchQuery;
        pathPrefix?: string;
      };
      post({
        reqId: req.reqId,
        ok: true,
        result: db.advancedQuery(rootPath, q, pathPrefix),
      });
      return;
    }
    case 'index:advancedPage': {
      const { rootPath, q, cursor, sort } = req.arg as Extract<
        IndexWorkerArg, { op: 'index:advancedPage' }
      >['arg'];
      post({
        reqId: req.reqId,
        ok: true,
        result: db.advancedQueryPage(rootPath, q, '', cursor, sort),
      });
      return;
    }
    case 'index:tags': {
      const { rootPath } = req.arg as { rootPath: string };
      post({
        reqId: req.reqId,
        ok: true,
        result: db.distinctTags(rootPath),
      });
      return;
    }
    case 'index:status': {
      const { rootPath } = req.arg as { rootPath: string };
      post({
        reqId: req.reqId,
        ok: true,
        result: db.indexStatus(rootPath),
      });
      return;
    }
    case 'index:close': {
      // Location removed from settings — drop its cached db handle so
      // per-location connections don't accumulate (docs/04 §10). No-op
      // when the db was never opened. Wait for an in-flight build first:
      // closing the handle underneath an ingest would make it fail with a
      // generic SQLITE error instead of finishing (or being skipped).
      const { rootPath } = req.arg as { rootPath: string };
      await buildChains.get(rootPath)?.catch(() => undefined);
      db.closeDb(rootPath);
      post({ reqId: req.reqId, ok: true, result: undefined });
      return;
    }
    case 'index:shutdown': {
      // App quitting: close every db so SQLite WAL checkpoints into the main
      // file on clean close (no `-wal` residue). The host kills the process
      // right after this reply — anything heavier belongs in the host.
      db.closeAllDbs();
      post({ reqId: req.reqId, ok: true, result: undefined });
      return;
    }
    case 'fulltext:search': {
      const { rootPath, q, pathPrefix } = req.arg as {
        rootPath: string;
        q: string;
        pathPrefix?: string;
      };
      const hits = await fulltext.searchFulltext(rootPath, q, pathPrefix);
      post({ reqId: req.reqId, ok: true, result: hits });
      return;
    }
    case 'fulltext:has': {
      const { rootPath } = req.arg as { rootPath: string };
      const has = await fulltext.hasFulltextIndex(rootPath);
      post({ reqId: req.reqId, ok: true, result: has });
      return;
    }
    case 'fulltext:extract': {
      // On-demand single-file extraction for the MCP `whale_extract_text`
      // tool. Runs here rather than in main because PDF extraction loads
      // pdfjs and can burn CPU for seconds — exactly what this worker
      // exists for (docs/15 §P0-2); importing fulltext.ts from the main
      // process would also pull index-db.ts into the main bundle and trip
      // its production guard.
      const { fullPath, ext, size } = req.arg as {
        fullPath: string;
        ext: string;
        size: number;
      };
      const text = await fulltext.extractText(fullPath, ext, size);
      post({ reqId: req.reqId, ok: true, result: text });
      return;
    }
    case 'exif:load-processed': {
      const { rootPath } = req.arg as { rootPath: string };
      post({
        reqId: req.reqId,
        ok: true,
        result: db.loadExifProcessed(rootPath),
      });
      return;
    }
    default: {
      fail(
        req.reqId,
        new Error(
          `unknown op: ${(req as { op?: string }).op ?? '<missing>'}`
        )
      );
      return;
    }
  }
}

/**
 * Message entry point. `MessagePortMain` emits `'message'` with an event
 * whose `.data` is the deserialized payload. Anything missing a `reqId`
 * or `op` is silently dropped (worker echoes, malformed input, etc.).
 */
parentPort.on('message', (event: { data: unknown } | unknown) => {
  const data =
    event && typeof event === 'object' && 'data' in event
      ? (event as { data: unknown }).data
      : event;
  const msg = data as IndexWorkerMessage;
  if (!msg || typeof msg !== 'object') return;
  if (!('reqId' in msg) || !('op' in msg)) return;

  dispatch(msg as IndexWorkerRequest).catch((err: unknown) =>
    fail(msg.reqId, err)
  );
});

// Tell the host we're ready to receive requests. The host uses this as
// one of two signals that boot completed (the other being the `'spawn'`
// event on the parent side).
post({ kind: 'ready' } satisfies IndexWorkerEvent);
