import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMAND_NOT_APPROVED } from '../../shared/shell-types';

/**
 * `shell:runCommand` is the one place where a renderer-supplied string can
 * reach a terminal. The template list the renderer pushes through
 * `shell:setCommandTemplates` is a *filter*, not consent — an injected
 * renderer can push anything — so the native dialog drawn by the MAIN process
 * in `approveTemplate()` is the only real authorization point.
 *
 * These tests pin that gate: nothing reaches `runUserCommand` unless the
 * dialog returned "Allow" for that exact template string, a refusal is never
 * remembered, and an approval survives a restart via the persisted file.
 */

type Handler = (...args: unknown[]) => unknown;

const require_ = createRequire(__filename);
const savedCache = new Map<string, NodeJS.Module | undefined>();

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!savedCache.has(modulePath)) {
    savedCache.set(modulePath, require_.cache[modulePath]);
  }
  const existing = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
}

function restoreMocks(): void {
  for (const [modulePath, original] of savedCache.entries()) {
    if (original) {
      require_.cache[modulePath] = original;
    } else {
      delete require_.cache[modulePath];
    }
  }
  savedCache.clear();
}

const handlers = new Map<string, Handler>();
/** Every `dialog.showMessageBox` call: how many args it got + the shown detail. */
const dialogCalls: { argCount: number; detail: unknown }[] = [];
const executed: { template: string; targetPath: string }[] = [];

let userDataDir = '';
/** 0 = "Allow", 1 = "Cancel" — the handler's own defaultId / cancelId. */
let dialogResponse = 1;
let senderWindow: unknown = { id: 1 };

/** Re-evaluates the module so its `approvedTemplates` / `approvalsLoaded`
 *  state is empty again — the closest thing to "a new process start". */
function freshShellModule(): typeof import('./shell') {
  delete require_.cache[require_.resolve('./shell')];
  // `./typed` captures `ipcMain` when it loads; drop it with the module so
  // the handlers land in this rig's stub.
  delete require_.cache[require_.resolve('./typed')];
  return require_('./shell') as typeof import('./shell');
}

/** Must match `approvalsFile()` in `./shell`. */
function approvalsPath(): string {
  return join(userDataDir, 'approved-command-templates.json');
}

function runCommand(template: string, targetPath: string): Promise<unknown> {
  const handler = handlers.get('shell:runCommand');
  assert.ok(handler, 'shell:runCommand was not registered');
  return Promise.resolve(handler({ sender: {} }, template, targetPath));
}

const isNotApproved = (error: unknown): boolean =>
  error instanceof Error && error.message === COMMAND_NOT_APPROVED;

