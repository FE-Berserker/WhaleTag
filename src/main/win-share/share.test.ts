import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Module from 'node:module';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type {
  WinShareApplyRequest,
  WinShareDescriptor,
  WinShareStatus,
  WinShareUser,
} from '../../shared/win-share-types';
import { parseShareDescriptor, suggestShareName } from '../../shared/win-share-rules';
import type { PowerShellRunOptions, PowerShellRunResult } from './run';
import { setAllowedRoots, systemRootAtOrBelow } from '../allowed-roots';

/**
 * `share:*` logic with the PowerShell runner stubbed: these tests pin the
 * validation matrix (an untrusted renderer payload must never reach Windows),
 * what the one elevated run is handed for each kind of request, the
 * UAC-precheck and the "persist only after Windows agreed" order. The real
 * scripts are exercised read-only by scripts.test.ts.
 */

const TMP_USER_DATA = path.join(os.tmpdir(), `whaletag-win-share-${process.pid}-${Date.now()}`);
fs.mkdirSync(TMP_USER_DATA, { recursive: true });
const configFile = path.join(TMP_USER_DATA, 'win-share.json');
const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};

/** The keep-awake blocker (docs/22 §3.7) as asked of Electron: one line per call. */
const blockerCalls: string[] = [];
const blockersStarted = new Set<number>();
let blockerSeq = 0;
const electronStub: any = {
  app: { getPath: () => TMP_USER_DATA },
  powerSaveBlocker: {
    start: (type: string) => {
      blockerCalls.push(`start:${type}`);
      blockersStarted.add(++blockerSeq);
      return blockerSeq;
    },
    isStarted: (id: number) => blockersStarted.has(id),
    stop: (id: number) => {
      blockerCalls.push(`stop:${id}`);
      return blockersStarted.delete(id);
    },
  },
};

type RunCall = PowerShellRunOptions & { script: string };
let runCalls: RunCall[] = [];
let runImpl: (opts: RunCall) => Promise<PowerShellRunResult>;
/** When set, answers "is that computer reachable over SMB?" instead of the real probe. */
let smbReachable: ((computer: string) => Promise<boolean>) | null = null;

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  if (request === './run') {
    return {
      runPowerShellScript: (opts: PowerShellRunOptions) => {
        const call = { ...opts, script: opts.script } as RunCall;
        runCalls.push(call);
        return runImpl(call);
      },
    };
  }
  if (request === './network') {
    const real = originalLoad.apply(Module, [request, ...rest]);
    return {
      ...real,
      isSmbReachable: (computer: string) =>
        smbReachable ? smbReachable(computer) : real.isSmbReachable(computer),
    };
  }
  return originalLoad.apply(Module, [request, ...rest]);
};

type ShareModule = typeof import('./share');
type ScriptsModule = typeof import('./scripts');
type ConfigModule = typeof import('./config');
type BoardModule = typeof import('./board');
type KeepAwakeModule = typeof import('./keep-awake');
let mod: ShareModule;
let scripts: ScriptsModule;
let config: ConfigModule;
let board: BoardModule;
let keepAwake: KeepAwakeModule;

const real = (p: string): string => fs.realpathSync.native(p);
/**
 * The temp folder in its canonical spelling: the location check compares
 * native `realpath` results, and a GitHub runner spells its temp folder by
 * an 8.3 short name (docs/09 §39).
 */
const tmp = real(os.tmpdir());

function okStatusResult(extra: Record<string, unknown> = {}): PowerShellRunResult {
  return {
    result: {
      ok: true,
      computerName: 'OFFICE',
      shares: [],
      accounts: [],
      errors: [],
      ...extra,
    },
    stdout: '',
    stderr: '',
    exitCode: 0,
    cancelled: false,
    timedOut: false,
  };
}

function failedRun(errors: string[]): PowerShellRunResult {
  return {
    result: { ok: false, errors },
    stdout: '',
    stderr: '',
    exitCode: 0,
    cancelled: false,
    timedOut: false,
  };
}

const declinedRun = (): PowerShellRunResult => ({
  ...failedRun([]),
  result: { ok: false, cancelled: true },
});

before(async () => {
  scripts = await import('./scripts');
  config = await import('./config');
  board = await import('./board');
  mod = await import('./share');
  keepAwake = await import('./keep-awake');
  // A location path is only looked at when it is inside a configured
  // location (see assertLocationPath); these tests keep their folders in
  // the temp folder, so that is the one location.
  setAllowedRoots([tmp]);
});

after(() => {
  (Module as any)._load = originalLoad;
  setAllowedRoots([]);
  fs.rmSync(TMP_USER_DATA, { recursive: true, force: true });
});

beforeEach(() => {
  config.__resetWinShareConfigForTest();
  fs.rmSync(configFile, { force: true });
  keepAwake.__resetKeepAwakeForTest();
  blockerCalls.length = 0;
  runCalls = [];
  smbReachable = null;
  runImpl = async (call) =>
    okStatusResult(
      call.script === scripts.STATUS_SCRIPT ? {} : { dryRun: false, plan: ['noop'] }
    );
});

const statusCalls = (): RunCall[] =>
  runCalls.filter((c) => c.script === scripts.STATUS_SCRIPT);
const applyCalls = (): RunCall[] => runCalls.filter((c) => c.script === scripts.APPLY_SCRIPT);

