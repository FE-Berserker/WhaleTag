import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import {
  MetaDirRedirectedError,
  assertRealMetaPath,
  hasMetaDirSegment,
  metaPathIsReal,
} from './meta-dir';
import { META_DIR } from '../shared/whale-meta';

/**
 * A junction needs no privilege on Windows; a directory symlink is the
 * equivalent elsewhere.
 */
const dirLink = process.platform === 'win32' ? 'junction' : 'dir';

async function tmpDir(prefix: string): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

/** `owner/.whale` as a link to a folder outside `owner`; both are removed. */
async function withLinkedMetaDir(
  prefix: string,
  run: (owner: string, outside: string) => Promise<void>
): Promise<void> {
  const owner = await tmpDir(prefix);
  const outside = await tmpDir(`${prefix}target-`);
  try {
    await fsp.symlink(outside, path.join(owner, '.whale'), dirLink);
    await run(owner, outside);
  } finally {
    // The link first: a recursive remove must never reach through it.
    await fsp.rm(path.join(owner, '.whale'), { force: true }).catch(() => undefined);
    await fsp.rm(owner, { recursive: true, force: true });
    await fsp.rm(outside, { recursive: true, force: true });
  }
}

describe('hasMetaDirSegment', () => {
  it('matches the folder itself, anything inside it and anything below it', () => {
    const root = path.resolve(path.sep, 'data', 'location');
    for (const flagged of [
      path.join(root, META_DIR),
      path.join(root, META_DIR, 'wsd.json'),
      path.join(root, META_DIR, 'thumbs', 'a.jpg'),
      path.join(root, META_DIR, '..', META_DIR, 'index.db'), // `..` is collapsed first
      path.join(root, 'sub', META_DIR, 'x'),
      // Either separator, the way a renderer may spell it.
      `${root}${path.sep}sub/.whale/x`.split('/').join(path.sep),
    ]) {
      assert.equal(hasMetaDirSegment(flagged, false), true, flagged);
    }
    for (const plain of [
      root,
      path.join(root, `${META_DIR}-notes`, 'x.json'),
      path.join(root, 'notes.whale'),
      path.join(root, '.whale.txt'),
      path.join(root, 'sub', '.whale2'),
    ]) {
      assert.equal(hasMetaDirSegment(plain, false), false, plain);
    }
  });

  it('follows the platform case policy through its test seam', () => {
    const upper = path.resolve(path.sep, 'data', META_DIR.toUpperCase());
    assert.equal(hasMetaDirSegment(upper, true), true, 'Windows/macOS: same folder');
    assert.equal(hasMetaDirSegment(upper, false), false, 'Linux: an ordinary hidden folder');
    assert.equal(hasMetaDirSegment(path.resolve(path.sep, 'data', META_DIR), false), true);
  });

  it('reports a malformed payload as the risky kind', () => {
    assert.equal(hasMetaDirSegment(undefined as unknown as string), true);
  });
});

