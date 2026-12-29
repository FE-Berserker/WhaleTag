/** Two real writers, coordinated with IPC at the read, lock wait or rename. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { on, once } from 'node:events';
import { promises as fsp, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock, type TestContext } from 'node:test';
import { FOLDER_SIDECAR_FILE, META_DIR } from '../../shared/whale-meta';
import { setAllowedRoots } from '../allowed-roots';
import { atomicWriteJson } from '../atomic-write';
import { editDirectoryTags, writeSidecar } from '../sidecar';

type Writer = 'a' | 'b';
export type SidecarRace = 'tags' | 'same-file' | 'description' | 'workflow' | 'crash';
type Scenario = SidecarRace | 'atomic';
type Result =
  | { ok: true; tags?: string[][] }
  | { ok: false; code?: string; syscall?: string; message: string };
type Message = { paused: true; temp?: string } | { waiting: string } | Result;

export async function writeRaceDir(t: TestContext): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-writers-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

export function addWriterTag(dir: string, writer: Writer, scenario: SidecarRace = 'tags'): Promise<string[][]> {
  const name = scenario === 'tags' || scenario === 'crash' ? writer : 'a';
  const add = [`from-${writer}`];
  if (scenario === 'workflow') add.push(writer === 'a' ? 'in-progress' : 'completed');
  return editDirectoryTags([{
    filePath: path.join(dir, `${name}.txt`), add, remove: [],
  }], new Set(['in-progress', 'completed']));
}

async function pause(temp?: string): Promise<void> {
  const resume = once(process, 'message');
  process.send!({ paused: true, temp });
  const [command] = await resume;
  assert.equal(command, 'resume');
}

async function write(dir: string, scenario: Scenario, writer: Writer): Promise<Result> {
  setAllowedRoots([realpathSync.native(dir)]);
  if (scenario !== 'atomic') {
    if (writer === 'a') {
      const target = path.join(dir, META_DIR, FOLDER_SIDECAR_FILE);
      const read = fsp.readFile;
      let held = false;
      mock.method(fsp, 'readFile', async (file: string, encoding?: BufferEncoding) => {
        const bytes = await read(file, encoding ?? null);
        if (!held && file === target) {
          held = true;
          // Force a competing write after the real read, before any temp exists.
          await pause();
        }
        return bytes;
      });
    } else {
      const waits = channel('whaletag.sidecar.lock.wait');
      const onWait = (message: unknown) => {
        waits.unsubscribe(onWait);
        process.send!({ waiting: (message as { dir: string }).dir });
      };
      waits.subscribe(onWait);
      if (scenario === 'description') {
        await writeSidecar(path.join(dir, 'a.txt'), { description: 'from-b' });
        return { ok: true };
      }
    }
    return { ok: true, tags: await addWriterTag(dir, writer, scenario) };
  }

  const target = path.join(dir, 'shared.json');
  if (writer === 'a') {
    const rename = fsp.rename;
    mock.method(fsp, 'rename', async (from: string, to: string) => {
      // atomicWriteNow has already synced and closed this file. Do not pause
      // again if the real rename encounters a transient Windows error.
      if (to === target) await pause(from);
      return rename(from, to);
    }, { times: 1 });
  }
  await atomicWriteJson(target, { writer });
  return { ok: true };
}

if (require.main === module && process.send) {
  const [, , dir, scenario, writer] = process.argv;
  assert.ok(scenario === 'tags' || scenario === 'same-file' || scenario === 'description'
    || scenario === 'workflow' || scenario === 'crash' || scenario === 'atomic');
  assert.ok(writer === 'a' || writer === 'b');
  void write(dir, scenario, writer).then(
    (result) => process.send!(result),
    ({ code, syscall, message }: NodeJS.ErrnoException) =>
      process.send!({ ok: false, code, syscall, message })
  );
}

/** Never inherit the parent's test runner, inspector flags or test reporter IPC protocol. */
function startWriter(dir: string, scenario: Scenario, writer: Writer) {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const child = fork(__filename, [dir, scenario, writer], {
    env, execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
    timeout: 60_000,
  });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const messages = on(child, 'message', { close: ['close'] });
  async function next(): Promise<Message> {
    const item = await messages.next();
    assert.ok(!item.done, `writer ${writer} exited before replying: ${child.signalCode ?? child.exitCode}`);
    return item.value[0] as Message;
  }
  async function result(early?: Result): Promise<Result> {
    const reply = early ?? await next();
    assert.ok('ok' in reply, `unexpected writer barrier: ${JSON.stringify(reply)}`);
    assert.ok((await messages.next()).done, 'duplicate writer response');
    assert.equal(child.exitCode, 0, `writer ${writer} exited with ${child.signalCode ?? child.exitCode}`);
    return reply;
  }
  async function stop() {
    // A failed assertion in the parent must not strand a child at the barrier
    // or let the tmpdir teardown race an outstanding filesystem operation.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  return { child, next, result, stop };
}

/** Atomic writes have no read-modify-write lock. B can finish before A renames. */
export async function runWriter(
  dir: string,
  scenario: 'atomic',
  writer: Writer,
  whilePaused?: (temp?: string) => Promise<void>
): Promise<Result> {
  const proc = startWriter(dir, scenario, writer);
  try {
    if (whilePaused) {
      const reply = await proc.next();
      assert.ok('paused' in reply, `writer missed the barrier: ${JSON.stringify(reply)}`);
      await whilePaused(reply.temp);
      proc.child.send('resume');
    }
    return await proc.result();
  } finally {
    await proc.stop();
  }
}

/** Observe actual contention before releasing (or killing) the lock holder.
 * If the lock regresses, B may commit directly. Still let A finish so the
 * original lost-update assertion can report the precise contents on disk. */
export async function runSidecarRace(dir: string, scenario: SidecarRace, inspect: () => Promise<void>) {
  const a = startWriter(dir, scenario, 'a');
  let b: ReturnType<typeof startWriter> | undefined;
  try {
    assert.deepEqual(await a.next(), { paused: true });
    b = startWriter(dir, scenario, 'b');
    const reply = await b.next();
    assert.ok(!('paused' in reply), 'unexpected barrier in second writer');
    const waited = 'waiting' in reply;
    if (waited) {
      assert.equal(reply.waiting, dir);
      await inspect();
    }
    if (scenario === 'crash') {
      await a.stop();
      assert.equal(a.child.signalCode, 'SIGKILL');
    } else {
      a.child.send('resume');
    }
    const [first, second] = await Promise.all([
      scenario === 'crash' ? null : a.result(),
      b.result(waited ? undefined : reply),
    ]);
    return { first, second, waited };
  } finally {
    await Promise.all([a.stop(), b?.stop()]);
  }
}
