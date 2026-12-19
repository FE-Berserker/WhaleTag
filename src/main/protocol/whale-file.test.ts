import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { setAllowedRoots } from '../allowed-roots';
import { encodeWhaleFileUrl } from '../../shared/whale-file-url';
import { handleWhaleFileRequest } from './whale-file';

/**
 * The `whale-file://` handler's own logic — the allowed-roots gate in front
 * of the stat, the regular-file check, the 403/404 mapping — lived only in
 * main.ts and had no test. Range math itself is covered by
 * protocol-range.test.ts; URL encoding by whale-file-url.test.ts.
 */
describe('whale-file protocol handler', () => {
  let base: string;
  let root: string;
  let outside: string;
  let file: string;
  const BYTES = '0123456789';

  before(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'whale-file-proto-'));
    root = path.join(base, 'root');
    outside = path.join(base, 'outside');
    await mkdir(path.join(root, 'sub'), { recursive: true });
    await mkdir(outside);
    file = path.join(root, 'sub', 'clip.mp4');
    await writeFile(file, BYTES);
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    setAllowedRoots([root]);
  });

  after(async () => {
    setAllowedRoots([]);
    await rm(base, { recursive: true, force: true });
  });

  const get = (url: string, headers?: Record<string, string>): Promise<Response> =>
    handleWhaleFileRequest(new Request(url, { headers }));

  it('streams a file inside a location with its MIME type and the document sandbox', async () => {
    const res = await get(encodeWhaleFileUrl(file)!);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    // A whale-file answer must never run as a page of its own.
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(await res.text(), BYTES);
  });

  it('serves a Range request as 206 with the requested slice', async () => {
    const res = await get(encodeWhaleFileUrl(file)!, { Range: 'bytes=2-4' });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), `bytes 2-4/${BYTES.length}`);
    assert.equal(await res.text(), '234');
  });

  it('refuses a file outside every location with 403, before reading it', async () => {
    const res = await get(
      encodeWhaleFileUrl(path.join(outside, 'secret.txt'))!
    );
    assert.equal(res.status, 403);
    assert.match(await res.text(), /^Refused: path is outside any configured location/);
  });

  it('refuses a UNC target with 403 without opening a network session', async () => {
    // The lexical gate runs before `stat`: stat'ing this would make Windows
    // authenticate to `nas` with the logged-on user's credentials.
    const res = await get('whale-file://nas/share/clip.mp4');
    assert.equal(res.status, 403);
    assert.match(await res.text(), /^Refused/);
  });

  it('answers 404 for a directory and 400 for a URL of another scheme', async () => {
    const dirRes = await get(encodeWhaleFileUrl(path.join(root, 'sub'))!);
    assert.equal(dirRes.status, 404);
    assert.equal(await dirRes.text(), 'Not a regular file');

    const other = await get('https://example.com/clip.mp4');
    assert.equal(other.status, 400);
    assert.equal(await other.text(), 'Malformed whale-file URL');
  });

  it('refuses everything while no location is configured', async () => {
    setAllowedRoots([]);
    try {
      const res = await get(encodeWhaleFileUrl(file)!);
      assert.equal(res.status, 403);
      assert.match(await res.text(), /^Refused: no configured locations/);
    } finally {
      setAllowedRoots([root]);
    }
  });
});
