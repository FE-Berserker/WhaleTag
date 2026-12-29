import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { checkFixture, createFixture, createSession, hostId, openSession } from './fixture';
import { initial } from './operations';

async function localSession(t: TestContext) {
  const session = await createSession(undefined, 'pair', 3);
  assert.equal(path.dirname(session.root), realpathSync.native(os.tmpdir()));
  assert.match(path.basename(session.root), /^whale-a4-[a-f0-9]{16}$/);
  t.after(() => fs.rm(session.root, { recursive: true, force: true, maxRetries: 3 }));
  return session;
}

describe('SMB acceptance fixtures', () => {
  it('creates fresh isolated runs with stable seed data and never overwrites a fixture', async (t) => {
    const session = await localSession(t);
    assert.notEqual((await localSession(t)).id, session.id);
    assert.equal(session.host, hostId);
    assert.equal(session.local, true);
    assert.deepEqual(await openSession(session.root), session);
    const dir = await createFixture(session, 'same-01');
    assert.equal(await checkFixture(session, 'same-01'), dir);
    const original = await fs.readFile(path.join(dir, '.whale', 'wsd.json'), 'utf8');
    assert.deepEqual(JSON.parse(original), initial(session.id + '-same-01'));
    await assert.rejects(createFixture(session, 'same-01'), { code: 'EEXIST' });
    await fs.writeFile(path.join(dir, 'a.txt'), 'replacement');
    await assert.rejects(checkFixture(session, 'same-01'), /fixture bytes/);
  });

  it('rejects unsafe UNC spellings and bad parameters before contacting a share', async (t) => {
    const stat = t.mock.method(fs, 'lstat', async () => { throw new Error('unexpected access'); });
    for (const parent of ['relative', 'C:\\fixtures', '\\\\server\\share', '\\\\?\\UNC\\server\\share\\test',
      '\\\\.\\device\\test', '\\\\server\\share\\..\\test', '\\\\server\\share\\test.',
      '\\\\server\\share\\.whale\\test', '\\\\server\\share\\test:stream']) {
      await assert.rejects(createSession(parent, 'pair', 1), /UNC parent/);
    }
    for (const rounds of [0, 1.1, 101]) {
      await assert.rejects(createSession(undefined, 'pair', rounds), /rounds/);
    }
    assert.equal(stat.mock.callCount(), 0);
  });

  it('rejects foreign or tampered manifests and paths outside the direct run directory', async (t) => {
    const s = await localSession(t);
    await assert.rejects(openSession(path.join(s.root, path.basename(s.root))), /session path/);
    for (const name of ['..', 'con', 'control', 'a/b', 'a\\b', 'a:b', '.whale']) {
      await assert.rejects(createFixture(s, name), /fixture name/);
    }
    await assert.rejects(createFixture({ ...s, id: 'other' }, 'test'), /session identity/);
    const file = path.join(s.root, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.match(manifest.sourceHash, /^[a-f0-9]{64}$/);
    for (const patch of [{ local: false }, { sourceHash: 'changed' }, { id: 'other' }, { kind: 'invalid' }]) {
      await fs.writeFile(file, JSON.stringify({ ...manifest, ...patch }));
      await assert.rejects(openSession(s.root), /Invalid A4/);
    }
  });

  it('allows transient lock and publication names but refuses indexes, unexpected entries and junctions', async (t) => {
    const s = await localSession(t);
    const dir = await createFixture(s, 'temp');
    const meta = path.join(dir, '.whale');
    await fs.mkdir(path.join(meta, 'wsd.lock'));
    await fs.mkdir(path.join(meta, 'wsd.lock-u6JGAA'));
    await fs.writeFile(path.join(meta, '.whale-' + '1'.repeat(32) + '.tmp'), 'in flight');
    assert.equal(await checkFixture(s, 'temp'), dir);
    await fs.writeFile(path.join(meta, 'index.db-wal'), '');
    await assert.rejects(checkFixture(s, 'temp'), /metadata entry/);
    await fs.writeFile(path.join(dir, 'unrelated'), '');
    await assert.rejects(checkFixture(s, 'temp'), /fixture contents/);
    const other = await createFixture(s, 'other');
    const link = path.join(other, '.whale', 'wsd.lock');
    await fs.symlink(path.join(s.root, 'control'), link, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(checkFixture(s, 'other'), /Invalid A4/);
  });
});
