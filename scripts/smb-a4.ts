/** Run from a local checkout. Only test data and barriers belong on the share. */
import assert from 'node:assert/strict';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { setAllowedRoots } from '../src/main/allowed-roots';
import { withSidecarWriteLock } from '../src/main/sidecar-lock';
import { checkFixture, createFixture, createSession, hostId, openSession, type Session } from './smb-a4/fixture';
import { expected } from './smb-a4/operations';
import { checkReadOnly, preparePair, runPair, verifyPair } from './smb-a4/pair';
import { log, snapshot, submit, verifyCase } from './smb-a4/protocol';

const help = `Run npm run --silent test:smb -- <command> from both local checkouts.
  init <UNC-lab> [rounds=10]     A creates a fresh S0-S2 run
  pair <root> A|B                run once on each machine
  readonly <root>                separate SMB read-only identity
  hold <UNC-lab> read|temp|published   B creates a new S3-S5 run and pauses
  probe <root>                   A verifies contention during the pause
  recover <root> --confirmed-stopped   B reconciles after reconnect and writer exit
  finish <root>                  A commits its pending edit
  inspect <root>                 read-only evidence for a fault run
  verify <root>                  check final state from either host
  export <root>                  export a verified case to a fresh local folder for S6
  init-local [rounds] | hold-local read|temp|published   local rehearsal only
See docs/23-file-workflows.md. Never open the test share in the GUI.`;

function register(s: Session): void {
  setAllowedRoots([realpathSync.native(s.root)]);
  const { host: creatorHost, ...session } = s;
  log('session', { ...session, creatorHost, node: process.version, system: os.release() });
}

function faultData(s: Session, order: ('A' | 'B')[]) {
  return expected(s.id + '-fault', 'different', order);
}

async function pausedState(s: Session) {
  const state = await snapshot(s, 'fault');
  assert.deepEqual(state.data, faultData(s, s.kind === 'published' ? ['B'] : []));
  assert.equal(state.owners.length, 1, 'Expected exactly one held lock');
  assert.equal(state.owners[0].split('.')[0], s.host, 'Wrong lock owner');
  assert.equal(Object.keys(state.temps).length, s.kind === 'temp' ? 1 : 0);
  return state;
}

async function hold(s: Session): Promise<void> {
  await createFixture(s, 'fault');
  await verifyCase(s, 'fault', 'different', []);
  await submit(s, 'fault', 'different', 'B', { pause: async (temp) => {
    const state = await pausedState(s);
    assert.ok(state.owners[0].startsWith(hostId + '.' + process.pid + '.'));
    if (s.kind === 'temp') {
      assert.ok(temp && state.temps[path.basename(temp)]);
      await fs.writeFile(path.join(s.root, 'control', 'held-temp.json'), JSON.stringify(state.temps), { flag: 'wx' });
    }
    // The command channel must keep working while the UNC path is offline.
    const terminal = createInterface({ input: process.stdin, terminal: false });
    try {
      log('paused', { root: s.root, point: s.kind, local: s.local, ...state });
      console.error('Type resume, fail (simulated error), or crash (exit this writer).');
      const input = await terminal[Symbol.asyncIterator]().next();
      assert.ok(!input.done, 'Control terminal closed while paused');
      const answer = input.value;
      log('decision', { point: s.kind, command: ['resume', 'crash', 'fail'].includes(answer) ? answer : 'abort' });
      if (answer === 'crash') process.exit(86);
      if (answer === 'fail') throw new Error('Simulated connection failure at ' + s.kind);
      assert.equal(answer, 'resume', 'Unknown command, aborting this writer');
    } finally {
      terminal.close();
    }
  } });
  const done = await verifyCase(s, 'fault', 'different', ['B']);
  assert.deepEqual(done.temps, {}, 'Clean publication left a temp file');
}

async function probe(s: Session): Promise<void> {
  assert.ok(s.local || s.host !== hostId, 'Probe from the other machine');
  const before = await pausedState(s);
  log('before-probe', before);
  await assert.rejects(submit(s, 'fault', 'different', 'A', { onWait: async () => {} }),
    { code: 'EBUSY', message: /Sidecar busy/ });
  const after = await pausedState(s);
  assert.deepEqual(after, before, 'Lock, live temp or metadata changed during contention');
  log('busy', after);
}

