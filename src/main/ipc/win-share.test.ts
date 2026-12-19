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
  describeShareLocation: passthrough('describeShareLocation'),
  getShareBoard: passthrough('getShareBoard'),
};

const networkStub = {
  discoverSmbHosts: passthrough('discoverSmbHosts'),
  listRemoteShares: passthrough('listRemoteShares'),
  connectShare: passthrough('connectShare'),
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
    };
  }
  if (request === '../win-share/share') return shareStub;
  if (request === '../win-share/network') return networkStub;
  if (request === '../win-share/messages') return messagesStub;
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
      'share:setMessageIdentity',
    ]);
  });

  it('returns the main-process snapshot for share:getStatus', async () => {
    const status = await invoke('share:getStatus');
    assert.deepEqual(status, { platform: process.platform, supported: false });
    assert.equal(statusCalls, 1);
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
    assert.deepEqual(await invoke('share:connectShare', [req]), {
      method: 'connectShare',
      echoed: [req],
    });
    assert.deepEqual(argsOf('connectShare'), [[req]]);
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
