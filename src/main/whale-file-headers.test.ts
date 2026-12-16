import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { whaleFileResponseHeaders, WHALE_FILE_DOCUMENT_CSP } from './whale-file-headers';
import { createFileRangeResponse } from './protocol-range';
import { mimeForPath } from './extension-protocol';

describe('whaleFileResponseHeaders', () => {
  it('carries the MIME type, revalidation caching, nosniff and a sandbox document policy', () => {
    const headers = whaleFileResponseHeaders('image/png');
    assert.equal(headers.get('Content-Type'), 'image/png');
    assert.equal(headers.get('Cache-Control'), 'no-cache');
    assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(headers.get('Content-Security-Policy'), WHALE_FILE_DOCUMENT_CSP);
  });

  it('the document policy allows no origin, script, form or frame', () => {
    const directives = WHALE_FILE_DOCUMENT_CSP.split(';').map((d) => d.trim());
    assert.ok(directives.includes('sandbox'), 'sandboxed with no allow-* token');
    assert.equal(directives.find((d) => d.startsWith('sandbox ')), undefined);
    assert.equal(directives.find((d) => d.startsWith('default-src ')), "default-src 'none'");
    for (const name of ['script-src', 'allow-scripts', 'allow-same-origin', 'allow-forms']) {
      assert.equal(WHALE_FILE_DOCUMENT_CSP.includes(name), false, `${name} is not granted`);
    }
  });

  it('nosniff is sent for every type mimeForPath can produce, octet-stream included', () => {
    // An extensionless image keeps displaying: nosniff only blocks media
    // loads labelled text/html, text/plain, text/json or application/json.
    const types = new Set<string>();
    for (const ext of [
      '', 'html', 'svg', 'txt', 'json', 'js', 'png', 'mp4', 'bin', 'jfif', 'exe',
    ]) {
      types.add(mimeForPath(`C:/library/photo.${ext}`));
    }
    assert.ok(types.has('application/octet-stream'));
    for (const mime of types) {
      const headers = whaleFileResponseHeaders(mime);
      assert.equal(headers.get('X-Content-Type-Options'), 'nosniff', mime);
      assert.equal(headers.get('Content-Security-Policy'), WHALE_FILE_DOCUMENT_CSP, mime);
    }
  });

  it('survives createFileRangeResponse untouched on both 200 and 206 answers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-file-headers-'));
    try {
      const file = join(dir, 'a.png');
      writeFileSync(file, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
      for (const range of [undefined, 'bytes=0-3']) {
        const req = new Request('whale-file:///C:/library/a.png', {
          headers: range ? { Range: range } : {},
        });
        const res = createFileRangeResponse(
          file,
          req,
          whaleFileResponseHeaders('image/png'),
          8
        );
        assert.equal(res.status, range ? 206 : 200);
        assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(res.headers.get('Content-Security-Policy'), WHALE_FILE_DOCUMENT_CSP);
        assert.equal(res.headers.get('Content-Type'), 'image/png');
        assert.equal(res.headers.get('Accept-Ranges'), 'bytes');
        // Drain so the stream's fd is released before the temp dir goes away.
        await res.body?.cancel();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
