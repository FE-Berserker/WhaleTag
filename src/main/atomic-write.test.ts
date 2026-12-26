import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import {
  atomicWriteText,
  atomicWriteBytes,
  atomicWriteJson,
} from './atomic-write';

/** Per-test scratch directory under the OS temp root. */
async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'whale-atomic-'));
}

describe('atomic write helpers', () => {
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

  it('cleans up stale temp files for the same target before writing', async () => {
    const dir = await tmpDir();
    try {
      const file = path.join(dir, 'target.txt');
      const stale = [
        `${file}.12345.1.tmp`,
        `${file}.12345.2.tmp`,
        `${file}.99999.7.tmp`,
      ];
      await Promise.all(stale.map((p) => fsp.writeFile(p, 'garbage')));
      await atomicWriteText(file, 'fresh');
      assert.equal(await fsp.readFile(file, 'utf8'), 'fresh');
      const tmpFiles = (await fsp.readdir(dir)).filter((f) => f.endsWith('.tmp'));
      assert.equal(tmpFiles.length, 0, 'stale temp files removed');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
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

  it('serializes same-target writes across path aliases and the stale-temp sweep', async () => {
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

  it('sweeps a thumbnail cache directory only once per session', async () => {
    const dir = await tmpDir();
    try {
      const first = path.join(dir, 'first.jpg');
      const second = path.join(dir, 'second.jpg');
      const stale = [
        `${first}.${process.pid}.900001.tmp`,
        `${second}.${process.pid}.900002.tmp`,
      ];
      await Promise.all(stale.map((file) => fsp.writeFile(file, 'stale')));
      await atomicWriteBytes(first, Buffer.from('first'), { sweepScope: 'directory' });
      assert.deepEqual(
        (await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp')),
        [],
        'one directory sweep removes dead temps for every thumbnail target'
      );

      const leftForNextSession = `${second}.${process.pid}.900003.tmp`;
      await fsp.writeFile(leftForNextSession, 'stale');
      await atomicWriteBytes(second, Buffer.from('second'), { sweepScope: 'directory' });
      assert.ok(
        (await fsp.readdir(dir)).includes(path.basename(leftForNextSession)),
        'the second write reuses the directory sweep instead of rescanning'
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
