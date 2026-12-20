/**
 * Co-located tests for the lazy EXIF slice extracted from `MapiqueView.tsx`
 * into `mapique/useLazyExif.ts` (docs/19 P3-30): photos without GPS are
 * extracted eight at a time, coordinates are reported, outcomes are persisted
 * in one batch, failures stay retryable, and the persisted cache of the
 * location decides what still needs extracting (P2-5). The IPC bridge is
 * replaced at the module boundary.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { DirEntry, ExifProcessedRecord } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
import type { MapiqueNotice } from './constants';
import type { GeoTagSidecar } from './tray-data';

type ExifModule = typeof import('./useLazyExif');
type TestingLibrary = typeof import('@testing-library/react');
type Gps = { lat: number; lng: number };

let useLazyExif: ExifModule['useLazyExif'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

const ROOT = '/photos';
const SUB_DIR = '/photos/sub';
/** Shared by every render: the hook must not depend on their identity. */
const SIDECARS: Record<string, GeoTagSidecar> = {};
const found: Array<[string, number, number]> = [];
const notices: Array<MapiqueNotice | null> = [];
const onGpsFound = (entry: DirEntry, lat: number, lng: number): void => {
  found.push([entry.name, lat, lng]);
};
const setNotice = (notice: MapiqueNotice | null): void => {
  notices.push(notice);
};

/** Every IPC call the hook made, in order. */
const calls = {
  load: [] as string[],
  clear: [] as string[],
  extracted: [] as string[],
  persisted: [] as Array<{ root: string; records: ExifProcessedRecord[] }>,
};
let gpsByPath = new Map<string, Gps>();
let rejectPaths = new Set<string>();
let loadResult: ExifProcessedRecord[] = [];
let loadError: unknown = null;
interface Parked {
  path: string;
  resolve: (gps: Gps | null) => void;
}
/** When set, `extractGps` parks every call until the test resolves it. */
let parked: Parked[] | null = null;
/** When set, the cache read parks until the test resolves it. */
let parkedLoad: { resolve: (records: ExifProcessedRecord[]) => void } | null = null;

function entry(name: string, dir: string = ROOT): DirEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: name.slice(name.lastIndexOf('.') + 1),
  };
}

const A = entry('a.jpg');
const B = entry('b.jpg');
const C = entry('c.jpg');
const SUB = entry('sub.jpg', SUB_DIR);

interface HookProps {
  candidates: DirEntry[];
  locationPath: string | null;
  readOnly: boolean;
  directoryPath: string;
}

function mount(props: HookProps) {
  const view = renderHook(
    (p: HookProps) =>
      useLazyExif({
        candidates: p.candidates,
        sidecars: SIDECARS,
        readOnly: p.readOnly,
        onGpsFound,
        setNotice,
        currentLocation: p.locationPath === null ? null : { path: p.locationPath },
        currentDirectoryPath: p.directoryPath,
      }),
    { initialProps: props }
  );
  return {
    view,
    set(patch: Partial<HookProps>) {
      view.rerender({ ...props, ...patch });
    },
  };
}

/** Lets the pending microtasks and one macrotask tick run, inside `act`. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

/** Enough settles for "cache read → extraction → persistence → spinner" to finish. */
async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await settle();
}

/** Resolves every parked extraction — including the ones started by the resolutions. */
async function release(get: (path: string) => Gps | null): Promise<void> {
  let pending = parked ?? [];
  while (pending.length > 0) {
    const batch = pending;
    parked = [];
    await act(async () => {
      for (const p of batch) p.resolve(get(p.path));
    });
    await settle();
    pending = parked ?? [];
  }
  await drain();
}

const none = (path: string): ExifProcessedRecord => ({ path, status: 'none', lat: null, lng: null, triedAt: 1 });
const persistedPaths = () => calls.persisted.flatMap((p) => p.records.map((r) => r.path)).sort();

