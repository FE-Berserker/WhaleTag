import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs, realpathSync, type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CollectionRecovery } from '../shared/collection-receipts';
import { atomicWriteText } from './atomic-write';
import { cleanupCollectionReceiptTemps } from './collection-receipt-cleanup';
import { setDriveTypeQueryForTests } from './services/trash-support';

const id = 'a'.repeat(32);
const other = 'b'.repeat(32);
const app = { getPath: () => userData, hasSingleInstanceLock: () => true };
let userData: string;
let dir: string;
let before: CollectionRecovery;
let progress: CollectionRecovery;
let profile: string;
let raw: string;

function profileFor(...records: CollectionRecovery[]): string {
  return JSON.stringify({
    savedsearches: JSON.stringify({
      collections: [{ id: before.collectionId, locationId: before.locationId, rootPath: before.rootPath }],
      collectionRecovery: records,
    }),
  });
}

function temporary(operation?: string, pid = 99999999): string {
  const owner = operation ? `collection-${operation}-${pid}-` : '';
  return path.join(dir, `.whale-${owner}${randomBytes(16).toString('hex')}.tmp`);
}

// Advance the next session's boundary past the files just staged in this
// fixture. The active writer case uses the real process start time instead.
function restart(value = profile) {
  return cleanupCollectionReceiptTemps(app, value, Date.now() + 1000);
}

beforeEach(async () => {
  userData = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-temp-owner-'));
  dir = path.join(userData, 'persist');
  await fs.mkdir(dir);
  setDriveTypeQueryForTests(async () => 3);
  const rootPath = path.join(userData, 'photos');
  const uncertain = ['a', 'b'].map((name) => path.join(rootPath, name));
  const proofs = uncertain.map((filePath) => ({ filePath, identity: 'c'.repeat(64), operationId: id }));
  before = {
    version: 1, collectionId: 'collection', locationId: 'location', rootPath, saved: 0,
    operationId: id, proofs, add: [], remove: [], failures: [], indexErrors: [], uncertain,
  };
  progress = {
    ...before, saved: 1, uncertain: [uncertain[1]], proofs: [proofs[1]],
    indexErrors: [{ filePath: uncertain[0], error: 'Index refresh pending' }],
  };
  raw = JSON.stringify(progress);
  profile = profileFor(before);
  await fs.writeFile(path.join(dir, 'persist_whale-root.json'), profile);
});

afterEach(async () => {
  setDriveTypeQueryForTests(null);
  await fs.rm(userData, { recursive: true, force: true, maxRetries: 3 });
});

