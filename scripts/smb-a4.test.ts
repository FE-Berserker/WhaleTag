import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, it, type TestContext } from 'node:test';

// Exercise the CLI in real, isolated processes. These local drills do not
// establish lock semantics or disconnect behavior on a remote SMB server.
const cli = path.resolve(__dirname, 'smb-a4.ts');
assert.doesNotMatch(os.tmpdir(), /^[\\/]{2}/);
const tmp = realpathSync.native(os.tmpdir());

async function identity(root: string) {
  assert.equal(path.dirname(root), tmp);
  assert.match(path.basename(root), /^whale-a4-[a-f0-9]{16}$/);
  assert.equal(realpathSync.native(root), root);
  const info = await fs.lstat(root, { bigint: true });
  assert.ok(info.isDirectory() && !info.isSymbolicLink());
  const manifest = path.join(root, 'manifest.json');
  assert.ok((await fs.lstat(manifest)).isFile());
  const { id, local } = JSON.parse(await fs.readFile(manifest, 'utf8'));
  assert.equal(local, true);
  assert.equal('whale-a4-' + id, path.basename(root));
  return [info.dev, info.ino, info.birthtimeNs];
}

function harness(t: TestContext) {
  const stops: (() => Promise<void>)[] = [];
  let fixture: { root: string; id: bigint[] } | undefined;
  t.after(async () => {
    await Promise.all(stops.map((stop) => stop()));
    if (!fixture) return;
    assert.deepEqual(await identity(fixture.root), fixture.id, 'refusing to clean a replaced fixture');
    await fs.rm(fixture.root, { recursive: true, force: true, maxRetries: 3 });
  });

  return (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const child = fork(cli, args, {
      env, silent: true, execPath: process.execPath, timeout: 90_000,
      execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
    });
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })[Symbol.asyncIterator]();
    let errors = '';
    child.stderr!.setEncoding('utf8').on('data', (text) => { errors += text; });
    child.on('error', (error) => { errors += error.message; });
    const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
    stops.push(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    });

    async function event(name: string) {
      for (;;) {
        const item = await lines.next();
        if (item.done) assert.fail(`${args.join(' ')} ended before ${name}: ${errors}`);
        const message = JSON.parse(item.value);
        if (message.event === name) return message;
      }
    }
    return {
      async root(name: 'created' | 'paused'): Promise<string> {
        const { root } = await event(name);
        assert.equal(typeof root, 'string');
        fixture = { root, id: await identity(root) };
        return root;
      },
      async exit(code = 0, expectedEvent?: string) {
        if (expectedEvent) await event(expectedEvent);
        assert.equal(await closed, code, `${args.join(' ')}: ${errors}`);
      },
      send(command: 'crash' | 'fail') {
        child.stdin!.end(command + '\n');
      },
      disconnectTerminal() {
        child.stdin!.end();
      },
    };
  };
}

describe('A4 local CLI rehearsals', () => {
  it('coordinates two independent writers and verifies both rounds from a third process', async (t) => {
    const run = harness(t);
    const init = run('init-local', '2');
    const root = await init.root('created');
    await init.exit();
    await Promise.all(['A', 'B'].map((role) => run('pair', root, role).exit(0, 'verified')));
    await run('verify', root).exit();
  });

  it('rejects the waiting writer and recovers a crash before publication', async (t) => {
    const run = harness(t);
    const hold = run('hold-local', 'temp');
    const root = await hold.root('paused');
    await run('probe', root).exit(0, 'busy');
    hold.send('crash');
    await hold.exit(86);
    await run('recover', root, '--confirmed-stopped').exit();
    await run('finish', root).exit();
    await run('verify', root).exit();
  });

  it('recognizes a lost reply after publication without rewriting the store', async (t) => {
    const run = harness(t);
    const hold = run('hold-local', 'published');
    const root = await hold.root('paused');
    const file = path.join(root, 'fault', '.whale', 'wsd.json');
    assert.equal(realpathSync.native(file), file);
    const bytes = await fs.readFile(file);
    const { mtimeNs } = await fs.stat(file, { bigint: true });
    hold.send('fail');
    await hold.exit(1);
    await run('recover', root, '--confirmed-stopped').exit();
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal((await fs.stat(file, { bigint: true })).mtimeNs, mtimeNs);
  });

  it('aborts a closed control terminal without silently committing or abandoning its lock', async (t) => {
    const run = harness(t);
    const hold = run('hold-local', 'read');
    const root = await hold.root('paused');
    const meta = path.join(root, 'fault', '.whale');
    const original = await fs.readFile(path.join(meta, 'wsd.json'));
    hold.disconnectTerminal();
    await hold.exit(1, 'error');
    assert.deepEqual(await fs.readdir(meta), ['wsd.json']);
    assert.deepEqual(await fs.readFile(path.join(meta, 'wsd.json')), original);
    await run('recover', root).exit(1, 'error');
    await run('verify', root).exit(1, 'error');
  });
});
