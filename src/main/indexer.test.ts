import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import { buildCollectionReport, buildIndex, buildIndexReport, buildTouchReport } from './indexer';
import { identityFromStat } from './sidecar-identity';
import { META_DIR } from '../shared/whale-meta';

describe('buildTouchReport (the watcher’s targeted walk)', () => {
  /** root/notes.txt (tagged "keep"), root/pkg/{one.txt, lib/two.txt},
   *  root/node_modules/x.js, root/.whale/wsd.json. */
  async function makeRoot(): Promise<string> {
    const root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'whale-touch-'));
    await Promise.all([
      fsp.mkdir(path.join(root, META_DIR), { recursive: true }),
      fsp.mkdir(path.join(root, 'pkg', 'lib'), { recursive: true }),
      fsp.mkdir(path.join(root, 'node_modules'), { recursive: true }),
    ]);
    await Promise.all([
      fsp.writeFile(path.join(root, 'notes.txt'), 'notes'),
      fsp.writeFile(path.join(root, 'pkg', 'one.txt'), 'one'),
      fsp.writeFile(path.join(root, 'pkg', 'lib', 'two.txt'), 'two'),
      fsp.writeFile(path.join(root, 'node_modules', 'x.js'), 'x'),
      fsp.writeFile(
        path.join(root, META_DIR, 'wsd.json'),
        JSON.stringify({ version: 1, files: { 'notes.txt': { tags: ['keep'] } } })
      ),
    ]);
    return root;
  }

  async function rm(root: string): Promise<void> {
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }

  it('samples file and folder identities from the same lstat on full and targeted walks', async () => {
    const root = await makeRoot();
    try {
      const paths = ['notes.txt', 'pkg'];
      const all = await buildIndex(root);
      const touched = await buildTouchReport(root, paths);
      for (const rel of paths) {
        const file = path.join(root, rel);
        const stat = await fsp.lstat(file, { bigint: true });
        const identity = identityFromStat(stat);
        assert.ok(identity);
        const item = all.find((row) => row.path === rel)!;
        assert.equal(item.identity, identity);
        assert.equal(item.mtime, (await fsp.lstat(file)).mtime.getTime());
        assert.deepEqual(touched.entries.find((row) => row.path === rel), item);
      }
    } finally {
      await rm(root);
    }
  });

  it('follows a file link for search metadata without trusting the target identity', async (t) => {
    const root = await makeRoot();
    const file = path.join(root, 'notes.txt');
    const lstat = fsp.lstat;
    try {
      // A simulated link permits the test to run without the Windows
      // privilege to create real file links. stat still reads the real file.
      const link = await lstat(file, { bigint: true });
      link.isSymbolicLink = () => true;
      link.isFile = () => false;
      t.mock.method(fsp, 'lstat', async (target: string, options: { bigint: true }) =>
        target === file ? link : lstat(target, options));
      for (const entries of [await buildIndex(root), (await buildTouchReport(root, ['notes.txt'])).entries]) {
        const row = entries.find((e) => e.path === 'notes.txt')!;
        assert.equal(row.size, 5);
        assert.equal(row.identity, undefined);
      }
      const follow = t.mock.method(fsp, 'stat');
      const report = await buildCollectionReport(root, ['notes.txt']);
      assert.deepEqual(report.unreadable, ['notes.txt']);
      assert.deepEqual(report.entries, []);
      assert.equal(follow.mock.calls.length, 0, 'collection refresh must not inspect a link target');
    } finally {
      t.mock.restoreAll();
      await rm(root);
    }
  });

  it('yields one fresh entry for a changed file, carrying its tags', async () => {
    const root = await makeRoot();
    try {
      const report = await buildTouchReport(root, ['notes.txt']);
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.removed, []);
      assert.deepEqual(report.unreadable, []);
      assert.equal(report.entries.length, 1);
      assert.equal(report.entries[0].path, 'notes.txt');
      assert.equal(report.entries[0].size, 5);
      assert.deepEqual(report.entries[0].tags, ['keep']);
    } finally {
      await rm(root);
    }
  });

  it('reports a deleted file as removed and re-reads nothing', async () => {
    const root = await makeRoot();
    try {
      await fsp.rm(path.join(root, 'notes.txt'));
      const report = await buildTouchReport(root, ['notes.txt']);
      assert.deepEqual(report.removed, ['notes.txt']);
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.entries, []);
      assert.deepEqual(report.unreadable, []);
    } finally {
      await rm(root);
    }
  });

  it('walks a touched directory and everything under it', async () => {
    const root = await makeRoot();
    try {
      const report = await buildTouchReport(root, ['pkg']);
      assert.deepEqual(report.replaced, ['pkg']);
      assert.deepEqual(report.removed, []);
      assert.deepEqual(
        report.entries.map((e) => e.path).sort(),
        ['pkg', 'pkg/lib', 'pkg/lib/two.txt', 'pkg/one.txt']
      );
      assert.equal(report.entries.find((e) => e.path === 'pkg')?.isDir, true);
    } finally {
      await rm(root);
    }
  });

  it('indexes explicit directory tags from the parent, with filename parsing limited to files', async () => {
    const root = await makeRoot();
    try {
      await fsp.mkdir(path.join(root, 'folder [not-a-tag]'));
      await fsp.writeFile(path.join(root, 'doc [embedded].txt'), 'data');
      await fsp.writeFile(path.join(root, META_DIR, 'wsd.json'), JSON.stringify({
        version: 1, files: { pkg: { tags: ['project'] }, 'doc [embedded].txt': { tags: ['stored'] } },
      }));
      await fsp.mkdir(path.join(root, 'pkg', META_DIR));
      await fsp.writeFile(path.join(root, 'pkg', META_DIR, 'wsd.json'), JSON.stringify({
        version: 1, files: { lib: { tags: ['library'] } },
      }));
      const touched = ['folder [not-a-tag]', 'doc [embedded].txt', 'pkg'];
      for (const report of [await buildIndexReport(root), await buildTouchReport(root, touched)]) {
        const tags = new Map(report.entries.map((entry) => [entry.path, entry.tags]));
        assert.deepEqual(tags.get('pkg'), ['project']);
        assert.deepEqual(tags.get('pkg/lib'), ['library']);
        assert.deepEqual(tags.get('folder [not-a-tag]'), []);
        assert.deepEqual(tags.get('doc [embedded].txt'), ['embedded', 'stored']);
      }
    } finally {
      await rm(root);
    }
  });

  it('reports a deleted directory as removed, without touching its old rows', async () => {
    const root = await makeRoot();
    try {
      await fsp.rm(path.join(root, 'pkg'), { recursive: true, force: true });
      const report = await buildTouchReport(root, ['pkg']);
      assert.deepEqual(report.removed, ['pkg']);
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.entries, []);
      assert.deepEqual(report.unreadable, []);
    } finally {
      await rm(root);
    }
  });

  it('leaves the ignored trees and anything outside the root alone', async () => {
    const root = await makeRoot();
    try {
      const report = await buildTouchReport(root, [
        'node_modules/x.js',
        '.whale/wsd.json',
        '../outside.txt',
      ]);
      assert.deepEqual(report.entries, []);
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.removed, []);
      assert.equal(report.unreadable.length, 1, 'an out-of-root path is reported, never silently dropped');
      assert.ok(report.unreadable[0].endsWith('outside.txt'));
    } finally {
      await rm(root);
    }
  });

  it('never treats the location root itself as a touched path', async () => {
    const root = await makeRoot();
    try {
      const report = await buildTouchReport(root, ['']);
      assert.deepEqual(report.entries, [], 'a blanket marker must not be turned into a walk of the root');
      assert.deepEqual(report.unreadable, [path.resolve(root)]);
    } finally {
      await rm(root);
    }
  });

  it('a path that fails for a reason other than ENOENT is unreadable, not removed', async () => {
    const root = await makeRoot();
    try {
      // A NUL byte makes every `lstat` fail with ERR_INVALID_ARG_VALUE —
      // Windows reports ENOTDIR-style cases as ENOENT, so this is the one
      // non-ENOENT failure that behaves the same on every platform.
      const report = await buildTouchReport(root, ['notes.txt/\u0000child.txt']);
      assert.deepEqual(report.removed, []);
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.entries, []);
      assert.equal(report.unreadable.length, 1);
      assert.ok(report.unreadable[0].includes('child.txt'));
    } finally {
      await rm(root);
    }
  });

  it('never walks through a linked folder, just as the full walk does not descend into one', async (t) => {
    const root = await makeRoot();
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-touch-outside-'));
    const link = path.join(root, 'link');
    try {
      await fsp.writeFile(path.join(outside, 'secret.txt'), 'outside');
      // A junction needs no symlink privilege on Windows.
      try {
        await fsp.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        t.skip(`directory links cannot be created here: ${(error as Error).message}`);
        return;
      }
      assert.equal(await fsp.readFile(path.join(link, 'secret.txt'), 'utf8'), 'outside');

      const report = await buildTouchReport(root, ['link', 'link/secret.txt']);
      assert.deepEqual(report.entries, [], 'nothing from the tree behind the link is indexed');
      assert.deepEqual(report.replaced, []);
      assert.deepEqual(report.removed, ['link'], 'the linked folder itself goes, as after a full walk');
      const collection = await buildCollectionReport(root, ['link', 'link/secret.txt']);
      assert.deepEqual(collection.entries, []);
      assert.deepEqual(collection.removed, []);
      assert.deepEqual(collection.unreadable.sort(), ['link', 'link/secret.txt']);
      assert.equal(report.unreadable.length, 1, 'the path behind the link is reported, never silently dropped');
      assert.equal(path.basename(report.unreadable[0]), 'secret.txt');
    } finally {
      // The link goes first, so removing the location cannot be led into the
      // other tree.
      await fsp.rm(link, { force: true }).catch(() => undefined);
      await rm(root);
      await rm(outside);
    }
  });
  it('reads one sidecar batch per parent for a mixed file and directory touch', async () => {
    const root = await makeRoot();
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      await fsp.writeFile(path.join(root, 'second.txt'), 'second');
      await fsp.writeFile(path.join(root, META_DIR, 'wsd.json'), '{malformed');

      await fsp.mkdir(path.join(root, 'empty'));
      const report = await buildTouchReport(root, ['notes.txt', 'empty', 'second.txt']);
      assert.deepEqual(report.entries.map((entry) => entry.path), ['notes.txt', 'empty', 'second.txt']);
      assert.ok(report.entries.every((entry) => entry.tagsUnreadable));
      assert.equal(
        warnings.filter((message) => message.startsWith('[indexer] Sidecar read failed')).length,
        1,
        'sibling entries share one read and one degradation warning'
      );
    } finally {
      console.warn = originalWarn;
      await rm(root);
    }
  });
});

