import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'module';

type Handler = (
  event: { sender: unknown },
  ...args: unknown[]
) => unknown | Promise<unknown>;

const handlers = new Map<string, Handler>();
let statusCalls = 0;
let applyCalls: unknown[][] = [];
let applyImpl: (req: unknown) => Promise<unknown> = async () => ({});

/** Arguments of every board / network call, by method name. */
const networkArgs = new Map<string, unknown[][]>();
const passthrough = (name: string) => (...args: unknown[]) => {
  networkArgs.set(name, [...(networkArgs.get(name) ?? []), args]);
  return Promise.resolve({ echoed: args, method: name });
};

const shareStub = {
  getWinShareStatus: async () => {
    statusCalls += 1;
    return { platform: process.platform, supported: false };
  },
  applyWinShare: (req: unknown) => {
    applyCalls.push([req]);
    return applyImpl(req);
  },
  setWinShareKeepAwake: passthrough('setWinShareKeepAwake'),
  describeShareLocation: passthrough('describeShareLocation'),
  getShareBoard: passthrough('getShareBoard'),
};

/** What the force confirmation asked, and the button the user pressed. */
const dialogCalls: unknown[][] = [];
let dialogAnswer = 0;
const rememberedRoots: string[] = [];
let knownRootsFlushes = 0;
let connectImpl: ((...args: unknown[]) => unknown | Promise<unknown>) | null = null;

const networkStub = {
  discoverSmbHosts: passthrough('discoverSmbHosts'),
  listRemoteShares: passthrough('listRemoteShares'),
  connectShare: (...args: unknown[]) => {
    networkArgs.set('connectShare', [...(networkArgs.get('connectShare') ?? []), args]);
    if (connectImpl) return connectImpl(...args);
    return Promise.resolve({ echoed: args, method: 'connectShare' });
  },
};

const messagesStub = {
  getShareMessages: passthrough('getShareMessages'),
  postShareMessage: passthrough('postShareMessage'),
  readShareMessages: passthrough('readShareMessages'),
  deleteShareMessage: passthrough('deleteShareMessage'),
  setShareMessageIdentity: passthrough('setShareMessageIdentity'),
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') {
    return {
      ipcMain: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      },
      BrowserWindow: { fromWebContents: () => null },
      dialog: {
        showMessageBox: (...args: unknown[]) => {
          dialogCalls.push(args);
          return Promise.resolve({ response: dialogAnswer });
        },
      },
    };
  }
  if (request === '../win-share/share') return shareStub;
  if (request === '../win-share/network') return networkStub;
  if (request === '../win-share/messages') return messagesStub;
  if (request === '../known-roots') {
    return {
      rememberPickedRoot: (root: string) => { rememberedRoots.push(root); },
      flushKnownRootsWrites: () => {
        knownRootsFlushes += 1;
        return Promise.resolve();
      },
    };
  }
  return originalLoad.apply(Module, [request, ...rest]);
};

before(async () => {
  const mod = await import('./win-share');
  mod.registerWinShareHandlers();
});

after(() => {
  (Module as any)._load = originalLoad;
});

beforeEach(() => {
  statusCalls = 0;
  applyCalls = [];
  applyImpl = async () => ({});
  networkArgs.clear();
  dialogCalls.length = 0;
  dialogAnswer = 0;
  rememberedRoots.length = 0;
  knownRootsFlushes = 0;
  connectImpl = null;
});

function invoke(channel: string, args: unknown[] = []): Promise<unknown> {
  const handler = handlers.get(channel);
  assert.ok(handler, `missing handler ${channel}`);
  return Promise.resolve(handler({ sender: {} }, ...args));
}

function argsOf(name: string): unknown[][] {
  const calls = networkArgs.get(name) ?? [];
  assert.equal(calls.length, 1, `${name} must be called exactly once`);
  return calls;
}

