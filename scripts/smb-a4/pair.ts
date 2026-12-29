import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setReadOnlyRoots } from '../../src/main/allowed-roots';
import { atomicWriteText } from '../../src/main/atomic-write';
import { createFixture, hostId, type Session } from './fixture';
import type { Role, Scenario } from './operations';
import { log, snapshot, submit, verifyCase } from './protocol';

function* cases(s: Session) {
  for (let round = 1; round <= s.rounds; round++) {
    const first: Role = round % 2 ? 'A' : 'B';
    for (const scenario of ['different', 'same', 'description', 'workflow'] as const) {
      yield { name: scenario + '-' + round, scenario, first };
    }
  }
  yield { name: 'busy', scenario: 'different' as Scenario, first: 'A' as Role };
}

export async function preparePair(s: Session): Promise<void> {
  for (const { name } of cases(s)) {
    await createFixture(s, name);
    await fs.writeFile(path.join(s.root, 'control', name + '-waiting'), 'ready', { flag: 'wx' });
  }
  await createFixture(s, 'parallel');
  const acl = await createFixture(s, 'acl');
  setReadOnlyRoots([acl]);
  try {
    await assert.rejects(submit(s, 'acl', 'different', 'A'), /read-only/);
  } finally {
    setReadOnlyRoots([]);
  }
  await verifyCase(s, 'acl', 'different', []);
}

/** Most barriers are new directories outside the data folders. During the
 * five-second contention budget poll an existing file to avoid negative
 * lookups of a missing path on the share. No cross-host clock comparison. */
function barriers(s: Session) {
  const marker = (key: string) => path.join(s.root, 'control', key);
  const signal = async (key: string) => {
    const file = marker(key);
    if (key.endsWith('-waiting')) {
      assert.ok((await fs.lstat(file)).isFile());
      assert.equal(await fs.readFile(file, 'utf8'), 'ready');
      await atomicWriteText(file, s.id);
    } else {
      await fs.mkdir(file);
    }
  };
  const wait = async (key: string) => {
    const start = performance.now();
    while (performance.now() - start < 90_000) {
      try {
        const st = await fs.lstat(marker(key));
        if (key.endsWith('-waiting')) {
          assert.ok(st.isFile());
          if (await fs.readFile(marker(key), 'utf8') === s.id) return;
        } else {
          assert.ok(st.isDirectory() && !st.isSymbolicLink(), 'Invalid barrier ' + key);
          return;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await delay(50);
    }
    throw new Error('Timed out waiting for ' + key + '. Preserve both logs and start a fresh run.');
  };
  return { marker, signal, wait };
}

export async function runPair(s: Session, role: Role): Promise<void> {
  assert.equal(s.kind, 'pair');
  const other = role === 'A' ? 'B' : 'A';
  if (!s.local) assert.equal(role === 'A', hostId === s.host, 'Run A on the initiator and B on a different host');
  const { marker, signal, wait } = barriers(s);
  await fs.writeFile(marker('host-' + role), hostId, { flag: 'wx' });
  await signal('ready-' + role);
  await wait('ready-' + other);
  const peer = marker('host-' + other);
  assert.ok((await fs.lstat(peer)).isFile());
  const remote = await fs.readFile(peer, 'utf8');
  assert.match(remote, /^[a-f0-9]{24}$/);
  if (!s.local) assert.notEqual(remote, hostId, 'A local pair cannot qualify as two hosts');
  log('paired', { role, remote, local: s.local });

  for (const { name, scenario, first } of cases(s)) {
    const second = first === 'A' ? 'B' : 'A';
    const busy = name === 'busy';
    const before = await verifyCase(s, name, scenario, []);
    await signal(name + '-seen-' + role);
    await wait(name + '-seen-' + other);
    if (role === first) {
      await submit(s, name, scenario, role, { pause: async () => {
        await signal(name + '-held');
        await wait(name + (busy ? '-timeout' : '-waiting'));
        const current = await snapshot(s, name);
        assert.equal(current.sha256, before.sha256, 'Changed under the first writer');
        assert.equal(current.owners.length, 1);
        assert.ok(current.owners[0].startsWith(hostId + '.' + process.pid + '.'));
      } });
    } else {
      await wait(name + '-held');
      if (name === 'different-1') {
        await verifyCase(s, 'parallel', 'different', []);
        await submit(s, 'parallel', 'different', role);
        await verifyCase(s, 'parallel', 'different', [role]);
      }
      const pending = submit(s, name, scenario, role, { onWait: () => signal(name + '-waiting') });
      if (busy) {
        await assert.rejects(pending, { code: 'EBUSY', message: /Sidecar busy/ });
        assert.equal((await snapshot(s, name)).sha256, before.sha256);
        await signal(name + '-timeout');
        await wait(name + '-done-' + first);
        await verifyCase(s, name, scenario, [first]);
        await submit(s, name, scenario, role);
      } else {
        await pending;
      }
    }
    await signal(name + '-done-' + role);
    await wait(name + '-done-' + other);
    await verifyCase(s, name, scenario, [first, second]);
  }
  await signal('complete-' + role);
  await wait('complete-' + other);
}

export async function verifyPair(s: Session): Promise<void> {
  for (const role of ['A', 'B']) {
    const complete = await fs.lstat(barriers(s).marker('complete-' + role));
    assert.ok(complete.isDirectory() && !complete.isSymbolicLink());
  }
  for (const { name, scenario, first } of cases(s)) {
    await verifyCase(s, name, scenario, [first, first === 'A' ? 'B' : 'A']);
  }
  await verifyCase(s, 'parallel', 'different', ['B']);
  await verifyCase(s, 'acl', 'different', []);
}

/** Separate invocation under an actual read-only SMB identity. */
export async function checkReadOnly(s: Session): Promise<void> {
  assert.ok(!s.local && s.kind === 'pair');
  const before = await verifyCase(s, 'acl', 'different', []);
  await assert.rejects(submit(s, 'acl', 'different', 'B'), (error: NodeJS.ErrnoException) =>
    error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS');
  assert.deepEqual(await snapshot(s, 'acl'), before);
  await verifyCase(s, 'acl', 'different', []);
}
