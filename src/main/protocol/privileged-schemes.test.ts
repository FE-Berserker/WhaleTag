import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PRIVILEGED_SCHEMES } from './privileged-schemes';

type Privileges = Record<string, unknown>;

function privilegesOf(scheme: string): Privileges {
  const entry = PRIVILEGED_SCHEMES.find((s) => s.scheme === scheme);
  assert.ok(entry, `${scheme} is registered`);
  return entry.privileges as Privileges;
}

/**
 * The privilege list is read once at startup and is security-relevant: a
 * scheme that is `standard` without `secure` (or vice versa) gets an opaque
 * or untrusted origin, and every extra flag (`supportFetchAPI`, `stream`,
 * `allowServiceWorkers`, `bypassCSP`, `corsEnabled`) widens what a document
 * on that scheme can do. Pin the exact shape so a change here is deliberate.
 */
describe('privileged custom schemes', () => {
  it('registers exactly the two self-served schemes', () => {
    assert.deepEqual(
      PRIVILEGED_SCHEMES.map((s) => s.scheme),
      ['whale-extension', 'whale-file']
    );
  });

  it('whale-extension: standard + secure and nothing more', () => {
    assert.deepEqual(privilegesOf('whale-extension'), {
      standard: true,
      secure: true,
    });
  });

  it('whale-file: standard + secure, streamable, fetchable and CORS-enabled, nothing more', () => {
    assert.deepEqual(privilegesOf('whale-file'), {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    });
  });
});
