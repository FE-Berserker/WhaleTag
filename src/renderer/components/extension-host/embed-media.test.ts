/**
 * The original-image transport on its own: Main reads and base64-encodes the
 * file (`readFileBase64`, one string over IPC), the renderer only prefixes the
 * MIME type, and a failed read rejects so `useFileEmbed` can fall back to the
 * generic icon (`useFileEmbed.test.tsx`). No DOM here — nothing in this module
 * touches `window`.
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';

type EmbedMediaModule = typeof import('./embed-media');

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
const BINARY_BASE64 = 'AAECf4D+/w==';

let readImageFileAsDataUrl: EmbedMediaModule['readImageFileAsDataUrl'];
let readFileBase64Impl: (filePath: string) => Promise<string>;
let base64Calls: string[];
let legacyReadCalls: number;
let btoaCalls: number;
let originalBtoa: typeof globalThis.btoa | undefined;

before(() => {
  base64Calls = [];
  legacyReadCalls = 0;
  readFileBase64Impl = async () => BINARY_BASE64;
  inject('-/services/ipc-api', {
    ipcApi: {
      readFileBase64: (filePath: string) => readFileBase64Impl(filePath),
      readFile: async () => {
        legacyReadCalls += 1;
        throw new Error('legacy byte-array read must not be used');
      },
    },
  });
  ({ readImageFileAsDataUrl } = require_('./embed-media') as EmbedMediaModule);
});

beforeEach(() => {
  // The whole point of the Main-side encoding: the renderer must never rebuild
  // the base64 string itself, so `btoa` is a trap for every test below.
  originalBtoa = globalThis.btoa;
  btoaCalls = 0;
  globalThis.btoa = () => {
    btoaCalls += 1;
    throw new Error('renderer base64 encoding must not be used');
  };
});

afterEach(() => {
  if (originalBtoa) globalThis.btoa = originalBtoa;
  else delete (globalThis as { btoa?: typeof globalThis.btoa }).btoa;
});

after(() => restore());

describe('embed-media original-image transport', () => {
  it('uses the Main base64 string verbatim, without byte reads or btoa', async () => {
    readFileBase64Impl = async (filePath) => {
      base64Calls.push(filePath);
      return BINARY_BASE64;
    };

    const result = await readImageFileAsDataUrl('/root/pixel.png');

    assert.equal(result, `data:image/png;base64,${BINARY_BASE64}`);
    assert.deepEqual(base64Calls, ['/root/pixel.png']);
    assert.equal(legacyReadCalls, 0);
    assert.equal(btoaCalls, 0);
  });

  it('maps every supported original-image extension to its actual MIME type', async () => {
    const cases: Array<[string, string]> = [
      ['jpg', 'image/jpeg'],
      ['jpeg', 'image/jpeg'],
      ['png', 'image/png'],
      ['gif', 'image/gif'],
      ['webp', 'image/webp'],
      ['bmp', 'image/bmp'],
      ['avif', 'image/avif'],
      ['tiff', 'image/tiff'],
      ['tif', 'image/tiff'],
      ['ico', 'image/x-icon'],
      ['svg', 'image/svg+xml'],
    ];
    for (const [extension, mime] of cases) {
      assert.equal(
        await readImageFileAsDataUrl(`/root/pixel.${extension}`),
        `data:${mime};base64,${BINARY_BASE64}`,
        extension
      );
    }
    // The extension decides, case-insensitively; only the data: URL's MIME
    // label is lower-cased, never the base64 payload.
    assert.equal(
      await readImageFileAsDataUrl('/root/Pixel.PNG'),
      `data:image/png;base64,${BINARY_BASE64}`
    );
  });

  it('labels an extension outside the list as a byte stream instead of guessing', async () => {
    assert.equal(
      await readImageFileAsDataUrl('/root/scan.heic'),
      `data:application/octet-stream;base64,${BINARY_BASE64}`
    );
  });

  it('keeps read failures rejecting into the generic-icon fallback', async () => {
    legacyReadCalls = 0;
    readFileBase64Impl = async () => {
      throw new Error('read denied');
    };

    await assert.rejects(readImageFileAsDataUrl('/root/pixel.png'), /read denied/);
    assert.equal(legacyReadCalls, 0);
    assert.equal(btoaCalls, 0);
  });
});