describe('buildIndex sidecar degradation', () => {
  it('keeps indexing healthy directories when another wsd.json is malformed', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-indexer-'));
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      const goodDir = path.join(root, 'good');
      const badDir = path.join(root, 'bad');
      await Promise.all([
        fsp.mkdir(path.join(goodDir, META_DIR), { recursive: true }),
        fsp.mkdir(path.join(badDir, META_DIR), { recursive: true }),
      ]);
      await Promise.all([
        fsp.writeFile(path.join(goodDir, 'plain.txt'), 'good'),
        fsp.writeFile(path.join(badDir, 'plain.txt'), 'bad'),
        fsp.writeFile(
          path.join(goodDir, META_DIR, 'wsd.json'),
          JSON.stringify({ version: 1, files: { 'plain.txt': { tags: ['keep'] } } })
        ),
        fsp.writeFile(path.join(badDir, META_DIR, 'wsd.json'), '{malformed'),
      ]);

      const entries = await buildIndex(root);
      const good = entries.find((entry) => entry.path === 'good/plain.txt');
      const bad = entries.find((entry) => entry.path === 'bad/plain.txt');
      assert.deepEqual(good?.tags, ['keep']);
      assert.equal(good?.tagsUnreadable, undefined, 'a readable sidecar is authoritative');
      assert.deepEqual(bad?.tags, []);
      assert.equal(
        bad?.tagsUnreadable,
        true,
        'the ingester must keep the stored tags for this row'
      );
      assert.equal(warnings.length, 1, 'the degraded directory is surfaced');
    } finally {
      console.warn = originalWarn;
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('reports a complete walk when every directory is readable', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-indexer-'));
    try {
      await fsp.mkdir(path.join(root, 'nested'), { recursive: true });
      await fsp.writeFile(path.join(root, 'nested', 'file.txt'), 'x');

      const report = await buildIndexReport(root);
      assert.equal(report.complete, true);
      assert.deepEqual(report.unreadable, []);
      assert.ok(report.entries.some((entry) => entry.path === 'nested/file.txt'));
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});
