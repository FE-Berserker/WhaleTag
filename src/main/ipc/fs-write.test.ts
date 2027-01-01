import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'os';
import path from 'path';
import { existsSync, promises as fsp, realpathSync } from 'fs';
import type { ExecFileOptions } from 'child_process';

import { setAllowedRoots, setProtectedDirs, setReadOnlyRoots } from '../allowed-roots';
import { clearPickedFiles, rememberPickedFile } from '../picked-sources';
import { CASE_INSENSITIVE_FS } from '../path-fold';
import { readSidecarsDetailed, writeSidecar, writeSidecars, editDirectoryTags } from '../sidecar';
import { initMetadataRetries } from '../services/metadata-retry';
import { setDriveTypeQueryForTests } from '../services/trash-support';
import { tryFileSymlink } from '../test-support/file-symlink';
import {
  assertNoEscapingLinks,
  commonParentDir,
  copyEntry,
  createDirectory,
  createTextFile,
  deletePath,
  importExternal,
  moveEntry,
  renameEntry,
  runOsZip,
  writeBinaryFile,
  writeTextFile,
  type OsZipRunner,
  zipDirectory,
  zipEntries,
} from '../services/fs-write';

describe('metadata failures after a completed file operation', () => {
  for (const operation of [moveEntry, renameEntry, copyEntry]) {
    it(operation.name + ' reports a failed metadata write without undoing the file', async (t) => {
      const root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-sync-'));
      setAllowedRoots([root]);
      t.after(async () => {
        setAllowedRoots([]);
        await fsp.rm(root, { recursive: true, force: true });
      });
      const source = path.join(root, 'draft.txt');
      const dest = path.join(root, 'other');
      const target = path.join(dest, 'final.txt');
      await fsp.writeFile(source, 'text');
      await writeSidecar(source, { tags: ['review'] });
      await fsp.mkdir(path.join(dest, '.whale'), { recursive: true });
      const damaged = path.join(dest, '.whale', 'wsd.json');
      await fsp.writeFile(damaged, '{');
      const result = await operation(source, target);
      assert.equal(await fsp.readFile(target, 'utf8'), 'text');
      assert.equal(existsSync(source), operation === copyEntry);
      assert.equal(await fsp.readFile(damaged, 'utf8'), '{');
      assert.match(await fsp.readFile(path.join(root, '.whale', 'wsd.json'), 'utf8'), /review/);
      assert.equal(result.metadataSynced, false);
    });
  }
});

describe('B1: operations on a renamed file awaiting review', () => {
  it('preserves the original and the replacement until the owner has been confirmed', async (t) => {
    const root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-b1-'));
    setAllowedRoots([root]);
    t.after(async () => {
      setAllowedRoots([]);
      await fsp.rm(root, { recursive: true, force: true });
    });
    const source = path.join(root, 'before');
    const original = path.join(root, 'after');
    const dest = path.join(root, 'elsewhere', 'after');
    await fsp.mkdir(path.dirname(dest));
    await fsp.writeFile(source, 'original');
    await writeSidecar(source, { tags: ['approved'] });
    await fsp.rename(source, original);
    await fsp.writeFile(source, 'new');
    await assert.rejects(moveEntry(original, dest), /ownership/);
    await assert.rejects(renameEntry(original, dest), /ownership/);
    await assert.rejects(deletePath(original, false), /ownership/);
    assert.equal(await fsp.readFile(original, 'utf8'), 'original');
    assert.equal(await fsp.readFile(source, 'utf8'), 'new');
    const result = await readSidecarsDetailed(root, ['before', 'after']);
    assert.deepEqual(result.sidecars, {});
    assert.equal(result.issues[0]?.kind, 'ownership');
  });
});

describe('cross-volume move', () => {
  for (const scenario of ['stable', 'added', 'edited', 'destination changed'] as const) {
    it(`checks both trees before removing any source (${scenario})`, async (t) => {
      const root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-cross-'));
      setAllowedRoots([root]);
      t.after(async () => {
        setAllowedRoots([]);
        await fsp.rm(root, { recursive: true, force: true });
      });
      await initMetadataRetries(path.join(root, 'profile'));
      const src = path.join(root, 'source');
      const dst = path.join(root, 'destination');
      const original = path.join(src, 'nested', 'file');
      const copied = path.join(dst, 'nested', 'file');
      await fsp.mkdir(path.dirname(original), { recursive: true });
      await fsp.writeFile(original, 'ABC');
      const rename = fsp.rename;
      t.mock.method(fsp, 'rename', async (a: string, b: string) => {
        if (a === src && b === dst) throw Object.assign(new Error('different volume'), { code: 'EXDEV' });
        return rename(a, b);
      });
      const open = fsp.open;
      t.mock.method(fsp, 'open', async (...args: Parameters<typeof open>) => {
        const handle = await open(...args);
        if (args[0] === copied && args[1] === 'ax') {
          const close = handle.close.bind(handle);
          t.mock.method(handle, 'close', async () => {
            await close();
            if (scenario === 'added') await fsp.writeFile(path.join(src, 'new'), 'late');
            if (scenario === 'edited') await fsp.writeFile(original, 'XYZ');
            if (scenario === 'destination changed') await fsp.writeFile(copied, 'XYZ');
          });
        }
        return handle;
      });
      if (scenario === 'stable') {
        await moveEntry(src, dst);
        assert.ok(!existsSync(src));
        assert.equal(await fsp.readFile(copied, 'utf8'), 'ABC');
      } else {
        await assert.rejects(moveEntry(src, dst), /changed|incomplete/);
        assert.equal(await fsp.readFile(original, 'utf8'), scenario === 'edited' ? 'XYZ' : 'ABC');
        if (scenario === 'added') assert.equal(await fsp.readFile(path.join(src, 'new'), 'utf8'), 'late');
      }
    });
  }
});

