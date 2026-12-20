import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { formatBytes } from './format-bytes';

describe('formatBytes', () => {
  it('returns "0 B" for 0', () => {
    assert.equal(formatBytes(0), '0 B');
  });

  it('formats bytes (< 1 KB) without decimal', () => {
    assert.equal(formatBytes(1), '1 B');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1023), '1023 B');
  });

  it('formats KB with one decimal', () => {
    assert.equal(formatBytes(1024), '1.0 KB');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(1024 * 10), '10.0 KB');
  });

  it('formats MB with one decimal', () => {
    assert.equal(formatBytes(1024 * 1024), '1.0 MB');
    assert.equal(formatBytes(1024 * 1024 * 5), '5.0 MB');
    assert.equal(formatBytes(1024 * 1024 * 5.25), '5.3 MB');
  });

  it('formats GB with two decimals', () => {
    assert.equal(formatBytes(1024 * 1024 * 1024), '1.00 GB');
    assert.equal(formatBytes(1024 * 1024 * 1024 * 2), '2.00 GB');
  });

  it('handles non-finite / negative inputs gracefully', () => {
    assert.equal(formatBytes(NaN), '0 B');
    assert.equal(formatBytes(-1), '0 B');
    assert.equal(formatBytes(Infinity), '0 B');
  });
});
