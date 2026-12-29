import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  assertMoveCurrent, moveFileName, moveFilePattern, moveNameHint,
  readMove, removeMove, writeMove, type MoveIntent,
} from './collection-move-intent';

const nonce = 'a'.repeat(32);
const mark = 'b'.repeat(32);
const intent: MoveIntent = {
  direction: 'isolate', folder: '.whale-receipt-' + nonce + '-' + mark,
  name: '.whale-collection-' + nonce + '-123-' + mark + '.tmp',
  identity: 'c'.repeat(64), ctime: '1700000000123456789',
};
const entry = moveFileName(intent.folder, intent.ctime, intent.name);
const check = () => {};
let root: string;
let dir: string;
let file: string;
let dev: bigint;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-move-'));
  dir = path.join(root, 'persist');
  await fs.mkdir(dir);
  file = path.join(dir, entry);
  dev = (await fs.lstat(dir, { bigint: true })).dev;
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('receipt move intent', () => {
  it('round trips either direction after restart without persisting paths, tags or receipt contents', async () => {
    const legacy: MoveIntent = { ...intent, direction: 'restore', name: '.whale-' + mark + '.tmp' };
    const retry = { ...intent, name: intent.name.replace('123', '1234567890'), retry: 'd'.repeat(16) };
    for (const expected of [intent, legacy, retry]) {
      const input = { ...expected, rootPath: root, tags: ['private'] };
      const written = await writeMove(dir, input, check);
      const marker = moveFileName(expected.folder, expected.ctime, expected.name, expected.retry);
      assert.equal(written.file, path.join(dir, marker));
      assert.deepEqual(written.intent, expected);
      assertMoveCurrent(written);
      if (process.platform !== 'win32') assert.equal(written.stat.mode & 0o777n, 0o600n);
      const record = { version: 1, ...expected };
      const checksum = createHash('sha256').update(JSON.stringify(record)).digest('hex');
      assert.deepEqual(JSON.parse(await fs.readFile(written.file, 'utf8')), { ...record, checksum });
      const restored = await readMove(dir, marker, dev);
      assert.deepEqual(restored.intent, expected);
      assert.equal(restored.stat.ino, written.stat.ino);
      await removeMove(restored, check);
      assert.deepEqual(await fs.readdir(dir), []);
      assert.throws(() => assertMoveCurrent(written));
    }
  });

  it('exposes only a stable source hint and refuses a valid record under a mismatched hint', async () => {
    const { folder, ctime, name } = intent;
    const hint = createHash('sha256').update(name).digest('hex').slice(0, 16);
    const key = createHash('sha256').update(JSON.stringify([folder, ctime, name])).digest('hex').slice(0, 16);
    assert.equal(moveNameHint(name), hint);
    assert.equal(entry, '.whale-move-' + nonce + '-' + hint + key + '.json');
    assert.deepEqual(moveFilePattern.exec(entry)?.slice(1), [nonce, hint]);
    const another = moveNameHint('.whale-' + nonce + '.tmp');
    assert.notEqual(another, hint);
    const forged = entry.replace(hint, another);
    await writeMove(dir, intent, check);
    await fs.copyFile(file, path.join(dir, forged));
    await assert.rejects(readMove(dir, forged, dev), /Invalid/);
  });

  it('never overwrites a corrupt marker when the source ctime changes', async () => {
    await fs.writeFile(file, 'broken');
    await assert.rejects(writeMove(dir, { ...intent, direction: 'restore' }, check));
    const next = { ...intent, ctime: String(BigInt(intent.ctime) + 1n) };
    const fresh = await writeMove(dir, next, check);
    assert.notEqual(fresh.file, file);
    assert.equal(moveFilePattern.exec(path.basename(fresh.file))?.[2], moveNameHint(intent.name));
    assert.equal(await fs.readFile(file, 'utf8'), 'broken');
    await fs.copyFile(fresh.file, file);
    await assert.rejects(readMove(dir, entry, dev), /Invalid/);
    const other = moveFileName(intent.folder.replace(mark, nonce), next.ctime, next.name);
    await fs.copyFile(fresh.file, path.join(dir, other));
    await assert.rejects(readMove(dir, other, dev), /Invalid/);
  });

  it('never replaces a competing move or an entry created in the last guard', async () => {
    const results = await Promise.allSettled([
      writeMove(dir, intent, check), writeMove(dir, { ...intent, direction: 'restore' }, check),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const winner = await readMove(dir, entry, dev);
    await removeMove(winner, check);
    await assert.rejects(writeMove(dir, intent, () => writeFileSync(file, 'unrelated')), /Invalid/);
    assert.equal(await fs.readFile(file, 'utf8'), 'unrelated');
    assert.deepEqual(await fs.readdir(dir), [entry]);
  });

  it('rejects foreign basenames, invalid metadata and non-canonical numeric fields', async () => {
    for (const bad of [
      { direction: 'delete' }, { folder: '../' + intent.folder }, { name: '../' + intent.name },
      { name: 'ordinary.tmp' }, { name: intent.name.replace('-123-', '-0-') },
      { ctime: '00' }, { ctime: '-2' }, { ctime: 123 }, { ctime: '2e7' },
      { retry: 'bad' }, { retry: 0 },
      { identity: 'A'.repeat(64) }, { identity: 'c'.repeat(63) },
    ]) {
      await assert.rejects(writeMove(dir, { ...intent, ...bad } as MoveIntent, check), /Invalid/);
    }
    for (const bad of [path.join(dir, entry), '../' + entry, entry.toUpperCase(), entry + '.bak']) {
      assert.equal(moveFilePattern.test(bad), false);
      await assert.rejects(readMove(dir, bad, dev), /Invalid/);
    }
    assert.deepEqual(await fs.readdir(dir), []);
  });

  it('rejects oversized, truncated, extended or corrupted markers and a wrong device', async () => {
    await writeMove(dir, intent, check);
    await assert.rejects(readMove(dir, entry, dev + 1n), /Invalid/);
    const text = await fs.readFile(file, 'utf8');
    for (const body of [
      '', 'null', text.slice(1), text + '\n', ' '.repeat(1024),
      text.replace('isolate', 'restore'), text.replace('"version":1', '"version":2'),
      text.replace('{', '{"version":1,'), text.replace('{', '{"foreign":1,'),
    ]) {
      await fs.writeFile(file, body);
      await assert.rejects(readMove(dir, entry, dev), /Invalid/);
    }
  });

  it('refuses hard links and redirected parents on both inspection and removal', async () => {
    const written = await writeMove(dir, intent, check);
    const link = path.join(root, 'other');
    await fs.link(file, link);
    await assert.rejects(readMove(dir, entry, dev), /Invalid/);
    await assert.rejects(removeMove(written, check), /Invalid/);
    assert.equal((await fs.lstat(file)).nlink, 2);
    await fs.unlink(link);
    const current = await readMove(dir, entry, dev);
    const actual = path.join(root, 'actual');
    await fs.rename(dir, actual);
    await fs.symlink(actual, dir, 'junction');
    await assert.rejects(readMove(dir, entry, dev), /Invalid/);
    await assert.rejects(removeMove(current, check), /Invalid/);
    await assert.rejects(writeMove(dir, { ...intent, ctime: '42' }, check), /Invalid/);
    assert.deepEqual(await fs.readdir(actual), [entry]);
  });

  it('retains an identical replacement installed in the final guard, even at the same path', async () => {
    const move = await writeMove(dir, intent, check);
    const text = await fs.readFile(file);
    await assert.rejects(removeMove({ ...move }, check), /Invalid/);
    await assert.rejects(removeMove(move, () => {
      renameSync(file, file + '.old');
      writeFileSync(file, text);
    }), /Invalid/);
    assert.throws(() => assertMoveCurrent(move), /Invalid/);
    assert.deepEqual(await fs.readFile(file), text);
    assert.deepEqual(await fs.readFile(file + '.old'), text);
  });

  it('propagates a lost lease, failed atomic publication and failed removal', async (t) => {
    const fail = () => { throw new Error('lock lost'); };
    await assert.rejects(writeMove(dir, intent, fail), /lock lost/);
    t.mock.method(fs, 'rename', async () => { throw new Error('publish failed'); }, { times: 1 });
    await assert.rejects(writeMove(dir, intent, check), /publish failed/);
    assert.deepEqual(await fs.readdir(dir), []);
    const move = await writeMove(dir, intent, check);
    await assert.rejects(removeMove(move, fail), /lock lost/);
    t.mock.method(fs, 'unlink', async () => { throw new Error('busy'); }, { times: 1 });
    await assert.rejects(removeMove(move, check), /busy/);
    assertMoveCurrent(move);
  });

  it('fails closed when publication is followed by a different valid intent', async (t) => {
    const other = await writeMove(root, { ...intent, direction: 'restore' }, check);
    const rename = fs.rename;
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
      await rename(from, to);
      await fs.copyFile(other.file, to);
    }, { times: 1 });
    await assert.rejects(writeMove(dir, intent, check), /Invalid/);
    assert.equal((await readMove(dir, entry, dev)).intent.direction, 'restore');
  });
});
