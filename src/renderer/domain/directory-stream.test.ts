import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryStream } from './directory-stream';

const header = { head: [], prefix: 'C:\\work\\', names: ['docs.v2', 'Hello 世界.TXT'], directoryCount: 1 };
const first = { offset: 0, sizes: [0], modified: ['2026-12-01'] };
const last = { offset: 1, sizes: [42], modified: ['2026-12-02'] };

describe('directory progress', () => {
  it('retains directory types, names, order and old snapshots while patches arrive', () => {
    const stream = createDirectoryStream();
    stream.accept(header);
    const initial = stream.snapshot(2)!;
    assert.equal(initial[0].extension, '');
    assert.equal(initial[0].isDirectory, true);
    assert.equal(initial[1].path, header.prefix + header.names[1]);
    assert.equal(initial[1].extension, 'txt');
    stream.accept(first);
    const partial = stream.snapshot(1)!;
    assert.equal(partial.length, 1);
    assert.equal(partial[0].metadataPending, undefined);
    assert.equal(initial[0].metadataPending, true);
    assert.equal(stream.finish(2), undefined);
    stream.accept(last);
    const complete = stream.finish(2)!;
    assert.equal(complete[0], partial[0]);
    assert.equal(complete[1].size, 42);
    assert.equal(initial[1].size, 0);
    assert.equal(stream.finish(1), undefined);
  });

  it('rejects lost, duplicate, mismatched and out-of-order batches', () => {
    for (const invalid of [last, header, { ...first, modified: [] },
      { offset: 0, sizes: [0, 0, 0], modified: ['', '', ''] }]) {
      const stream = createDirectoryStream();
      stream.accept(header);
      assert.equal(stream.accept(invalid), false);
      stream.accept(first);
      stream.accept(last);
      assert.equal(stream.finish(2), undefined);
    }
    const stream = createDirectoryStream();
    stream.accept(header);
    stream.accept(first);
    assert.equal(stream.accept(first), false);
    assert.equal(stream.finish(2), undefined);
  });
});
