import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];

import type {
  WinShareApplyRequest,
  WinShareApplyResult,
  WinShareConfig,
  WinShareStatus,
} from '../../../shared/win-share-types';
import {
  clearSharePasswords,
  knownSharePassword,
  rememberSharePassword,
} from '../../domain/share-credentials';
import { SHARE_CHANGED_EVENT } from '../../domain/share-network';
import { createModuleInjector } from '../../test-support/module-cache';

const require_ = createRequire(__filename);
const { inject } = createModuleInjector(require_);
let hook: typeof import('./useWinShareDraft').useWinShareDraft;
let cleanupDom: (() => void) | undefined;

const HOME = 'C:\\Users\\me\\Docs';

/** A promise the test settles by hand. */
function gate<T>() {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

function config(overrides: Partial<WinShareConfig> = {}): WinShareConfig {
  return {
    users: [{ name: 'alice' }],
    shares: [
      { folderPath: HOME, shareName: 'Docs', users: [{ name: 'alice', permission: 'read' }] },
    ],
    ...overrides,
  };
}

function status(overrides: Partial<WinShareStatus> = {}): WinShareStatus {
  return {
    platform: 'win32',
    supported: true,
    computerName: 'PC',
    config: config(),
    actual: [{ path: HOME, access: [{ account: 'Everyone', right: 'Read' }] }],
    accounts: [{ name: 'alice', exists: true, enabled: true, managed: true }],
    error: null,
    ...overrides,
  };
}

/** What a status query answers. */
let statusReply: WinShareStatus;
let failStatus: Error | null = null;
/** Every apply as it was sent. */
let applyCalls: WinShareApplyRequest[] = [];
/** What an apply answers: a result, a failure, or a gate it waits for. */
let applyReply: WinShareApplyResult | Error | ReturnType<typeof gate<WinShareApplyResult>>;
let keepAwakeCalls: boolean[] = [];
/** What turning the keep-awake switch answers: a status, a failure, or a gate. */
let keepAwakeReply: WinShareStatus | Error | ReturnType<typeof gate<WinShareStatus>>;

/** How often the rest of the app was told that sharing changed. */
let changed = 0;
const hear = (): void => {
  changed++;
};

/** Lets what is on its way land. */
async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function stand(formsClosed = true) {
  return renderHook((props: { formsClosed: boolean }) => hook(props.formsClosed), {
    initialProps: { formsClosed },
  });
}

beforeEach(() => {
  statusReply = status();
  failStatus = null;
  applyCalls = [];
  applyReply = { cancelled: false, status: status(), warning: null };
  keepAwakeCalls = [];
  keepAwakeReply = status({ config: config({ keepAwake: true }) });
  changed = 0;
  clearSharePasswords();
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  window.addEventListener(SHARE_CHANGED_EVENT, hear);
  inject('-/services/ipc-api', {
    ipcApi: {
      getWinShareStatus: () => (failStatus ? Promise.reject(failStatus) : Promise.resolve(statusReply)),
      applyWinShare: (request: WinShareApplyRequest) => {
        applyCalls.push(request);
        if (applyReply instanceof Error) return Promise.reject(applyReply);
        if ('release' in applyReply) return applyReply.promise;
        return Promise.resolve(applyReply);
      },
      setShareKeepAwake: (enabled: boolean) => {
        keepAwakeCalls.push(enabled);
        if (keepAwakeReply instanceof Error) return Promise.reject(keepAwakeReply);
        if ('release' in keepAwakeReply) return keepAwakeReply.promise;
        return Promise.resolve(keepAwakeReply);
      },
    },
  });
  ({ useWinShareDraft: hook } = await import('./useWinShareDraft'));
});

afterEach(() => cleanup());
after(() => {
  window.removeEventListener(SHARE_CHANGED_EVENT, hear);
  cleanupDom?.();
});

describe('win-share-settings/useWinShareDraft · reading', () => {
  it('loads the snapshot into rows, with nothing to apply', async () => {
    const view = stand();
    await settled();
    assert.deepEqual(view.result.current.shares, [
      { key: view.result.current.shares[0].key, folderPath: HOME, shareName: 'Docs' },
    ]);
    assert.deepEqual(view.result.current.users, [
      { key: view.result.current.users[0].key, name: 'alice', persisted: true },
    ]);
    assert.equal(view.result.current.canEdit, true);
    assert.equal(view.result.current.canApply, false);
    assert.equal(view.result.current.keepAwake, false);
    assert.equal(view.result.current.canToggleKeepAwake, true);
    assert.equal(view.result.current.applied, 0);
  });

  it('keeps everything off-limits elsewhere than Windows', async () => {
    statusReply = status({ platform: 'darwin', supported: false });
    const view = stand();
    await settled();
    assert.equal(view.result.current.canEdit, false);
    assert.equal(view.result.current.canToggleKeepAwake, false);
  });

  it('reports a status query failure and has no rows to edit', async () => {
    failStatus = new Error('could not ask Windows');
    const view = stand();
    await settled();
    assert.equal(view.result.current.draft, null);
    assert.equal(view.result.current.canEdit, false);
    assert.equal(view.result.current.error, 'could not ask Windows');
    assert.equal(view.result.current.addFolder('C:\\Media'), false);
  });
});

describe('win-share-settings/useWinShareDraft · whether Apply may be pressed', () => {
  it('is possible once the draft differs, and only while no form is open', async () => {
    const view = stand();
    await settled();
    const key = view.result.current.shares[0].key;
    act(() => view.result.current.patchShare(key, { shareName: 'Docs2' }));
    assert.equal(view.result.current.canApply, true);
    view.rerender({ formsClosed: false });
    assert.equal(view.result.current.canApply, false, 'a password being typed is not applied under it');
    view.rerender({ formsClosed: true });
    assert.equal(view.result.current.canApply, true);
    act(() => view.result.current.patchShare(key, { shareName: 'Docs' }));
    assert.equal(view.result.current.canApply, false, 'back to what is saved');
  });

  it('is held back by a row with a problem, and the problem is named', async () => {
    const view = stand();
    await settled();
    const key = view.result.current.shares[0].key;
    act(() => view.result.current.patchShare(key, { shareName: 'bad:name' }));
    assert.deepEqual(view.result.current.problems, ['NameInvalid']);
    assert.equal(view.result.current.canApply, false);
    act(() => view.result.current.patchShare(key, { shareName: '' }));
    assert.deepEqual(view.result.current.problems, ['NameInvalid']);
    act(() => view.result.current.removeShare(key));
    assert.deepEqual(view.result.current.problems, []);
    assert.equal(view.result.current.canApply, true, 'an emptied list is a change too');
  });

  it('is possible as the list stands when Windows lost a share', async () => {
    statusReply = status({ actual: [null] });
    const view = stand();
    await settled();
    assert.equal(view.result.current.shareMissing, true);
    assert.equal(view.result.current.canApply, true);
  });

  it('is held back by a user row with a wrong name', async () => {
    const view = stand();
    await settled();
    act(() => view.result.current.addUser({ name: 'bad name', persisted: false, password: 'pw' }));
    assert.deepEqual(view.result.current.userIssues, [null, 'Invalid']);
    assert.equal(view.result.current.canApply, false);
  });
});

describe('win-share-settings/useWinShareDraft · apply', () => {
  it('sends the folders trimmed and the users only when that list changed', async () => {
    const view = stand();
    await settled();
    const key = view.result.current.shares[0].key;
    act(() => view.result.current.patchShare(key, { shareName: ' Docs2 ' }));
    act(() => view.result.current.submit());
    await settled();
    assert.deepEqual(applyCalls, [
      { kind: 'shares', shares: [{ folderPath: HOME, shareName: 'Docs2' }] },
    ]);
    applyCalls = [];
    act(() => view.result.current.addUser({ name: 'bob', persisted: false, password: 'pw' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(applyCalls.length, 1);
    assert.ok(applyCalls[0].kind === 'shares');
    assert.deepEqual(applyCalls[0].shares, [{ folderPath: HOME, shareName: 'Docs' }]);
    assert.deepEqual(applyCalls[0].users, [{ name: 'alice' }, { name: 'bob', password: 'pw' }]);
  });

  it('does nothing while Apply may not be pressed', async () => {
    const view = stand(false);
    await settled();
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs2' }));
    act(() => view.result.current.submit());
    await settled();
    assert.deepEqual(applyCalls, []);
  });

  it('waits while it is on its way, and tells the rest of the app once Windows has it', async () => {
    const wait = gate<WinShareApplyResult>();
    applyReply = wait;
    const view = stand();
    await settled();
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs2' }));
    act(() => view.result.current.submit());
    assert.equal(view.result.current.busy, true);
    assert.equal(view.result.current.canEdit, false, 'the rows wait too');
    assert.equal(view.result.current.canToggleKeepAwake, false);
    assert.equal(changed, 0);
    const after = status({ config: config({ shares: [{ folderPath: HOME, shareName: 'Docs2', users: [] }] }) });
    await act(async () => {
      wait.release({ cancelled: false, status: after, warning: null });
    });
    await settled();
    assert.equal(view.result.current.busy, false);
    assert.equal(changed, 1);
    assert.equal(view.result.current.notice, 'applied');
    assert.equal(view.result.current.applied, 1);
    assert.equal(view.result.current.shares[0].shareName, 'Docs2', 'the rows are what Windows has');
    assert.equal(view.result.current.canApply, false);
  });

  it('keeps the draft when the prompt is declined, so Apply can simply be pressed again', async () => {
    applyReply = { cancelled: true, status: status(), warning: null };
    const view = stand();
    await settled();
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs2' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(view.result.current.notice, 'cancelled');
    assert.equal(view.result.current.shares[0].shareName, 'Docs2');
    assert.equal(view.result.current.canApply, true);
    assert.equal(changed, 0);
  });

  it('reports a failed apply and keeps the draft', async () => {
    applyReply = new Error('the script failed');
    const view = stand();
    await settled();
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs2' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(view.result.current.error, 'the script failed');
    assert.equal(view.result.current.busy, false);
    assert.equal(view.result.current.shares[0].shareName, 'Docs2');
  });

  it('shows a warning from Windows beside Apply, and clears it with the next try', async () => {
    applyReply = { cancelled: false, status: status(), warning: 'wss.json could not be written' };
    const view = stand();
    await settled();
    const key = view.result.current.shares[0].key;
    act(() => view.result.current.patchShare(key, { shareName: 'Docs2' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(view.result.current.warning, 'wss.json could not be written');
    applyReply = { cancelled: false, status: status(), warning: null };
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs3' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(view.result.current.warning, null);
  });

  it('remembers a password set by the apply, and forgets a user who was removed', async () => {
    rememberSharePassword('alice', 'old');
    applyReply = {
      cancelled: false,
      status: status({ config: config({ users: [{ name: 'alice' }, { name: 'bob' }] }) }),
      warning: null,
    };
    const view = stand();
    await settled();
    act(() => view.result.current.addUser({ name: 'bob', persisted: false, password: 'pw' }));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(knownSharePassword('bob'), 'pw');
    assert.equal(knownSharePassword('alice'), 'old', 'an untouched user keeps what was known');
    const alice = view.result.current.users.find((u) => u.name === 'alice');
    assert.ok(alice, 'alice is on the list');
    act(() => view.result.current.removeUser(alice.key));
    act(() => view.result.current.submit());
    await settled();
    assert.equal(knownSharePassword('alice'), null);
    const last = applyCalls[applyCalls.length - 1];
    assert.ok(last.kind === 'shares');
    assert.deepEqual(last.users, [{ name: 'bob' }]);
  });
});

describe('win-share-settings/useWinShareDraft · the list of folders', () => {
  it('joins a chosen folder with a suggested name, and refuses one already on it', async () => {
    const view = stand();
    await settled();
    let added = false;
    act(() => {
      added = view.result.current.addFolder('C:\\Media\\My Pics');
    });
    assert.equal(added, true);
    const shares = view.result.current.shares;
    assert.deepEqual(shares[shares.length - 1].shareName, 'My Pics');
    assert.equal(view.result.current.addFolder('c:/users/me/docs/'), false, 'the same folder, spelled otherwise');
    assert.equal(view.result.current.shares.length, 2);
  });

  it('changes and removes a user row', async () => {
    const view = stand();
    await settled();
    const alice = view.result.current.users[0];
    act(() => view.result.current.patchUser(alice.key, { password: 'new' }));
    assert.equal(view.result.current.users[0].password, 'new');
    assert.equal(view.result.current.canApply, true, 'a typed password is a change');
    act(() => view.result.current.removeUser(alice.key));
    assert.deepEqual(view.result.current.users, []);
  });
});

describe('win-share-settings/useWinShareDraft · the keep-awake switch', () => {
  it('turns at once and leaves unsaved edits of the rows alone', async () => {
    const view = stand();
    await settled();
    act(() => view.result.current.patchShare(view.result.current.shares[0].key, { shareName: 'Docs2' }));
    act(() => view.result.current.toggleKeepAwake(true));
    await settled();
    assert.deepEqual(keepAwakeCalls, [true]);
    assert.equal(view.result.current.keepAwake, true, 'the answered snapshot says it is on');
    assert.equal(view.result.current.shares[0].shareName, 'Docs2', 'the draft was left alone');
    assert.equal(view.result.current.canApply, true);
    assert.deepEqual(applyCalls, [], 'nothing was applied for it');
  });

  it('is the only control that waits while it is being turned', async () => {
    const wait = gate<WinShareStatus>();
    keepAwakeReply = wait;
    const view = stand();
    await settled();
    act(() => view.result.current.toggleKeepAwake(true));
    assert.equal(view.result.current.keepAwakeBusy, true);
    assert.equal(view.result.current.canToggleKeepAwake, false);
    assert.equal(view.result.current.busy, false, 'the rows do not wait for it');
    await act(async () => {
      wait.release(status({ config: config({ keepAwake: true }) }));
    });
    await settled();
    assert.equal(view.result.current.keepAwakeBusy, false);
    assert.equal(view.result.current.canToggleKeepAwake, true);
    act(() => view.result.current.toggleKeepAwake(false));
    await settled();
    assert.deepEqual(keepAwakeCalls, [true, false]);
  });

  it('reports a switch that cannot be turned apart from what Apply would say', async () => {
    keepAwakeReply = new Error('power plan refused');
    const view = stand();
    await settled();
    act(() => view.result.current.toggleKeepAwake(true));
    await settled();
    assert.equal(view.result.current.keepAwakeError, 'power plan refused');
    assert.equal(view.result.current.error, null);
    assert.equal(view.result.current.keepAwake, false, 'and stays where it was');
    act(() => view.result.current.dismissKeepAwakeError());
    assert.equal(view.result.current.keepAwakeError, null);
  });

  it('takes a failure from outside — a copy, say — on the error line, and both lines close', async () => {
    const view = stand();
    await settled();
    act(() => view.result.current.reportError('clipboard refused'));
    assert.equal(view.result.current.error, 'clipboard refused');
    act(() => view.result.current.dismissError());
    assert.equal(view.result.current.error, null);
  });
});