describe('useLazyExif', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ act, cleanup, renderHook } = await import('@testing-library/react'));
    inject('-/services/ipc-api', {
      __esModule: true,
      ipcApi: {
        loadExifProcessed: (root: string): Promise<ExifProcessedRecord[]> => {
          calls.load.push(root);
          if (parkedLoad) {
            return new Promise((resolve) => {
              parkedLoad!.resolve = resolve;
            });
          }
          if (loadError) return Promise.reject(loadError);
          return Promise.resolve(loadResult);
        },
        clearExifProcessed: async (root: string) => {
          calls.clear.push(root);
        },
        extractGps: (path: string): Promise<Gps | null> => {
          calls.extracted.push(path);
          if (parked) {
            return new Promise((resolve) => {
              parked!.push({ path, resolve });
            });
          }
          if (rejectPaths.has(path)) return Promise.reject(new Error('locked'));
          return Promise.resolve(gpsByPath.get(path) ?? null);
        },
        markExifProcessedMany: async (root: string, records: ExifProcessedRecord[]) => {
          calls.persisted.push({ root, records });
        },
      },
    });
    useLazyExif = (require_('./useLazyExif') as ExifModule).useLazyExif;
  });
  afterEach(() => {
    cleanup();
    for (const list of [calls.load, calls.clear, calls.extracted, calls.persisted, found, notices]) list.length = 0;
    gpsByPath = new Map();
    rejectPaths = new Set();
    loadResult = [];
    loadError = null;
    parked = null;
    parkedLoad = null;
  });
  after(() => {
    restore();
    cleanupDom?.();
  });

  it('extracts nothing in a read-only location', async () => {
    mount({ candidates: [A, B], locationPath: ROOT, readOnly: true, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, []);
    assert.deepEqual(notices, []);
  });

  it('extracts the photos without GPS, reports the coordinates and persists the outcome in one batch', async () => {
    gpsByPath = new Map([[A.path, { lat: 31.2304, lng: 121.4737 }]]);
    rejectPaths = new Set([C.path]);
    mount({ candidates: [A, B, C], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual([...calls.extracted].sort(), [A.path, B.path, C.path]);
    assert.deepEqual(found, [['a.jpg', 31.2304, 121.4737]]);
    assert.equal(calls.persisted.length, 1);
    assert.equal(calls.persisted[0].root, ROOT);
    assert.deepEqual(
      [...calls.persisted[0].records]
        .sort((x, y) => x.path.localeCompare(y.path))
        .map((r) => [r.path, r.status, r.lat, r.lng]),
      [
        [A.path, 'ok', 31.2304, 121.4737],
        [B.path, 'none', null, null],
      ]
    );
  });

  it('runs at most eight extractions at a time', async () => {
    parked = [];
    const ten = Array.from({ length: 10 }, (_, i) => entry(`p${i}.jpg`));
    const { view } = mount({ candidates: ten, locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.equal(calls.extracted.length, 8);
    assert.equal(view.result.current.extractingActive, true);
    await act(async () => {
      parked![0].resolve(null);
    });
    await drain();
    assert.equal(calls.extracted.length, 9);
    await release(() => null);
    assert.equal(calls.extracted.length, 10);
    assert.equal(view.result.current.extractingActive, false);
    assert.equal(calls.persisted.length, 1);
    assert.equal(calls.persisted[0].records.length, 10);
  });

  it('leaves a failed extraction unprocessed so that it is retried', async () => {
    rejectPaths = new Set([A.path]);
    const { view, set } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(persistedPaths(), [B.path]);
    rejectPaths = new Set();
    gpsByPath = new Map([[A.path, { lat: 1, lng: 2 }]]);
    set({ candidates: [A, B] });
    await drain();
    assert.deepEqual(calls.extracted, [A.path, B.path, A.path]);
    assert.deepEqual(found, [['a.jpg', 1, 2]]);
    assert.deepEqual(persistedPaths(), [A.path, B.path]);
    assert.equal(view.result.current.extractingActive, false);
  });

  it('waits for the persisted cache and skips the photos it already lists', async () => {
    parkedLoad = { resolve: () => {} };
    const { view } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.load, [ROOT]);
    assert.deepEqual(calls.extracted, []);
    assert.equal(view.result.current.extractingActive, false);
    await act(async () => {
      parkedLoad!.resolve([none(B.path)]);
    });
    await drain();
    assert.deepEqual(calls.extracted, [A.path]);
    assert.equal(view.result.current.extractingActive, false);
  });

  it('reads the cache again for every directory', async () => {
    loadResult = [none(A.path)];
    const { set } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, [B.path]);
    set({ candidates: [SUB], directoryPath: SUB_DIR });
    await drain();
    assert.deepEqual(calls.load, [ROOT, ROOT]);
    assert.deepEqual(calls.extracted, [B.path, SUB.path]);
  });

  it('extracts everything when the cache cannot be read', async () => {
    loadError = new Error('no database');
    const { view } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, [A.path, B.path]);
    assert.equal(view.result.current.extractingActive, false);
  });

  it('refreshes the cache: clears it on disk and extracts everything again', async () => {
    const { view } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, [A.path, B.path]);
    await act(async () => {
      await view.result.current.handleRefreshExifCache();
    });
    await drain();
    assert.deepEqual(calls.clear, [ROOT]);
    assert.deepEqual(notices, [{ message: 'mapiqueExifCacheCleared' }]);
    assert.deepEqual(calls.extracted, [A.path, B.path, A.path, B.path]);
  });

  it('does nothing on refresh outside a location', async () => {
    const { view } = mount({ candidates: [A], locationPath: null, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, [A.path]);
    assert.deepEqual(calls.persisted, []);
    await act(async () => {
      await view.result.current.handleRefreshExifCache();
    });
    await drain();
    assert.deepEqual(calls.clear, []);
    assert.deepEqual(notices, []);
  });

  it('a refresh during a pending cache read discards that read and does not stall', async () => {
    parkedLoad = { resolve: () => {} };
    const { view, set } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.deepEqual(calls.extracted, []);
    await act(async () => {
      await view.result.current.handleRefreshExifCache();
    });
    await drain();
    assert.deepEqual(calls.extracted, [A.path, B.path]);
    // The read settles late with a record for a photo that was never extracted.
    await act(async () => {
      parkedLoad!.resolve([none(C.path)]);
    });
    await drain();
    // The record belongs to the wiped cache: `c.jpg` is still extracted, and
    // the two photos that were just processed are not repeated.
    set({ candidates: [A, B, C] });
    await drain();
    assert.deepEqual(calls.extracted, [A.path, B.path, C.path]);
  });

  it('clears the spinner when the directory changes in the middle of a batch', async () => {
    parked = [];
    const { view, set } = mount({ candidates: [A, B], locationPath: ROOT, readOnly: false, directoryPath: ROOT });
    await drain();
    assert.equal(view.result.current.extractingActive, true);
    set({ candidates: [SUB], directoryPath: SUB_DIR });
    await drain();
    assert.equal(view.result.current.extractingActive, true);
    assert.deepEqual(calls.extracted, [A.path, B.path, SUB.path]);
    // The abandoned batch settles late: its files are neither reported nor persisted.
    await release(() => ({ lat: 5, lng: 6 }));
    assert.equal(view.result.current.extractingActive, false);
    assert.deepEqual(found, [['sub.jpg', 5, 6]]);
    assert.deepEqual(persistedPaths(), [SUB.path]);
  });
});
