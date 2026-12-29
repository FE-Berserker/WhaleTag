/**
 * Type definitions for the index utilityProcess protocol. Pure types — no
 * runtime — shared between the parent (main process) and the utility
 * process child (`index-worker.ts`).
 *
 * See `docs/15-perf-audit.md` §P0-2 for the design rationale.
 */

import type {
  AdvancedSearchCursor,
  AdvancedSearchPage,
  AdvancedSearchSort,
  IndexEntry,
  FulltextHit,
  ExifProcessedRecord,
} from '../shared/ipc-types';
import type { SearchQuery } from '../shared/search-query';

/**
 * Every request op the worker handles. The string literal matches the IPC
 * channel name so log lines are grep-friendly and the host/worker share a
 * single source of truth.
 */
export type IndexWorkerOp =
  // files index
  | 'index:build'
  | 'index:refreshPaths'
  | 'index:query'
  | 'index:advanced'
  | 'index:advancedPage'
  | 'index:tags'
  | 'index:status'
  | 'index:close'
  | 'index:shutdown'
  // fulltext
  | 'fulltext:build'
  | 'fulltext:search'
  | 'fulltext:has'
  | 'fulltext:extract'
  // exif cache
  | 'exif:load-processed'
  | 'exif:mark-processed'
  | 'exif:mark-processed-many'
  | 'exif:clear-processed';

/**
 * Per-op argument shape. A discriminated union keyed by `op` — the host
 * uses this union to type-check `request<O>(op, arg)` calls.
 */
export type IndexWorkerArg =
  | { op: 'index:build'; arg: { rootPath: string } }
  /** true upgrades legacy rows. 'verify' refreshes exact confirmed paths only.
   * Neither mode descends into folders or migrates tag metadata. */
  | { op: 'index:refreshPaths'; arg: { rootPath: string; paths: string[]; collectionOnly?: boolean | 'verify' } }
  | { op: 'index:query'; arg: { rootPath: string; q: string; pathPrefix?: string } }
  | {
      op: 'index:advanced';
      arg: { rootPath: string; q: SearchQuery; pathPrefix?: string };
    }
  | {
      op: 'index:advancedPage';
      arg: { rootPath: string; q: SearchQuery; cursor?: AdvancedSearchCursor; sort?: AdvancedSearchSort };
    }
  | { op: 'index:tags'; arg: { rootPath: string } }
  | { op: 'index:status'; arg: { rootPath: string } }
  | { op: 'index:close'; arg: { rootPath: string } }
  | { op: 'index:shutdown'; arg: Record<string, never> }
  | { op: 'fulltext:build'; arg: { rootPath: string } }
  | { op: 'fulltext:search'; arg: { rootPath: string; q: string; pathPrefix?: string } }
  | { op: 'fulltext:has'; arg: { rootPath: string } }
  | {
      op: 'fulltext:extract';
      arg: { fullPath: string; ext: string; size: number };
    }
  | { op: 'exif:load-processed'; arg: { rootPath: string } }
  | {
      op: 'exif:mark-processed';
      arg: { rootPath: string; record: ExifProcessedRecord };
    }
  | {
      op: 'exif:mark-processed-many';
      arg: { rootPath: string; records: ExifProcessedRecord[] };
    }
  | { op: 'exif:clear-processed'; arg: { rootPath: string } };

/** Per-op return type. Same discriminated-union shape as `IndexWorkerArg`. */
export type IndexWorkerResult =
  | { op: 'index:build'; result: { count: number } }
  | {
      op: 'index:refreshPaths';
      result: {
        count: number; incomplete?: boolean; changed?: boolean; conflicts?: string[];
        /** Exact relative paths committed by a partially successful startup refresh. */
        refreshed?: string[];
      };
    }
  | { op: 'index:query'; result: IndexEntry[] }
  | { op: 'index:advanced'; result: IndexEntry[] }
  | { op: 'index:advancedPage'; result: AdvancedSearchPage }
  | { op: 'index:tags'; result: string[] }
  /** `error` is set when `.whale` is a link: the index reads as not built
   *  (`exists: false`) and the message says what to fix (meta-dir.ts). */
  | {
      op: 'index:status';
      result: { count: number; ready: boolean; exists: boolean; error?: string };
    }
  | { op: 'index:close'; result: void }
  | { op: 'index:shutdown'; result: void }
  | { op: 'fulltext:build'; result: { count: number } }
  | { op: 'fulltext:search'; result: FulltextHit[] }
  | { op: 'fulltext:has'; result: boolean }
  | { op: 'fulltext:extract'; result: string | null }
  | { op: 'exif:load-processed'; result: ExifProcessedRecord[] }
  | { op: 'exif:mark-processed'; result: void }
  | { op: 'exif:mark-processed-many'; result: void }
  | { op: 'exif:clear-processed'; result: void };

/** A request envelope sent from host → worker. */
export interface IndexWorkerRequest {
  reqId: string;
  op: IndexWorkerOp;
  arg: unknown;
}

/** Successful response: worker → host. */
export interface IndexWorkerOk {
  reqId: string;
  ok: true;
  result: unknown;
}

/**
 * Failed response: worker → host. `stack` is included only in dev to avoid
 * leaking build-machine absolute paths through IPC; production strips it.
 */
export interface IndexWorkerErr {
  reqId: string;
  ok: false;
  error: {
    name: string;
    message: string;
    stack?: string;
  };
}

/**
 * Server-pushed events (no reqId): `ready` on boot, `progress` during
 * `index:build` / `fulltext:build` (docs/04 §10 — the host fans these out
 * via `subscribe()`, `main.ts` forwards them to windows as
 * `index:progress`).
 */
export type IndexWorkerEvent =
  | { kind: 'ready' }
  | {
      kind: 'progress';
      op: 'index:build' | 'fulltext:build';
      rootPath: string;
      phase: 'scan' | 'ingest' | 'extract' | 'delete';
      processed: number;
      total: number | null;
      /** Terminal event for the build (emitted once, before the response) —
       *  passive observers clear their progress UI on this. */
      done?: boolean;
    };

/** Discriminated union of every message that flows on the worker port. */
export type IndexWorkerMessage =
  | IndexWorkerRequest
  | IndexWorkerOk
  | IndexWorkerErr
  | IndexWorkerEvent;
