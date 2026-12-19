import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { DndProvider } from 'react-dnd';
import { drivenBackend } from '-/services/dnd-testing';

import type { DirEntry, WhaleLocation } from '../../shared/ipc-types';
import type {
  ShareBoard as ShareBoardData,
  ShareBoardAdmin,
  WinShareApplyRequest,
  WinShareApplyResult,
  WinShareStatus,
} from '../../shared/win-share-types';
import {
  SHARE_MESSAGE_SCHEMA,
  type ShareMessage,
  type ShareMessagesView,
} from '../../shared/share-messages';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';

const require_ = createRequire(__filename);
const savedModules = new Map<string, NodeJS.Module | undefined>();
let ShareBoard: typeof import('./ShareBoard').default;
let cleanupDom: (() => void) | undefined;

const location: WhaleLocation = {
  id: 'loc-1',
  name: 'Team',
  path: 'C:\\Users\\me\\Team',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const DOCS = 'C:\\Users\\me\\Team\\Docs';
const PICS = 'C:\\Users\\me\\Team\\Pics';

const DOCS_DESCRIPTOR = {
  schema: 'whaletag-share/1' as const,
  shareName: 'Docs',
  computerName: 'OFFICE',
  address: '\\\\OFFICE\\Docs',
  owner: 'alice',
  users: ['bob'],
  createdAt: '2024-01-02T03:04:05.000Z',
  updatedAt: '2024-01-02T03:04:05.000Z',
};
const PICS_DESCRIPTOR = {
  ...DOCS_DESCRIPTOR,
  shareName: 'Pics',
  address: '\\\\OFFICE\\Pics',
  users: ['carol'],
};

/** Two shared folders: `bob` may read Docs, `carol` (a disabled account) may write Pics. */
function status(): WinShareStatus {
  return {
    platform: 'win32',
    supported: true,
    computerName: 'OFFICE',
    config: {
      users: [{ name: 'bob' }, { name: 'carol' }],
      shares: [
        { folderPath: DOCS, shareName: 'Docs', users: [{ name: 'bob', permission: 'read' }] },
        { folderPath: PICS, shareName: 'Pics', users: [{ name: 'carol', permission: 'change' }] },
      ],
    },
    actual: [
      { path: DOCS, access: [{ account: 'WIN\\bob', right: 'Read' }] },
      { path: PICS, access: [{ account: 'WIN\\carol', right: 'Change' }] },
    ],
    accounts: [
      { name: 'bob', exists: true, enabled: true, managed: true },
      { name: 'carol', exists: true, enabled: false, managed: true },
    ],
    error: null,
  };
}

/** The admin page for the shared folders `indexes` of `status()`, with that snapshot. */
function adminBoard(indexes: number[], snapshot: WinShareStatus = status()): ShareBoardAdmin {
  return {
    role: 'admin',
    status: snapshot,
    shares: indexes.map((index) => ({
      index,
      folderPath: snapshot.config.shares[index]?.folderPath ?? '',
      relativePath: index === 0 ? 'Docs' : 'Pics',
      descriptor: index === 0 ? DOCS_DESCRIPTOR : PICS_DESCRIPTOR,
    })),
  };
}

let boardImpl: (path: string) => Promise<ShareBoardData | null>;
let applyCalls: WinShareApplyRequest[] = [];
let applyImpl: (req: WinShareApplyRequest) => Promise<WinShareApplyResult>;
const opened: unknown[] = [];
const copied: string[] = [];
let messages: ShareMessage[] = [];
let entries: DirEntry[] = [];
/** Forgets the listings held for the message cards; every test starts with none. */
let forgetListings: () => void;
/** View modes asked of the folder, and folders asked of the location. */
const viewModes: string[] = [];
const navigated: string[] = [];

function inject(spec: string, exports: unknown): void {
  const id = require_.resolve(spec);
  if (!savedModules.has(id)) savedModules.set(id, require_.cache[id]);
  require_.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports,
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
}

/** The default IPC answers; tests swap them, so every test starts from here again. */
function resetMocks(): void {
  boardImpl = async () => adminBoard([0]);
  applyImpl = async (req) => {
    if (req.kind !== 'access') throw new Error(`unexpected request: ${req.kind}`);
    // Windows now has the list that was sent, and the board read after it says so.
    const snapshot = status();
    const share = snapshot.config.shares.find((s) => s.folderPath === req.folderPath);
    if (share) share.users = req.users.map((u) => ({ ...u }));
    boardImpl = async () => adminBoard([0], snapshot);
    return { cancelled: false, warning: null, status: snapshot };
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
  });
  // The panel under the board shows a file's size through the app's formatter,
  // which carries the app's i18n bundle: keep the bare instance of this file.
  inject('-/i18n', { __esModule: true, default: i18next });
  inject('-/services/ipc-api', {
    ipcApi: {
      getShareBoard: (path: string) => boardImpl(path),
      applyWinShare: (req: WinShareApplyRequest) => {
        applyCalls.push(req);
        return applyImpl(req);
      },
      // The messages under the board are another component's business (ShareMessages.test.tsx).
      getShareMessages: async (): Promise<ShareMessagesView> => ({
        messages,
        participants: [],
        identity: 'alice',
        identityLocked: true,
        canWrite: true,
        readIds: [],
      }),
      parentDir: async (path: string) => path.slice(0, path.lastIndexOf('\\')),
      listDirectory: async () => entries,
    },
  });
  // The folder's view mode and the location's navigation are the app's, not the board's.
  inject('-/hooks/DirectoryContentContextProvider', {
    useDirectoryUI: () => ({ setViewMode: (mode: string) => void viewModes.push(mode) }),
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      navigateTo: (dir: string) => void navigated.push(dir),
    }),
  });
  inject('-/components/SettingsDialogProvider', {
    useSettingsDialog: () => ({
      openDialog: (args: unknown) => opened.push(args),
      closeDialog: () => undefined,
      openSettings: () => undefined,
    }),
  });
  inject('../domain/share-credentials', {
    formatShareCredentials: (c: { address: string | null; name: string; password: string | null }) =>
      `${c.address} ${c.name} ${c.password ?? '-'}`,
    knownSharePassword: (name: string) => (name === 'bob' ? 'pw-bob' : null),
    rememberSharePassword: () => undefined,
    forgetSharePassword: () => undefined,
    clearSharePasswords: () => undefined,
    generateSharePassword: () => 'x',
    generateShareUserName: () => 'x',
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...globalThis.navigator,
      clipboard: { writeText: async (text: string) => void copied.push(text) },
    },
  });
  forgetListings = (await import('-/services/share-listing-cache')).forgetListings;
  resetMocks();
  ShareBoard = (await import('./ShareBoard')).default;
});

