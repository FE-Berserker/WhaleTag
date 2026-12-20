import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { DirEntry } from '../../../shared/ipc-types';
import { commonTagsOf, visibleTagsOf } from './visible-tags';

function entry(name: string): DirEntry {
  return {
    name,
    path: `C:\\Files\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-12-01T00:00:00.000Z',
    extension: 'txt',
  };
}

const a = entry('a.txt');
const b = entry('b.txt');
const c = entry('c.txt');

describe('commonTagsOf', () => {
  it('returns nothing without a selection', () => {
    assert.deepEqual(commonTagsOf([], new Map()), []);
  });

  it('gives one file every tag it carries, in its stored order', () => {
    const tags = new Map<string, string[]>([[a.path, ['trip', 'sea', '2026']]]);
    assert.deepEqual(commonTagsOf([a], tags), ['trip', 'sea', '2026']);
    assert.deepEqual(commonTagsOf([a], new Map()), []);
  });

  it('keeps only the tags every selected file carries, in the first file order', () => {
    const tags = new Map<string, string[]>([
      [a.path, ['trip', 'sea', '2026']],
      [b.path, ['2026', 'trip']],
    ]);
    assert.deepEqual(commonTagsOf([a, b], tags), ['trip', '2026']);
    assert.deepEqual(commonTagsOf([b, a], tags), ['2026', 'trip']);
  });

  it('ends up empty as soon as one file has none of them', () => {
    const tags = new Map<string, string[]>([
      [a.path, ['trip']],
      [b.path, ['trip']],
      [c.path, []],
    ]);
    assert.deepEqual(commonTagsOf([a, b, c], tags), []);
  });
});

describe('visibleTagsOf', () => {
  it('shows every tag of the one selected file', () => {
    const tags = new Map<string, string[]>([
      [a.path, ['trip']],
      [b.path, ['sea']],
    ]);
    assert.deepEqual(visibleTagsOf(a, [a, b], tags), ['trip']);
  });

  it('falls back to the common tags of a multi-selection', () => {
    const tags = new Map<string, string[]>([
      [a.path, ['trip', 'sea']],
      [b.path, ['trip']],
    ]);
    assert.deepEqual(visibleTagsOf(null, [a, b], tags), ['trip']);
    assert.deepEqual(visibleTagsOf(null, [], new Map()), []);
  });
});
