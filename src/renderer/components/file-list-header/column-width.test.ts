import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { clampColumnWidth, LIST_COLUMN_BOUNDS } from './column-width';

describe('clampColumnWidth', () => {
  it('keeps a width inside the bounds of its own column', () => {
    assert.equal(clampColumnWidth('name', 300), 300);
    assert.equal(clampColumnWidth('name', 10), LIST_COLUMN_BOUNDS.name.min);
    assert.equal(clampColumnWidth('name', 10_000), LIST_COLUMN_BOUNDS.name.max);
    assert.equal(clampColumnWidth('size', 10), LIST_COLUMN_BOUNDS.size.min);
    assert.equal(clampColumnWidth('size', 10_000), LIST_COLUMN_BOUNDS.size.max);
    assert.equal(clampColumnWidth('modified', 10), LIST_COLUMN_BOUNDS.modified.min);
    assert.equal(
      clampColumnWidth('modified', 10_000),
      LIST_COLUMN_BOUNDS.modified.max
    );
  });

  it('rounds fractional widths so a drag never persists a sub-pixel basis', () => {
    assert.equal(clampColumnWidth('name', 250.4), 250);
    assert.equal(clampColumnWidth('name', 250.6), 251);
    assert.equal(clampColumnWidth('size', 47.6), 48);
    assert.equal(clampColumnWidth('size', 128.4), 128);
  });
});