describe('parseApplyRequest', () => {
  it('refuses what is not a request', () => {
    // A list left out is refused, never read as empty: empty means "remove".
    for (const bad of [
      null,
      undefined,
      'x',
      1,
      [],
      {},
      { kind: 'nope' },
      { kind: 'shares' },
      { kind: 'shares', shares: 'C:\\Docs' },
      { kind: 'users' },
      { kind: 'users', users: 'kim' },
      { kind: 'shares', shares: [], users: 'kim' },
      { kind: 'access', folderPath: 'C:\\Docs' },
    ]) {
      assert.throws(() => mod.parseApplyRequest(bad), /Invalid sharing request/);
    }
  });

  it('refuses a network or device-namespace folder before anything touches the disk', () => {
    // Windows shares folders of this computer only, and resolving a network
    // path opens an SMB session to the host it names — so no such spelling
    // may get past the payload check, in either kind of request.
    for (const folderPath of [
      '\\\\nas\\docs',
      '\\\\nas\\docs\\contracts',
      '//nas/docs',
      '\\\\?\\C:\\Docs',
      '\\\\?\\UNC\\nas\\docs',
      '\\\\.\\C:\\Docs',
    ]) {
      assert.throws(
        () => mod.parseApplyRequest({ kind: 'shares', shares: [{ folderPath, shareName: '' }] }),
        /Only a folder on this computer can be shared/,
        folderPath
      );
      assert.throws(
        () => mod.parseApplyRequest({ kind: 'access', folderPath, users: [] }),
        /Invalid sharing request/,
        folderPath
      );
    }
  });

  it('takes the whole list of shared folders, trimmed, with no folder or name twice', () => {
    assert.deepEqual(mod.parseApplyRequest({ kind: 'shares', shares: [] }), {
      kind: 'shares',
      shares: [],
    });
    assert.deepEqual(
      mod.parseApplyRequest({
        kind: 'shares',
        shares: [
          { folderPath: ' C:\\Docs ', shareName: ' Docs ' },
          { folderPath: 'C:\\Photos', shareName: '' },
        ],
      }),
      {
        kind: 'shares',
        shares: [
          { folderPath: 'C:\\Docs', shareName: 'Docs' },
          { folderPath: 'C:\\Photos', shareName: '' },
        ],
      }
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'shares', shares: [{ folderPath: '', shareName: '' }] }),
      /Choose a folder to share/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({ kind: 'shares', shares: [{ folderPath: 'relative', shareName: '' }] }),
      /Choose a folder to share/
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'shares', shares: [{ folderPath: 'C:\\Docs', shareName: 'a:b' }] }),
      /Invalid share name/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({
          kind: 'shares',
          shares: [
            { folderPath: 'C:\\Docs', shareName: 'One' },
            { folderPath: 'c:\\docs', shareName: 'Two' },
          ],
        }),
      /"c:\\docs" is listed twice/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({
          kind: 'shares',
          shares: [
            { folderPath: 'C:\\Docs', shareName: 'Same' },
            { folderPath: 'C:\\Photos', shareName: 'same' },
          ],
        }),
      /The share name "same" is used twice/
    );
  });

  it('takes the whole list of share users, dropping empty passwords and refusing bad ones', () => {
    assert.deepEqual(
      mod.parseApplyRequest({
        kind: 'users',
        users: [
          { name: ' reader ', password: 'pw' },
          { name: 'writer', password: '' },
          { name: 'carol' },
          { name: 'dave', password: 42 },
        ],
      }),
      {
        kind: 'users',
        users: [{ name: 'reader', password: 'pw' }, { name: 'writer' }, { name: 'carol' }, { name: 'dave' }],
      }
    );
    assert.deepEqual(
      mod.parseApplyRequest({ kind: 'shares', shares: [], users: [{ name: 'kim' }] }),
      { kind: 'shares', shares: [], users: [{ name: 'kim' }] }
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'users', users: [{ name: 'a:b' }] }),
      /Invalid user name "a:b"/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({
          kind: 'users',
          users: [{ name: 'Reader' }, { name: 'reader' }],
        }),
      /User "reader" is listed twice/
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'users', users: [{ name: 'kim', password: 'x'.repeat(128) }] }),
      /The password for "kim" is longer than 127 characters/
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'users', users: [{ name: 'kim', password: 'a\0b' }] }),
      /The password for "kim" contains a NUL character/
    );
  });

  it('takes who may open one shared folder, each once with a known right', () => {
    const users: WinShareUser[] = [{ name: 'reader', permission: 'read' }];
    assert.deepEqual(mod.parseApplyRequest({ kind: 'access', folderPath: 'C:\\Docs', users }), {
      kind: 'access',
      folderPath: 'C:\\Docs',
      users,
    });
    assert.deepEqual(mod.parseApplyRequest({ kind: 'access', folderPath: ' C:\\Docs ', users: [] }), {
      kind: 'access',
      folderPath: 'C:\\Docs',
      users: [],
    });
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'access', folderPath: 'relative', users }),
      /Invalid sharing request/
    );
    assert.throws(
      () => mod.parseApplyRequest({ kind: 'access', folderPath: 'C:\\Docs', users: null }),
      /Invalid sharing request/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({
          kind: 'access',
          folderPath: 'C:\\Docs',
          users: [{ name: 'writer', permission: 'write' }],
        }),
      /Invalid permission for "writer"/
    );
    assert.throws(
      () =>
        mod.parseApplyRequest({
          kind: 'access',
          folderPath: 'C:\\Docs',
          users: [
            { name: 'Reader', permission: 'read' },
            { name: 'reader', permission: 'change' },
          ],
        }),
      /User "reader" is listed twice/
    );
  });
});

