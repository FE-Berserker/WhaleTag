import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp, realpathSync } from 'fs';
import {
  atomicWriteText,
  atomicWriteBytes,
  atomicWriteJson,
} from './atomic-write';
import { runWriter, writeRaceDir } from './test-support/write-race';

/** Per-test scratch directory under the OS temp root. */
async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-atomic-'));
}

describe('atomic write helpers', () => {
  it('A2 — a second process must not sweep a live temp before rename', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'shared.json');
    const read = async (name: string) => JSON.parse(await fsp.readFile(name, 'utf8'));
    await fsp.writeFile(file, JSON.stringify({ writer: 'initial' }));
    const first = await runWriter(dir, 'atomic', 'a', async (temp) => {
      assert.ok(temp);
      assert.equal(path.dirname(temp), dir);
      assert.notEqual(temp, file);
      assert.deepEqual(await read(temp), { writer: 'a' });
      assert.deepEqual(await read(file), { writer: 'initial' });

      const second = await runWriter(dir, 'atomic', 'b');
      const afterB = await read(file);
      const live = await read(temp);
      t.diagnostic(JSON.stringify({ second, afterB, live }));
      assert.deepEqual(second, { ok: true });
      assert.deepEqual(afterB, { writer: 'b' });
      assert.deepEqual(live, { writer: 'a' }, 'B must leave the synced temp of A intact');
    });
    const disk = await read(file);
    t.diagnostic(JSON.stringify({ first, disk }));
    assert.deepEqual((await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
    assert.deepEqual(first, { ok: true });
    assert.deepEqual(disk, { writer: 'a' }, 'A publishes last');
  });

  it('writes text and reads it back', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'test.txt');
      await atomicWriteText(file, 'hello world');
      assert.equal(await fsp.readFile(file, 'utf8'), 'hello world');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('writes bytes and reads them back', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'test.bin');
      const data = Buffer.from([0x00, 0x01, 0x02, 0xff]);
      await atomicWriteBytes(file, data);
      assert.deepEqual(await fsp.readFile(file), data);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('writes json and reads it back', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'test.json');
      await atomicWriteJson(file, { a: 1, b: 'two' });
      const content = await fsp.readFile(file, 'utf8');
      assert.equal(content, JSON.stringify({ a: 1, b: 'two' }, null, 2));
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('overwrites an existing file atomically', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'existing.txt');
      await fsp.writeFile(file, 'old');
      await atomicWriteText(file, 'new');
      assert.equal(await fsp.readFile(file, 'utf8'), 'new');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps unowned temps even with old timestamps, reused PIDs or no local PID', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'target.txt');
    const unknown = [
      `${file}.${process.pid}.1.tmp`,
      `${file}.99999999.7.tmp`,
      path.join(dir, `.whale-${'a'.repeat(32)}.tmp`),
    ];
    for (const temp of unknown) {
      await fsp.writeFile(temp, 'unpublished');
      await fsp.utimes(temp, 1, 1);
    }
    await atomicWriteText(file, 'fresh');
    await atomicWriteBytes(path.join(dir, 'thumb.jpg'), Buffer.from('image'), {
      sweepScope: 'directory',
    });
    assert.equal(await fsp.readFile(file, 'utf8'), 'fresh');
    for (const temp of unknown) assert.equal(await fsp.readFile(temp, 'utf8'), 'unpublished');
  });

  it('never truncates or unlinks a file that won the exclusive temp creation race', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'target.txt');
    await fsp.writeFile(file, 'old');
    const open = fsp.open;
    let occupied = '';
    t.mock.method(fsp, 'open', async (temp: string, flags: string, mode?: number) => {
      occupied = temp;
      await fsp.writeFile(temp, 'someone else');
      return open(temp, flags, mode);
    }, { times: 1 });
    await assert.rejects(atomicWriteText(file, 'new'), { code: 'EEXIST' });
    assert.equal(await fsp.readFile(file, 'utf8'), 'old');
    await atomicWriteText(file, 'retry');
    assert.equal(await fsp.readFile(file, 'utf8'), 'retry');
    assert.equal(await fsp.readFile(occupied, 'utf8'), 'someone else');
  });

  it('runs the final guard before rename and preserves the old file when it fails', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'guarded.json');
      await fsp.writeFile(file, 'old');
      await assert.rejects(atomicWriteText(file, 'new', {
        beforePublish: (target) => {
          assert.equal(target, file);
          throw new Error('redirect detected');
        },
      }), /redirect detected/);
      assert.equal(await fsp.readFile(file, 'utf8'), 'old');
      assert.deepEqual((await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('checks the guard again after a transient rename failure, without retrying a guard refusal', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'guarded.json');
    await fsp.writeFile(file, 'old');
    const renames = failRenamesWith('EBUSY', 1);
    let checks = 0;
    try {
      await assert.rejects(atomicWriteText(file, 'new', {
        beforePublish() {
          if (++checks > 1) throw Object.assign(new Error('guard refused'), { code: 'EACCES' });
        },
      }), /guard refused/);
      assert.equal(renames.attempts(), 1);
      assert.equal(checks, 2);
      assert.equal(await fsp.readFile(file, 'utf8'), 'old');
    } finally {
      renames.restore();
    }
  });

  /** Makes `fsp.rename` report `code` for the first `times` calls. */
  function failRenamesWith(code: string, times: number): { attempts: () => number; restore: () => void } {
    const realRename = fsp.rename;
    let attempts = 0;
    fsp.rename = ((from: Parameters<typeof fsp.rename>[0], to: Parameters<typeof fsp.rename>[1]) => {
      attempts += 1;
      if (attempts <= times) {
        return Promise.reject(
          Object.assign(new Error(`${code}: operation not permitted, rename`), { code })
        );
      }
      return realRename(from, to);
    }) as typeof fsp.rename;
    return { attempts: () => attempts, restore: () => void (fsp.rename = realRename) };
  }

  it('retries a rename refused by a transient Windows sharing violation', async () => {
    const dir = await tmpDir();
    // An antivirus scanner, the search indexer or a sync client holding the
    // just-written file: Windows answers EPERM (or EBUSY) until it lets go.
    const failing = failRenamesWith('EPERM', 2);
    try {
      const file = path.join(dir, 'wsd.json');
      await atomicWriteText(file, '{"tags":["a"]}');
      assert.equal(await fsp.readFile(file, 'utf8'), '{"tags":["a"]}');
      assert.equal(failing.attempts(), 3, 'two refused renames, then the real one');
      assert.deepEqual((await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
    } finally {
      failing.restore();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('gives up after the bounded retries and leaves the old file in place', async () => {
    const dir = await tmpDir();
    const failing = failRenamesWith('EBUSY', Number.POSITIVE_INFINITY);
    try {
      const file = path.join(dir, 'wsd.json');
      await fsp.writeFile(file, 'old');
      await assert.rejects(atomicWriteText(file, 'new'), { code: 'EBUSY' });
      assert.equal(failing.attempts(), 9, 'the first attempt plus eight retries');
      assert.equal(await fsp.readFile(file, 'utf8'), 'old', 'the published file is untouched');
      assert.deepEqual((await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
    } finally {
      failing.restore();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('does not retry a rename that failed for a reason other than a sharing violation', async () => {
    const dir = await tmpDir();
    const failing = failRenamesWith('ENOENT', Number.POSITIVE_INFINITY);
    try {
      await assert.rejects(atomicWriteText(path.join(dir, 'wsd.json'), 'new'), { code: 'ENOENT' });
      assert.equal(failing.attempts(), 1, 'reported at once');
    } finally {
      failing.restore();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('serializes same-target writes across path aliases', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'concurrent.txt');
      // Keep a raw `child/..` alias instead of letting path.join normalize it.
      // Both spellings must share one queue or Windows can still race renames.
      await fsp.mkdir(path.join(dir, 'child'));
      const alias = `${dir}${path.sep}child${path.sep}..${path.sep}concurrent.txt`;
      const payloads = Array.from(
        { length: 24 },
        (_, i) => `payload-${i}-${'x'.repeat(4096)}`
      );
      await Promise.all(
        payloads.map((data, i) => atomicWriteText(i % 2 ? alias : file, data))
      );
      assert.ok(payloads.includes(await fsp.readFile(file, 'utf8')));
      const tmpFiles = (await fsp.readdir(dir)).filter((f) => f.endsWith('.tmp'));
      assert.deepEqual(tmpFiles, [], 'no abandoned or deleted in-flight temps');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('applies a restrictive mode to the final file (POSIX)', async (t) => {
    if (process.platform === 'win32') {
      t.skip('POSIX mode bits are not observable on Windows');
      return;
    }
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'mcp-config.json');
      await atomicWriteJson(file, { token: 'secret' }, { mode: 0o600 });
      const stat = await fsp.stat(file);
      assert.equal(
        stat.mode & 0o777,
        0o600,
        'token documents must not be group/world readable'
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects mode hardening failures without replacing the target', async (t) => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'mcp-config.json');
      await fsp.writeFile(file, 'original');
      const probe = await fsp.open(file, 'r');
      const fileHandlePrototype = Object.getPrototypeOf(probe) as fsp.FileHandle;
      await probe.close();
      t.mock.method(fileHandlePrototype, 'chmod', async () => {
        throw new Error('EPERM: chmod failed');
      });

      await assert.rejects(
        atomicWriteJson(file, { token: 'secret' }, { mode: 0o600 }),
        /EPERM: chmod failed/
      );
      assert.equal(await fsp.readFile(file, 'utf8'), 'original');
      assert.deepEqual(
        (await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')),
        [],
        'failed permission hardening cleans up its unpublished temp'
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('does not remove temp files belonging to other targets', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'target.txt');
      const other = path.join(dir, 'other.txt');
      await fsp.writeFile(`${other}.12345.1.tmp`, 'garbage');
      await atomicWriteText(file, 'data');
      const tmpFiles = (await fsp.readdir(dir)).filter((f) => f.endsWith('.tmp'));
      assert.equal(tmpFiles.length, 1, 'other target temp kept');
      assert.ok(tmpFiles[0].startsWith('other.txt.'), 'kept the right temp');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('does not mistake a prefixed target temp for this target', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'foo');
      const otherTargetTemp = path.join(dir, 'foo.jpg.12345.1.tmp');
      const unrelatedTemp = path.join(dir, 'foo.backup.tmp');
      await fsp.writeFile(otherTargetTemp, 'other target data');
      await fsp.writeFile(unrelatedTemp, 'not an atomic-write temp');

      await atomicWriteText(file, 'fresh');

      assert.equal(await fsp.readFile(file, 'utf8'), 'fresh');
      assert.equal(await fsp.readFile(otherTargetTemp, 'utf8'), 'other target data');
      assert.equal(await fsp.readFile(unrelatedTemp, 'utf8'), 'not an atomic-write temp');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  async function leaveFailedTemp(
    t: TestContext, file: string, sweepScope: 'target' | 'directory'
  ): Promise<string> {
    let failed = '';
    t.mock.method(fsp, 'rm', async (temp: string) => {
      failed = temp;
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    }, { times: 1 });
    await assert.rejects(atomicWriteBytes(file, Buffer.from('unpublished'), {
      sweepScope,
      beforePublish() { throw new Error('guard refused'); },
    }), /guard refused/);
    assert.ok(failed, 'the original cleanup was attempted');
    return failed;
  }

  it('does not unlink a replacement at a previously failed temp path', async (t) => {
    const dir = await writeRaceDir(t);
    const file = path.join(dir, 'target.txt');
    const failed = await leaveFailedTemp(t, file, 'target');
    await fsp.rename(failed, path.join(dir, 'recovered.txt'));
    await fsp.writeFile(failed, 'someone else');
    await atomicWriteText(file, 'retry');
    assert.equal(await fsp.readFile(failed, 'utf8'), 'someone else');
  });

  for (const sweepScope of ['target', 'directory'] as const) {
    it(`retries only our failed temp removal within the ${sweepScope} scope`, async (t) => {
      const dir = await writeRaceDir(t);
      const first = path.join(dir, 'first.jpg');
      const second = path.join(dir, 'second.jpg');
      const unrelated = await writeRaceDir(t);
      const failed = await leaveFailedTemp(t, first, sweepScope);
      await atomicWriteBytes(path.join(unrelated, 'first.jpg'), Buffer.from('other'), { sweepScope });
      assert.equal(await fsp.readFile(failed, 'utf8'), 'unpublished');
      await atomicWriteBytes(second, Buffer.from('second'), { sweepScope });
      if (sweepScope === 'target') {
        assert.equal(await fsp.readFile(failed, 'utf8'), 'unpublished');
        await atomicWriteBytes(first, Buffer.from('first'), { sweepScope });
      }
      await assert.rejects(fsp.stat(failed), { code: 'ENOENT' });
      assert.equal(await fsp.readFile(second, 'utf8'), 'second');
    });
  }
});