describe('Windows folder sharing IPC', () => {
  it('registers exactly the status, apply, board, network and message channels', () => {
    assert.deepEqual([...handlers.keys()].sort(), [
      'share:apply',
      'share:connectShare',
      'share:deleteMessage',
      'share:describeLocation',
      'share:discoverHosts',
      'share:getBoard',
      'share:getMessages',
      'share:getStatus',
      'share:listRemoteShares',
      'share:postMessage',
      'share:readMessages',
      'share:setKeepAwake',
      'share:setMessageIdentity',
    ]);
  });

  it('returns the main-process snapshot for share:getStatus', async () => {
    const status = await invoke('share:getStatus');
    assert.deepEqual(status, { platform: process.platform, supported: false });
    assert.equal(statusCalls, 1);
  });

  it('hands the boolean to setWinShareKeepAwake untouched and returns its result', async () => {
    const result = await invoke('share:setKeepAwake', [true]);
    assert.deepEqual(result, { echoed: [true], method: 'setWinShareKeepAwake' });
    assert.deepEqual(argsOf('setWinShareKeepAwake'), [[true]]);
    // What is not a boolean reaches main too: it refuses it there, like the rest.
    assert.deepEqual(await invoke('share:setKeepAwake', ['yes']), {
      echoed: ['yes'],
      method: 'setWinShareKeepAwake',
    });
  });

  it('hands the payload to applyWinShare untouched and returns its result', async () => {
    const payload = { enabled: true, folderPath: 'C:\\share', shareName: 'x', users: [] };
    applyImpl = async (req) => ({ cancelled: false, echoed: req });
    const result = await invoke('share:apply', [payload]);
    assert.deepEqual(result, { cancelled: false, echoed: payload });
    assert.equal(applyCalls.length, 1);
    assert.equal(applyCalls[0][0], payload);
  });

  it('lets a validation failure reject the invoke instead of swallowing it', async () => {
    applyImpl = async () => {
      throw new Error('Choose at least one access user');
    };
    await assert.rejects(
      () => invoke('share:apply', [{ enabled: true }]),
      /Choose at least one access user/
    );
  });

  it('passes a location path to the board channels as the single argument', async () => {
    const location = '\\\\OFFICE\\Docs';
    assert.deepEqual(await invoke('share:describeLocation', [location]), {
      method: 'describeShareLocation',
      echoed: [location],
    });
    assert.deepEqual(argsOf('describeShareLocation'), [[location]]);
    assert.deepEqual(await invoke('share:getBoard', [location]), {
      method: 'getShareBoard',
      echoed: [location],
    });
    assert.deepEqual(argsOf('getShareBoard'), [[location]]);
    await invoke('share:getBoard', []);
    // A missing path reaches the main-process validator as undefined, not as a defaulted value.
    assert.deepEqual(networkArgs.get('getShareBoard'), [[location], [undefined]]);
  });

  it('takes no argument for discovery and one host for the share list', async () => {
    await invoke('share:discoverHosts');
    assert.deepEqual(argsOf('discoverSmbHosts'), [[]]);
    await invoke('share:listRemoteShares', ['OFFICE']);
    assert.deepEqual(argsOf('listRemoteShares'), [['OFFICE']]);
  });

  it('hands the connect payload — password included — straight to connectShare', async () => {
    const req = {
      host: 'OFFICE',
      share: 'Docs',
      userName: 'reader',
      password: 'pw',
      remember: true,
      force: false,
    };
    const result = (await invoke('share:connectShare', [req])) as { method: string; echoed: unknown[] };
    assert.equal(result.method, 'connectShare');
    assert.deepEqual(result.echoed[0], req);
    const [payload, confirm] = argsOf('connectShare')[0];
    assert.deepEqual(payload, req);
    // Whether a forced connect goes ahead is decided in main: a confirmation is handed along.
    assert.equal(typeof confirm, 'function');
  });

  it('remembers a connected network location only after native approval', async () => {
    const req = { host: 'OFFICE', share: 'Docs', userName: 'alice', password: 'pw' };
    connectImpl = async () => ({ ok: true, remembered: false });
    dialogAnswer = 1;
    assert.deepEqual(await invoke('share:connectShare', [req]), { ok: false, code: 0, cancelled: true });
    assert.equal(networkArgs.get('connectShare'), undefined, 'cancelling must not open the SMB connection');
    assert.deepEqual(rememberedRoots, []);

    dialogAnswer = 0;
    dialogCalls.length = 0;
    const result = await invoke('share:connectShare', [req]) as { ok?: boolean };
    assert.equal(result.ok, true);
    assert.deepEqual(rememberedRoots, ['\\\\OFFICE\\Docs']);
    assert.equal(knownRootsFlushes, 1, 'provenance is durable before the renderer pushes roots');
    assert.equal(dialogCalls.length, 1);
    const options = dialogCalls[0][0] as { message?: string; detail?: string; defaultId?: number; cancelId?: number };
    assert.match(options.message ?? '', /\\\\OFFICE\\Docs/);
    assert.match(options.detail ?? '', /read and manage files/);
    assert.equal(options.defaultId, 1);
    assert.equal(options.cancelId, 1);
  });

  it('does not register or prompt for the IPC sign-in share', async () => {
    connectImpl = async () => ({ ok: true });
    await invoke('share:connectShare', [{ host: 'OFFICE', share: 'IPC$', userName: 'alice', password: 'pw' }]);
    assert.equal(dialogCalls.length, 0);
    assert.deepEqual(rememberedRoots, []);
    assert.equal(knownRootsFlushes, 0);
  });

  it('confirms a forced connect with the user and follows the answer', async () => {
    const req = { host: 'OFFICE', share: 'Docs', force: true };
    await invoke('share:connectShare', [req]);
    const confirm = argsOf('connectShare')[0][1] as (r: unknown) => Promise<boolean>;
    assert.equal(dialogCalls.length, 1, 'only the native location approval is asked before connecting');
    dialogAnswer = 0;
    assert.equal(await confirm(req), true);
    dialogAnswer = 1;
    assert.equal(await confirm(req), false);
    assert.equal(dialogCalls.length, 3);
    // No window for the sender (the stub answers null): the options go alone.
    assert.equal(dialogCalls[0].length, 1);
    const options = dialogCalls[1][0] as Record<string, unknown>;
    assert.equal(options.type, 'warning');
    assert.equal(options.defaultId, 1, 'the safe button is the default');
    assert.equal(options.cancelId, 1, 'and the one Esc presses');
    assert.match(String(options.message), /OFFICE/);
  });

  it('hands every message request to its main-process function untouched', async () => {
    const locationPath = '\\\\OFFICE\\Docs';
    const list = { locationPath, file: `${locationPath}\\a.txt` };
    const post = { locationPath, text: 'please review', mentions: ['kim'] };
    const read = { locationPath, ids: ['m1-000000000000'] };
    const remove = { locationPath, id: 'm2-000000000000', file: `${locationPath}\\a.txt` };
    const who = { locationPath, name: 'bob' };
    assert.deepEqual(await invoke('share:getMessages', [list]), {
      method: 'getShareMessages',
      echoed: [list],
    });
    assert.deepEqual(await invoke('share:postMessage', [post]), {
      method: 'postShareMessage',
      echoed: [post],
    });
    assert.deepEqual(await invoke('share:readMessages', [read]), {
      method: 'readShareMessages',
      echoed: [read],
    });
    assert.deepEqual(await invoke('share:deleteMessage', [remove]), {
      method: 'deleteShareMessage',
      echoed: [remove],
    });
    assert.deepEqual(await invoke('share:setMessageIdentity', [who]), {
      method: 'setShareMessageIdentity',
      echoed: [who],
    });
    // No defaults on the way in: a call without a request reaches the validator as undefined.
    await invoke('share:postMessage', []);
    assert.deepEqual(networkArgs.get('postShareMessage'), [[post], [undefined]]);
  });
});