describe('profile-scoped collection temp cleanup', () => {
  it('cleans complete generic receipts and interrupted dedicated writes only for a bound, inactive operation', async () => {
    const clean = [temporary(), temporary(id), temporary(id), temporary(id)];
    const keep: [string, string][] = [
      [temporary(), 'ordinary'], [temporary(), '{'], [temporary(), JSON.stringify(before)],
      [temporary(), JSON.stringify({ ...progress, operationId: other })],
      [temporary(), JSON.stringify({ ...progress, unexpected: 1 })],
      [temporary(), JSON.stringify({ ...progress, indexErrors: [{ ...progress.indexErrors[0], foreign: 1 }] })],
      [temporary(), JSON.stringify({ ...progress, proofs: [{ ...progress.proofs![0], operationId: other }] })],
      [temporary(), JSON.stringify({ ...progress, proofs: [{ ...progress.proofs![0], identity: '0'.repeat(64) }] })],
      [temporary(other), raw], [temporary(id), 'foreign'], [temporary(id, process.pid), raw],
      [temporary(id, process.ppid), raw], [path.join(dir, 'foreign.tmp'), raw],
      [path.join(dir, 'collection-' + id + '.json'), raw],
    ];
    await fs.writeFile(clean[0], raw);
    await fs.writeFile(clean[1], raw);
    await fs.writeFile(clean[2], raw.slice(0, 19));
    await fs.writeFile(clean[3], '');
    for (const [name, value] of keep) await fs.writeFile(name, value);
    await restart();
    for (const file of clean) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    for (const [file, value] of keep) assert.equal(await fs.readFile(file, 'utf8'), value);
    assert.equal(await fs.readFile(path.join(dir, 'persist_whale-root.json'), 'utf8'), profile);
  });

  it('preserves generic and dedicated move targets without shielding unrelated leftovers', async () => {
    const protectedFiles = [temporary(), temporary(id)];
    const unclaimed = temporary(id);
    for (const file of [...protectedFiles, unclaimed]) await fs.writeFile(file, raw);
    const skip = new Set(protectedFiles.map((file) => path.basename(file)));
    await cleanupCollectionReceiptTemps(app, profile, Date.now() + 1000, skip);
    for (const file of protectedFiles) assert.equal(await fs.readFile(file, 'utf8'), raw);
    await assert.rejects(fs.stat(unclaimed), { code: 'ENOENT' });
  });

  it('does not sweep a replacement persist directory after move recovery', async () => {
    const original = await fs.lstat(dir, { bigint: true });
    await fs.rename(dir, path.join(userData, 'previous-persist'));
    await fs.mkdir(dir);
    const receipt = temporary(id);
    await fs.writeFile(path.join(dir, 'persist_whale-root.json'), profile);
    await fs.writeFile(receipt, raw);
    await cleanupCollectionReceiptTemps(app, profile, Date.now() + 1000, new Set(), original);
    assert.equal(await fs.readFile(receipt, 'utf8'), raw);
  });

  it('keeps malformed bodies even if the dedicated name and initial header match', async () => {
    const header = raw.slice(0, raw.indexOf('"saved":'));
    const samples = [
      JSON.stringify({ ...progress, operationId: other }).slice(0, -1),
      header + 'unrelated data',
      raw + 'trailing bytes',
    ];
    const files = samples.map(() => temporary(id));
    for (const [i, file] of files.entries()) await fs.writeFile(file, samples[i]);
    await restart();
    for (const [i, file] of files.entries()) assert.equal(await fs.readFile(file, 'utf8'), samples[i]);
  });

  it('requires an exclusive instance, an unambiguous checkpoint and a local drive', async () => {
    const file = temporary();
    await fs.writeFile(file, raw);
    await cleanupCollectionReceiptTemps({ ...app, hasSingleInstanceLock: () => false }, profile, Date.now() + 1000);
    await restart(profileFor());
    await restart(profileFor(before, before));
    await restart(profileFor({ ...before, collectionId: 'different' }));
    await restart(profileFor({ ...before, proofs: before.proofs!.map((p) => ({ ...p, operationId: other })) }));
    if (process.platform === 'win32') {
      setDriveTypeQueryForTests(async () => 4);
      await restart();
    }
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  });

  it('leaves a live writer alone after datasync and close, including an ordinary atomic temp', async (t) => {
    const rename = fs.rename;
    const target = path.join(dir, 'collection-' + id + '.json');
    const seen: string[] = [];
    t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
      seen.push(path.basename(String(from)));
      await cleanupCollectionReceiptTemps(app, profile);
      assert.equal(await fs.readFile(from, 'utf8'), raw);
      return rename(from, to);
    });
    await atomicWriteText(target, raw);
    await atomicWriteText(target, raw, { mode: 0o600, collectionReceipt: true });
    assert.match(seen[0], /^\.whale-[a-f0-9]{32}\.tmp$/);
    assert.ok(seen[1].startsWith('.whale-collection-' + id + '-' + process.pid + '-'));
    assert.equal(await fs.readFile(target, 'utf8'), raw);
  });

  it('leaves hard links, directories, redirected persist and foreign copies untouched', async () => {
    const linked = temporary();
    const folder = temporary();
    const regular = temporary();
    await fs.writeFile(linked, raw);
    await fs.link(linked, path.join(userData, 'outside'));
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'contents'), raw);
    await restart();
    assert.equal(await fs.readFile(linked, 'utf8'), raw);
    assert.equal(await fs.readFile(path.join(folder, 'contents'), 'utf8'), raw);
    await fs.writeFile(regular, raw);
    const moved = path.join(userData, 'redirect');
    await fs.rename(dir, moved);
    await fs.symlink(moved, dir, process.platform === 'win32' ? 'junction' : 'dir');
    await restart();
    assert.equal(await fs.readFile(regular, 'utf8'), raw);
  });

  it('checks file identity and lock again after reading the candidate', async (t) => {
    const file = temporary();
    await fs.writeFile(file, raw);
    const open = fs.open;
    let held = true;
    let checks = 0;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        if (++checks === 1) {
          await fs.rename(file, path.join(dir, 'saved'));
          await fs.writeFile(file, raw);
        } else held = false;
      };
      return handle;
    });
    await restart();
    assert.equal(await fs.readFile(file, 'utf8'), raw);
    await cleanupCollectionReceiptTemps({ ...app, hasSingleInstanceLock: () => held }, profile, Date.now() + 1000);
    assert.equal(checks, 2);
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  });

  it('reports unlink failures without failing startup or skipping other proven receipts', async (t) => {
    const denied = temporary();
    const healthy = temporary();
    await fs.writeFile(denied, raw);
    await fs.writeFile(healthy, raw);
    const warn = t.mock.method(console, 'warn', () => undefined);
    const unlink = fs.unlink;
    t.mock.method(fs, 'unlink', async (file: PathLike) => {
      if (file === denied) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      await unlink(file);
    });
    await restart();
    assert.equal(warn.mock.calls.length, 1);
    assert.equal(await fs.readFile(denied, 'utf8'), raw);
    await assert.rejects(fs.stat(healthy), { code: 'ENOENT' });
  });
});