describe('describeFailure', () => {
  it('prefers the script errors, then the timeout, then the process output', () => {
    assert.equal(mod.describeFailure(failedRun(['a', 'b'])), 'a; b');
    assert.equal(
      mod.describeFailure({ ...failedRun([]), timedOut: true }),
      'Windows did not answer in time'
    );
    assert.equal(
      mod.describeFailure({ ...failedRun([]), result: null, exitCode: 1, stderr: 'boom ' }),
      'PowerShell exited with code 1: boom'
    );
    assert.equal(
      mod.describeFailure({ ...failedRun([]), result: null, exitCode: null }),
      'PowerShell exited with code ? without a result'
    );
  });

  it('says when the script undid its own changes, and what it could not undo', () => {
    assert.equal(
      mod.describeFailure({
        ...failedRun([]),
        result: { ok: false, errors: ['a'], rolledBack: true },
      }),
      'a; the changes this attempt had made were undone again'
    );
    assert.equal(
      mod.describeFailure({
        ...failedRun([]),
        result: { ok: false, errors: ['a'], rolledBack: true, rollbackErrors: ['x', ''] },
      }),
      'a; the changes this attempt had made were undone again, except: x'
    );
  });
});

describe('getWinShareStatus', () => {
  it('returns the intent without touching Windows while nothing is configured', skip, async () => {
    const status = await mod.getWinShareStatus();
    assert.equal(status.supported, true);
    assert.equal(status.platform, 'win32');
    assert.equal(typeof status.computerName, 'string');
    assert.deepEqual(status.actual, []);
    assert.deepEqual(status.accounts, []);
    assert.equal(status.error, null);
    assert.equal(runCalls.length, 0);
  });

  it('answers every caller of the moment from one status run', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'reader' }],
      shares: [{ folderPath: 'C:\\Docs', shareName: 'Docs', users: [] }],
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runImpl = async (call) => {
      await gate;
      return okStatusResult(call.script === scripts.STATUS_SCRIPT ? {} : {});
    };
    const first = mod.getWinShareStatus();
    const second = mod.getWinShareStatus();
    const third = mod.getWinShareStatus();
    release();
    const [a, b, c] = await Promise.all([first, second, third]);
    assert.equal(statusCalls().length, 1, 'one script run for three callers');
    assert.deepEqual(a, b);
    assert.deepEqual(b, c);
    // The answer is not kept: the next caller asks Windows afresh.
    await mod.getWinShareStatus();
    assert.equal(statusCalls().length, 2);
  });

  it('reports what Windows has next to the intent, share by share', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'reader' }, { name: 'writer' }],
      shares: [
        { folderPath: 'C:\\Docs', shareName: 'Docs', users: [{ name: 'reader', permission: 'read' }] },
        { folderPath: 'C:\\Photos', shareName: 'Photos', users: [] },
      ],
    });
    runImpl = async (call) => {
      assert.deepEqual(call.input, { shares: ['Docs', 'Photos'], accounts: ['reader', 'writer'] });
      return okStatusResult({
        shares: [
          { name: 'Docs', path: 'C:\\Docs', access: [{ account: 'WIN\\reader', right: 'Read' }] },
          null,
        ],
        accounts: [
          { name: 'reader', exists: true, enabled: false, managed: true },
          { name: 'WRITER', exists: false, enabled: false },
        ],
      });
    };
    const status = await mod.getWinShareStatus();
    assert.equal(status.computerName, 'OFFICE');
    assert.deepEqual(status.actual, [
      { path: 'C:\\Docs', access: [{ account: 'WIN\\reader', right: 'Read' }] },
      null,
    ]);
    assert.deepEqual(status.accounts, [
      { name: 'reader', exists: true, enabled: false, managed: true },
      { name: 'WRITER', exists: false, enabled: false, managed: false },
    ]);
    assert.equal(status.error, null);
  });

  it('keeps the snapshot usable when the query fails', skip, async () => {
    await config.saveWinShareConfig({
      users: [],
      shares: [{ folderPath: 'C:\\Docs', shareName: 'Docs', users: [] }],
    });
    runImpl = async () => failedRun(['Get-SmbShare : Access is denied']);
    const status = await mod.getWinShareStatus();
    assert.equal(status.error, 'Get-SmbShare : Access is denied');
    assert.deepEqual(
      status.config.shares.map((s) => s.shareName),
      ['Docs']
    );
    assert.deepEqual(status.actual, [null]);
  });
});