async function recover(s: Session): Promise<void> {
  assert.equal(s.host, hostId, 'Only the original host may recover its writer');
  const state = await snapshot(s, 'fault');
  log('before-recovery', state);
  const committed = isDeepStrictEqual(state.data, faultData(s, ['B']));
  if (!committed) {
    assert.notEqual(s.kind, 'published', 'An acknowledged rename disappeared. Stop and preserve evidence.');
    assert.deepEqual(state.data, faultData(s, []), 'Unexpected content. Do not overwrite it.');
    await submit(s, 'fault', 'different', 'B');
  } else if (state.owners.length || state.entries.includes('wsd.lock')) {
    // Only the real product lock may reclaim a dead local PID. No replay.
    const dir = await checkFixture(s, 'fault');
    await withSidecarWriteLock(dir, async () => {});
  }
  const done = await verifyCase(s, 'fault', 'different', ['B']);
  assert.deepEqual(done.temps, state.temps, 'Recovery changed crash evidence');
  log('recovered', { replayed: !committed });
}

async function finish(s: Session): Promise<void> {
  assert.ok(s.local || s.host !== hostId, 'Finish on the probing machine');
  const state = await snapshot(s, 'fault');
  if (!isDeepStrictEqual(state.data, faultData(s, ['B', 'A']))) {
    await verifyCase(s, 'fault', 'different', ['B']);
    await submit(s, 'fault', 'different', 'A');
  }
  const done = await verifyCase(s, 'fault', 'different', ['B', 'A']);
  assert.deepEqual(done.temps, state.temps, 'Peer write changed crash evidence');
}

async function exportLocal(s: Session): Promise<void> {
  const tmp = realpathSync.native(os.tmpdir());
  assert.ok(!/^[\\/]{2}/.test(tmp), 'A local temporary folder is required');
  const name = s.kind === 'pair' ? 'different-1' : 'fault';
  const source = await checkFixture(s, name);
  const copy = await fs.mkdtemp(path.join(tmp, 'whale-a4-view-'));
  await fs.mkdir(path.join(copy, '.whale'));
  for (const relative of ['a.txt', 'b.txt', '.whale/wsd.json']) {
    const bytes = await fs.readFile(path.join(source, relative));
    await fs.writeFile(path.join(copy, relative), bytes, { flag: 'wx' });
    assert.deepEqual(await fs.readFile(path.join(copy, relative)), bytes);
  }
  log('exported', { copy, name, local: s.local });
}

async function main([cmd, ...args]: string[]): Promise<void> {
  if (!cmd || cmd === '--help') return console.log(help);
  if (['init', 'hold', 'init-local', 'hold-local'].includes(cmd)) {
    const local = cmd.endsWith('-local');
    const parent = local ? undefined : args.shift();
    assert.ok(local || parent, 'A dedicated UNC test folder is required');
    const init = cmd.startsWith('init');
    const point = init ? 'pair' : args[0];
    if (point !== 'pair' && point !== 'read' && point !== 'temp' && point !== 'published') throw new Error(help);
    assert.ok(args.length <= 1 && (init || point !== 'pair'), help);
    const s = await createSession(parent, point, init ? Number(args[0] ?? 10) : 1);
    register(s);
    if (!init) return hold(s);
    await preparePair(s);
    log('created', { root: s.root, rounds: s.rounds, local });
    return;
  }
  const [root, arg] = args;
  assert.ok(['pair', 'readonly', 'probe', 'recover', 'finish', 'inspect', 'verify', 'export'].includes(cmd), help);
  assert.equal(args.length, cmd === 'pair' || cmd === 'recover' ? 2 : 1, help);
  const s = await openSession(root);
  register(s);
  if (cmd === 'pair') {
    assert.ok(arg === 'A' || arg === 'B', help);
    await runPair(s, arg);
  } else if (cmd === 'readonly') {
    await checkReadOnly(s);
    return log('read-only-confirmed');
  } else if (cmd === 'verify' || cmd === 'export') {
    if (s.kind === 'pair') await verifyPair(s);
    else await verifyCase(s, 'fault', 'different', ['B', 'A']);
    if (cmd === 'export') return exportLocal(s);
  } else {
    assert.notEqual(s.kind, 'pair', 'Expected a fault run');
    if (cmd === 'inspect') return log('observed', await snapshot(s, 'fault'));
    if (cmd === 'probe') return probe(s);
    if (cmd === 'recover') {
      assert.equal(arg, '--confirmed-stopped', 'Confirm the old writer has exited before retrying');
      return recover(s);
    }
    return finish(s);
  }
  log('verified', { root: s.root, local: s.local, cmd });
}

void main(process.argv.slice(2)).catch((error: Error) => {
  log('error', { message: error.message, code: (error as NodeJS.ErrnoException).code });
  console.error(error);
  process.exitCode = 1;
});
