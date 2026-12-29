import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DirEntry } from '../../shared/ipc-types';
import { directoryChangeBatch, mergeDirectoryChanges } from './directory-changes';

const file = (name: string, size = 1): DirEntry => ({
  name, path: '/root/d/' + name, isFile: true, isDirectory: false,
  extension: '', modified: '', size,
});

describe('flat directory change batches', () => {
  it('collects direct children across events and tracks changes to a child folder mtime', () => {
    const changes = directoryChangeBatch('/root/d', 1);
    const add = (...paths: string[]) => changes.add({ rootPath: '/root', paths });
    assert.equal(add('other/image', 'd/photos/album/image'), false);
    assert.equal(add('d/photos/image', 'd/a'), true);
    assert.equal(add('d/b', 'd/a'), true);
    assert.deepEqual(changes.take(), ['photos', 'a', 'b']);
    add('d/a');
    add('');
    add('d/b');
    assert.equal(changes.take(), undefined);
    add('d/a');
    assert.deepEqual(changes.take(), ['a']);
    add(...Array.from({ length: 129 }, (_, i) => 'd/f' + i));
    assert.equal(changes.take(), undefined);
    add('d');
    assert.equal(changes.take(), undefined);
  });

  it('retains untouched entries and requests a full rescan when counts disagree or exceed the cap', () => {
    const before = [file('a'), file('b')];
    const changed = [file('b', 42), file('c')];
    const merged = mergeDirectoryChanges(before, ['b', 'c'], { entries: changed, total: 3 });
    assert.deepEqual(merged?.entries, [before[0], ...changed]);
    assert.equal(merged?.entries[0], before[0]);
    assert.deepEqual(merged?.removed, ['/root/d/b']);
    assert.equal(mergeDirectoryChanges(before, ['b'], { entries: [], total: 2 }), null);
    assert.equal(mergeDirectoryChanges(before, ['b'], { entries: changed, total: 10001 }), null);
  });
});
