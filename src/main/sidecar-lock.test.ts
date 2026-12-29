import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FOLDER_SIDECAR_FILE, META_DIR } from '../shared/whale-meta';
import { withSidecarWriteLock } from './sidecar-lock';
import { copySidecar, moveSidecar, readSidecar, removeSidecar, writeSidecar } from './sidecar';
import { writeRaceDir } from './test-support/write-race';

describe('A3 — sidecar write lock', () => {
  it('rechecks a transient release failure without removing a successor or replaying the write', async (t) => {
    const dir = await writeRaceDir(t);
    const lock = path.join(dir, META_DIR, 'wsd.lock');
    const next = path.join(lock, 'next-owner');
    const rmdir = fsp.rmdir;
    let attempts = 0;
    let commits = 0;
    t.mock.method(fsp, 'rmdir', async (file: string) => {
      if (file === lock && ++attempts === 1) {
        await rmdir(lock);
        await fsp.mkdir(next, { recursive: true });
        throw Object.assign(new Error('release raced with another owner'), { code: 'EPERM' });
      }
      return rmdir(file);
    });
    await withSidecarWriteLock(dir, async () => { commits++; });
    assert.equal(commits, 1);
    assert.deepEqual(await fsp.readdir(lock), ['next-owner']);
  });

  it('retries a busy empty lock but propagates persistent permission errors', async (t) => {
    const dir = await writeRaceDir(t);
    const lock = path.join(dir, META_DIR, 'wsd.lock');
    const rmdir = fsp.rmdir;
    let attempts = 0;
    let denied = false;
    t.mock.method(fsp, 'rmdir', async (file: string) => {
      if (file === lock && (++attempts === 1 || denied)) {
        throw Object.assign(new Error('cannot release lock'), { code: denied ? 'EACCES' : 'EBUSY' });
      }
      return rmdir(file);
    });
    await withSidecarWriteLock(dir, async () => {});
    assert.equal(attempts, 2);
    await assert.rejects(fsp.lstat(lock), { code: 'ENOENT' });
    denied = true;
    await assert.rejects(withSidecarWriteLock(dir, async () => {}), { code: 'EACCES' });
    assert.deepEqual(await fsp.readdir(lock), []);
  });

  it('times out without stealing an old foreign lock, then permits a retry', async (t) => {
    const dir = await writeRaceDir(t);
    const meta = path.join(dir, META_DIR);
    const target = path.join(meta, FOLDER_SIDECAR_FILE);
    const file = path.join(dir, 'a.txt');
    await writeSidecar(file, { description: 'keep' });
    const original = await fsp.readFile(target);
    const lock = path.join(meta, 'wsd.lock');
    const foreign = path.join(lock, `${'0'.repeat(24)}.2147483647.${'1'.repeat(32)}`);
    await fsp.mkdir(foreign, { recursive: true });
    await fsp.utimes(lock, 1, 1);
    const pending = assert.rejects(writeSidecar(file, { tags: ['busy'] }), {
      code: 'EBUSY', message: /retry/i,
    });
    assert.deepEqual(await readSidecar(file), { description: 'keep' });
    await pending;
    assert.deepEqual(await fsp.readFile(target), original);
    assert.deepEqual((await fsp.readdir(meta)).sort(), [FOLDER_SIDECAR_FILE, 'wsd.lock']);
    await fsp.rmdir(foreign);
    await fsp.rmdir(lock);
    await writeSidecar(file, { tags: ['retry'] });
    assert.deepEqual(await readSidecar(file), { description: 'keep', tags: ['retry'] });
  });

  it('releases on errors and lets unrelated directories commit independently', async (t) => {
    const dir = await writeRaceDir(t);
    const other = await writeRaceDir(t);
    const failure = new Error('mutation failed');
    await assert.rejects(withSidecarWriteLock(dir, async () => {
      await writeSidecar(path.join(other, 'b.txt'), { tags: ['parallel'] });
      throw failure;
    }), failure);
    assert.deepEqual(await fsp.readdir(path.join(dir, META_DIR)), []);
    await writeSidecar(path.join(dir, 'a.txt'), { tags: ['retry'] });
    assert.deepEqual(await fsp.readdir(path.join(dir, META_DIR)), [FOLDER_SIDECAR_FILE]);
    assert.deepEqual(await readSidecar(path.join(other, 'b.txt')), { tags: ['parallel'] });
  });

  it('does not create metadata on empty reads, removals, moves or legacy copy sources', async (t) => {
    const dir = await writeRaceDir(t);
    const other = await writeRaceDir(t);
    const file = path.join(dir, 'a.txt');
    const dest = path.join(other, 'b.txt');
    assert.equal(await readSidecar(file), null);
    await removeSidecar(file);
    await moveSidecar(file, dest);
    assert.deepEqual(await fsp.readdir(dir), []);
    assert.deepEqual(await fsp.readdir(other), []);
    const meta = path.join(dir, META_DIR);
    await fsp.mkdir(meta);
    await fsp.writeFile(path.join(meta, 'a.txt.json'), JSON.stringify({ tags: ['legacy'] }));
    await copySidecar(file, dest);
    assert.deepEqual(await fsp.readdir(meta), ['a.txt.json']);
    assert.deepEqual(await readSidecar(dest), { tags: ['legacy'] });
  });

  it('keeps the aggregate when deleting an untagged file named wsd', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'a.txt');
    await writeSidecar(file, { tags: ['keep'] });
    await removeSidecar(path.join(dir, 'wsd'));
    assert.deepEqual(await readSidecar(file), { tags: ['keep'] });
  });
});
