import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyCollectionVerification, validRecovery, type CollectionRecovery } from './collection-recovery';
import { reconcile } from '../../shared/collection-receipts';

const a = '/root/a.jpg';
const b = '/root/b.jpg';
const c = '/root/c.jpg';
const d = '/root/d.jpg';
const operationId = 'a'.repeat(32);
const identity = 'f'.repeat(64);
const file = { identity, tags: ['todo'], size: 1, mtime: 2, isDir: false };
const record: CollectionRecovery = {
  version: 1, collectionId: 'coll', rootPath: '/root', locationId: 'loc', saved: 1,
  uncertain: [a, b], proofs: [a, b].map((filePath) => ({ operationId, filePath, identity })),
  failures: [{ filePath: c, ...file, error: 'rejected' }], add: ['done'], remove: ['todo'],
  indexErrors: [{ filePath: d, error: 'offline' }],
};

describe('collection startup confirmation', () => {
  it('preserves unresolved paths and explicit failures, never double-counting an index refresh', () => {
    const error = { filePath: a, error: 'index not ready' };
    const next = applyCollectionVerification(record, { confirmed: [a], indexErrors: [error] });
    assert.deepEqual(next, {
      saved: 2, uncertain: [b], proofs: [record.proofs![1]], failures: record.failures,
      add: record.add, remove: record.remove, indexErrors: [error],
    });
    const restored = { ...record, ...next };
    assert.ok(validRecovery(restored));
    assert.equal(applyCollectionVerification(restored, { confirmed: [], indexErrors: [error] }), restored);
    assert.throws(() => applyCollectionVerification(restored, { confirmed: [a], indexErrors: [] }));
    const refreshed = applyCollectionVerification(restored, { confirmed: [], indexErrors: [] });
    assert.equal(refreshed.saved, 2);
    assert.deepEqual(refreshed.indexErrors, []);
    assert.deepEqual(refreshed.uncertain, [b]);
  });

  it('keeps unconfirmed proof across a single-file retry and separates attempts by operation id', () => {
    const retry = { ...file, filePath: c, add: record.add, remove: record.remove };
    const id = 'e'.repeat(32);
    const interrupted = reconcile(record, [retry], [], id);
    assert.deepEqual(interrupted.proofs, [...record.proofs!, { filePath: c, operationId: id, identity }]);
    assert.deepEqual(interrupted.failures, []);
    assert.deepEqual(interrupted.add, []);
    assert.ok(validRecovery({ ...record, ...interrupted }));
    const succeeded = reconcile(record, [retry], [{ filePath: c, tags: ['done'] }], id);
    assert.deepEqual(succeeded.proofs, record.proofs);
    assert.deepEqual(succeeded.uncertain, [a, b]);
    assert.equal(succeeded.saved, 2);
  });

  it('rejects forged, cross-path and duplicate evidence or confirmations', () => {
    assert.ok(validRecovery(record));
    assert.ok(validRecovery({ ...record, proofs: undefined }));
    const proof = record.proofs![0];
    for (const proofs of [
      [proof, proof], [{ ...proof, filePath: c }], [{ ...proof, operationId: 'bad' }],
      [{ ...proof, identity: 'bad' }], [{ ...proof, filePath: '/outside' }],
    ]) assert.equal(validRecovery({ ...record, proofs }), false);
    for (const confirmed of [[a, a], [d], [c], ['/outside']]) {
      assert.throws(() => applyCollectionVerification(record, { confirmed, indexErrors: [] }));
    }
    const error = { filePath: d, error: 'failed' };
    for (const indexErrors of [[error, error], [{ ...error, filePath: b }], [{ ...error, filePath: c }]]) {
      assert.throws(() => applyCollectionVerification(record, { confirmed: [a], indexErrors }));
    }
  });
});