describe('meta-dir guard', () => {
  it('passes a real metadata folder and a path that does not exist yet', async () => {
    const owner = await tmpDir('whale-meta-dir-');
    try {
      await fsp.mkdir(path.join(owner, '.whale', 'thumbs'), { recursive: true });
      assert.doesNotThrow(() =>
        assertRealMetaPath(owner, path.join(owner, '.whale', 'wsd.json'))
      );
      assert.doesNotThrow(() =>
        assertRealMetaPath(owner, path.join(owner, '.whale', 'thumbs', 'a.jpg'))
      );
      // No `.whale` at all: the first build creates it as a real folder.
      assert.doesNotThrow(() =>
        assertRealMetaPath(owner, path.join(owner, '.whale', 'index.db'))
      );
      assert.equal(
        metaPathIsReal(owner, path.join(owner, '.whale', 'revisions', 'x')),
        true
      );
    } finally {
      await fsp.rm(owner, { recursive: true, force: true });
    }
  });

  it('refuses a `.whale` that is a link to a folder outside the owner', async () => {
    await withLinkedMetaDir('whale-meta-dir-', async (owner, outside) => {
      for (const target of [
        path.join(owner, '.whale'),
        path.join(owner, '.whale', 'wsd.json'),
        path.join(owner, '.whale', 'thumbs', 'a.jpg'),
      ]) {
        assert.throws(
          () => assertRealMetaPath(owner, target),
          (error: unknown) =>
            error instanceof MetaDirRedirectedError &&
            error.link === path.join(owner, '.whale') &&
            /symbolic link or junction/.test(error.message) &&
            error.message.includes(path.resolve(owner)) &&
            /Replace the link with a real folder/.test(error.message),
          `expected refusal for ${target}`
        );
        assert.equal(metaPathIsReal(owner, target), false, target);
      }
      // Nothing was created on the far side.
      assert.deepEqual(await fsp.readdir(outside), []);
    });
  });

  it('refuses a link deeper down, naming that entry', async () => {
    await withLinkedMetaDir('whale-meta-dir-', async (owner, outside) => {
      // Replace the linked `.whale` with a real one that hides a linked child.
      await fsp.rm(path.join(owner, '.whale'), { force: true });
      await fsp.mkdir(path.join(owner, '.whale'));
      await fsp.mkdir(path.join(outside, 'elsewhere'));
      await fsp.symlink(
        path.join(outside, 'elsewhere'),
        path.join(owner, '.whale', 'thumbs'),
        dirLink
      );

      // The folder itself is fine, and so is a sibling beside the link.
      assert.doesNotThrow(() =>
        assertRealMetaPath(owner, path.join(owner, '.whale', 'wsd.json'))
      );
      assert.throws(
        () =>
          assertRealMetaPath(owner, path.join(owner, '.whale', 'thumbs', 'a.jpg')),
        (error: unknown) =>
          error instanceof MetaDirRedirectedError &&
          error.link === path.join(owner, '.whale', 'thumbs')
      );
    });
  });

  it('refuses a metadata FILE that is itself a link', async (t) => {
    const owner = await tmpDir('whale-meta-dir-');
    const outside = await tmpDir('whale-meta-dir-target-');
    try {
      await fsp.mkdir(path.join(owner, '.whale'));
      const victim = path.join(outside, 'victim.json');
      await fsp.writeFile(victim, '{"keep":true}', 'utf8');
      const link = path.join(owner, '.whale', 'wsd.json');
      try {
        await fsp.symlink(victim, link, 'file');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') {
          t.skip('creating file links needs a privilege this machine withholds');
          return;
        }
        throw error;
      }

      assert.throws(
        () => assertRealMetaPath(owner, link),
        (error: unknown) =>
          error instanceof MetaDirRedirectedError && error.link === link
      );
      assert.equal(
        await fsp.readFile(victim, 'utf8'),
        '{"keep":true}',
        'the guard only looks; it never touches the far side'
      );
    } finally {
      await fsp.rm(path.join(owner, '.whale'), { recursive: true, force: true });
      await fsp.rm(owner, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a dangling link just the same (lstat does not follow it)', async () => {
    await withLinkedMetaDir('whale-meta-dir-', async (owner, outside) => {
      await fsp.rm(outside, { recursive: true, force: true });
      assert.throws(
        () => assertRealMetaPath(owner, path.join(owner, '.whale', 'wsd.json')),
        MetaDirRedirectedError
      );
    });
  });

  it('starts at the owner: a link ABOVE it is the allowed-root check\u2019s business', async () => {
    const holder = await tmpDir('whale-meta-dir-');
    const real = await tmpDir('whale-meta-dir-real-');
    try {
      // `holder/photos` → `real`: a folder reached through a link, as a
      // relocated or symlink-added folder would be. Its own `.whale` is real.
      const owner = path.join(holder, 'photos');
      await fsp.symlink(real, owner, dirLink);
      await fsp.mkdir(path.join(real, '.whale'));
      assert.doesNotThrow(() =>
        assertRealMetaPath(owner, path.join(owner, '.whale', 'wsd.json'))
      );
      assert.equal(
        metaPathIsReal(owner, path.join(owner, '.whale', 'wsd.json')),
        true
      );
    } finally {
      await fsp.rm(path.join(holder, 'photos'), { force: true }).catch(() => undefined);
      await fsp.rm(holder, { recursive: true, force: true });
      await fsp.rm(real, { recursive: true, force: true });
    }
  });

  it('rejects a target outside its owner (callers derive one from the other)', async () => {
    const owner = await tmpDir('whale-meta-dir-');
    const elsewhere = await tmpDir('whale-meta-dir-other-');
    try {
      assert.throws(
        () => assertRealMetaPath(owner, path.join(elsewhere, '.whale', 'x.json')),
        /escapes its owner/
      );
      assert.throws(() => assertRealMetaPath(owner, owner), /escapes its owner/);
      assert.equal(metaPathIsReal(owner, elsewhere), false);
    } finally {
      await fsp.rm(owner, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });
});