describe('fs-write createTextFile', () => {
  it('rejects an existing file without changing its bytes', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    const file = path.join(root, 'existing.txt');
    setAllowedRoots([root]);
    try {
      await fsp.writeFile(file, 'original', 'utf8');
      await assert.rejects(
        createTextFile(file, 'replacement'),
        /File already exists/
      );
      assert.equal(await fsp.readFile(file, 'utf8'), 'original');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('allows only one winner when concurrent creates target the same path', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    const file = path.join(root, 'race.txt');
    setAllowedRoots([root]);
    try {
      const results = await Promise.allSettled([
        createTextFile(file, 'first'),
        createTextFile(file, 'second'),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
      assert.ok(['first', 'second'].includes(await fsp.readFile(file, 'utf8')));
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('fs-write writeTextFile exports', () => {
  it('atomically overwrites UTF-8 inside a writable location and rejects outside paths', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-text-export-'));
    const root = await fsp.realpath(scratch);
    const file = path.join(root, 'graph.json');
    setAllowedRoots([root]);
    try {
      await fsp.writeFile(file, 'old', 'utf8');
      await writeTextFile(file, '{"format":"whale-knowledge-graph-view"}\n');
      assert.match(await fsp.readFile(file, 'utf8'), /whale-knowledge-graph-view/);
      await assert.rejects(writeTextFile(path.join(root, 'graph.txt'), '{}'), /\.json/);
      await assert.rejects(writeTextFile(path.join(root, '.whale', 'graph.json'), '{}'), /metadata folder/);
      await assert.rejects(writeTextFile(path.join(scratch, '..', 'outside.json'), '{}'));
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses a read-only location without modifying the old export', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-text-export-ro-'));
    const root = await fsp.realpath(scratch);
    const file = path.join(root, 'graph.json');
    await fsp.writeFile(file, 'original', 'utf8');
    setAllowedRoots([root]);
    setReadOnlyRoots([root]);
    try {
      await assert.rejects(writeTextFile(file, 'replacement'));
      assert.equal(await fsp.readFile(file, 'utf8'), 'original');
    } finally {
      setReadOnlyRoots([]);
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses an in-location export junction that resolves into .whale', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-text-export-link-'));
    const root = await fsp.realpath(scratch);
    const metadata = path.join(root, '.whale');
    await fsp.mkdir(metadata);
    const relationStore = path.join(metadata, 'wrel.json');
    await fsp.writeFile(relationStore, 'original', 'utf8');
    const link = path.join(root, 'export-link');
    await fsp.symlink(metadata, link, process.platform === 'win32' ? 'junction' : 'dir');
    setAllowedRoots([root]);
    try {
      await assert.rejects(writeTextFile(path.join(link, 'wrel.json'), 'replacement'), /metadata folder/);
      assert.equal(await fsp.readFile(relationStore, 'utf8'), 'original');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('fs-write picked exports vs the app data folder', () => {
  it("refuses a picked export into the data folder, through a junction too", async () => {
    const scratch = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-export-data-'));
    const root = realpathSync.native(scratch);
    const data = path.join(root, 'data');
    const trustRecord = path.join(data, 'known-roots.json');
    await fsp.mkdir(data);
    await fsp.writeFile(trustRecord, 'original', 'utf8');
    // The data folder is outside every location — exactly the situation the
    // picked-file grant exists for — so only the resolved export check stands
    // between the grant and the trust record.
    setAllowedRoots([path.join(root, 'elsewhere')]);
    setProtectedDirs([data]);
    try {
      rememberPickedFile(trustRecord, 'text-export');
      await assert.rejects(writeTextFile(trustRecord, '{"roots":[]}'), /app's own data folder/);
      assert.equal(await fsp.readFile(trustRecord, 'utf8'), 'original');

      const chart = path.join(data, 'chart.png');
      rememberPickedFile(chart, 'image-export');
      await assert.rejects(writeBinaryFile(chart, Buffer.from('png').toString('base64')), /app's own data folder/);
      assert.equal(existsSync(chart), false);

      // A junction in the picked folder that leads into the data folder.
      const link = path.join(root, 'export-link');
      await fsp.symlink(data, link, process.platform === 'win32' ? 'junction' : 'dir');
      const viaLink = path.join(link, 'known-roots.json');
      rememberPickedFile(viaLink, 'text-export');
      await assert.rejects(writeTextFile(viaLink, 'replacement'), /app's own data folder/);
      assert.equal(await fsp.readFile(trustRecord, 'utf8'), 'original');
    } finally {
      clearPickedFiles();
      setProtectedDirs([]);
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

/**
 * The approval dialog serializes only one call at a time, but MCP clients can
 * issue parallel calls. Two copies/moves that both pass the "destination does
 * not exist" check must not silently replace each other (merge-over-wipe).
 */
describe('fs-write concurrent copies/moves to one destination', () => {
  it('lets exactly one concurrent copy win and never overwrites the loser', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const a = path.join(root, 'a.txt');
      const b = path.join(root, 'b.txt');
      const dest = path.join(root, 'out.txt');
      await fsp.writeFile(a, 'AAAA', 'utf8');
      await fsp.writeFile(b, 'BBBB', 'utf8');

      const results = await Promise.allSettled([
        copyEntry(a, dest),
        copyEntry(b, dest),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
      // Whichever won, the destination holds that source's exact bytes.
      assert.ok(['AAAA', 'BBBB'].includes(await fsp.readFile(dest, 'utf8')));
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('lets exactly one concurrent move win and keeps both sources otherwise', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const a = path.join(root, 'a.txt');
      const b = path.join(root, 'b.txt');
      const dest = path.join(root, 'moved.txt');
      await fsp.writeFile(a, 'AAAA', 'utf8');
      await fsp.writeFile(b, 'BBBB', 'utf8');

      const results = await Promise.allSettled([
        moveEntry(a, dest),
        moveEntry(b, dest),
      ]);
      const won = results.filter((r) => r.status === 'fulfilled').length;
      assert.equal(won, 1);
      // Exactly one source disappeared; the other is untouched.
      const survivors = [a, b].filter((p) => existsSync(p));
      assert.equal(survivors.length, 1);
      // The destination holds the bytes of the source that MOVED, not the one
      // that stayed — so derive the expected content from the missing source.
      assert.equal(await fsp.readFile(dest, 'utf8'), survivors[0] === a ? 'BBBB' : 'AAAA');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses to replace an existing destination and keeps its bytes', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const src = path.join(root, 'src.txt');
      const dest = path.join(root, 'keep.txt');
      await fsp.writeFile(src, 'SOURCE', 'utf8');
      await fsp.writeFile(dest, 'KEEP', 'utf8');

      await assert.rejects(copyEntry(src, dest), /file already exists/i);
      assert.equal(await fsp.readFile(dest, 'utf8'), 'KEEP');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

/**
 * `fs.cp` walks its own output when a folder is copied into its subtree, and
 * the cross-device move fallback removes the source it is copying from. The
 * renderer refuses such targets, but the MCP tools build the destination from
 * agent-supplied paths — the main process must refuse on its own.
 */
describe('fs-write — a folder is never moved or copied into itself', () => {
  it('refuses to copy a folder into its own subtree and leaves the tree as it was', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const folder = path.join(root, 'photos');
      await fsp.mkdir(path.join(folder, 'sub'), { recursive: true });
      await fsp.writeFile(path.join(folder, 'sub', 'a.txt'), 'A', 'utf8');

      await assert.rejects(
        copyEntry(folder, path.join(folder, 'sub', 'photos')),
        /cannot be moved or copied into itself/
      );
      // One level, or deeper: both are refused before anything is created.
      await assert.rejects(
        copyEntry(folder, path.join(folder, 'sub', 'x', 'y', 'photos')),
        /cannot be moved or copied into itself/
      );
      assert.deepEqual((await fsp.readdir(path.join(folder, 'sub'))).sort(), ['a.txt']);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses to move a folder into its own subtree and keeps it where it was', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const folder = path.join(root, 'docs');
      await fsp.mkdir(path.join(folder, 'nested'), { recursive: true });
      await fsp.writeFile(path.join(folder, 'nested', 'n.md'), '# n', 'utf8');

      await assert.rejects(
        moveEntry(folder, path.join(folder, 'nested', 'docs')),
        /cannot be moved or copied into itself/
      );
      assert.equal(
        await fsp.readFile(path.join(folder, 'nested', 'n.md'), 'utf8'),
        '# n'
      );
      assert.deepEqual(await fsp.readdir(path.join(folder, 'nested')), ['n.md']);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('does not get in the way of an ordinary move or copy next to the source', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-fs-write-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const folder = path.join(root, 'photos');
      const target = path.join(root, 'target');
      await fsp.mkdir(folder);
      await fsp.mkdir(target);
      await fsp.writeFile(path.join(folder, 'a.txt'), 'A', 'utf8');

      // Into a sibling folder, and with a similar name beside the source:
      // neither is inside the source, both must go through.
      await copyEntry(folder, path.join(target, 'photos'));
      await moveEntry(path.join(target, 'photos'), path.join(root, 'photos-backup'));
      assert.equal(await fsp.readFile(path.join(root, 'photos-backup', 'a.txt'), 'utf8'), 'A');
      // A file has no subtree: the guard never applies to it.
      await moveEntry(
        path.join(root, 'photos-backup', 'a.txt'),
        path.join(folder, 'renamed.txt')
      );
      assert.equal(await fsp.readFile(path.join(folder, 'renamed.txt'), 'utf8'), 'A');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('fs-write commonParentDir', () => {
  const base = path.resolve(os.tmpdir(), 'whale-zip-plan');

  it('uses the shared folder when all sources are siblings', () => {
    const dir = path.join(base, 'a');
    assert.equal(commonParentDir([path.join(dir, 'x.txt'), path.join(dir, 'y.txt')]), dir);
  });

  it('walks up to the common ancestor for sources in different folders', () => {
    const sources = [
      path.join(base, 'a', 'x.txt'),
      path.join(base, 'b', 'y.txt'),
      path.join(base, 'b', 'c', 'z.txt'),
    ];
    assert.equal(commonParentDir(sources), base);
  });

  it('handles a single source (its own folder) and relative input', () => {
    const single = path.join(base, 'a', 'x.txt');
    assert.equal(commonParentDir([single]), path.dirname(single));
    assert.equal(commonParentDir([path.relative(process.cwd(), single)]), path.dirname(single));
  });

  it('rejects an empty selection', () => {
    assert.throws(() => commonParentDir([]), /at least one path/);
  });
});

describe('fs-write bounded OS zip processes', () => {
  function assertProcessLimits(options: ExecFileOptions): void {
    assert.equal(options.timeout, 120_000);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal(options.maxBuffer, 1024 * 1024);
  }

  function invocationArchive(file: string, args: string[]): string {
    if (file === 'zip') return args[2];
    if (file === 'python3') return args[3];
    const match = / -DestinationPath '((?:[^']|'')+)'$/.exec(args[3]);
    assert.ok(match, 'PowerShell invocation contains a staging destination');
    return match[1].replace(/''/g, "'");
  }

  it('applies the limits to PowerShell and resolves only after creating the archive', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, "O'Brien.txt");
      const archive = path.join(scratch, 'out.zip');
      const calls: Array<{ file: string; args: string[]; options: ExecFileOptions }> = [];
      const runner: OsZipRunner = async (file, args, options) => {
        calls.push({ file, args, options });
        await fsp.writeFile(invocationArchive(file, args), 'PK\u0003\u0004');
      };

      assert.equal(await runOsZip([source], archive, runner, 'win32'), archive);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].file, 'powershell.exe');
      assert.ok(calls[0].args[3].includes("O''Brien.txt'"));
      assertProcessLimits(calls[0].options);
      const staging = invocationArchive(calls[0].file, calls[0].args);
      assert.notEqual(staging, archive, 'OS tool never writes the final path directly');
      assert.ok(staging.endsWith('.zip'), 'PowerShell staging name keeps a .zip suffix');
      assert.equal(existsSync(staging), false, 'successful rename leaves no staging file');
      assert.equal(existsSync(archive), true);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('surfaces a PowerShell timeout instead of resolving without an archive', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const expected = new Error('PowerShell process timed out');
      const archive = path.join(scratch, 'out.zip');
      let staging = '';
      const runner: OsZipRunner = async (file, args, options) => {
        assertProcessLimits(options);
        staging = invocationArchive(file, args);
        await fsp.writeFile(staging, 'partial archive');
        throw expected;
      };
      await assert.rejects(
        runOsZip([path.join(scratch, 'input')], archive, runner, 'win32'),
        (error: unknown) => {
          assert.equal(error, expected);
          return true;
        }
      );
      assert.ok(staging.includes('out.zip.tmp-'));
      assert.equal(existsSync(staging), false, 'failed attempt removes its partial archive');
      assert.equal(existsSync(archive), false, 'failed attempt never publishes the final path');
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('bounds zip and python3 while preserving the relative archive layout', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const sources = [
        path.join(scratch, 'a', 'x.txt'),
        path.join(scratch, 'b', 'y.txt'),
      ];
      const archive = path.join(scratch, 'out.zip');
      const calls: Array<{ file: string; args: string[]; options: ExecFileOptions }> = [];
      const runner: OsZipRunner = async (file, args, options) => {
        calls.push({ file, args, options });
        if (file === 'zip') {
          throw Object.assign(new Error('zip is unavailable'), { code: 'ENOENT' });
        }
        await fsp.writeFile(invocationArchive(file, args), 'PK\u0003\u0004');
      };

      assert.equal(await runOsZip(sources, archive, runner, 'linux'), archive);
      assert.deepEqual(calls.map((call) => call.file), ['zip', 'python3']);
      for (const call of calls) {
        assertProcessLimits(call.options);
        assert.equal(call.options.cwd, scratch);
      }
      const staging = invocationArchive(calls[0].file, calls[0].args);
      assert.deepEqual(calls[0].args, [
        '-r',
        '-q',
        staging,
        path.join('a', 'x.txt'),
        path.join('b', 'y.txt'),
      ]);
      assert.deepEqual(JSON.parse(calls[1].args[2]), [
        [sources[0], path.join('a', 'x.txt')],
        [sources[1], path.join('b', 'y.txt')],
      ]);
      assert.equal(calls[1].args[3], staging);
      assert.notEqual(staging, archive);
      assert.equal(existsSync(staging), false);
      assert.equal(existsSync(archive), true);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('never hands the zip CLI a source that reads as an option', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      // A folder literally called `-r` would otherwise reach `zip` as a switch.
      const sources = [
        path.join(scratch, '-r', 'a.txt'),
        path.join(scratch, 'b', 'c.txt'),
      ];
      const calls: Array<{ file: string; args: string[] }> = [];
      const runner: OsZipRunner = async (file, args) => {
        calls.push({ file, args });
        await fsp.writeFile(invocationArchive(file, args), 'PK\u0003\u0004');
      };

      assert.equal(
        await runOsZip(sources, path.join(scratch, 'out.zip'), runner, 'linux'),
        path.join(scratch, 'out.zip')
      );
      assert.deepEqual(calls[0].args.slice(3), [
        `./${path.join('-r', 'a.txt')}`,
        path.join('b', 'c.txt'),
      ]);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('rejects a timed-out python3 fallback with the underlying detail', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const runner: OsZipRunner = async (file, _args, options) => {
        assertProcessLimits(options);
        if (file === 'zip') {
          throw Object.assign(new Error('zip is unavailable'), { code: 'ENOENT' });
        }
        throw new Error('python3 process timed out');
      };
      await assert.rejects(
        runOsZip([path.join(scratch, 'input')], path.join(scratch, 'out.zip'), runner, 'linux'),
        /python3 fallback failed: python3 process timed out/
      );
      assert.equal(existsSync(path.join(scratch, 'out.zip')), false);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('maps process-limit errors without echoing source paths and cleans staging', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'private-input.txt');
      const archive = path.join(scratch, 'out.zip');
      const cases = [
        {
          error: Object.assign(new Error(`Command failed with ${source}`), {
            killed: true,
            signal: 'SIGKILL',
          }),
          message: 'ZIP packaging timed out after 120 seconds.',
        },
        {
          error: Object.assign(new Error(`stdout maxBuffer length exceeded ${source}`), {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
          }),
          message: 'ZIP packaging output exceeded the 1 MiB limit.',
        },
      ];
      for (const testCase of cases) {
        const runner: OsZipRunner = async (file, args) => {
          await fsp.writeFile(invocationArchive(file, args), 'partial');
          throw testCase.error;
        };
        await assert.rejects(runOsZip([source], archive, runner, 'win32'), (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, testCase.message);
          assert.equal(error.message.includes(source), false, 'user error hides raw argv');
          return true;
        });
        assert.equal(existsSync(archive), false);
      }
      assert.deepEqual(
        (await fsp.readdir(scratch)).filter((name) => name.includes('.tmp-')),
        [],
        'both limit failures clean their staging files'
      );
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('creates a real short archive through the default bounded runner', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'source');
      const archive = path.join(scratch, 'out.zip');
      await fsp.mkdir(source);
      await fsp.writeFile(path.join(source, 'hello.txt'), 'hello', 'utf8');

      assert.equal(await runOsZip([source], archive), archive);
      const bytes = await fsp.readFile(archive);
      assert.ok(bytes.length > 4);
      assert.equal(bytes.subarray(0, 2).toString(), 'PK');
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

/**
 * The destination check runs before the OS tool starts — up to 120 s before
 * the archive exists. A name taken in that window must surface at publish
 * time; `rename` would have replaced the newcomer silently.
 */
describe('fs-write zip publish never replaces a newcomer', () => {
  function stagingOf(file: string, args: string[]): string {
    if (file === 'zip') return args[2];
    if (file === 'python3') return args[3];
    const match = / -DestinationPath '((?:[^']|'')+)'$/.exec(args[3]);
    assert.ok(match, 'PowerShell invocation contains a staging destination');
    return match[1].replace(/''/g, "'");
  }

  function noStagingLeft(scratch: string): Promise<void> {
    return fsp.readdir(scratch).then((names) => {
      assert.deepEqual(
        names.filter((name) => name.includes('.tmp-')),
        [],
        'no staging archive is left behind'
      );
    });
  }

  it('surfaces a name taken while the tool ran and leaves the newcomer untouched', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'source');
      const archive = path.join(scratch, 'out.zip');
      await fsp.mkdir(source);
      const runner: OsZipRunner = async (file, args) => {
        await fsp.writeFile(stagingOf(file, args), 'PK\u0003\u0004 staged');
        // Something (the user in Explorer, another process) claims the name
        // after the pre-check passed but before the archive is published.
        await fsp.writeFile(archive, 'created meanwhile', 'utf8');
      };

      await assert.rejects(
        runOsZip([source], archive, runner, 'win32'),
        /A file already exists at/
      );
      assert.equal(await fsp.readFile(archive, 'utf8'), 'created meanwhile');
      await noStagingLeft(scratch);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('moves on to the next free name when the caller provides one', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'source');
      const archive = path.join(scratch, 'out.zip');
      const spare = path.join(scratch, 'out (1).zip');
      await fsp.mkdir(source);
      const runner: OsZipRunner = async (file, args) => {
        await fsp.writeFile(stagingOf(file, args), 'PK\u0003\u0004 staged');
        await fsp.writeFile(archive, 'created meanwhile', 'utf8');
      };

      const result = await runOsZip([source], archive, runner, 'win32', {
        nextZipPath: () => spare,
      });
      assert.equal(result, spare, 'resolves with the path actually published');
      assert.equal(await fsp.readFile(spare, 'utf8'), 'PK\u0003\u0004 staged');
      assert.equal(await fsp.readFile(archive, 'utf8'), 'created meanwhile');
      await noStagingLeft(scratch);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('treats a folder occupying the destination as a taken name too', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'source');
      const archive = path.join(scratch, 'out.zip');
      const spare = path.join(scratch, 'out (1).zip');
      await fsp.mkdir(source);
      await fsp.mkdir(archive);
      const runner: OsZipRunner = async (file, args) => {
        await fsp.writeFile(stagingOf(file, args), 'PK\u0003\u0004 staged');
      };

      const result = await runOsZip([source], archive, runner, 'win32', {
        nextZipPath: () => spare,
      });
      assert.equal(result, spare);
      assert.equal((await fsp.stat(archive)).isDirectory(), true, 'folder is untouched');
      await noStagingLeft(scratch);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('removes a truncated archive when the copy itself fails', async (t) => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'));
    try {
      const source = path.join(scratch, 'source');
      const archive = path.join(scratch, 'out.zip');
      await fsp.mkdir(source);
      const runner: OsZipRunner = async (file, args) => {
        await fsp.writeFile(stagingOf(file, args), 'PK\u0003\u0004 staged');
      };
      // A copy that dies halfway (disk full, device gone) leaves a short file
      // under the final name; it must not survive as a "finished" archive.
      t.mock.method(fsp, 'copyFile', async (from: string, to: string) => {
        const bytes = await fsp.readFile(from);
        await fsp.writeFile(to, bytes.subarray(0, 2));
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      });

      await assert.rejects(
        runOsZip([source], archive, runner, 'win32'),
        (error: NodeJS.ErrnoException) => error.code === 'ENOSPC'
      );
      assert.equal(existsSync(archive), false, 'truncated result is removed');
      await noStagingLeft(scratch);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('zipDirectory publishes beside the folder under a free name (real tool)', async () => {
    const scratch = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-os-zip-'))
    );
    setAllowedRoots([scratch]);
    try {
      const folder = path.join(scratch, 'docs');
      await fsp.mkdir(folder);
      await fsp.writeFile(path.join(folder, 'hello.txt'), 'hello', 'utf8');
      await fsp.writeFile(path.join(scratch, 'docs.zip'), 'not an archive', 'utf8');

      const result = await zipDirectory(folder);
      assert.equal(result, path.join(scratch, 'docs (1).zip'));
      const bytes = await fsp.readFile(result);
      assert.equal(bytes.subarray(0, 2).toString(), 'PK');
      assert.equal(
        await fsp.readFile(path.join(scratch, 'docs.zip'), 'utf8'),
        'not an archive',
        'an existing sibling archive is never clobbered'
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('read-only locations reject writes', () => {
  it('refuses create, move-in, copy-in and delete inside a read-only root', async () => {
    const locked = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-ro-locked-'))
    );
    const writable = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-ro-writable-'))
    );
    setAllowedRoots([locked, writable]);
    setReadOnlyRoots([locked]);
    try {
      const source = path.join(writable, 'source.txt');
      await fsp.writeFile(source, 'payload', 'utf8');
      const existing = path.join(locked, 'existing.txt');
      await fsp.writeFile(existing, 'keep me', 'utf8');

      // The read-only flag is enforced by the main process, so the refusal
      // holds even for a renderer (or MCP client) that forgot to check.
      await assert.rejects(
        createTextFile(path.join(locked, 'new.txt'), 'x'),
        /read-only/
      );
      await assert.rejects(
        moveEntry(source, path.join(locked, 'moved.txt')),
        /read-only/
      );
      assert.equal(existsSync(source), true, 'a refused move keeps its source');
      await assert.rejects(
        copyEntry(source, path.join(locked, 'copied.txt')),
        /read-only/
      );
      await assert.rejects(deletePath(existing, false), /read-only/);
      assert.equal(existsSync(existing), true, 'a refused delete keeps the file');
      assert.equal(existsSync(path.join(locked, 'new.txt')), false);
    } finally {
      setReadOnlyRoots([]);
      setAllowedRoots([]);
      await fsp.rm(locked, { recursive: true, force: true });
      await fsp.rm(writable, { recursive: true, force: true });
    }
  });
});

describe('fs-write renameEntry refuses the location root itself as destination', () => {
  it('does not move an entry onto a root whose folder is currently missing', async () => {
    const rootA = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-rename-a-'))
    );
    const rootB = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-rename-b-'))
    );
    setAllowedRoots([rootA, rootB]);
    try {
      const file = path.join(rootA, 'entry.txt');
      await fsp.writeFile(file, 'payload', 'utf8');
      // The location is still configured but its folder is gone (detached
      // drive, parent renamed outside the app): the existence check at the
      // destination sees nothing to refuse.
      await fsp.rm(rootB, { recursive: true, force: true });

      await assert.rejects(renameEntry(file, rootB), /configured location root/);
      assert.equal(existsSync(file), true, 'the entry stays where it was');
      assert.equal(existsSync(rootB), false, 'nothing is created at the workspace path');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(rootA, { recursive: true, force: true });
    }
  });

  it('names the root refusal rather than the existing-destination message', async () => {
    const root = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-rename-root-'))
    );
    setAllowedRoots([root]);
    try {
      const file = path.join(root, 'entry.txt');
      await fsp.writeFile(file, 'payload', 'utf8');
      await assert.rejects(renameEntry(file, root), /configured location root/);
      assert.equal(existsSync(file), true);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe('fs-write copies keep relative symlinks relative', () => {
  it('requests verbatim links and preserves relative targets when the filesystem permits them', async (t) => {
    const root = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-copy-link-'))
    );
    setAllowedRoots([root]);
    try {
      const source = path.join(root, 'src');
      await fsp.mkdir(source);
      await fsp.writeFile(path.join(source, 'target.txt'), 'payload', 'utf8');
      const linked = await tryFileSymlink(t, 'target.txt', path.join(source, 'link.txt'));
      const dest = path.join(root, 'dest');

      const cp = t.mock.method(fsp, 'cp');
      await copyEntry(source, dest);
      assert.equal(cp.mock.calls[0].arguments[2]?.verbatimSymlinks, true);
      await fsp.writeFile(path.join(source, 'target.txt'), 'changed after copying');
      assert.equal(await fsp.readFile(path.join(dest, 'target.txt'), 'utf8'), 'payload');
      if (linked) {
        assert.equal(await fsp.readlink(path.join(dest, 'link.txt')), 'target.txt');
        assert.equal(await fsp.readFile(path.join(dest, 'link.txt'), 'utf8'), 'payload');
      }
    } finally {
      setAllowedRoots([]);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * Packaging follows links, so a junction / symlink inside a location could
 * pull anything on disk into the archive. Links are judged by where they
 * actually go: inside the locations (and not back into their own tree) they
 * are packaged like any folder; anywhere else the whole zip is refused
 * before the OS tool starts.
 */
describe('fs-write zip refuses links that leave the configured locations', () => {
  const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-zip-link-')));
    outside = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-zip-outside-'))
    );
    setAllowedRoots([root]);
  });

  afterEach(async () => {
    setAllowedRoots([]);
    // Remove the links first so the recursive removal never walks out of root.
    await fsp.rm(root, { recursive: true, force: true });
    await fsp.rm(outside, { recursive: true, force: true });
  });

  it('refuses a junction whose target lies outside every location, and builds no archive', async () => {
    const secret = path.join(outside, 'secret.txt');
    await fsp.writeFile(secret, 'do not ship');
    const folder = path.join(root, 'shared');
    await fsp.mkdir(folder);
    await fsp.writeFile(path.join(folder, 'readme.txt'), 'fine');
    await fsp.symlink(outside, path.join(folder, 'elsewhere'), dirLinkType);

    await assert.rejects(
      zipEntries([folder], path.join(root, 'out.zip')),
      /symbolic link or junction to .*outside the configured locations/
    );
    assert.equal(existsSync(path.join(root, 'out.zip')), false);
  });

  it('refuses an external alias supplied as an archive source', async (t) => {
    const secret = path.join(outside, 'secret.txt');
    await fsp.writeFile(secret, 'do not ship');
    const alias = path.join(root, 'alias.txt');
    if (!await tryFileSymlink(t, secret, alias)) {
      await fsp.symlink(outside, alias, 'junction');
    }

    await assert.rejects(
      assertNoEscapingLinks([alias]),
      /symbolic link or junction to .*outside the configured locations/
    );
  });

  it('refuses a link back into its own folder tree instead of letting the tool loop', async () => {
    const folder = path.join(root, 'loop');
    await fsp.mkdir(folder);
    await fsp.symlink(folder, path.join(folder, 'again'), dirLinkType);

    await assert.rejects(
      assertNoEscapingLinks([folder]),
      /links back into its own folder tree/
    );
  });

  it('follows an internal link and tolerates a dangling sibling', async (t) => {
    const target = path.join(root, 'target');
    await fsp.mkdir(target);
    await fsp.writeFile(path.join(target, 'inner.txt'), 'inner');
    const folder = path.join(root, 'shared');
    await fsp.mkdir(folder);
    await fsp.symlink(target, path.join(folder, 'sibling'), dirLinkType);
    const dangling = path.join(folder, 'dangling');
    if (!await tryFileSymlink(t, 'missing.txt', dangling)) {
      const missing = await fsp.mkdtemp(path.join(root, 'missing-'));
      await fsp.symlink(missing, dangling, 'junction');
      await fsp.rmdir(missing);
    }
    assert.ok((await fsp.lstat(dangling)).isSymbolicLink());
    await assert.rejects(fsp.realpath(dangling), { code: 'ENOENT' });

    await assertNoEscapingLinks([folder]);
  });

  it('judges the source itself when it is a link', async () => {
    await fsp.writeFile(path.join(outside, 'secret.txt'), 'do not ship');
    const link = path.join(root, 'elsewhere');
    await fsp.symlink(outside, link, dirLinkType);

    await assert.rejects(
      assertNoEscapingLinks([link]),
      /symbolic link or junction/
    );
  });
});

/**
 * `.whale` is never listed, so no user flow aims a file operation at it — but
 * the IPC handlers and the MCP tools both take paths from the renderer or an
 * agent. A file parked inside `<root>\.whale\` vanishes from every view while
 * it still occupies the disk; deleting or renaming the folder itself discards
 * the location's tags and its revision backups. Every mutating entry point
 * refuses such a path before anything touches the filesystem.
 */
describe('the .whale metadata folder is off-limits to every file operation', () => {
  const META_REFUSED = /metadata folder \(\.whale\)/;

  it('refuses to delete, rename or move the folder itself', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    const meta = path.join(root, '.whale');
    setAllowedRoots([root]);
    try {
      await fsp.mkdir(path.join(meta, 'revisions'), { recursive: true });
      await fsp.writeFile(path.join(meta, 'wsd.json'), '{"version":1,"files":{}}');
      await fsp.writeFile(path.join(root, 'note.txt'), 'keep', 'utf8');

      await assert.rejects(deletePath(meta), META_REFUSED);
      await assert.rejects(deletePath(meta, false), META_REFUSED);
      await assert.rejects(renameEntry(meta, path.join(root, 'meta-backup')), META_REFUSED);
      await assert.rejects(moveEntry(meta, path.join(root, 'meta-backup')), META_REFUSED);
      // Not even as the destination of a rename/move (that would park a
      // user entry where nothing lists it).
      await assert.rejects(renameEntry(path.join(root, 'note.txt'), path.join(meta, 'note.txt')), META_REFUSED);
      await assert.rejects(moveEntry(path.join(root, 'note.txt'), path.join(meta, 'note.txt')), META_REFUSED);

      assert.equal(existsSync(path.join(meta, 'wsd.json')), true);
      assert.equal(existsSync(path.join(meta, 'revisions')), true);
      assert.equal(await fsp.readFile(path.join(root, 'note.txt'), 'utf8'), 'keep');
      assert.deepEqual(await fsp.readdir(meta), ['revisions', 'wsd.json']);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses to delete or change anything inside it', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    const sidecar = path.join(root, '.whale', 'wsd.json');
    setAllowedRoots([root]);
    try {
      await fsp.mkdir(path.join(root, '.whale'));
      await fsp.writeFile(sidecar, 'tags', 'utf8');

      await assert.rejects(deletePath(sidecar), META_REFUSED);
      await assert.rejects(deletePath(sidecar, false), META_REFUSED);
      await assert.rejects(renameEntry(sidecar, path.join(root, 'wsd-backup.json')), META_REFUSED);
      await assert.rejects(deletePath(path.join(root, '.whale', 'thumbs', 'old.jpg'), false), META_REFUSED);
      assert.equal(await fsp.readFile(sidecar, 'utf8'), 'tags');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it(
    'refuses a trash delete on a volume without a Recycle Bin, deleting nothing',
    { skip: process.platform !== 'win32' },
    async () => {
      // shell.trashItem on a removable / network volume deletes for real and
      // still reports success — the renderer would promise "moved to trash"
      // about a file that is already gone. Main must refuse before that.
      const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-trash-'));
      const root = await fsp.realpath(scratch);
      const file = path.join(root, 'on-stick.txt');
      setAllowedRoots([root]);
      setDriveTypeQueryForTests(async () => 2); // removable
      try {
        await fsp.writeFile(file, 'keep', 'utf8');
        await assert.rejects(deletePath(file), /^Error: TRASH_UNAVAILABLE/);
        assert.equal(await fsp.readFile(file, 'utf8'), 'keep', 'nothing deleted');

        // An explicit permanent delete needs no Recycle Bin.
        await deletePath(file, false);
        assert.equal(existsSync(file), false);
      } finally {
        setDriveTypeQueryForTests(null);
        setAllowedRoots([]);
        await fsp.rm(scratch, { recursive: true, force: true });
      }
    }
  );

  it('refuses to create, copy or move entries into it — and creates nothing on the way', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    const meta = path.join(root, '.whale');
    setAllowedRoots([root]);
    try {
      const source = path.join(root, 'source.txt');
      const outside = path.join(root, 'dropped.txt');
      await Promise.all([
        fsp.writeFile(source, 'SOURCE', 'utf8'),
        fsp.writeFile(outside, 'DROPPED', 'utf8'),
      ]);

      await assert.rejects(createDirectory(meta), META_REFUSED);
      await assert.rejects(createDirectory(path.join(meta, 'thumbs')), META_REFUSED);
      await assert.rejects(createTextFile(path.join(meta, 'index.db'), 'x'), META_REFUSED);
      await assert.rejects(copyEntry(source, path.join(meta, 'source.txt')), META_REFUSED);
      await assert.rejects(moveEntry(source, path.join(meta, 'source.txt')), META_REFUSED);
      await assert.rejects(
        importExternal([outside], meta),
        META_REFUSED
      );
      await assert.rejects(zipEntries([source], path.join(meta, 'out.zip')), META_REFUSED);

      assert.equal(existsSync(meta), false, 'a refused create leaves no .whale behind');
      assert.equal(await fsp.readFile(source, 'utf8'), 'SOURCE', 'a refused move keeps its source');
      assert.equal(existsSync(outside), true);
      assert.deepEqual(
        (await fsp.readdir(root)).sort(),
        ['dropped.txt', 'source.txt']
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses the folder as a copy source or as a zip source', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    const meta = path.join(root, '.whale');
    setAllowedRoots([root]);
    try {
      await fsp.mkdir(meta);
      await fsp.writeFile(path.join(meta, 'wsd.json'), '{}');
      await fsp.writeFile(path.join(root, 'a.txt'), 'a');

      await assert.rejects(copyEntry(meta, path.join(root, 'meta-copy')), META_REFUSED);
      await assert.rejects(zipDirectory(meta), META_REFUSED);
      const imported = await importExternal([meta], root);
      assert.equal(imported.copied, 0);
      assert.match(imported.errors[0], META_REFUSED);
      await assert.rejects(
        zipEntries(
          [path.join(root, 'a.txt'), path.join(meta, 'wsd.json')],
          path.join(root, 'out.zip')
        ),
        META_REFUSED
      );
      assert.equal(existsSync(path.join(root, 'meta-copy')), false);
      assert.equal(existsSync(path.join(root, 'out.zip')), false);
      assert.equal(existsSync(path.join(root, 'a.zip')), false);
      // A zip may still be built from the ordinary entries beside it.
      assert.equal(
        await zipEntries([path.join(root, 'a.txt')], path.join(root, 'ok.zip')),
        path.join(root, 'ok.zip')
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it(`treats the folder's other-case spelling as the same folder on this platform`, async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const otherCase = path.join(root, '.WHALE', 'index.db');
      if (CASE_INSENSITIVE_FS) {
        await assert.rejects(createTextFile(otherCase, 'x'), META_REFUSED);
      } else {
        // ext4 keeps `.WHALE` and `.whale` apart: the former is an ordinary
        // (hidden) user folder and not WhaleTag's metadata.
        await createDirectory(path.dirname(otherCase));
        await createTextFile(otherCase, 'x');
        assert.equal(existsSync(otherCase), true);
      }
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('does not trip on names that merely contain the word', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-meta-fence-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      await Promise.all([
        createDirectory(path.join(root, '.whale-notes')),
        createDirectory(path.join(root, 'notes.whale')),
        createTextFile(path.join(root, '.whale.txt'), 'x'),
      ]);
      await renameEntry(path.join(root, '.whale.txt'), path.join(root, '.whale-old.txt'));
      assert.equal(existsSync(path.join(root, '.whale-old.txt')), true);
      assert.equal(existsSync(path.join(root, '.whale')), false);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('createDirectory refuses a folder that is already there, and still creates missing parents', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-mkdir-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      await fsp.mkdir(path.join(root, 'taken'));
      // Not a silent no-op: "new folder with tag" writes its tag right after
      // creating the entry, which used to stamp it over that folder's tags.
      await assert.rejects(
        createDirectory(path.join(root, 'taken')),
        /File already exists/
      );
      await fsp.writeFile(path.join(root, 'a-file.txt'), 'x');
      await assert.rejects(
        createDirectory(path.join(root, 'a-file.txt')),
        /File already exists/
      );
      const nested = path.join(root, 'a', 'b');
      await createDirectory(nested);
      assert.equal(existsSync(nested), true, 'a missing parent chain is still created');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('filters nested metadata from an imported folder', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-meta-'));
    const rootPath = path.join(scratch, 'location');
    const source = path.join(scratch, 'outside', 'bundle');
    await fsp.mkdir(path.join(source, '.whale'), { recursive: true });
    await fsp.mkdir(rootPath, { recursive: true });
    await fsp.writeFile(path.join(source, 'keep.txt'), 'keep');
    await fsp.writeFile(path.join(source, '.whale', 'wsd.json'), '{"files":{}}');
    const root = await fsp.realpath(rootPath);
    setAllowedRoots([root]);
    try {
      const result = await importExternal([source], root);
      assert.equal(result.copied, 1);
      assert.deepEqual(result.errors, []);
      assert.equal(await fsp.readFile(path.join(root, 'bundle', 'keep.txt'), 'utf8'), 'keep');
      assert.equal(existsSync(path.join(root, 'bundle', '.whale')), false);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('refuses to import a folder into itself and still imports the rest of the batch', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-self-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      const folder = path.join(root, 'A');
      await fsp.mkdir(path.join(folder, 'inner'), { recursive: true });
      await fsp.writeFile(path.join(folder, 'inner', 'note.txt'), 'note');
      await fsp.writeFile(path.join(root, 'loose.txt'), 'loose');

      // Copy `A` in Explorer, paste inside `A`: `fs.cp` used to nest A\A\A…
      // until the path limit or the disk gave out.
      const pasted = await importExternal([folder, path.join(root, 'loose.txt')], folder);
      assert.equal(pasted.copied, 1, 'the other source of the batch is imported');
      assert.equal(pasted.errors.length, 1);
      assert.match(pasted.errors[0], /into itself/);
      assert.deepEqual((await fsp.readdir(folder)).sort(), ['inner', 'loose.txt']);

      // Anywhere below the folder, not only directly inside it.
      const deeper = await importExternal([folder], path.join(folder, 'inner'));
      assert.equal(deeper.copied, 0);
      assert.match(deeper.errors[0], /into itself/);
      assert.deepEqual(await fsp.readdir(path.join(folder, 'inner')), ['note.txt']);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('gives an imported name a " (n)" suffix when only the case differs', async () => {
    if (!CASE_INSENSITIVE_FS) return; // ext4 keeps Photo.JPG and photo.jpg apart
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-case-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      await fsp.writeFile(path.join(root, 'photo.jpg'), 'old');
      const sourceDir = path.join(root, 'from-camera');
      await fsp.mkdir(sourceDir);
      const source = path.join(sourceDir, 'Photo.JPG');
      await fsp.writeFile(source, 'new');

      const result = await importExternal([source], root);

      assert.deepEqual(result.errors, []);
      assert.equal(result.copied, 1);
      assert.equal(await fsp.readFile(path.join(root, 'Photo (1).JPG'), 'utf8'), 'new');
      assert.equal(await fsp.readFile(path.join(root, 'photo.jpg'), 'utf8'), 'old');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('rejects Win32 metadata aliases and root-shaped import sources', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-alias-'));
    const root = await fsp.realpath(scratch);
    setAllowedRoots([root]);
    try {
      if (process.platform === 'win32') {
        await assert.rejects(
          createTextFile(path.join(root, '.whale.', 'index.db'), 'x'),
          META_REFUSED
        );
        await assert.rejects(
          createTextFile(path.join(root, '.whale ', 'index.db'), 'x'),
          META_REFUSED
        );
      }
      const driveRoot = path.parse(root).root;
      const result = await importExternal(
        [path.join(driveRoot, '.'), path.join(driveRoot, 'folder', '..')],
        root
      );
      assert.equal(result.copied, 0);
      assert.equal(result.errors.length, 2);
      const source = path.join(root, 'source.txt');
      await fsp.writeFile(source, 'source');
      await assert.rejects(
        importExternal([source], path.join(root, 'missing-destination')),
        /ENOENT/
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('importExternal cache reconciliation', () => {
  it('distinguishes failed metadata from failed copies and keeps the imported file', async (t) => {
    const root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-import-meta-'));
    setAllowedRoots([root]);
    t.after(async () => {
      setAllowedRoots([]);
      await fsp.rm(root, { recursive: true, force: true });
    });
    const from = path.join(root, 'from');
    await fsp.mkdir(path.join(from, '.whale'), { recursive: true });
    await fsp.writeFile(path.join(from, '.whale', 'wsd.json'), '{broken');
    const source = path.join(from, 'a.txt');
    await fsp.writeFile(source, 'payload');
    const result = await importExternal([source], root);
    assert.equal(result.copied, 1);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.metadataFailures, [path.join(root, 'a.txt')]);
    assert.equal(await fsp.readFile(result.importedPaths[0], 'utf8'), 'payload');
    assert.equal(await fsp.readFile(path.join(from, '.whale', 'wsd.json'), 'utf8'), '{broken');
  });

  it('batches copied metadata and retains unrelated tags when stamping a workflow stage', async (t) => {
    const root = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-drop-'));
    setAllowedRoots([root]);
    t.after(async () => {
      setAllowedRoots([]);
      await fsp.rm(root, { recursive: true, force: true });
    });
    const from = path.join(root, 'from');
    await fsp.mkdir(from);
    const files = Array.from({ length: 8 }, (_, i) => path.join(from, i + '.md'));
    await Promise.all(files.map((file) => fsp.writeFile(file, 'hello')));
    await writeSidecars(files.map((filePath) => ({
      filePath, meta: { tags: ['client', 'pending'], description: 'preserved' },
    })));
    const reads = t.mock.method(fsp, 'readFile');
    const writes = t.mock.method(fsp, 'rename');
    const result = await importExternal(files, root);
    assert.equal(result.copied, 8);
    assert.deepEqual(result.errors, []);
    assert.equal(reads.mock.calls.filter((call) => call.arguments[0] === path.join(from, '.whale', 'wsd.json')).length, 1);
    assert.equal(writes.mock.calls.filter((call) => call.arguments[1] === path.join(root, '.whale', 'wsd.json')).length, 1);
    await editDirectoryTags(result.importedPaths.map((filePath) => ({
      filePath, add: ['review'], remove: [],
    })), new Set(['pending', 'review']));
    const { sidecars } = await readSidecarsDetailed(root, files.map((file) => path.basename(file)));
    assert.equal(Object.keys(sidecars).length, 8);
    for (const meta of Object.values(sidecars)) {
      assert.deepEqual(meta.tags, ['client', 'review']);
      assert.equal(meta.description, 'preserved');
    }
  });

  it('invalidates the destination once after a partly successful batch', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-batch-'));
    const rootPath = path.join(scratch, 'location');
    const outside = path.join(scratch, 'outside');
    await Promise.all([
      fsp.mkdir(rootPath, { recursive: true }),
      fsp.mkdir(outside, { recursive: true }),
    ]);
    const root = await fsp.realpath(rootPath);
    setAllowedRoots([root]);
    const invalidations: string[] = [];
    const invalidate = async (changedPath: string): Promise<void> => {
      invalidations.push(changedPath);
    };
    try {
      const a = path.join(outside, 'a.txt');
      const b = path.join(outside, 'b.txt');
      await Promise.all([fsp.writeFile(a, 'a'), fsp.writeFile(b, 'b')]);

      const result = await importExternal(
        [a, path.join(outside, 'missing.txt'), b],
        root,
        invalidate
      );
      assert.equal(result.copied, 2);
      assert.equal(result.errors.length, 1);
      assert.deepEqual(invalidations, [result.importedPaths[0]]);

      await importExternal([path.join(outside, 'still-missing.txt')], root, invalidate);
      assert.deepEqual(invalidations, [result.importedPaths[0]], 'a wholly failed batch has nothing to invalidate');
    } finally {
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });

  it('keeps successful copies when cache invalidation itself fails', async () => {
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-import-invalidate-'));
    const rootPath = path.join(scratch, 'location');
    const outside = path.join(scratch, 'outside');
    await Promise.all([
      fsp.mkdir(rootPath, { recursive: true }),
      fsp.mkdir(outside, { recursive: true }),
    ]);
    const root = await fsp.realpath(rootPath);
    setAllowedRoots([root]);
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      const source = path.join(outside, 'kept.txt');
      await fsp.writeFile(source, 'payload');
      const result = await importExternal([source], root, async () => {
        throw new Error('cache unavailable');
      });
      assert.equal(result.copied, 1);
      assert.equal(await fsp.readFile(path.join(root, 'kept.txt'), 'utf8'), 'payload');
      assert.ok(warnings.some((message) => message.includes('recursive cache invalidation failed')));
    } finally {
      console.warn = originalWarn;
      setAllowedRoots([]);
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  });
});
