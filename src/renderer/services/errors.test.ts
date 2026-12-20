import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { errorMessage, isReadOnlyRefusal } from './errors';

describe('errorMessage', () => {
  it('uses an Error message', () => {
    assert.equal(errorMessage(new Error('EACCES: permission denied')), 'EACCES: permission denied');
  });

  it('passes a thrown string through unchanged', () => {
    assert.equal(errorMessage('boom'), 'boom');
  });

  it('stringifies non-Error rejects', () => {
    assert.equal(errorMessage({ code: 'EPERM' }), '[object Object]');
    assert.equal(errorMessage(42), '42');
  });

  it('never returns an empty string for nullish values', () => {
    assert.equal(errorMessage(null), 'null');
    assert.equal(errorMessage(undefined), 'undefined');
  });
});

describe('isReadOnlyRefusal', () => {
  it("recognises main's read-only location refusal as it arrives over IPC", () => {
    assert.equal(
      isReadOnlyRefusal(
        new Error(
          "Error invoking remote method 'folderMeta:write': Error: Refused: the location containing this path is read-only (C:\\share)"
        )
      ),
      true
    );
  });

  it('recognises the file system refusing a write (a share this account may only view)', () => {
    assert.equal(isReadOnlyRefusal(new Error("EACCES: permission denied, mkdir 'C:\\share\\.whale'")), true);
    assert.equal(isReadOnlyRefusal(new Error("EPERM: operation not permitted, open 'C:\\share\\.whale\\wsm.json'")), true);
    assert.equal(isReadOnlyRefusal(new Error('EROFS: read-only file system, rename')), true);
    assert.equal(isReadOnlyRefusal('EACCES'), true);
  });

  it('is false for any other failure, which still has to be reported', () => {
    assert.equal(isReadOnlyRefusal(new Error('ENOSPC: no space left on device, write')), false);
    assert.equal(isReadOnlyRefusal(new Error('EBUSY: resource busy or locked, unlink')), false);
    assert.equal(isReadOnlyRefusal(null), false);
    assert.equal(isReadOnlyRefusal(undefined), false);
  });
});
