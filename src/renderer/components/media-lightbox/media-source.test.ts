/**
 * Where the lightbox gets its bytes: the MIME fallback, the streaming URL
 * and the one fetch helper the object-URL cache reads through.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { encodeWhaleFileUrl } from '../../../shared/whale-file-url';
import { loadBlobFor, mimeTypeOf, streamingUrlFor } from './media-source';

const realFetch = globalThis.fetch;
/** Every URL fetched in the order it was requested. */
const fetched: string[] = [];
let respond: () => Response = () =>
  new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));

beforeEach(() => {
  fetched.length = 0;
  respond = () =>
    new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
  (globalThis as { fetch: unknown }).fetch = (url: string) => {
    fetched.push(url);
    return Promise.resolve(respond());
  };
});

afterEach(() => {
  (globalThis as { fetch: unknown }).fetch = realFetch;
});

describe('mimeTypeOf', () => {
  it('maps the common image and video extensions, whatever their case', () => {
    assert.equal(mimeTypeOf('A.JPG'), 'image/jpeg');
    assert.equal(mimeTypeOf('photo.PNG'), 'image/png');
    assert.equal(mimeTypeOf('clip.MOV'), 'video/quicktime');
    assert.equal(mimeTypeOf('/album/dir.name/odd.3gp'), 'video/3gpp');
  });

  it('falls back by kind for an extension the map does not name', () => {
    assert.equal(mimeTypeOf('old-movie.wmv'), 'video/mp4');
    assert.equal(mimeTypeOf('no-extension'), 'video/mp4');
  });
});

describe('streamingUrlFor', () => {
  it('hands out the protocol URL the shared encoder builds', () => {
    assert.ok(streamingUrlFor('C:\\photos\\a b.jpg'));
    assert.equal(streamingUrlFor('C:\\photos\\a b.jpg'), encodeWhaleFileUrl('C:\\photos\\a b.jpg'));
  });

  it('returns null for a path that has no URL, like the encoder', () => {
    assert.equal(streamingUrlFor('relative.jpg'), encodeWhaleFileUrl('relative.jpg'));
    assert.equal(streamingUrlFor('relative.jpg'), null);
  });
});

describe('loadBlobFor', () => {
  it('fetches over whale-file:// and keeps a type the protocol did name', async () => {
    const blob = await loadBlobFor('/album/a.png');
    assert.deepEqual(fetched, [encodeWhaleFileUrl('/album/a.png')]);
    assert.equal(blob.type, 'image/png');
    assert.equal(blob.size, 3);
  });

  it('re-types an uninformative response as the extension says', async () => {
    respond = () =>
      new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'application/octet-stream' }));
    assert.equal((await loadBlobFor('/album/a.jpg')).type, 'image/jpeg');
    respond = () => new Response(new Blob([new Uint8Array([1, 2, 3])]));
    assert.equal((await loadBlobFor('/album/a.mp4')).type, 'video/mp4');
  });

  it('rejects with the protocol error instead of an empty blob', async () => {
    respond = () => new Response('gone', { status: 404 });
    await assert.rejects(loadBlobFor('/album/a.jpg'), /Could not read file \(HTTP 404\): a\.jpg/);
  });
});
