import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DirEntry } from '../../shared/ipc-types';

type Cache = typeof import('./share-listing-cache');
let cache: Cache;
/** The folders asked for, in order. */
const asked: string[] = [];
/** What the next read answers. */
let answer: () => Promise<DirEntry[]>;
const global = globalThis as { window?: unknown };
const previousWindow = global.window;

function file(folder: string, name: string): DirEntry {
  return {
    name,
    path: `${folder}\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-12-18T07:00:00.000Z',
    extension: 'txt',
  };
}

/** A read that answers when told to. */
function pending(): { promise: Promise<DirEntry[]>; resolve: (entries: DirEntry[]) => void } {
  let resolve!: (entries: DirEntry[]) => void;
  const promise = new Promise<DirEntry[]>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

before(async () => {
  global.window = {
    whale: {
      listDirectory: (folder: string) => {
        asked.push(folder);
        return answer();
      },
    },
  };
  cache = await import('./share-listing-cache');
});

after(() => {
  global.window = previousWindow;
});

afterEach(() => {
  asked.length = 0;
  answer = async () => [];
  cache.forgetListings();
});

/** A moment after the last read, past which a listing is read again. */
const later = (): number => Date.now() + cache.LISTING_FRESH_MS + 1;

describe('listFolder', () => {
  it('reads a folder once for everybody asking while the read is on its way, and for a moment after', async () => {
    const entries = [file('C:\\T\\docs', 'a.txt')];
    const read = pending();
    answer = () => read.promise;
    const first = cache.listFolder('C:\\T\\docs');
    const second = cache.listFolder('C:\\T\\docs');
    assert.deepEqual(asked, ['C:\\T\\docs']);
    assert.equal(first, second);
    read.resolve(entries);
    assert.equal(await first, entries);
    // Young enough to be taken as it was read, under any spelling of the folder.
    assert.equal(await cache.listFolder('C:\\T\\docs'), entries);
    assert.equal(await cache.listFolder('c:\\t\\DOCS'), entries);
    assert.deepEqual(asked, ['C:\\T\\docs']);
    // Older than a moment: read again.
    assert.equal(await cache.listFolder('C:\\T\\docs', later()), entries);
    assert.deepEqual(asked, ['C:\\T\\docs', 'C:\\T\\docs']);
  });

  it('keeps the last listing to show while an old one is read again', async () => {
    const old = [file('C:\\T\\docs', 'a.txt')];
    answer = async () => old;
    await cache.listFolder('C:\\T\\docs');
    const read = pending();
    answer = () => read.promise;
    const again = cache.listFolder('C:\\T\\docs', later());
    assert.deepEqual(cache.peekFolder('C:\\T\\docs'), old);
    // Whoever asks meanwhile gets the read on its way.
    assert.equal(cache.listFolder('C:\\T\\docs'), again);
    assert.deepEqual(asked, ['C:\\T\\docs', 'C:\\T\\docs']);
    const fresh = [file('C:\\T\\docs', 'b.txt')];
    read.resolve(fresh);
    assert.equal(await again, fresh);
    assert.deepEqual(cache.peekFolder('C:\\T\\docs'), fresh);
  });

  it('holds nothing of a folder whose first read fails, and reads it again when asked', async () => {
    answer = async () => {
      throw new Error('denied');
    };
    await assert.rejects(cache.listFolder('C:\\T\\locked'), /denied/);
    assert.equal(cache.peekFolder('C:\\T\\locked'), undefined);
    answer = async () => [];
    await cache.listFolder('C:\\T\\locked');
    assert.deepEqual(asked, ['C:\\T\\locked', 'C:\\T\\locked']);
  });

  it('keeps what was read before a read fails, for whoever would show it', async () => {
    const entries = [file('C:\\T\\docs', 'a.txt')];
    answer = async () => entries;
    await cache.listFolder('C:\\T\\docs');
    answer = async () => {
      throw new Error('offline');
    };
    await assert.rejects(cache.listFolder('C:\\T\\docs', later()), /offline/);
    assert.equal(cache.peekFolder('C:\\T\\docs'), entries);
    // The next ask reads again.
    answer = async () => [];
    await cache.listFolder('C:\\T\\docs', later());
    assert.deepEqual(asked, ['C:\\T\\docs', 'C:\\T\\docs', 'C:\\T\\docs']);
  });

  it('holds the last sixty-four folders, and forgets them all when told', async () => {
    answer = async () => [];
    for (let i = 0; i < 65; i += 1) await cache.listFolder(`C:\\T\\f${i}`);
    assert.equal(cache.peekFolder('C:\\T\\f0'), undefined);
    assert.deepEqual(cache.peekFolder('C:\\T\\f64'), []);
    cache.forgetListings();
    assert.equal(cache.peekFolder('C:\\T\\f64'), undefined);
    await cache.listFolder('C:\\T\\f64');
    assert.equal(asked.length, 66);
  });

  it('says of a folder never read that nothing is held', () => {
    assert.equal(cache.peekFolder('C:\\T\\nowhere'), undefined);
    assert.deepEqual(asked, []);
  });
});
