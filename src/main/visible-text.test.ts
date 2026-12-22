import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { visibleApprovalText } from './visible-text';

describe('visibleApprovalText', () => {
  it('preserves ordinary Unicode but replaces controls and bidi overrides', () => {
    assert.equal(
      visibleApprovalText('齿轮\u202E箱\n\u2066ISO\u2069\u200F'),
      '齿轮\uFFFD箱\uFFFD\uFFFDISO\uFFFD\uFFFD'
    );
    assert.equal(visibleApprovalText('普通 file.txt'), '普通 file.txt');
  });
});