describe('applyWinShare', () => {
  let root = '';
  let folder = '';
  let other = '';
  let added = '';
  before(() => {
    root = fs.mkdtempSync(path.join(tmp, 'whaletag-win-share-folder-'));
    folder = path.join(root, 'docs');
    other = path.join(root, 'photos');
    added = path.join(root, 'books');
    for (const dir of [folder, other, added]) fs.mkdirSync(dir);
  });
  after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const theFolder = (over: Partial<Extract<WinShareApplyRequest, { kind: 'shares' }>> = {}) => ({
    kind: 'shares' as const,
    shares: [{ folderPath: folder, shareName: 'Docs' }],
    users: [{ name: 'reader', password: 'pw' }],
    ...over,
  });

  it('rejects a missing folder and a file before any PowerShell runs', skip, async () => {
    await assert.rejects(
      mod.applyWinShare(theFolder({ shares: [{ folderPath: path.join(root, 'nope'), shareName: 'Docs' }] })),
      /Folder not found/
    );
    const file = path.join(root, 'file.txt');
    fs.writeFileSync(file, 'x');
    await assert.rejects(
      mod.applyWinShare(theFolder({ shares: [{ folderPath: file, shareName: 'Docs' }] })),
      /Not a folder/
    );
    assert.equal(runCalls.length, 0);
  });

  it('refuses to share the app data folder before any PowerShell runs', skip, async () => {
    const { setProtectedDirs } = await import('../allowed-roots');
    const sub = path.join(folder, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    setProtectedDirs([folder]);
    try {
      for (const folderPath of [folder, sub]) {
        await assert.rejects(
          mod.applyWinShare(theFolder({ shares: [{ folderPath, shareName: 'Docs' }] })),
          /app's own data folder/
        );
      }
    } finally {
      setProtectedDirs([]);
    }
    assert.equal(runCalls.length, 0);
  });

  it('refuses to share Windows itself or a folder that contains it', skip, async () => {
    const windows = real(String(process.env.SystemRoot));
    assert.equal(systemRootAtOrBelow(windows), windows);
    assert.equal(systemRootAtOrBelow(path.dirname(windows)), windows);
    assert.equal(systemRootAtOrBelow(path.join(windows, 'System32')), null);
    assert.equal(systemRootAtOrBelow(real(folder)), null);

    for (const folderPath of [windows, path.dirname(windows)]) {
      await assert.rejects(
        mod.applyWinShare(theFolder({ shares: [{ folderPath, shareName: 'Docs' }] })),
        /Refused: .* is or contains .* which may not be shared/
      );
    }
    assert.equal(runCalls.length, 0);
  });

  it('asks Windows for nothing when the list simply stays empty', skip, async () => {
    const result = await mod.applyWinShare({ kind: 'shares', shares: [] });
    assert.equal(result.cancelled, false);
    assert.equal(runCalls.length, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), { users: [], shares: [] });
  });

  it('refuses to set a password on a Windows account WhaleTag did not create', skip, async () => {
    runImpl = async () =>
      okStatusResult({ accounts: [{ name: 'XieYu', exists: true, enabled: true }] });
    await assert.rejects(
      mod.applyWinShare(theFolder({ users: [{ name: 'XieYu', password: 'pw' }] })),
      /A Windows account named "XieYu" already exists/
    );
    // Only the read-only pre-check ran: no UAC prompt for a doomed request.
    assert.deepEqual(
      statusCalls().map((c) => c.input),
      [{ shares: [], accounts: ['XieYu'] }]
    );
    assert.equal(applyCalls().length, 0);
    assert.equal(fs.existsSync(configFile), false);
  });

  it('persists the intent without the password only after Windows agreed', skip, async () => {
    const result = await mod.applyWinShare(
      theFolder({ shares: [{ folderPath: folder, shareName: '' }] })
    );
    assert.equal(result.cancelled, false);
    const realFolder = real(folder);
    const shareName = suggestShareName(realFolder);
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['reader'],
      shares: [{ name: shareName, path: realFolder, users: [] }],
      removeShares: [],
      users: [{ name: 'reader', password: 'pw' }],
      removeUsers: [],
      keptShares: [{ name: shareName, path: realFolder }],
      share: null,
    });
    assert.equal(applyCalls()[0].elevated, true);
    // A folder new to the list starts with nobody let in: the workbench decides.
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), {
      users: [{ name: 'reader' }],
      shares: [{ folderPath: realFolder, shareName, users: [] }],
    });
    assert.equal(JSON.stringify(result.status).includes('pw'), false);
  });

  it('lets a managed account change its password and leaves every share as it was', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'reader' }],
      shares: [{ folderPath: real(folder), shareName: 'Docs', users: [{ name: 'reader', permission: 'read' }] }],
    });
    runImpl = async (call) =>
      okStatusResult(
        call.script === scripts.STATUS_SCRIPT
          ? { accounts: [{ name: 'reader', exists: true, enabled: true, managed: true }] }
          : { dryRun: false, plan: ['Set-LocalUser'] }
      );
    const result = await mod.applyWinShare({
      kind: 'users',
      users: [{ name: 'reader', password: 'new-pw' }],
    });
    assert.equal(result.cancelled, false);
    assert.equal(applyCalls().length, 1);
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['reader'],
      shares: [],
      removeShares: [],
      users: [{ name: 'reader', password: 'new-pw' }],
      removeUsers: [],
      keptShares: [{ name: 'Docs', path: real(folder) }],
      share: null,
    });
    assert.deepEqual(result.status.config, {
      users: [{ name: 'reader' }],
      shares: [{ folderPath: real(folder), shareName: 'Docs', users: [{ name: 'reader', permission: 'read' }] }],
    });
    assert.equal(fs.readFileSync(configFile, 'utf8').includes('new-pw'), false);
  });

  it('adds, keeps, renames and removes shared folders in one run, and takes a removed user off', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'kim' }, { name: 'bob' }],
      shares: [
        {
          folderPath: real(folder),
          shareName: 'Docs',
          users: [
            { name: 'kim', permission: 'read' },
            { name: 'bob', permission: 'change' },
          ],
        },
        { folderPath: real(other), shareName: 'Photos', users: [{ name: 'bob', permission: 'read' }] },
      ],
    });
    const result = await mod.applyWinShare({
      kind: 'shares',
      shares: [
        { folderPath: folder, shareName: 'Docs' },
        { folderPath: added, shareName: '' },
      ],
      users: [{ name: 'kim' }],
    });
    assert.equal(result.cancelled, false);
    const books = suggestShareName(real(added));
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['kim', 'bob'],
      shares: [
        { name: 'Docs', path: real(folder), users: [{ name: 'kim', permission: 'read' }] },
        { name: books, path: real(added), users: [] },
      ],
      removeShares: [{ name: 'Photos', path: real(other) }],
      users: [{ name: 'kim' }],
      removeUsers: ['bob'],
      keptShares: [
        { name: 'Docs', path: real(folder) },
        { name: books, path: real(added) },
      ],
      share: null,
    });
    assert.deepEqual(result.status.config, {
      users: [{ name: 'kim' }],
      shares: [
        { folderPath: real(folder), shareName: 'Docs', users: [{ name: 'kim', permission: 'read' }] },
        { folderPath: real(added), shareName: books, users: [] },
      ],
    });
  });

  it('finds a share that stays by its folder when renamed, and by its name when it moves', skip, async () => {
    const users: WinShareUser[] = [{ name: 'kim', permission: 'change' }];
    const seed = async () => {
      config.__resetWinShareConfigForTest();
      fs.rmSync(configFile, { force: true });
      await config.saveWinShareConfig({
        users: [{ name: 'kim' }],
        shares: [{ folderPath: real(folder), shareName: 'Docs', users }],
      });
      runCalls = [];
    };

    await seed();
    await mod.applyWinShare({ kind: 'shares', shares: [{ folderPath: folder, shareName: 'Library' }] });
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['kim'],
      shares: [{ name: 'Library', path: real(folder), users }],
      removeShares: [{ name: 'Docs', path: real(folder) }],
      users: [],
      removeUsers: [],
      keptShares: [{ name: 'Library', path: real(folder) }],
      share: null,
    });

    await seed();
    await mod.applyWinShare({ kind: 'shares', shares: [{ folderPath: other, shareName: 'Docs' }] });
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['kim'],
      shares: [{ name: 'Docs', path: real(other), users }],
      removeShares: [],
      users: [],
      removeUsers: [],
      keptShares: [{ name: 'Docs', path: real(other) }],
      share: null,
    });
    // A share neither kept by folder nor by name loses its users for good.
    assert.deepEqual(config.getWinShareConfig().shares, [
      { folderPath: real(other), shareName: 'Docs', users },
    ]);
  });

  it('sets who may open one shared folder without rewriting the others', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'kim' }, { name: 'bob' }],
      shares: [
        { folderPath: real(folder), shareName: 'Docs', users: [{ name: 'kim', permission: 'read' }] },
        { folderPath: real(other), shareName: 'Photos', users: [] },
      ],
    });
    // Spelt differently from the list: still the same folder.
    const result = await mod.applyWinShare({
      kind: 'access',
      folderPath: folder.toUpperCase(),
      users: [{ name: 'bob', permission: 'change' }],
    });
    assert.equal(result.cancelled, false);
    assert.equal(statusCalls().length, 1, 'only the snapshot afterwards: no password, no pre-check');
    assert.deepEqual(applyCalls()[0].input, {
      dryRun: false,
      accounts: ['kim', 'bob'],
      shares: [],
      removeShares: [],
      users: [],
      removeUsers: [],
      keptShares: [],
      share: { name: 'Docs', path: real(folder), users: [{ name: 'bob', permission: 'change' }] },
    });
    assert.deepEqual(result.status.config.shares, [
      { folderPath: real(folder), shareName: 'Docs', users: [{ name: 'bob', permission: 'change' }] },
      { folderPath: real(other), shareName: 'Photos', users: [] },
    ]);

    await assert.rejects(
      mod.applyWinShare({ kind: 'access', folderPath: added, users: [] }),
      /This folder is not shared/
    );
    assert.equal(applyCalls().length, 1);
  });

  it('keeps the intent when Windows refuses the access list', skip, async () => {
    await config.saveWinShareConfig({
      users: [{ name: 'kim' }],
      shares: [{ folderPath: real(folder), shareName: 'Docs', users: [] }],
    });
    runImpl = async (call) =>
      call.script === scripts.STATUS_SCRIPT
        ? okStatusResult()
        : failedRun(['Invalid account "stranger" on share "Docs": it is neither kept nor new']);
    await assert.rejects(
      mod.applyWinShare({
        kind: 'access',
        folderPath: folder,
        users: [{ name: 'stranger', permission: 'read' }],
      }),
      /Invalid account "stranger"/
    );
    assert.deepEqual(config.getWinShareConfig().shares[0].users, []);
  });

  it('treats a declined UAC prompt as a cancellation, not an error', skip, async () => {
    runImpl = async (call) =>
      call.script === scripts.STATUS_SCRIPT ? okStatusResult() : declinedRun();
    const result = await mod.applyWinShare(theFolder());
    assert.equal(result.cancelled, true);
    assert.equal(result.warning, null);
    assert.equal((result.status as WinShareStatus).supported, true);
    assert.equal(fs.existsSync(configFile), false);
  });

  it('rejects with the script errors and leaves the intent untouched', skip, async () => {
    runImpl = async (call) =>
      call.script === scripts.STATUS_SCRIPT
        ? okStatusResult()
        : failedRun(['New-SmbShare: Access is denied', 'Grant-SmbShareAccess: failed']);
    await assert.rejects(
      mod.applyWinShare(theFolder()),
      /New-SmbShare: Access is denied; Grant-SmbShareAccess: failed/
    );
    assert.equal(fs.existsSync(configFile), false);
    assert.deepEqual(config.getWinShareConfig(), { users: [], shares: [] });
  });

  it('reports a folder the script left alone as a warning, not a failure', skip, async () => {
    // The elevated script skips a folder that only loses grants when it is
    // reached through a link now (docs/22 §5): everything else was applied,
    // so the run is a success that carries the note.
    const skipped = `${real(folder)} is reached through a link now (${real(folder)}\\..\\link); its grants were left as they are`;
    await config.saveWinShareConfig({
      users: [{ name: 'reader' }, { name: 'gone' }],
      shares: [{ folderPath: real(folder), shareName: 'Docs', users: [{ name: 'reader', permission: 'read' }] }],
    });
    runImpl = async (call) =>
      call.script === scripts.STATUS_SCRIPT
        ? okStatusResult({
            accounts: [{ name: 'reader', exists: true, enabled: true, managed: true }],
          })
        : okStatusResult({ dryRun: false, plan: ['Delete local user gone'], skipped: [skipped] });
    const result = await mod.applyWinShare({ kind: 'users', users: [{ name: 'reader' }] });
    assert.equal(result.cancelled, false);
    assert.deepEqual(result.status.config.users, [{ name: 'reader' }]);
    assert.equal(result.warning, skipped);
  });

  it('runs one apply at a time: a second request reads the list only after the first wrote it', skip, async () => {
    // The first apply sits at its UAC prompt until the test lets it go.
    let release = (): void => {};
    const prompt = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    runImpl = async (call) => {
      if (call.script === scripts.APPLY_SCRIPT && held === 0) {
        held += 1;
        await prompt;
      }
      return okStatusResult(call.script === scripts.STATUS_SCRIPT ? {} : { dryRun: false, plan: ['noop'] });
    };
    const first = mod.applyWinShare(theFolder());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(applyCalls().length, 1, 'the first apply reached PowerShell');
    const second = mod.applyWinShare(
      theFolder({ shares: [{ folderPath: added, shareName: 'Books' }], users: [] })
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(applyCalls().length, 1, 'the second apply waits for the first');
    release();
    await Promise.all([first, second]);
    assert.equal(applyCalls().length, 2);
    // Read while the first was still applying, the second would have found
    // an empty list and removed nothing; Windows would then keep "Docs".
    assert.deepEqual(applyCalls()[1].input.removeShares, [{ name: 'Docs', path: real(folder) }]);
    assert.deepEqual(
      config.getWinShareConfig().shares.map((s) => s.shareName),
      ['Books']
    );
  });
});

