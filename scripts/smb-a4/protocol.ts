import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertWithinAllowedRoot } from '../../src/main/allowed-roots';
import { FOLDER_SIDECAR_FILE, META_DIR } from '../../src/shared/whale-meta';
import { checkFixture, hostId, type Session } from './fixture';
import { edit, expected, parseFixtureWsd, pauseAt, type Role, type Scenario } from './operations';

// Keep the evidence stream on the invoking machine, including during a disconnect.
export function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ...fields, time: new Date().toISOString(), host: hostId, pid: process.pid, event }));
}

export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function snapshot(s: Session, name: string) {
  const dir = await checkFixture(s, name);
  const meta = path.join(dir, META_DIR);
  const file = path.join(meta, FOLDER_SIDECAR_FILE);
  assertWithinAllowedRoot(file);
  const raw = await fs.readFile(file);
  const entries = (await fs.readdir(meta)).sort();
  const owners = entries.includes('wsd.lock') ? await fs.readdir(path.join(meta, 'wsd.lock')) : [];
  const temps: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.endsWith('.tmp')) temps[entry] = digest(await fs.readFile(path.join(meta, entry)));
  }
  const files = await Promise.all(['a.txt', 'b.txt'].map(async (f) => digest(await fs.readFile(path.join(dir, f)))));
  return { sha256: digest(raw), files, entries, owners, temps, ...parseFixtureWsd(raw.toString('utf8')) };
}

export async function verifyCase(s: Session, name: string, scenario: Scenario, order: Role[]) {
  const state = await snapshot(s, name);
  const wanted = expected(s.id + '-' + name, scenario, order);
  assert.deepEqual(state.data, wanted);
  const original = order.length === 0 ? JSON.stringify(wanted, null, 2) : undefined;
  if (original) assert.equal(state.sha256, digest(Buffer.from(original)), 'Unexpected seed bytes');
  const leftovers = Object.keys(state.temps);
  // A killed pre-rename writer may leave its own synced temp. Never sweep it.
  if (s.kind !== 'temp') assert.equal(leftovers.length, 0);
  assert.ok(leftovers.length <= 1);
  if (leftovers.length) {
    const receipt = path.join(s.root, 'control', 'held-temp.json');
    assert.ok((await fs.lstat(receipt)).isFile());
    assert.deepEqual(state.temps, JSON.parse(await fs.readFile(receipt, 'utf8')), 'Unknown or changed crash temp');
  }
  assert.deepEqual(state.entries, [...leftovers, FOLDER_SIDECAR_FILE].sort());
  log('checked', { name, order, original, ...state });
  return state;
}

/** Record a real contention event. A successful write alone cannot prove
 * that the second writer ever encountered the first owner's lock. */
export async function submit(
  s: Session, name: string, scenario: Scenario, role: Role,
  hooks: { onWait?: () => Promise<void>; pause?: (temp?: string) => Promise<void> } = {}
): Promise<void> {
  const dir = await checkFixture(s, name);
  const waiting = channel('whaletag.sidecar.lock.wait');
  let notification: Promise<void> | undefined;
  let failure: unknown;
  const start = performance.now();
  const listener = (message: unknown) => {
    if ((message as { dir: string }).dir !== dir || notification) return;
    log('waiting', { name, role, elapsedMs: performance.now() - start });
    // A diagnostics subscriber must never throw into the product process.
    notification = (hooks.onWait?.() ?? Promise.resolve()).catch((error) => { failure = error; });
  };
  waiting.subscribe(listener);
  try {
    const write = () => edit(dir, s.id + '-' + name, scenario, role);
    const reply = hooks.pause
      ? await pauseAt(dir, s.kind === 'pair' ? 'read' : s.kind, hooks.pause, write)
      : await write();
    log('ack', { name, role, reply, elapsedMs: performance.now() - start });
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    log('rejected', { name, role, code, message, elapsedMs: performance.now() - start });
    failure ??= error;
  } finally {
    waiting.unsubscribe(listener);
  }
  await notification;
  if (hooks.onWait && !notification) {
    throw new Error('Expected real lock contention for ' + name, { cause: failure });
  }
  if (failure) throw failure;
}
