/**
 * The lightbox's object-URL cache on its own (P1-3 / P1-4 / P3-19): one read
 * per path, window changes, aborts and late responses after close or unmount.
 * `MediaLightbox.load.test.tsx` covers the
 * same contract through the component; these pin the hook's own edges.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

type TestingLibrary = typeof import('@testing-library/react');
type CacheModule = typeof import('./useImageObjectUrlCache');

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useImageObjectUrlCache: CacheModule['useImageObjectUrlCache'];
let cleanupDom: (() => void) | undefined;

/** Pending `whale-file://` fetches per file name, oldest first. */
const inFlight = new Map<string, Array<(response: Response) => void>>();
/** Every fetch in the order it started, by file name. */
const fetches: string[] = [];
const revoked: string[] = [];
let created = 0;

function nameOf(url: string): string {
  return decodeURIComponent(String(url).split('/').pop() ?? '');
}

function count(name: string): number {
  return fetches.filter((f) => f === name).length;
}

/** Answer the oldest fetch of `name` with a tiny JPEG body. */
async function land(name: string): Promise<void> {
  const waiting = inFlight.get(name);
  assert.ok(waiting?.length, `no fetch in flight for ${name} (started: ${fetches.join(', ')})`);
  const resolve = waiting.shift()!;
  await act(async () => {
    resolve(
      new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }))
    );
  });
}

/** Answer the oldest fetch of `name` with a refusal. */
async function refuse(name: string): Promise<void> {
  const waiting = inFlight.get(name);
  assert.ok(waiting?.length, `no fetch in flight for ${name}`);
  const resolve = waiting.shift()!;
  await act(async () => {
    resolve(new Response('gone', { status: 404 }));
  });
}

/** The URL handed out for the n-th landed blob (creation order). */
function blobUrl(n: number): string {
  return `blob:test/${n}`;
}

function paths(...names: string[]): Set<string> {
  return new Set(names.map((name) => `/album/${name}`));
}

function mount() {
  return renderHook(() => useImageObjectUrlCache());
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  ({ useImageObjectUrlCache } = await import('./useImageObjectUrlCache'));

  // jsdom has no object URLs: hand out numbered ones so a test can tell
  // blobs apart, and record every revocation.
  (globalThis.URL as unknown as { createObjectURL: () => string }).createObjectURL = () =>
    blobUrl(++created);
  (globalThis.URL as unknown as { revokeObjectURL: (url: string) => void }).revokeObjectURL = (
    url: string
  ) => {
    revoked.push(url);
  };
  (globalThis as { fetch: unknown }).fetch = (url: string) =>
    new Promise<Response>((resolve) => {
      const name = nameOf(url);
      fetches.push(name);
      const waiting = inFlight.get(name) ?? [];
      waiting.push(resolve);
      inFlight.set(name, waiting);
    });
});