describe('setWinShareKeepAwake', () => {
  let root = '';
  before(() => {
    root = fs.mkdtempSync(path.join(tmp, 'whaletag-win-share-awake-'));
    fs.mkdirSync(path.join(root, 'docs'));
  });
  after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses anything but a boolean and leaves nothing behind', skip, async () => {
    for (const bad of ['true', 1, null, undefined, { enabled: true }]) {
      await assert.rejects(mod.setWinShareKeepAwake(bad), /on or off/);
    }
    assert.equal(fs.existsSync(configFile), false);
    assert.equal(keepAwake.isKeepAwakeActive(), false);
  });

  it('turns on without a UAC prompt: saved, held, and shown by the status', skip, async () => {
    const status = await mod.setWinShareKeepAwake(true);
    assert.equal(status.config.keepAwake, true);
    assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).keepAwake, true);
    assert.deepEqual(blockerCalls, ['start:prevent-app-suspension']);
    assert.equal(keepAwake.isKeepAwakeActive(), true);
    // The status is read (read-only); the apply script, the one behind UAC, never runs.
    assert.equal(applyCalls().length, 0);
  });

  it('turns off: released, and the key leaves the file', skip, async () => {
    await mod.setWinShareKeepAwake(true);
    blockerCalls.length = 0;
    const status = await mod.setWinShareKeepAwake(false);
    assert.equal(status.config.keepAwake, undefined);
    assert.equal('keepAwake' in JSON.parse(fs.readFileSync(configFile, 'utf8')), false);
    assert.equal(blockerCalls.length, 1);
    assert.match(blockerCalls[0], /^stop:\d+$/);
    assert.equal(keepAwake.isKeepAwakeActive(), false);
  });

  it('holds the blocker again when asked for the state it already saved', skip, async () => {
    await mod.setWinShareKeepAwake(true);
    // As if the blocker was lost along the way: the saved intent is still on.
    keepAwake.stopKeepAwake();
    assert.equal(keepAwake.isKeepAwakeActive(), false);
    assert.equal((await mod.setWinShareKeepAwake(true)).config.keepAwake, true);
    assert.equal(keepAwake.isKeepAwakeActive(), true);
  });

  it('is not decided by an apply: the folders change, the switch stays on', skip, async () => {
    await mod.setWinShareKeepAwake(true);
    const r = await mod.applyWinShare({
      kind: 'shares',
      shares: [{ folderPath: path.join(root, 'docs'), shareName: 'Docs' }],
      users: [{ name: 'reader', password: 'pw' }],
    });
    assert.equal(r.cancelled, false);
    assert.equal(r.status.config.keepAwake, true);
    assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).keepAwake, true);
    assert.equal(keepAwake.isKeepAwakeActive(), true);
  });
});

