import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../shared/ipc-types';
import {
  changedParentsToReload,
  findLoadedDirKey,
  listingHasDir,
  relocatedPath,
} from './directory-tree-refresh';

describe('changedParentsToReload', () => {
  const loaded = new Set(['C:/Data', 'C:/Data/a', 'C:/Data/a/b']);

  it('reloads the parent of a changed file when that parent is loaded', () => {
    assert.deepEqual(
      changedParentsToReload(['C:/Data/a/new.txt'], loaded, false),
      ['C:/Data/a']
    );
  });

  it('skips parents the tree has not loaded (lazy-load on expand)', () => {
    assert.deepEqual(
      changedParentsToReload(['C:/Data/unloaded/x.txt'], loaded, false),
      []
    );
  });

  it('dedupes multiple changes under the same parent', () => {
    assert.deepEqual(
      changedParentsToReload(
        ['C:/Data/a/1.txt', 'C:/Data/a/2.txt', 'C:/Data/a/b/3.txt'],
        loaded,
        false
      ).sort(),
      ['C:/Data/a', 'C:/Data/a/b']
    );
  });

  it('a change directly under the root reloads the root', () => {
    assert.deepEqual(
      changedParentsToReload(['C:/Data/newdir'], loaded, false),
      ['C:/Data']
    );
  });

  it('overflow (watch buffer overrun) reloads every loaded folder', () => {
    assert.deepEqual(
      changedParentsToReload([], loaded, true).sort(),
      ['C:/Data', 'C:/Data/a', 'C:/Data/a/b']
    );
  });

  it('empty input + no overflow → nothing to reload', () => {
    assert.deepEqual(changedParentsToReload([], loaded, false), []);
  });

  it('is separator/case tolerant via parentDir normalization', () => {
    const loadedWin = new Set(['c:\\data\\a']);
    assert.deepEqual(
      changedParentsToReload(['c:\\data\\a\\x.txt'], loadedWin, false),
      ['c:\\data\\a']
    );
  });

  it('matches a watcher path (native root + forward-slash relative) to the cached key on Windows', () => {
    // The real shape of an fs.watch event: the tree joins
    // `${ev.rootPath}/${rel}` → MIXED separators. `parentDir` then yields
    // `C:/Data/a`, which never equalled the `path.join` cache key
    // `C:\Data\a` — so on Windows the watcher reloaded nothing.
    const loadedWin = new Set(['C:\\Data', 'C:\\Data\\a', 'C:\\Data\\a\\b']);
    assert.deepEqual(
      changedParentsToReload(
        ['C:\\Data/a/x.txt', 'C:\\Data/a/b/y.txt', 'C:\\Data/new.txt'],
        loadedWin,
        false
      ).sort(),
      ['C:\\Data', 'C:\\Data\\a', 'C:\\Data\\a\\b']
    );
  });

  it('returns the cache key spelling, not the changed path spelling', () => {
    const loadedWin = new Set(['C:\\Data\\a']);
    assert.deepEqual(
      changedParentsToReload(['C:/Data/a/x.txt'], loadedWin, false),
      ['C:\\Data\\a']
    );
  });

  it('folds case only on case-insensitive filesystems', () => {
    const loadedWin = new Set(['C:\\Data\\Photos']);
    assert.deepEqual(
      changedParentsToReload(['C:\\Data/photos/IMG_1.jpg'], loadedWin, false, true),
      ['C:\\Data\\Photos']
    );
    assert.deepEqual(
      changedParentsToReload(['C:\\Data/photos/IMG_1.jpg'], loadedWin, false, false),
      []
    );
  });
});

describe('findLoadedDirKey', () => {
  const loaded = ['C:\\Data', 'C:\\Data\\a'];

  it('resolves separator and (case-insensitive) case variants to the cached key', () => {
    assert.equal(findLoadedDirKey(loaded, 'C:/Data/a', true), 'C:\\Data\\a');
    assert.equal(findLoadedDirKey(loaded, 'c:/data/A/', true), 'C:\\Data\\a');
    assert.equal(findLoadedDirKey(loaded, 'C:\\Data', true), 'C:\\Data');
  });

  it('keeps case significant on case-sensitive filesystems', () => {
    assert.equal(findLoadedDirKey(loaded, 'c:/data/a', false), undefined);
  });

  it('returns undefined for a folder the tree has not loaded', () => {
    assert.equal(findLoadedDirKey(loaded, 'C:\\Data\\zzz', true), undefined);
  });
});

describe('listingHasDir', () => {
  const kids = [
    { name: 'a', path: 'C:\\Data\\a', isDirectory: true },
    { name: 'b.txt', path: 'C:\\Data\\b.txt', isDirectory: false },
  ] as DirEntry[];

  it('finds a subfolder through a different path spelling', () => {
    assert.equal(listingHasDir(kids, 'C:/Data/A', true), true);
  });

  it('ignores files and missing folders', () => {
    assert.equal(listingHasDir(kids, 'C:\\Data\\b.txt', true), false);
    assert.equal(listingHasDir(kids, 'C:\\Data\\zzz', true), false);
  });
});

describe('relocatedPath', () => {
  it('rewrites the renamed folder and everything below it', () => {
    assert.equal(relocatedPath('/root/old', '/root/old', '/root/new', false), '/root/new');
    assert.equal(
      relocatedPath('/root/old/sub/x', '/root/old', '/root/new', false),
      '/root/new/sub/x'
    );
  });

  it('keeps the moved path\'s separator style (Windows)', () => {
    assert.equal(
      relocatedPath('C:\\Data\\old\\sub', 'C:\\Data\\old', 'C:\\Data\\new', false),
      'C:\\Data\\new\\sub'
    );
  });

  it('returns null for siblings and for prefix look-alikes', () => {
    assert.equal(relocatedPath('/root/other', '/root/old', '/root/new', false), null);
    // `/root/old-stuff` starts with the string `/root/old` but is NOT inside it.
    assert.equal(relocatedPath('/root/old-stuff', '/root/old', '/root/new', false), null);
  });
});
