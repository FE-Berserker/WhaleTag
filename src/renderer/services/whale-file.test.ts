/**
 * Co-located tests for the renderer's `whale-file://` loader: the URL it
 * requests, the error it raises on a refusal, and the MIME fallback.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWhaleFileUrl } from '../../shared/whale-file-url';
import { WhaleFileHttpError, fetchWhaleFileBlob, withFallbackMime } from './whale-file';

const savedFetch = globalThis.fetch;
let requested: string[] = [];

function serve(status: number, body: Blob | string): void {
  requested = [];
  (globalThis as { fetch: unknown }).fetch = async (input: string | URL | Request) => {
    requested.push(typeof input === 'string' ? input : input.toString());
    return new Response(body, { status, headers: { 'Content-Type': (body as Blob).type || 'text/plain' } });
  };
}

afterEach(() => {
  (globalThis as { fetch: unknown }).fetch = savedFetch;
});

describe('fetchWhaleFileBlob', () => {
  it('requests the encoded whale-file URL and returns the streamed bytes', async () => {
    serve(200, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    const blob = await fetchWhaleFileBlob('C:\\photos\\a b.png');
    assert.deepEqual(requested, [encodeWhaleFileUrl('C:\\photos\\a b.png')]);
    assert.equal(blob.type, 'image/png');
    assert.equal(blob.size, 3);
  });

  it('rejects with an HTTP error that names only the file name', async () => {
    serve(403, 'Refused: C:\\photos\\secret.png is outside every allowed location');
    await assert.rejects(
      () => fetchWhaleFileBlob('C:\\photos\\secret.png'),
      (error: unknown) => {
        assert.ok(error instanceof WhaleFileHttpError);
        assert.equal(error.status, 403);
        assert.equal(error.message, 'Could not read file (HTTP 403): secret.png');
        assert.ok(!error.message.includes('photos'), 'no directory leaks into the UI');
        return true;
      }
    );
  });

  it('maps a 404 to the same error shape', async () => {
    serve(404, 'Not found');
    await assert.rejects(
      () => fetchWhaleFileBlob('/root/gone.jpg'),
      (error: unknown) => error instanceof WhaleFileHttpError && error.status === 404
    );
  });

  it('rejects a path that has no protocol URL without issuing a request', async () => {
    serve(200, new Blob(['x']));
    await assert.rejects(
      () => fetchWhaleFileBlob('relative/odd/../photo.jpg'),
      (error: unknown) => {
        assert.ok(error instanceof WhaleFileHttpError);
        assert.equal(error.status, 0);
        assert.equal(
          error.message,
          'Could not read file (unsupported path): photo.jpg'
        );
        return true;
      }
    );
    assert.deepEqual(requested, [], 'nothing is fetched for an unencodable path');
  });
});

describe('withFallbackMime', () => {
  it('keeps a specific protocol type', () => {
    const blob = new Blob(['x'], { type: 'image/webp' });
    assert.equal(withFallbackMime(blob, 'image/jpeg'), blob, 'same object, untouched');
  });

  it('retypes an uninformative type without copying the bytes', () => {
    for (const type of ['', 'application/octet-stream', 'text/plain']) {
      const blob = new Blob(['abc'], { type });
      const typed = withFallbackMime(blob, 'image/tiff');
      assert.equal(typed.type, 'image/tiff');
      assert.equal(typed.size, 3);
    }
  });
});