describe('share description and board', () => {
  let root = '';
  let folder = '';
  let moved = '';
  let member = '';
  let outside = '';
  const descriptorFile = (p: string): string => path.join(p, '.whale', 'wss.json');
  const foreign: WinShareDescriptor = {
    schema: 'whaletag-share/1',
    shareName: 'Docs',
    computerName: 'OFFICE',
    address: '\\\\OFFICE\\Docs',
    owner: 'someone',
    users: ['bob'],
    createdAt: '2024-01-02T03:04:05.000Z',
    updatedAt: '2024-01-02T03:04:05.000Z',
  };

  /** Share `folders`, creating the share user `reader` with a password. */
  const share = (folders: { folderPath: string; shareName: string }[]) =>
    mod.applyWinShare({
      kind: 'shares',
      shares: folders,
      users: [{ name: 'reader', password: 'S3cret-Do-Not-Persist' }],
    });
  /** Let `reader` (and only `reader`) open `folderPath`, read-only. */
  const letReaderIn = (folderPath: string) =>
    mod.applyWinShare({
      kind: 'access',
      folderPath,
      users: [{ name: 'reader', permission: 'read' }],
    });
  /** `folderPath` shared as `shareName`, with `reader` let in. */
  const enable = async (folderPath: string, shareName = 'Docs') => {
    await share([{ folderPath, shareName }]);
    return letReaderIn(folderPath);
  };

  before(() => {
    root = fs.mkdtempSync(path.join(tmp, 'whaletag-win-share-board-'));
    folder = path.join(root, 'folder');
    moved = path.join(root, 'moved');
    member = path.join(root, 'member');
    outside = fs.mkdtempSync(path.join(tmp, 'whaletag-win-share-outside-'));
    for (const dir of [folder, moved, member]) fs.mkdirSync(dir);
  });

  after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  beforeEach(() => {
    for (const dir of [folder, moved, member]) {
      fs.rmSync(path.join(dir, '.whale'), { recursive: true, force: true });
    }
  });

  it('writes the description into the shared folder once Windows agreed', skip, async () => {
    const result = await enable(folder);
    assert.equal(result.cancelled, false);
    assert.equal(result.warning, null);
    const raw = fs.readFileSync(descriptorFile(folder), 'utf8');
    const descriptor = JSON.parse(raw);
    assert.deepEqual(descriptor, {
      schema: 'whaletag-share/1',
      shareName: 'Docs',
      computerName: 'OFFICE',
      address: '\\\\OFFICE\\Docs',
      owner: descriptor.owner,
      users: ['reader'],
      createdAt: descriptor.createdAt,
      updatedAt: descriptor.updatedAt,
    });
    assert.ok(descriptor.owner.length > 0, 'the creating Windows account is named');
    assert.ok(Number.isFinite(Date.parse(descriptor.createdAt)));
    assert.equal(raw.includes('S3cret-Do-Not-Persist'), false, 'never a password');
  });

  it('keeps the first creation time when the share is applied again', skip, async () => {
    await enable(folder);
    const first = parseShareDescriptor(JSON.parse(fs.readFileSync(descriptorFile(folder), 'utf8')));
    assert.ok(first);
    await board.writeShareDescriptor(folder, { ...first, createdAt: '2020-01-01T00:00:00.000Z' });
    await enable(folder);
    const again = parseShareDescriptor(JSON.parse(fs.readFileSync(descriptorFile(folder), 'utf8')));
    assert.equal(again?.createdAt, '2020-01-01T00:00:00.000Z');
  });

  it('removes the description of a folder that leaves the list and keeps the others', skip, async () => {
    await share([
      { folderPath: folder, shareName: 'Docs' },
      { folderPath: moved, shareName: 'Moved' },
    ]);
    await letReaderIn(folder);
    await letReaderIn(moved);
    assert.equal(fs.existsSync(descriptorFile(folder)), true);

    const result = await mod.applyWinShare({
      kind: 'shares',
      shares: [{ folderPath: moved, shareName: 'Moved' }],
    });
    assert.equal(result.cancelled, false);
    assert.equal(result.warning, null);
    assert.equal(fs.existsSync(descriptorFile(folder)), false);
    assert.equal(
      parseShareDescriptor(JSON.parse(fs.readFileSync(descriptorFile(moved), 'utf8')))?.shareName,
      'Moved'
    );
  });

  it('writes the description afresh when a share is renamed or points elsewhere', skip, async () => {
    await enable(folder);
    await enable(moved, 'Moved');
    // `Docs` now names another folder.
    const result = await mod.applyWinShare({
      kind: 'shares',
      shares: [{ folderPath: moved, shareName: 'Docs' }],
    });
    assert.equal(result.cancelled, false);
    assert.equal(fs.existsSync(descriptorFile(folder)), false);
    const descriptor = parseShareDescriptor(
      JSON.parse(fs.readFileSync(descriptorFile(moved), 'utf8'))
    );
    assert.equal(descriptor?.shareName, 'Docs');
    assert.equal(descriptor?.address, '\\\\OFFICE\\Docs');
  });

  it('reports a description it cannot write as a warning and keeps the share on', skip, async () => {
    const linked = path.join(root, 'linked');
    fs.mkdirSync(linked, { recursive: true });
    // A `.whale` that leads somewhere else is refused by the sidecar guard.
    fs.symlinkSync(outside, path.join(linked, '.whale'), 'junction');
    try {
      const result = await share([{ folderPath: linked, shareName: 'Linked' }]);
      assert.equal(result.cancelled, false);
      assert.ok(result.warning && result.warning.length > 0, 'the failure is reported');
      assert.deepEqual(
        result.status.config.shares.map((s) => s.folderPath),
        [real(linked)]
      );
      assert.equal(config.getWinShareConfig().shares[0].shareName, 'Linked');
      assert.equal(fs.existsSync(path.join(outside, 'wss.json')), false);
    } finally {
      // `rmdir` on a junction removes the link and nothing it points to.
      fs.rmdirSync(path.join(linked, '.whale'));
      await mod.applyWinShare({ kind: 'shares', shares: [] });
    }
  });

  it('answers null for a cancelled prompt without touching any folder', skip, async () => {
    runImpl = async (call) =>
      call.script === scripts.STATUS_SCRIPT ? okStatusResult() : declinedRun();
    const result = await share([{ folderPath: folder, shareName: 'Docs' }]);
    assert.equal(result.cancelled, true);
    assert.equal(result.warning, null);
    assert.equal(fs.existsSync(descriptorFile(folder)), false);
  });

  it('describes the shared folder, and anything inside it, as the sharing side', skip, async () => {
    await enable(folder);
    assert.deepEqual(await mod.describeShareLocation(folder), {
      kind: 'admin',
      folderPath: real(folder),
    });
    const sub = path.join(folder, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    // A description left in a subfolder does not turn our own share into somebody else's.
    await board.writeShareDescriptor(sub, foreign);
    assert.deepEqual(await mod.describeShareLocation(sub), {
      kind: 'admin',
      folderPath: real(folder),
    });
  });

  it('describes a folder carrying somebody else\'s description as the member side', skip, async () => {
    assert.equal(await mod.describeShareLocation(member), null);
    await board.writeShareDescriptor(member, foreign);
    assert.deepEqual(await mod.describeShareLocation(member), {
      kind: 'member',
      descriptor: foreign,
    });
  });

  it('refuses paths that are not locations', async () => {
    // The device namespaces are never a location, whatever they name.
    for (const bad of [undefined, null, 42, '', 'relative\\path', 'C:', '.whale', '\\\\?\\C:\\Windows', '\\\\?\\UNC\\localhost\\C$', '\\\\.\\C:\\Windows']) {
      await assert.rejects(() => mod.describeShareLocation(bad), /Invalid location path/);
    }
    await assert.rejects(
      () => mod.describeShareLocation(path.join(folder, '.whale')),
      /Invalid location path/
    );
    await assert.rejects(
      () => mod.getShareBoard(path.join(folder, '.whale', 'wss.json')),
      /Invalid location path/
    );
  });

  it('refuses a path outside every configured location before anything touches it', skip, async () => {
    // 192.0.2.0/24 is reserved for documentation and never routes anywhere:
    // resolving this path would open an SMB session (and authenticate with
    // the user's credentials) — the refusal must come before that.
    const probed: string[] = [];
    smbReachable = async (computer) => {
      probed.push(computer);
      return false;
    };
    await assert.rejects(
      () => mod.describeShareLocation('\\\\192.0.2.1\\Docs'),
      /outside any configured location/
    );
    await assert.rejects(
      () => mod.getShareBoard('\\\\192.0.2.1\\Docs'),
      /outside any configured location/
    );
    assert.deepEqual(probed, []);
    // A local folder outside every location is refused the same way.
    await assert.rejects(() => mod.describeShareLocation(String(process.env.SystemRoot)), /outside any configured location/);
  });

  it('answers null for a configured network location whose computer is offline', skip, async () => {
    let probed = 0;
    smbReachable = async () => {
      probed += 1;
      return false;
    };
    // Registering the location must not resolve it either: a root that is
    // offline is registered by its spelling (the realpath fallback).
    const originalRealpath = fs.realpathSync;
    fs.realpathSync = (() => {
      throw Object.assign(new Error('offline'), { code: 'ENOENT' });
    }) as unknown as typeof fs.realpathSync;
    try {
      setAllowedRoots(['\\\\192.0.2.1\\Docs']);
    } finally {
      fs.realpathSync = originalRealpath;
    }
    try {
      assert.equal(await mod.describeShareLocation('\\\\192.0.2.1\\Docs'), null);
      assert.equal(await mod.getShareBoard('\\\\192.0.2.1\\Docs'), null);
      assert.equal(probed, 2);
    } finally {
      setAllowedRoots([tmp]);
    }
  });

  it('gives the sharing side its live status and every shared folder around or inside', skip, async () => {
    const study = path.join(folder, 'docs', 'study');
    const photos = path.join(folder, 'photos');
    fs.mkdirSync(study, { recursive: true });
    fs.mkdirSync(photos, { recursive: true });
    await share([
      { folderPath: study, shareName: 'Study' },
      { folderPath: photos, shareName: 'Photos' },
    ]);
    await letReaderIn(study);
    await letReaderIn(photos);

    const whole = await mod.getShareBoard(folder);
    assert.ok(whole && whole.role === 'admin');
    // Shares inside the location come topmost first; `index` is the share's
    // place in the config, `relativePath` is null: the location is not inside them.
    assert.deepEqual(
      whole.shares.map((s) => [s.index, s.folderPath, s.relativePath, s.descriptor?.shareName]),
      [
        [1, real(photos), null, 'Photos'],
        [0, real(study), null, 'Study'],
      ]
    );
    assert.equal(whole.status.computerName, 'OFFICE');
    assert.deepEqual(
      whole.status.config.shares.map((s) => s.shareName),
      ['Study', 'Photos']
    );

    // A share around the location comes first, with where the location lies
    // inside it; then those inside the location, topmost first.
    const nested = await mod.getShareBoard(path.join(study, 'notes'));
    assert.deepEqual(
      nested?.role === 'admin' ? nested.shares.map((s) => [s.relativePath, s.descriptor?.shareName]) : null,
      [['notes', 'Study']]
    );
    const middle = await mod.getShareBoard(path.join(folder, 'docs'));
    assert.deepEqual(
      middle?.role === 'admin' ? middle.shares.map((s) => s.relativePath) : null,
      [null]
    );
    fs.mkdirSync(path.join(photos, '2024'), { recursive: true });
    const inside = await mod.getShareBoard(path.join(photos, '2024'));
    assert.deepEqual(
      inside?.role === 'admin' ? inside.shares.map((s) => [s.relativePath, s.descriptor?.shareName]) : null,
      [['2024', 'Photos']]
    );

    fs.rmSync(path.join(folder, 'docs'), { recursive: true, force: true });
    fs.rmSync(photos, { recursive: true, force: true });
  });

  it('gives the member side the description and whether this account may write', skip, async () => {
    await board.writeShareDescriptor(member, foreign);
    assert.deepEqual(await mod.getShareBoard(member), {
      role: 'member',
      descriptor: foreign,
      canWrite: true,
    });
    assert.equal(fs.readdirSync(path.join(member, '.whale')).includes('wss.json'), true);
  });
});