describe('shell:runCommand approval gate', () => {
  before(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'whale-shell-approvals-'));
    injectMock('electron', {
      app: { getPath: () => userDataDir },
      ipcMain: {
        handle: (channel: string, handler: Handler) => {
          handlers.set(channel, handler);
        },
      },
      BrowserWindow: { fromWebContents: () => senderWindow },
      dialog: {
        showMessageBox: (...args: unknown[]) => {
          const options = args[args.length - 1] as { detail?: unknown };
          dialogCalls.push({ argCount: args.length, detail: options.detail });
          return Promise.resolve({ response: dialogResponse });
        },
      },
      shell: {
        openPath: () => Promise.resolve(''),
        showItemInFolder: () => undefined,
      },
    });
    injectMock('../shell-command', {
      setUserCommandTemplates: () => undefined,
      runUserCommand: (template: string, targetPath: string) => {
        executed.push({ template, targetPath });
        return Promise.resolve(`ran:${template}`);
      },
    });
    injectMock('../allowed-roots', {
      assertLexicallyWithinAllowedRoot: () => undefined,
    });
    injectMock('../desktop-linux', { linuxRevealSteps: () => [] });
  });

  beforeEach(() => {
    dialogCalls.length = 0;
    executed.length = 0;
    dialogResponse = 1;
    senderWindow = { id: 1 };
    // Every case must start as a brand-new process: both the module-level
    // `approvedTemplates` set and the approvals file on disk are wiped, so no
    // approval leaks from one test into the next.
    rmSync(approvalsPath(), { force: true });
    freshShellModule().registerShellHandlers();
  });

  after(() => {
    restoreMocks();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  it('refuses an unapproved template and never reaches runUserCommand', async () => {
    await assert.rejects(runCommand('echo hi', 'C:/a.txt'), isNotApproved);

    assert.deepEqual(executed, [], 'the command must not run');
    assert.equal(dialogCalls.length, 1, 'the user must be asked exactly once');
    assert.equal(
      dialogCalls[0].detail,
      'echo hi',
      'the dialog must show the exact command line, not a summary'
    );
  });

  it('runs the command once the user allows that exact template', async () => {
    dialogResponse = 0;

    assert.equal(await runCommand('echo hi', 'C:/a.txt'), 'ran:echo hi');
    assert.deepEqual(executed, [{ template: 'echo hi', targetPath: 'C:/a.txt' }]);
    assert.equal(dialogCalls.length, 1);
  });

  it('does not ask twice for a template already approved in this session', async () => {
    dialogResponse = 0;

    await runCommand('echo hi', 'C:/a.txt');
    await runCommand('echo hi', 'C:/b.txt');

    assert.equal(dialogCalls.length, 1, 'the second call must reuse the approval');
    assert.equal(executed.length, 2);
    assert.equal(executed[1].targetPath, 'C:/b.txt');
  });

  it('asks again for a different template — approvals are per exact string', async () => {
    dialogResponse = 0;

    await runCommand('echo one', 'C:/a.txt');
    await runCommand('echo two', 'C:/a.txt');

    assert.equal(dialogCalls.length, 2);
    assert.deepEqual(
      dialogCalls.map((call) => call.detail),
      ['echo one', 'echo two']
    );
  });

  it('does not remember a refusal: the next call asks again', async () => {
    dialogResponse = 1;
    await assert.rejects(runCommand('echo hi', 'C:/a.txt'), isNotApproved);

    dialogResponse = 0;
    assert.equal(await runCommand('echo hi', 'C:/a.txt'), 'ran:echo hi');

    assert.equal(dialogCalls.length, 2, 'a refusal must never become consent');
    assert.equal(executed.length, 1);
  });

  it('falls back to a parentless dialog when the sender has no window', async () => {
    senderWindow = null;
    dialogResponse = 0;

    assert.equal(await runCommand('echo hi', 'C:/a.txt'), 'ran:echo hi');
    assert.equal(
      dialogCalls[0].argCount,
      1,
      'showMessageBox must be called without a parent window'
    );

    senderWindow = { id: 1 };
    await runCommand('echo other', 'C:/a.txt');
    assert.equal(dialogCalls[1].argCount, 2, 'with a window it is the parented form');
  });

  it('persists approvals so a restart does not re-ask', async () => {
    dialogResponse = 0;
    await runCommand('echo persisted', 'C:/a.txt');

    const approvals = JSON.parse(readFileSync(approvalsPath(), 'utf8')) as unknown;
    assert.deepEqual(approvals, ['echo persisted']);

    // A fresh module instance has empty in-memory state, so it can only skip
    // the dialog by reading the file back.
    freshShellModule().registerShellHandlers();
    dialogCalls.length = 0;
    executed.length = 0;

    assert.equal(await runCommand('echo persisted', 'C:/b.txt'), 'ran:echo persisted');
    assert.equal(dialogCalls.length, 0, 'a persisted approval must not re-ask');

    await runCommand('echo brand-new', 'C:/b.txt');
    assert.equal(dialogCalls.length, 1, 'unknown templates still ask');
  });

  it('treats an empty template as unapprovable', async () => {
    dialogResponse = 0;

    await assert.rejects(runCommand('', 'C:/a.txt'), isNotApproved);

    assert.equal(dialogCalls.length, 0, 'no dialog for a blank template');
    assert.deepEqual(executed, []);
  });
});
