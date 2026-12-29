import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { setAllowedRoots } from '../../src/main/allowed-roots';
import { atomicWriteJson } from '../../src/main/atomic-write';
import { FOLDER_SIDECAR_FILE, META_DIR } from '../../src/shared/whale-meta';
import { edit, expected, initial, parseFixtureWsd, pauseAt, type Role } from './operations';

const id = 'round-1';
const read = async (file: string) => parseFixtureWsd(await fs.readFile(file, 'utf8')).data;

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-smb-writer-'));
  t.after(async () => {
    setAllowedRoots([]);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const meta = path.join(dir, META_DIR);
  const target = path.join(meta, FOLDER_SIDECAR_FILE);
  await fs.mkdir(meta);
  for (const name of ['a.txt', 'b.txt']) await fs.writeFile(path.join(dir, name), name);
  await atomicWriteJson(target, initial(id));
  setAllowedRoots([dir]);
  return { dir, meta, target };
}

describe('SMB acceptance writer on a local fixture', () => {
  it('matches the independent oracle in both commit orders for all four scenarios', async (t) => {
    const { dir, target } = await fixture(t);
    const orders: Role[][] = [['A', 'B'], ['B', 'A']];
    for (const scenario of ['different', 'same', 'description', 'workflow'] as const) {
      for (const order of orders) {
        await atomicWriteJson(target, initial(id));
        for (const role of order) await edit(dir, id, scenario, role);
        assert.deepEqual(await read(target), expected(id, scenario, order));
      }
    }
    assert.deepEqual(expected(id, 'workflow', ['B', 'A']).files['a.txt'].tags,
      ['original-round-1-A', 'smb-round-1-B', 'smb-round-1-A', 'in-progress']);
    setAllowedRoots([]);
    await assert.rejects(edit(dir, id, 'description', 'B'), /Refused/);
  });

  for (const point of ['read', 'temp', 'published'] as const) {
    it(`pauses once at ${point} while the actual owner token is present`, async (t) => {
      const { dir, meta, target } = await fixture(t);
      const after = expected(id, 'same', ['A']);
      let hits = 0;
      const reply = await pauseAt(dir, point, async (temp) => {
        assert.equal(++hits, 1);
        assert.equal((await fs.readdir(path.join(meta, 'wsd.lock'))).length, 1);
        assert.deepEqual(await read(target), point === 'published' ? after : initial(id));
        if (point === 'read') {
          assert.equal(temp, undefined);
        } else {
          assert.ok(temp && path.isAbsolute(temp) && path.dirname(temp) === meta);
          if (point === 'temp') assert.deepEqual(await read(temp), after);
          else await assert.rejects(fs.stat(temp), { code: 'ENOENT' });
        }
      }, () => edit(dir, id, 'same', 'A'));
      assert.equal(hits, 1);
      assert.deepEqual(reply, [after.files['a.txt'].tags]);
      assert.deepEqual(await read(target), after);
      assert.deepEqual(await fs.readdir(meta), [FOLDER_SIDECAR_FILE]);
    });
  }

  it('restores hooks and never treats a failed barrier as a read miss or a retryable rename', async (t) => {
    const { dir, meta, target } = await fixture(t);
    const { readFile, rename } = fs;
    for (const point of ['read', 'temp'] as const) {
      await assert.rejects(pauseAt(dir, point, async () => {
        throw Object.assign(new Error('barrier offline'), { code: point === 'read' ? 'ENOENT' : 'EBUSY' });
      }, () => edit(dir, id, 'same', 'A')), /barrier offline/);
      assert.equal(fs.readFile, readFile);
      assert.equal(fs.rename, rename);
      assert.deepEqual(await read(target), initial(id));
      assert.deepEqual(await fs.readdir(meta), [FOLDER_SIDECAR_FILE]);
    }
    await assert.rejects(pauseAt(dir, 'temp', async () => {}, () => read(target)), /did not reach/);
    await edit(dir, id, 'same', 'B');
    assert.deepEqual(await read(target), expected(id, 'same', ['B']));
  });
});
