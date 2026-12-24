import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { WhaleApi } from '../../../shared/ipc-types';
import type { SemanticRelation } from '../../../shared/semantic-relations';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;
let useSemanticRelations: typeof import('./useSemanticRelations').useSemanticRelations;
const api = {
  readSemanticRelations: async () => [],
  upsertSemanticRelation: async () => ({} as SemanticRelation),
  deleteSemanticRelation: async () => undefined,
  deleteSemanticRelations: async () => ({ deletedIds: [], missingIds: [] }),
} as unknown as WhaleApi;
const require_ = createRequire(__filename);
const savedCache = new Map<string, NodeJS.Module | undefined>();

function injectIpcMock(): void {
  const modulePath = require_.resolve('-/services/ipc-api');
  savedCache.set(modulePath, require_.cache[modulePath]);
  require_.cache[modulePath] = {
    id: modulePath, filename: modulePath, loaded: true, exports: { ipcApi: api }, children: [], paths: [],
  } as unknown as NodeJS.Module;
}

const relationA: SemanticRelation = {
  id: 'a', source: { kind: 'tag', tag: 'A' }, target: { kind: 'tag', tag: 'B' }, type: 'related', createdAt: 'now', updatedAt: 'now',
};
const relationB: SemanticRelation = { ...relationA, id: 'b', source: { kind: 'tag', tag: 'C' }, target: { kind: 'tag', tag: 'D' } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

before(async () => {
  cleanupDom = globalJsdom();
  injectIpcMock();
  ({ act, cleanup, renderHook, waitFor } = await import('@testing-library/react'));
  ({ useSemanticRelations } = await import('./useSemanticRelations'));
});
afterEach(() => cleanup());
after(() => {
  cleanupDom?.();
  for (const [modulePath, original] of savedCache) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  delete require_.cache[require_.resolve('./useSemanticRelations')];
});

describe('useSemanticRelations', () => {
  it('loads and applies non-optimistic create/edit/delete results', async () => {
    api.readSemanticRelations = async () => [relationA];
    api.upsertSemanticRelation = async (_root, draft) => ({ ...relationA, ...draft, id: draft.id ?? 'new' });
    api.deleteSemanticRelation = async () => undefined;
    const view = renderHook(() => useSemanticRelations('/root', false));
    await waitFor(() => assert.equal(view.result.current.status, 'ready'));
    assert.deepEqual(view.result.current.relations, [relationA]);
    await act(async () => { await view.result.current.upsert({ source: { kind: 'tag', tag: 'C' }, target: { kind: 'tag', tag: 'D' }, type: 'references' }); });
    assert.deepEqual(view.result.current.relations.map((relation) => relation.id), ['a', 'new']);
    await act(async () => { await view.result.current.remove('a'); });
    assert.deepEqual(view.result.current.relations.map((relation) => relation.id), ['new']);
  });

  it('applies only the main-process batch result and blocks read-only batch deletion', async () => {
    api.readSemanticRelations = async () => [relationA, relationB];
    api.deleteSemanticRelations = async (_root, ids) => ({ deletedIds: ids.filter((id) => id === 'a'), missingIds: ids.filter((id) => id !== 'a') });
    const view = renderHook(() => useSemanticRelations('/root', false));
    await waitFor(() => assert.equal(view.result.current.status, 'ready'));
    const result = await act(async () => view.result.current.removeMany(['a', 'b', 'external']));
    assert.deepEqual(result, { deletedIds: ['a'], missingIds: ['b', 'external'] });
    assert.deepEqual(view.result.current.relations, [], 'already-absent records are removed from the stale local snapshot too');
    view.rerender();
    const readOnly = renderHook(() => useSemanticRelations('/root', true));
    await waitFor(() => assert.equal(readOnly.result.current.status, 'ready'));
    await assert.rejects(readOnly.result.current.removeMany(['b']), /read-only/);
  });

  it('drops a late response from the previous location', async () => {
    const a = deferred<SemanticRelation[]>();
    const b = deferred<SemanticRelation[]>();
    api.readSemanticRelations = (root) => root === '/a' ? a.promise : b.promise;
    const view = renderHook(({ root }) => useSemanticRelations(root, false), { initialProps: { root: '/a' } });
    view.rerender({ root: '/b' });
    await act(async () => { b.resolve([relationB]); await b.promise; });
    await waitFor(() => assert.deepEqual(view.result.current.relations, [relationB]));
    await act(async () => { a.resolve([relationA]); await a.promise; });
    assert.deepEqual(view.result.current.relations, [relationB]);
  });

  it('keeps the busy lock while a batch mutation is in flight across a reload', async () => {
    const pending = deferred<{ deletedIds: string[]; missingIds: string[] }>();
    api.readSemanticRelations = async () => [relationA];
    api.deleteSemanticRelations = () => pending.promise;
    const view = renderHook(() => useSemanticRelations('/root', false));
    await waitFor(() => assert.equal(view.result.current.status, 'ready'));
    let removal!: Promise<unknown>;
    act(() => { removal = view.result.current.removeMany(['a']); });
    await waitFor(() => assert.equal(view.result.current.mutating, true));
    await act(async () => { await view.result.current.reload(); });
    assert.equal(view.result.current.mutating, true);
    await act(async () => { pending.resolve({ deletedIds: ['a'], missingIds: [] }); await removal; });
    assert.equal(view.result.current.mutating, false);
  });

  it('surfaces load failures and blocks read-only writes before IPC', async () => {
    api.readSemanticRelations = async () => { throw new Error('Malformed semantic relationships'); };
    let writes = 0;
    api.upsertSemanticRelation = async () => { writes += 1; return relationA; };
    const view = renderHook(() => useSemanticRelations('/root', true));
    await waitFor(() => assert.equal(view.result.current.status, 'error'));
    assert.match(view.result.current.error ?? '', /Malformed/);
    await assert.rejects(view.result.current.upsert({ source: { kind: 'tag', tag: 'A' }, target: { kind: 'tag', tag: 'B' }, type: 'related' }), /read-only/);
    assert.equal(writes, 0);
  });
});