afterEach(() => {
  cleanup();
  forgetListings();
  opened.length = 0;
  copied.length = 0;
  viewModes.length = 0;
  navigated.length = 0;
  messages = [];
  entries = [];
  applyCalls = [];
  resetMocks();
});

after(() => {
  cleanupDom?.();
  for (const [id, original] of savedModules) {
    if (original) require_.cache[id] = original;
    else delete require_.cache[id];
  }
});

function renderBoard(loc: WhaleLocation) {
  return render(
    <I18nextProvider i18n={i18next}>
      <DndProvider backend={drivenBackend}>
        <ShareBoard location={loc} />
      </DndProvider>
    </I18nextProvider>
  );
}

const applyButton = (view: ReturnType<typeof render>) =>
  view.getByRole('button', { name: 'shareApply' }) as HTMLButtonElement;

describe('ShareBoard', () => {
  it('shows the admin page: state, address, the shared folder inside the location and who may open it', async () => {
    const asked: string[] = [];
    boardImpl = async (path) => {
      asked.push(path);
      return adminBoard([0]);
    };
    const view = renderBoard(location);
    await waitFor(() => view.getByText('\\\\OFFICE\\Docs'));
    assert.deepEqual(asked, ['C:\\Users\\me\\Team']);
    view.getByText('workbenchTitle');
    view.getByText('shareBoardRoleAdmin');
    view.getByText('shareBoardFolder');
    view.getByText('shareBoardStatus');
    view.getByText('shareBoardInUse');
    view.getByText('Team › Docs');
    view.getByText('sharePath');
    view.getByText('shareAccessUsers');
    view.getByText('bob');
    view.getByText('sharePermissionRead');
    // Nothing changed yet, so there is nothing to apply.
    assert.equal(applyButton(view).disabled, true);
    view.getByText('shareUacHint');
    // Nothing of the other side's page, nothing of the other shared folder.
    assert.equal(view.queryAllByText('shareBoardRoleMember').length, 0);
    assert.equal(view.queryAllByText('shareBoardSharedBy').length, 0);
    assert.equal(view.queryAllByText('carol').length, 0);
  });

  it('names the location itself when it is the shared folder', async () => {
    const snapshot = status();
    const share = snapshot.config.shares[0];
    if (share) share.folderPath = location.path;
    boardImpl = async () => ({
      role: 'admin',
      status: snapshot,
      shares: [
        { index: 0, folderPath: location.path, relativePath: null, descriptor: DOCS_DESCRIPTOR },
      ],
    });
    const view = renderBoard(location);
    await waitFor(() => view.getByText('\\\\OFFICE\\Docs'));
    assert.equal(view.queryAllByText('Team › Docs').length, 0);
    view.getByText('Team');
  });

  it('changes a permission and applies the list of this share in one request', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.mouseDown(view.getByRole('combobox', { name: 'sharePermission bob' }));
    // Each level says what the account may do, so the name is matched by its prefix.
    fireEvent.click(view.getByRole('option', { name: /^sharePermissionChange/ }));
    assert.equal(applyButton(view).disabled, false);
    fireEvent.click(applyButton(view));

    await waitFor(() => view.getByText('shareApplied'));
    assert.deepEqual(applyCalls, [
      { kind: 'access', folderPath: DOCS, users: [{ name: 'bob', permission: 'change' }] },
    ]);
    // The board is read again: the list is what Windows has now, nothing is left to apply.
    await waitFor(() => assert.equal(applyButton(view).disabled, true));
    assert.equal(view.getAllByText('sharePermissionChange').length, 1);
  });

  it('takes a user out of the share and applies an empty list; the account itself stays', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'remove bob' }));
    assert.equal(view.queryAllByText('bob').length, 0);
    view.getByText('shareNoAccess');
    assert.equal(applyButton(view).disabled, false);
    fireEvent.click(applyButton(view));

    await waitFor(() => assert.equal(applyCalls.length, 1));
    // Only this share's list travels: the user is not removed from the computer.
    assert.deepEqual(applyCalls[0], { kind: 'access', folderPath: DOCS, users: [] });
  });

  it('offers the share users that are not in this share yet, and adds the ticked ones with the chosen permission', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'shareAddUser' }));
    await waitFor(() => view.getByRole('dialog'));
    // `bob` is in the share, so only `carol` is offered.
    assert.equal(view.queryAllByRole('checkbox', { name: 'bob' }).length, 0);
    const add = view.getByRole('button', { name: 'add' }) as HTMLButtonElement;
    assert.equal(add.disabled, true);
    fireEvent.click(view.getByRole('checkbox', { name: 'carol' }));
    assert.equal(add.disabled, false);
    // Read-only comes up by itself; read / write is chosen here.
    // The select shows its choice as text.
    assert.equal(
      view.getByRole('combobox', { name: 'sharePermission' }).textContent,
      'sharePermissionRead'
    );
    fireEvent.mouseDown(view.getByRole('combobox', { name: 'sharePermission' }));
    fireEvent.click(view.getByRole('option', { name: /^sharePermissionChange/ }));
    fireEvent.click(add);
    // The closed question keeps the page hidden from role queries for a moment longer.
    await waitFor(() => view.getByRole('button', { name: 'shareBoardOpenSettings' }));

    view.getByText('carol');
    // The account is disabled: the row says so.
    view.getByText('shareBoardAccountDisabled');
    assert.equal(applyButton(view).disabled, false);
    fireEvent.click(applyButton(view));
    await waitFor(() => assert.equal(applyCalls.length, 1));
    assert.deepEqual(applyCalls[0], {
      kind: 'access',
      folderPath: DOCS,
      users: [
        { name: 'bob', permission: 'read' },
        { name: 'carol', permission: 'change' },
      ],
    });
  });

  it('sends people to the sharing settings when there is no share user yet', async () => {
    const snapshot = status();
    snapshot.config.users = [];
    snapshot.accounts = [];
    for (const share of snapshot.config.shares) share.users = [];
    boardImpl = async () => adminBoard([0], snapshot);
    const view = renderBoard(location);
    await waitFor(() => view.getByText('shareNoAccess'));

    fireEvent.click(view.getByRole('button', { name: 'shareAddUser' }));
    await waitFor(() => view.getByText('shareAccessPoolEmpty'));
    // The page's own settings button sits behind the dialog; the dialog's is the last one.
    const settings = view.getAllByRole('button', { name: 'shareBoardOpenSettings' });
    fireEvent.click(settings[settings.length - 1]);
    assert.deepEqual(opened, [{ section: 'share' }]);
  });

  it('says so when every share user is in the share already', async () => {
    const snapshot = status();
    snapshot.config.users = [{ name: 'bob' }];
    boardImpl = async () => adminBoard([0], snapshot);
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'shareAddUser' }));
    await waitFor(() => view.getByText('shareAccessAllIn'));
    assert.equal(view.queryAllByText('shareAccessPoolEmpty').length, 0);
    assert.equal((view.getByRole('button', { name: 'add' }) as HTMLButtonElement).disabled, true);
    // There are share users, so the way out is not the settings.
    assert.equal(view.getByRole('dialog').textContent?.includes('shareBoardOpenSettings'), false);
  });

  it('keeps the draft when the administrator prompt is declined, and reads nothing again', async () => {
    const asked: string[] = [];
    boardImpl = async (path) => {
      asked.push(path);
      return adminBoard([0]);
    };
    applyImpl = async () => ({ cancelled: true, warning: null, status: status() });
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'remove bob' }));
    fireEvent.click(applyButton(view));
    await waitFor(() => view.getByText('shareCancelled'));
    assert.equal(applyCalls.length, 1);
    // The draft stays, so "Apply" can simply be pressed again.
    assert.equal(view.queryAllByText('bob').length, 0);
    assert.equal(applyButton(view).disabled, false);
    assert.equal(asked.length, 1);
  });

  it('surfaces a failed apply', async () => {
    applyImpl = async () => {
      throw new Error('PowerShell exited with code 1');
    };
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'remove bob' }));
    fireEvent.click(applyButton(view));
    await waitFor(() => view.getByText('shareError'));
    assert.equal(applyButton(view).disabled, false);
  });

  it('keeps what Windows warned about when the board is read again after the apply', async () => {
    applyImpl = async (req) => {
      if (req.kind !== 'access') throw new Error(`unexpected request: ${req.kind}`);
      const snapshot = status();
      const share = snapshot.config.shares[0];
      if (share) share.users = req.users.map((u) => ({ ...u }));
      boardImpl = async () => adminBoard([0], snapshot);
      return {
        cancelled: false,
        warning: 'The share description could not be written.',
        status: snapshot,
      };
    };
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    fireEvent.click(view.getByRole('button', { name: 'remove bob' }));
    fireEvent.click(applyButton(view));
    // The page is not wiped by the re-read: the warning and the confirmation stay.
    await waitFor(() => view.getByText('The share description could not be written.'));
    view.getByText('shareApplied');
    assert.equal(view.queryAllByText('bob').length, 0);
  });

  it('shows each shared folder of the location with its own people, and applies them one at a time', async () => {
    boardImpl = async () => adminBoard([0, 1]);
    const view = renderBoard(location);
    await waitFor(() => view.getByText('carol'));

    view.getByText('Team › Docs');
    view.getByText('Team › Pics');
    view.getByText('\\\\OFFICE\\Docs');
    view.getByText('\\\\OFFICE\\Pics');
    assert.equal(view.getAllByText('shareAccessUsers').length, 2);
    assert.equal(view.getAllByRole('button', { name: 'shareAddUser' }).length, 2);

    // Take `carol` out of Pics: only that share's list travels, Docs keeps its own.
    fireEvent.click(view.getAllByRole('button', { name: 'remove carol' })[0]);
    fireEvent.click(view.getAllByRole('button', { name: 'shareApply' })[1]);
    await waitFor(() => assert.equal(applyCalls.length, 1));
    assert.deepEqual(applyCalls[0], { kind: 'access', folderPath: PICS, users: [] });
  });

  it('names the shared folder the messages of a location belong to when it holds more than one', async () => {
    i18next.addResource('en', 'translation', 'shareBoardMessagesOf', 'messages of {{name}}');
    // One shared folder: nothing to tell apart.
    const single = renderBoard(location);
    await waitFor(() => single.getByText('\\\\OFFICE\\Docs'));
    assert.equal(single.queryByText(/^messages of /), null);

    boardImpl = async () => adminBoard([0, 1]);
    const twice = renderBoard(location);
    await waitFor(() => twice.getByText('Team › Pics'));
    // The first of the list is the one the messages belong to.
    twice.getByText('messages of Docs');
  });

  it('copies the address and a user sign-in whose password is still known', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('\\\\OFFICE\\Docs'));
    fireEvent.click(view.getByRole('button', { name: 'shareCopyAddress' }));
    fireEvent.click(view.getByRole('button', { name: 'shareCopyUser bob' }));
    await waitFor(() => assert.equal(copied.length, 2));
    assert.equal(copied[0], '\\\\OFFICE\\Docs');
    assert.equal(copied[1], '\\\\OFFICE\\Docs bob pw-bob');
  });

  it('opens the sharing settings instead of editing the folder list itself', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('\\\\OFFICE\\Docs'));
    fireEvent.click(view.getByRole('button', { name: 'shareBoardOpenSettings' }));
    assert.deepEqual(opened, [{ section: 'share' }]);
  });

  it('warns when the share is gone from Windows, and when only the description is missing', async () => {
    const snapshot = status();
    snapshot.actual = [null, snapshot.actual[1] ?? null];
    boardImpl = async () => ({
      ...adminBoard([0], snapshot),
      shares: [{ index: 0, folderPath: DOCS, relativePath: 'Docs', descriptor: null }],
    });
    const view = renderBoard(location);
    await waitFor(() => view.getByText('shareShareMissing'));
    view.getByText('shareBoardNoShare');
    assert.equal(view.queryAllByText('shareBoardDescriptorMissing').length, 0);
    assert.equal(view.queryAllByText('shareBoardInUse').length, 0);
    // The warning says "Apply", so it is live although the list was not touched.
    assert.equal(applyButton(view).disabled, false);
    cleanup();

    const intact = status();
    boardImpl = async () => ({
      ...adminBoard([0], intact),
      shares: [{ index: 0, folderPath: DOCS, relativePath: 'Docs', descriptor: null }],
    });
    const second = renderBoard(location);
    await waitFor(() => second.getByText('shareBoardDescriptorMissing'));
    second.getByText('shareBoardWorksOnly');
    assert.equal(second.queryAllByText('shareShareMissing').length, 0);
    assert.equal(applyButton(second).disabled, false);
    cleanup();

    // With Windows as it should be, nothing is applied before a change.
    boardImpl = async () => adminBoard([0]);
    const third = renderBoard(location);
    await waitFor(() => third.getByText('shareBoardInUse'));
    assert.equal(applyButton(third).disabled, true);
  });

  it('shows the member page: who shares it and whether this account may write — and none of the admin side', async () => {
    const memberLocation: WhaleLocation = { ...location, path: '\\\\OFFICE\\Docs' };
    boardImpl = async () => ({
      role: 'member',
      descriptor: DOCS_DESCRIPTOR,
      canWrite: false,
    });
    const view = renderBoard(memberLocation);
    await waitFor(() => view.getByText('\\\\OFFICE\\Docs'));
    view.getByText('shareBoardRoleMember');
    view.getByText(/alice · /);
    view.getByText('shareBoardReadOnly');
    view.getByText('shareBoardMemberHint');
    assert.equal(view.queryAllByRole('button', { name: 'shareBoardOpenSettings' }).length, 0);
    assert.equal(view.queryAllByRole('button', { name: 'shareAddUser' }).length, 0);
    assert.equal(view.queryAllByText('shareAccessUsers').length, 0);
    assert.equal(view.queryAllByText('bob').length, 0);
    assert.equal(view.queryAllByText('shareBoardStatus').length, 0);
  });

  it('leaves the permission out when it is unknown whether this account may write', async () => {
    const memberLocation: WhaleLocation = { ...location, path: '\\\\OFFICE\\Docs' };
    boardImpl = async () => ({
      role: 'member',
      descriptor: DOCS_DESCRIPTOR,
      canWrite: null,
    });
    const view = renderBoard(memberLocation);
    await waitFor(() => view.getByText('shareBoardRoleMember'));
    assert.equal(view.queryAllByText('shareBoardCanWrite').length, 0);
    assert.equal(view.queryAllByText('shareBoardReadOnly').length, 0);
  });

  it('says so when the location takes part in no share, and when the board cannot be read', async () => {
    boardImpl = async () => null;
    const none = renderBoard(location);
    await waitFor(() => none.getByText('shareBoardNone'));
    assert.equal(none.queryAllByText('shareBoardRoleAdmin').length, 0);
    assert.equal(none.queryAllByRole('button', { name: 'shareAddUser' }).length, 0);
    cleanup();

    boardImpl = async () => {
      throw new Error('offline');
    };
    const failed = renderBoard(location);
    await waitFor(() => failed.getByText('shareBoardError'));
    assert.equal(failed.queryAllByText('shareBoardNone').length, 0);
  });

  it('reads the board again after sharing was applied', async () => {
    const view = renderBoard(location);
    await waitFor(() => view.getByText('bob'));

    boardImpl = async () => ({
      role: 'member',
      descriptor: DOCS_DESCRIPTOR,
      canWrite: true,
    });
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => view.getByText('shareBoardCanWrite'));
    assert.equal(view.queryAllByText('bob').length, 0);
  });

  it('shows the file of a message in the list view, at its folder', async () => {
    messages = [
      {
        schema: SHARE_MESSAGE_SCHEMA,
        id: 'm-1',
        author: 'bob',
        mentions: ['alice'],
        text: 'see this one',
        file: 'docs\\plan.txt',
        createdAt: '2026-12-18T08:00:00.000Z',
      },
    ];
    entries = [
      {
        name: 'plan.txt',
        path: 'C:\\Users\\me\\Team\\Docs\\docs\\plan.txt',
        isDirectory: false,
        isFile: true,
        size: 10,
        modified: '2026-12-18T07:00:00.000Z',
        extension: 'txt',
      },
    ];
    const screen = renderBoard(location);
    fireEvent.click(await screen.findByTestId('share-message-show'));
    assert.deepEqual(viewModes, ['list']);
    await waitFor(() => assert.deepEqual(navigated, ['C:\\Users\\me\\Team\\Docs\\docs']));
  });

  it('offers no way to a file whose path leaves the shared folder', async () => {
    messages = [
      {
        schema: SHARE_MESSAGE_SCHEMA,
        id: 'm-1',
        author: 'bob',
        mentions: [],
        text: 'look here',
        // What a message file says is joined onto the share as it is: were it
        // opened or shown, or its folder asked for, that would be outside.
        file: '..\\..\\Secret\\plan.txt',
        createdAt: '2026-12-18T08:00:00.000Z',
      },
    ];
    const screen = renderBoard(location);
    await screen.findByText('look here');
    // Nothing to open it with, nothing to show it in the list with.
    assert.equal(screen.queryAllByTestId('share-message-show').length, 0);
    assert.equal(screen.queryAllByTestId('share-message-open').length, 0);
    assert.deepEqual(viewModes, []);
    assert.deepEqual(navigated, []);
  });
});