beforeEach(() => {
  inFlight.clear();
  fetches.length = 0;
  revoked.length = 0;
  created = 0;
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useImageObjectUrlCache', () => {
  it('aborts obsolete reads, preserves neighbors and starts fresh on a rapid return', async (t) => {
    const signals: AbortSignal[] = [];
    t.mock.method(globalThis, 'fetch', (_url: string, { signal }: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        assert.ok(signal);
        signals.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
    const view = mount();
    const cache = view.result.current;
    cache.keep(paths('a.jpg', 'b.jpg'));
    const first = cache.load('/album/a.jpg');
    const neighbor = cache.load('/album/b.jpg');
    cache.keep(paths('b.jpg', 'c.jpg'));
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
    assert.equal(cache.load('/album/b.jpg'), neighbor);
    cache.keep(paths('a.jpg', 'b.jpg'));
    const second = cache.load('/album/a.jpg');
    assert.notEqual(first, second);
    assert.equal(await first, null);
    assert.equal(cache.load('/album/a.jpg'), second, 'late cleanup kept the new read');
    cache.reset();
    assert.deepEqual(await Promise.all([neighbor, second]), [null, null]);
    cache.keep(paths('b.jpg'));
    const reopened = cache.load('/album/b.jpg');
    view.unmount();
    assert.equal(await reopened, null);
    assert.equal(signals.length, 4);
    assert.ok(signals.every((signal) => signal.aborted));
    assert.equal(created, 0);
  });

  it('reads a path at most once at a time and hands every caller the same URL', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));

    const first = cache.load('/album/a.jpg');
    const second = cache.load('/album/a.jpg');
    assert.equal(second, first, 'the second caller joins the read in flight');
    assert.equal(count('a.jpg'), 1);

    await land('a.jpg');
    assert.equal(await first, blobUrl(1));
    assert.equal(cache.get('/album/a.jpg'), blobUrl(1), 'the landed URL is cached');
    assert.equal(await cache.load('/album/a.jpg'), blobUrl(1), 'a cached path reads nothing');
    assert.equal(count('a.jpg'), 1);
  });

  it('drops and revokes a read that lands after the window moved off its path', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));
    const read = cache.load('/album/a.jpg');

    cache.keep(paths('b.jpg'));
    await land('a.jpg');

    assert.equal(await read, null, 'no longer wanted');
    assert.deepEqual(revoked, [blobUrl(1)]);
    assert.equal(cache.get('/album/a.jpg'), undefined);
  });

  it('keep alone drops nothing: pruning is the caller\u2019s explicit step', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));
    const read = cache.load('/album/a.jpg');
    await land('a.jpg');
    assert.equal(await read, blobUrl(1));

    cache.keep(paths());
    assert.deepEqual(revoked, []);
    assert.equal(cache.get('/album/a.jpg'), blobUrl(1), 'still served from the cache');

    cache.pruneOutside(paths());
    assert.deepEqual(revoked, [blobUrl(1)]);
    assert.equal(cache.get('/album/a.jpg'), undefined);
  });

  it('prunes only what left the window', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg', 'b.jpg', 'c.jpg'));
    const reads = [
      cache.load('/album/a.jpg'),
      cache.load('/album/b.jpg'),
      cache.load('/album/c.jpg'),
    ];
    await land('a.jpg');
    await land('b.jpg');
    await land('c.jpg');
    await Promise.all(reads);

    cache.pruneOutside(paths('b.jpg'));
    assert.deepEqual(revoked, [blobUrl(1), blobUrl(3)]);
    assert.equal(cache.get('/album/a.jpg'), undefined);
    assert.equal(cache.get('/album/b.jpg'), blobUrl(2), 'the window keeps its blob');
    assert.equal(cache.get('/album/c.jpg'), undefined);
  });

  it('reset makes an in-flight read land as unwanted, and a later load reads afresh', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));
    const stale = cache.load('/album/a.jpg');

    cache.reset();
    await land('a.jpg');
    assert.equal(await stale, null, 'the read of the closed session stores nothing');
    assert.deepEqual(revoked, [blobUrl(1)]);

    cache.keep(paths('a.jpg'));
    const fresh = cache.load('/album/a.jpg');
    assert.equal(count('a.jpg'), 2, 'a reopen must not join the dropped read');
    await land('a.jpg');
    assert.equal(await fresh, blobUrl(2));
    assert.equal(cache.get('/album/a.jpg'), blobUrl(2));
  });

  it('reset revokes everything it holds', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));
    const read = cache.load('/album/a.jpg');
    await land('a.jpg');
    await read;

    cache.reset();
    assert.deepEqual(revoked, [blobUrl(1)]);
    assert.equal(cache.get('/album/a.jpg'), undefined);
  });

  it('a failed read rejects, caches nothing and is retried by the next load', async () => {
    const cache = mount().result.current;
    cache.keep(paths('a.jpg'));
    const failed = cache.load('/album/a.jpg');
    // Arm the handler BEFORE the refusal lands: an unhandled rejection fails
    // the test process whatever we assert afterwards.
    const refused = assert.rejects(failed, /Could not read file \(HTTP 404\): a\.jpg/);
    await refuse('a.jpg');
    await refused;
    assert.equal(cache.get('/album/a.jpg'), undefined);
    assert.deepEqual(revoked, []);

    const retry = cache.load('/album/a.jpg');
    assert.equal(count('a.jpg'), 2);
    await land('a.jpg');
    assert.equal(await retry, blobUrl(1));
  });

  it('unmount revokes every URL it still holds', async () => {
    const view = mount();
    const cache = view.result.current;
    cache.keep(paths('a.jpg'));
    const read = cache.load('/album/a.jpg');
    await land('a.jpg');
    await read;
    assert.deepEqual(revoked, []);

    view.unmount();
    assert.deepEqual(revoked, [blobUrl(1)]);
  });
});
