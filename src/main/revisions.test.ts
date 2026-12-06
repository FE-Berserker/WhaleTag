import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp, existsSync } from 'fs';
import {
  backupRevision,
  listRevisions,
  restoreRevision,
  deleteRevision,
  cleanupRevisionsForLocation,
} from './revisions';
import { META_DIR } from '../shared/whale-meta';

async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'whale-rev-'));
}

function touchMtime(filePath: string, mtime: Date): Promise<void> {
  return fsp.utimes(filePath, mtime, mtime);
}

describe('revision history', () => {
  it('backs up a file before modification', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'version 1', 'utf8');
      await backupRevision(filePath);
      await fsp.writeFile(filePath, 'version 2', 'utf8');

      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 1);
      assert.ok(revs[0].path.endsWith('.txt'));

      const content = await fsp.readFile(revs[0].path, 'utf8');
      assert.equal(content, 'version 1');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('lists revisions newest first', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      await new Promise((r) => setTimeout(r, 50));
      await fsp.writeFile(filePath, 'v2', 'utf8');
      await backupRevision(filePath);

      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 2);
      const [first, second] = revs;
      assert.ok(first.timestamp >= second.timestamp);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('restores a revision', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      await fsp.writeFile(filePath, 'v2', 'utf8');

      const revs = await listRevisions(filePath);
      await restoreRevision(filePath, revs[0].path);
      const restored = await fsp.readFile(filePath, 'utf8');
      assert.equal(restored, 'v1');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the file mode when restoring a revision (POSIX)', async (t) => {
    if (process.platform === 'win32') {
      t.skip('POSIX mode bits are not observable on Windows');
      return;
    }
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'secret.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      // The user tightened the file to 0600 after the backup was taken; a
      // restore must not widen it back to the umask default (rename would
      // otherwise install the temp file's 0644 mode).
      await fsp.chmod(filePath, 0o600);
      await fsp.writeFile(filePath, 'v2', 'utf8');

      const revs = await listRevisions(filePath);
      await restoreRevision(filePath, revs[0].path);
      const stat = await fsp.stat(filePath);
      assert.equal(stat.mode & 0o777, 0o600);
      assert.equal(await fsp.readFile(filePath, 'utf8'), 'v1');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('backs up the current content before restoring (restore stays recoverable)', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      await fsp.writeFile(filePath, 'v2', 'utf8');

      const before = await listRevisions(filePath);
      await restoreRevision(filePath, before[0].path);

      // Restoring overwrites the newest edit; it must be captured in the same
      // history first, or a single mis-click would be unrecoverable.
      const after = await listRevisions(filePath);
      assert.equal(after.length, 2);
      const contents = await Promise.all(
        after.map((rev) => fsp.readFile(rev.path, 'utf8'))
      );
      assert.deepEqual(contents.sort(), ['v1', 'v2']);
      assert.equal(await fsp.readFile(filePath, 'utf8'), 'v1');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects restore of revision outside file revisions dir', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      const otherFile = path.join(dir, 'other.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await fsp.writeFile(otherFile, 'x', 'utf8');

      await assert.rejects(
        restoreRevision(filePath, otherFile),
        /Invalid revision path/
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a revision that is a link to some other file (no read-through)', async (t) => {
    const dir = await tmpDir();
    const other = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      const secret = path.join(other, 'secret.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await fsp.writeFile(secret, 'top secret', 'utf8');
      await backupRevision(filePath);
      await fsp.writeFile(filePath, 'v2', 'utf8');
      const [rev] = await listRevisions(filePath);
      assert.ok(rev, 'the backup exists');

      const expectRefused = async (): Promise<void> => {
        assert.equal((await listRevisions(filePath)).length, 0, 'a link is not offered');
        await assert.rejects(restoreRevision(filePath, rev.path), /Invalid revision path/);
        assert.equal(await fsp.readFile(filePath, 'utf8'), 'v2', 'the file is untouched');
        await assert.rejects(deleteRevision(filePath, rev.path), /Invalid revision path/);
        assert.equal(await fsp.readFile(secret, 'utf8'), 'top secret');
      };

      // A junction in the revision's place — creatable without any privilege
      // on Windows, and `lstat` reports it as a link there and on POSIX.
      await fsp.rm(rev.path);
      await fsp.symlink(other, rev.path, 'junction');
      await expectRefused();
      await fsp.rm(rev.path);

      // The real thing: a link to a file the renderer must never get to read.
      try {
        await fsp.symlink(secret, rev.path, 'file');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') {
          t.skip('creating file links needs a privilege this machine withholds');
          return;
        }
        throw error;
      }
      await expectRefused();
    } finally {
      await Promise.all([
        fsp.rm(dir, { recursive: true, force: true }),
        fsp.rm(other, { recursive: true, force: true }),
      ]);
    }
  });

  it('refuses a revision when the revisions folder itself is a link elsewhere', async () => {
    const dir = await tmpDir();
    const other = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      // `.whale/revisions` is redirected — a junction needs no privilege on
      // Windows — so "revisions" of doc.txt now live in another folder.
      const foreign = path.join(other, 'doc.txt');
      await fsp.mkdir(foreign, { recursive: true });
      const planted = path.join(foreign, '2026-01-01T00-00-00.000Z.txt');
      await fsp.writeFile(planted, 'planted', 'utf8');
      await fsp.mkdir(path.join(dir, META_DIR));
      await fsp.symlink(other, path.join(dir, META_DIR, 'revisions'), 'junction');

      const claimed = path.join(dir, META_DIR, 'revisions', 'doc.txt', path.basename(planted));
      assert.equal((await listRevisions(filePath)).length, 0);
      await assert.rejects(restoreRevision(filePath, claimed), /Invalid revision path/);
      assert.equal(await fsp.readFile(filePath, 'utf8'), 'v1');
      await assert.rejects(deleteRevision(filePath, claimed), /Invalid revision path/);
      assert.equal(await fsp.readFile(planted, 'utf8'), 'planted');
    } finally {
      await Promise.all([
        fsp.rm(dir, { recursive: true, force: true }),
        fsp.rm(other, { recursive: true, force: true }),
      ]);
    }
  });

  it('deleteRevision treats a revision that is already gone as deleted', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      const [rev] = await listRevisions(filePath);

      await deleteRevision(filePath, rev.path);
      await deleteRevision(filePath, rev.path); // resolves: nothing left to do
      assert.equal((await listRevisions(filePath)).length, 0);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('cleans up revisions older than max age', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'old', 'utf8');
      await backupRevision(filePath);
      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 1);

      const oldMtime = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
      await touchMtime(revs[0].path, oldMtime);

      await cleanupRevisionsForLocation(dir, 30);
      const after = await listRevisions(filePath);
      assert.equal(after.length, 0);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps recent revisions during cleanup', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'recent', 'utf8');
      await backupRevision(filePath);

      await cleanupRevisionsForLocation(dir, 30);
      const after = await listRevisions(filePath);
      assert.equal(after.length, 1);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('deleteRevision removes a single revision', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      await backupRevision(filePath);
      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 1);

      await deleteRevision(filePath, revs[0].path);
      const after = await listRevisions(filePath);
      assert.equal(after.length, 0);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('deleteRevision rejects a revision bound to another file (no arbitrary delete)', async () => {
    const dir = await tmpDir();
    try {
      const a = path.join(dir, 'a.txt');
      const b = path.join(dir, 'b.txt');
      await fsp.writeFile(a, 'v1', 'utf8');
      await fsp.writeFile(b, 'v1', 'utf8');
      await backupRevision(a);
      const revsA = await listRevisions(a);
      assert.equal(revsA.length, 1);

      await assert.rejects(
        () => deleteRevision(b, revsA[0].path),
        /Invalid revision path/
      );
      // The revision itself must survive the rejected call.
      assert.equal((await listRevisions(a)).length, 1);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps both backups when two saves land in the same millisecond', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'doc.txt');
      await fsp.writeFile(filePath, 'v1', 'utf8');
      // Same-ms collisions used to overwrite the first revision file.
      await Promise.all([backupRevision(filePath), backupRevision(filePath)]);

      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 2, 'both revisions kept');
      assert.notEqual(revs[0].path, revs[1].path);
      for (const rev of revs) {
        assert.match(
          rev.timestamp,
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
          `timestamp decodes as ISO: ${rev.timestamp}`
        );
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('lists revisions of a file without an extension (no final-dot truncation)', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'README');
      await fsp.writeFile(filePath, 'hello', 'utf8');
      await backupRevision(filePath);

      const revs = await listRevisions(filePath);
      assert.equal(revs.length, 1);
      // The old lastIndexOf('.') heuristic ate the `.000Z` of the timestamp.
      assert.match(
        revs[0].timestamp,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      );
      assert.equal(await fsp.readFile(revs[0].path, 'utf8'), 'hello');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('backupRevision is a no-op for non-existent files', async () => {
    const dir = await tmpDir();
    try {
      const filePath = path.join(dir, 'missing.txt');
      await backupRevision(filePath);
      const revDir = path.join(dir, META_DIR, 'revisions', 'missing.txt');
      assert.equal(existsSync(revDir), false);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('revision history: a `.whale` that is a link', () => {
  it('refuses to back up through the link', async () => {
    const dir = await tmpDir();
    const elsewhere = await tmpDir();
    const link = path.join(dir, META_DIR);
    try {
      const filePath = path.join(dir, 'note.txt');
      await fsp.writeFile(filePath, 'v1');
      await fsp.symlink(
        elsewhere,
        link,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      await assert.rejects(backupRevision(filePath), /symbolic link or junction/);
      assert.deepEqual(
        await fsp.readdir(elsewhere),
        [],
        'no revision folder created behind the link'
      );
    } finally {
      await fsp.rm(link, { force: true }); // the link itself, never its target
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('leaves the files a redirected revisions folder points at alone', async () => {
    const root = await tmpDir();
    const elsewhere = await tmpDir();
    const revRoot = path.join(root, META_DIR, 'revisions');
    try {
      // The location's `.whale/revisions` is a link to somebody else's folder,
      // which holds an old file a cleanup pass would otherwise delete.
      await fsp.mkdir(path.join(root, META_DIR), { recursive: true });
      const old = path.join(elsewhere, '2026-01-01T00-00-00.000Z.txt');
      await fsp.writeFile(old, 'keep');
      await touchMtime(old, new Date('2026-01-01T00:00:00Z'));
      await fsp.symlink(
        elsewhere,
        revRoot,
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      await cleanupRevisionsForLocation(root, 1);
      assert.equal(await fsp.readFile(old, 'utf8'), 'keep');
      assert.deepEqual(await fsp.readdir(elsewhere), [path.basename(old)]);
    } finally {
      await fsp.rm(revRoot, { force: true }); // the link itself, never its target
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });
});
