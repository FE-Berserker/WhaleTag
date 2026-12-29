import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { AdvancedSearchPage, IndexEntry } from '../shared/ipc-types';
import { collectionPage } from './collection-page';
import * as tags from './collection-tags';
import type { IndexWorkerResult } from './index-protocol';
import * as worker from './index-worker-host';

const root = path.resolve('collection-root');
const identity = 'a'.repeat(64);
const cursor = { rowid: 20, version: 'b'.repeat(64) };

function entry(rel: string, fields: Partial<IndexEntry> = {}): IndexEntry {
  return {
    path: rel, name: path.posix.basename(rel), ext: 'txt', isDir: false, size: 3, mtime: 10,
    tags: ['old'], ...fields,
  };
}

function page(...entries: IndexEntry[]): AdvancedSearchPage {
  return { entries, indexChanged: false, hasMore: false, nextCursor: null };
}

type Report = Extract<IndexWorkerResult, { op: 'index:refreshPaths' }>['result'];

function stub(
  t: TestContext,
  pages: AdvancedSearchPage[],
  report: Report | Error,
  eligible: (files: string[]) => string[] = (files) => files
) {
  const checks: { location: string; files: string[] }[] = [];
  const requests: { op: string; arg: unknown }[] = [];
  t.mock.method(tags, 'collectionBackfillPaths', async (location: string, files: string[]) => {
    checks.push({ location, files });
    return eligible(files);
  });
  t.mock.method(worker, 'request', async (op: string, arg: unknown) => {
    requests.push({ op, arg });
    if (report instanceof Error) throw report;
    return report;
  });
  let reads = 0;
  const query = async () => {
    assert.ok(reads < pages.length, 'a repair must not repeatedly query a page');
    return pages[reads++];
  };
  return { query, checks, requests, reads: () => reads };
}

describe('collectionPage', () => {
  it('reads the entire first page once more, including changed membership, order, metadata and cursor', async (t) => {
    const old = { ...page(entry('dir/item.txt'), entry('gone.txt')), hasMore: true, nextCursor: cursor };
    const original = structuredClone(old);
    const fresh = page(
      entry('another.txt'),
      entry('dir/item.txt', { identity, isDir: true, ext: '', size: 0, mtime: 888, tags: ['new'] })
    );
    const calls = stub(t, [old, fresh], { count: 1, changed: true });
    assert.deepEqual(await collectionPage(root, false, calls.query), fresh);
    assert.deepEqual(old, original, 'an old result must not acquire the current occupant’s identity');
    assert.equal(calls.reads(), 2);
    assert.deepEqual(calls.requests, [{
      op: 'index:refreshPaths',
      arg: { rootPath: root, paths: ['dir/item.txt', 'gone.txt'], collectionOnly: true },
    }]);
  });

  it('checks only valid missing rows and sends only the eligible relative paths to the worker', async (t) => {
    const invalid = [
      '', '.', '../x', 'a/../x', '/x', 'a//x', 'a/./x', 'a\\x', 'a/x:stream', 'C:/x',
      '.Whale/wsd.json', 'a/.whale/secret', 'a/b\0x', '//server/share/x',
    ].map((rel) => entry(rel));
    const original = page(
      ...invalid, entry('a/x', { name: 'different' }), entry('x', { path: null as unknown as string }),
      entry('known.txt', { identity }), entry('a/file.txt'), entry('a/file.txt'), entry('b/file.txt')
    );
    const calls = stub(t, [original], { count: 0, changed: false }, (files) => files.slice(1));
    assert.equal(await collectionPage(root, false, calls.query), original);
    assert.deepEqual(calls.checks, [{
      location: root, files: [path.join(root, 'a/file.txt'), path.join(root, 'b/file.txt')],
    }]);
    assert.deepEqual(calls.requests, [{
      op: 'index:refreshPaths', arg: { rootPath: root, paths: ['b/file.txt'], collectionOnly: true },
    }]);
  });

  it('invalidates the full continuation after a deletion even when zero identities were added', async (t) => {
    const later = { ...page(entry('known.txt', { identity }), entry('gone.txt')), hasMore: true, nextCursor: cursor };
    const calls = stub(t, [later], { count: 0, changed: true });
    assert.deepEqual(await collectionPage(root, true, calls.query), {
      ...page(), indexChanged: true, repairedPageSize: later.entries.length,
    });
    assert.equal(calls.reads(), 1);
    assert.equal(calls.requests.length, 1);
  });

  it('retains the original unverified page if the repair worker fails', async (t) => {
    const old = page(entry('file.txt'));
    const calls = stub(t, [old], new Error('worker offline'));
    const warning = t.mock.method(console, 'warn', () => {});
    assert.equal(await collectionPage(root, false, calls.query), old);
    assert.equal(old.entries[0].identity, undefined);
    assert.equal(calls.requests.length, 1);
    assert.equal(warning.mock.callCount(), 1);
  });

  it('marks ownership conflicts only on exact unresolved paths in the refreshed page', async (t) => {
    const original = page(entry('a/x'), entry('b/x'), entry('c/x'));
    const fresh = page(entry('c/x', { identity }), entry('a/x'), entry('b/x'));
    const calls = stub(t, [original, fresh], {
      count: 1, changed: true, incomplete: true, conflicts: ['a/x', 'c/x'],
    });
    assert.deepEqual(await collectionPage(root, false, calls.query), page(
      entry('c/x', { identity }), entry('a/x', { ownershipConflict: true }), entry('b/x')
    ));
    assert.equal(calls.requests.length, 1);
  });

  it('reports a conflict-only continuation without expiring its cursor or retrying', async (t) => {
    const later = { ...page(entry('a/x')), hasMore: true, nextCursor: cursor };
    const calls = stub(t, [later], { count: 0, changed: false, incomplete: true, conflicts: ['a/x'] });
    assert.deepEqual(await collectionPage(root, true, calls.query), {
      ...page(entry('a/x', { ownershipConflict: true })), hasMore: true, nextCursor: cursor,
    });
    assert.equal(calls.requests.length, 1);
  });

  it('never refreshes read-only paths, identified rows or an already invalidated cursor', async (t) => {
    const readOnly = page(entry('locked.txt'));
    const known = page(entry('known.txt', { identity }));
    const stale = { ...page(), indexChanged: true };
    const calls = stub(t, [readOnly, known, stale], new Error('unexpected refresh'), () => []);
    assert.equal(await collectionPage(root, false, calls.query), readOnly);
    assert.equal(await collectionPage(root, false, calls.query), known);
    assert.equal(await collectionPage(root, true, calls.query), stale);
    assert.deepEqual(calls.checks, [{ location: root, files: [path.join(root, 'locked.txt')] }]);
    assert.equal(calls.requests.length, 0);
    assert.equal(readOnly.entries[0].identity, undefined);
  });
});
