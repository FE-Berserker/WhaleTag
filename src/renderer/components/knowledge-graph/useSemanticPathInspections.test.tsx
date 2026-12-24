import globalJsdom from 'global-jsdom';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WhaleApi } from '-/../shared/ipc-types';
import type { SemanticPathInspection, SemanticRelation } from '-/../shared/semantic-relations';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;
let useSemanticPathInspections: typeof import('./useSemanticPathInspections').useSemanticPathInspections;
const api = { inspectSemanticRelationPaths: async () => [] } as unknown as WhaleApi;

function relation(path: string, id = 'rel-1'): SemanticRelation {
  return {
    id,
    source: { kind: 'tag', tag: 'source' },
    target: { kind: 'file', path },
    type: 'references',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

before(async () => {
  cleanupDom = globalJsdom();
  (window as unknown as { whale: WhaleApi }).whale = api;
  ({ act, cleanup, renderHook, waitFor } = await import('@testing-library/react'));
  ({ useSemanticPathInspections } = await import('./useSemanticPathInspections'));
});

after(() => { cleanup(); cleanupDom?.(); });

describe('semantic path inspection state', () => {
  it('keys results by location and ignores a late response from the previous root', async () => {
    const a = deferred<SemanticPathInspection[]>();
    const b = deferred<SemanticPathInspection[]>();
    api.inspectSemanticRelationPaths = (root: string) => root === '/a' ? a.promise : b.promise;
    const props = { root: '/a', relations: [relation('same.txt')] };
    const view = renderHook(
      ({ root, relations }) => useSemanticPathInspections(root, relations, 0),
      { initialProps: props }
    );
    view.rerender({ root: '/b', relations: props.relations });
    await act(async () => b.resolve([{ path: 'same.txt', status: 'file' }]));
    await waitFor(() => assert.equal(view.result.current.inspections[0]?.status, 'file'));
    await act(async () => a.resolve([{ path: 'same.txt', status: 'missing' }]));
    assert.equal(view.result.current.inspections[0]?.status, 'file');
    assert.equal(view.result.current.error, null);
  });

  it('clears old results when the next path inspection fails', async () => {
    api.inspectSemanticRelationPaths = async () => [{ path: 'a.txt', status: 'file' }];
    const view = renderHook(
      ({ relations }) => useSemanticPathInspections('/root', relations, 0),
      { initialProps: { relations: [relation('a.txt')] } }
    );
    await waitFor(() => assert.equal(view.result.current.inspections.length, 1));
    api.inspectSemanticRelationPaths = async () => { throw new Error('inspection offline'); };
    view.rerender({ relations: [relation('b.txt')] });
    await waitFor(() => assert.equal(view.result.current.error, 'inspection offline'));
    assert.deepEqual(view.result.current.inspections, []);
  });

  it('checks more than 2,000 unique paths in sequential bounded IPC batches', async () => {
    const relations = Array.from({ length: 2001 }, (_, index) => relation(`file-${index}.txt`, `rel-${index}`));
    const batchSizes: number[] = [];
    api.inspectSemanticRelationPaths = async (_root: string, paths: string[]) => {
      batchSizes.push(paths.length);
      return paths.map((path) => ({ path, status: 'file' }));
    };
    const view = renderHook(() => useSemanticPathInspections('/root', relations, 0));
    await waitFor(() => assert.equal(view.result.current.inspections.length, 2001));
    assert.deepEqual(batchSizes, [2000, 1]);
  });
});
