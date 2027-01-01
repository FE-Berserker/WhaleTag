import assert from 'node:assert/strict';
import { realpathSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import sharp from 'sharp';
import { encodeImageThumb } from './thumb-encode';

it('releases source JPEGs for immediate overwrite after encoding thumbnails', async () => {
  const dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-encode-'));
  try {
    const jpeg = await sharp({
      create: { width: 1600, height: 1000, channels: 3, background: 'teal' },
    }).jpeg().toBuffer();
    const files = Array.from({ length: 4 }, (_, i) => path.join(dir, i + '.jpg'));
    await Promise.all(files.map((file) => fs.writeFile(file, jpeg)));
    const thumbnails = await Promise.all(files.map(encodeImageThumb));
    // Overwrite in place. A rename would miss a mapping held on the old file.
    for (const [i, file] of files.entries()) {
      await fs.writeFile(file, thumbnails[i]);
      assert.deepEqual(await fs.readFile(file), thumbnails[i]);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
