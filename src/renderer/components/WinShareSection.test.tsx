import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type {
  WinShareApplyRequest,
  WinShareApplyResult,
  WinShareConfig,
  WinShareStatus,
} from '../../shared/win-share-types';
import type { DirEntry, WhaleLocation } from '../../shared/ipc-types';
import {
  clearSharePasswords,
  knownSharePassword,
  rememberSharePassword,
} from '../domain/share-credentials';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];

const require_ = createRequire(__filename);
const savedModules = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let Section: typeof import('./WinShareSection').default;

let statusImpl: () => Promise<WinShareStatus>;
let applyCalls: WinShareApplyRequest[] = [];
let applyImpl: (req: WinShareApplyRequest) => Promise<WinShareApplyResult>;
/** Every turn of the keep-awake switch, in order. */
let keepAwakeCalls: boolean[] = [];
let keepAwakeImpl: (enabled: boolean) => Promise<WinShareStatus>;
let listImpl: (dir: string) => Promise<DirEntry[]>;
/** Everything the component wrote to the clipboard, in order. */
let copiedText: string[] = [];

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

const EMPTY_CONFIG: WinShareStatus['config'] = { users: [], shares: [] };

/** Two locations; the persisted share in `status()` points inside HOME. */
const HOME: WhaleLocation = {
  id: 'loc-1',
  name: 'Home',
  path: 'C:\\Users\\me',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const MEDIA: WhaleLocation = { ...HOME, id: 'loc-2', name: 'Media', path: 'C:\\Media' };
const STATE = { locations: { items: [HOME, MEDIA], activeId: HOME.id } };

const DOCS = 'C:\\Users\\me\\Docs';
const PICS = 'C:\\Users\\me\\Photos\\My Pics';

function subfolder(dir: string, name: string): DirEntry {
  return {
    name,
    path: `${dir}\\${name}`,
    isDirectory: true,
    isFile: false,
    size: 0,
    modified: '',
    extension: '',
  };
}

/** One shared folder, Home › Docs, which `reader` may open; no password is known for them. */
function status(overrides: Partial<WinShareStatus> = {}): WinShareStatus {
  return {
    platform: 'win32',
    supported: true,
    computerName: 'OFFICE',
    config: {
      users: [{ name: 'reader' }],
      shares: [
        { folderPath: DOCS, shareName: 'Docs', users: [{ name: 'reader', permission: 'read' }] },
      ],
    },
    actual: [{ path: DOCS, access: [{ account: 'WIN\\reader', right: 'Read' }] }],
    accounts: [{ name: 'reader', exists: true, enabled: true, managed: true }],
    error: null,
    ...overrides,
  };
}

/** `status()` with a second share user, `writer`, who may open nothing yet. */
function twoUsers(): WinShareStatus {
  return status({
    config: {
      users: [{ name: 'reader' }, { name: 'writer' }],
      shares: status().config.shares,
    },
    accounts: [
      { name: 'reader', exists: true, enabled: true, managed: true },
      { name: 'writer', exists: true, enabled: true, managed: true },
    ],
  });
}

function renderSection() {
  return render(
    <I18nextProvider i18n={i18next}>
      <Section />
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          add: 'Add',
          cancel: 'Cancel',
          save: 'Save',
          remove: 'Remove',
          shareFolders: 'Shared folders',
          shareAddFolder: 'Add folder',
          shareFoldersHint: 'Add as many as you like.',
          shareUsers: 'Share users',
          shareUsersHint: 'One list for every share.',
          shareNoShares: 'No shared folders yet.',
          shareNoUsers: 'No share users yet.',
          shareFolderTwice: 'This folder is already in the list.',
          shareNameTwice: 'This share name is taken by another shared folder.',
          shareRemoveUserTitle: 'Remove share user {{name}}?',
          shareRemoveUserBody: 'Their Windows account is deleted; they can no longer open:',
          shareRemoveUserKeep: 'Only want to take one folder away? Remove them there.',
          shareWindowsOnly: 'Folder sharing is only available on Windows.',
          shareFolder: 'Folder',
          sharePickFolder: 'Choose folder…',
          sharePickFolderTitle: 'Choose a folder to share',
          sharePickLocation: 'Location',
          shareParentFolder: 'Up one level',
          shareSelectFolder: 'Use this folder',
          shareNoSubfolders: 'No subfolders',
          shareNoLocations: 'Add a location first.',
          shareFolderReadError: 'Could not read this folder: {{message}}',
          shareFolderRequired: 'Choose a folder to share.',
          shareName: 'Share name',
          shareNameInvalid: 'Invalid share name.',
          shareAddUser: 'Add user',
          shareChangePassword: 'Change password',
          shareUsername: 'User name',
          sharePassword: 'Password',
          shareUserInvalid: 'Invalid user name.',
          shareUserDuplicate: 'This user is already in the list.',
          sharePasswordPending: 'The password is set when you apply.',
          shareAccountMissing: 'This Windows account no longer exists.',
          shareBoardAccountDisabled: 'This Windows account is disabled.',
          sharePath: 'Address',
          shareCopyAddress: 'Copy address',
          shareAddressCopied: 'Address copied',
          shareGenerate: 'Generate name and password',
          shareCopyHeading: 'Folder sharing sign-in',
          shareCopyUser: 'Copy user name and password',
          shareCopyUserName:
            'Copy user name (the password is not kept; set a new one to copy it)',
          shareUserCopied: 'Copied',
          shareApply: 'Apply',
          shareApplying: 'Waiting for Windows…',
          shareApplied: 'Sharing is set up.',
          shareShareMissing: 'The share no longer exists in Windows.',
          shareUacHint: 'Windows will ask for administrator confirmation.',
          shareKeepAwake: 'Keep the computer awake',
          shareKeepAwakeHint: 'Windows does not put the computer to sleep on its own.',
          shareKeepAwakeError: 'Could not change the keep-awake setting: {{message}}',
          shareCancelled: 'Cancelled: no administrator approval.',
          shareError: 'Could not apply the sharing settings: {{message}}',
          shareStatusError: 'Could not read the sharing status: {{message}}',
        },
      },
    },
    interpolation: { escapeValue: false },
  });

  resetMocks();

  // Node ships a `navigator` of its own without a clipboard, and that is the
  // one the component reads; give it one that records.
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...window.navigator,
      clipboard: {
        writeText: (text: string) => {
          copiedText.push(text);
          return Promise.resolve();
        },
      },
    } as unknown as Navigator,
  });

  inject('react-redux', {
    useSelector: (selector: (value: typeof STATE) => unknown) => selector(STATE),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      getWinShareStatus: () => statusImpl(),
      applyWinShare: (req: WinShareApplyRequest) => {
        applyCalls.push(req);
        return applyImpl(req);
      },
      setShareKeepAwake: (enabled: boolean) => {
        keepAwakeCalls.push(enabled);
        return keepAwakeImpl(enabled);
      },
      listDirectory: (dir: string) => listImpl(dir),
    },
  });

  Section = (await import('./WinShareSection')).default;
});

/** The default IPC answers; tests swap them, so every test starts from here again. */
function resetMocks(): void {
  statusImpl = async () => status();
  applyImpl = async (req) => {
    if (req.kind !== 'shares') throw new Error(`unexpected request: ${req.kind}`);
    // Windows now has what was sent; the access lists of shares that stay are kept.
    const before = status();
    const config: WinShareConfig = {
      users: req.users ? req.users.map(({ name }) => ({ name })) : before.config.users,
      shares: req.shares.map((s) => ({
        ...s,
        users: before.config.shares.find((b) => b.folderPath === s.folderPath)?.users ?? [],
      })),
    };
    return {
      cancelled: false,
      warning: null,
      status: status({
        config,
        actual: config.shares.map((s) => ({ path: s.folderPath, access: [] })),
      }),
    };
  };
  listImpl = async () => [];
  keepAwakeImpl = async (enabled) =>
    status({ config: { ...status().config, ...(enabled ? { keepAwake: true } : {}) } });
}

afterEach(() => {
  cleanup();
  applyCalls = [];
  keepAwakeCalls = [];
  copiedText = [];
  clearSharePasswords();
  resetMocks();
});

after(() => {
  cleanupDom?.();
  for (const [id, mod] of savedModules) {
    if (mod) require_.cache[id] = mod;
    else delete require_.cache[id];
  }
});

type View = ReturnType<typeof render>;

/** Renders and waits until the status snapshot arrived: "Add folder" is only enabled once the draft exists. */
async function renderLoaded(ready?: (view: View) => void): Promise<View> {
  const view = renderSection();
  await waitFor(() => {
    const add = view.getByRole('button', { name: 'Add folder' }) as HTMLButtonElement;
    if (ready) ready(view);
    else assert.equal(add.disabled, false);
  });
  return view;
}

const applyButton = (view: View) => view.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
const keepAwakeSwitch = (view: View) =>
  view.getByRole('switch', { name: 'Keep the computer awake' }) as HTMLInputElement;

/** Opens the folder picker, walks the given folders, and uses the last one. */
async function pickFolder(view: View, ...names: string[]): Promise<void> {
  fireEvent.click(view.getByRole('button', { name: 'Add folder' }));
  await waitFor(() => view.getByRole('dialog'));
  for (const name of names) {
    await waitFor(() => view.getByRole('button', { name }));
    fireEvent.click(view.getByRole('button', { name }));
  }
  // The dialog stays mounted through its exit transition, so wait for the unmount.
  // Compare a count, never a DOM node: inspecting a jsdom element in a failed
  // assertion message takes tens of seconds and runs out of memory.
  fireEvent.click(view.getByRole('button', { name: 'Use this folder' }));
  await waitFor(() => assert.equal(view.queryAllByText('Use this folder').length, 0));
}

describe('WinShareSection', () => {
  it('shows the persisted share and keeps Apply disabled until the draft changes', async () => {
    const view = await renderLoaded();
    const { getByRole, getByText } = view;

    getByText('Shared folders');
    getByText('Home › Docs');
    assert.equal(
      (getByRole('textbox', { name: 'Share name Home › Docs' }) as HTMLInputElement).value,
      'Docs'
    );
    assert.equal(
      (getByRole('textbox', { name: 'Address Home › Docs' }) as HTMLInputElement).value,
      '\\\\OFFICE\\Docs'
    );
    getByText('Share users');
    getByText('reader');
    assert.equal(applyButton(view).disabled, true);
    getByText('Windows will ask for administrator confirmation.');
  });

  it('adds a second shared folder picked from a location; both travel with the apply, the users do not', async () => {
    listImpl = async (dir) =>
      dir === HOME.path
        ? [subfolder(dir, 'Photos')]
        : dir === 'C:\\Users\\me\\Photos'
          ? [subfolder(dir, 'My Pics')]
          : [];
    const view = await renderLoaded();
    view.getByText('Home › Docs');

    await pickFolder(view, 'Photos', 'My Pics');
    view.getByText('Home › Photos › My Pics');
    // The name is the folder's own, not typed by the user.
    assert.equal(
      (view.getByRole('textbox', { name: 'Share name Home › Photos › My Pics' }) as HTMLInputElement)
        .value,
      'My Pics'
    );
    assert.equal(applyButton(view).disabled, false);
    fireEvent.click(applyButton(view));

    await waitFor(() => view.getByText('Sharing is set up.'));
    // The list of share users is not decided here: it travels only when it changed.
    assert.deepEqual(applyCalls, [
      {
        kind: 'shares',
        shares: [
          { folderPath: DOCS, shareName: 'Docs' },
          { folderPath: PICS, shareName: 'My Pics' },
        ],
      },
    ]);
    view.getByText('Home › Docs');
    view.getByText('Home › Photos › My Pics');
    assert.equal(applyButton(view).disabled, true);
  });

  it('removes a shared folder from the list; the share users stay', async () => {
    const view = await renderLoaded();

    fireEvent.click(view.getByRole('button', { name: 'Remove Home › Docs' }));
    assert.equal(view.queryAllByText('Home › Docs').length, 0);
    view.getByText('No shared folders yet.');
    assert.equal(applyButton(view).disabled, false);
    fireEvent.click(applyButton(view));

    await waitFor(() => view.getByText('Sharing is set up.'));
    assert.deepEqual(applyCalls, [{ kind: 'shares', shares: [] }]);
    view.getByText('reader');
  });

  it('refuses an invalid share name before Apply', async () => {
    const view = await renderLoaded();
    const { getByRole, getByText, queryAllByText } = view;
    const name = () => getByRole('textbox', { name: 'Share name Home › Docs' });

    fireEvent.change(name(), { target: { value: 'bad:name' } });
    getByText('Invalid share name.');
    assert.equal(applyButton(view).disabled, true);

    fireEvent.change(name(), { target: { value: 'Docs2' } });
    assert.equal(queryAllByText('Invalid share name.').length, 0);
    assert.equal(applyButton(view).disabled, false);
  });

  it('refuses a share name that another shared folder uses', async () => {
    listImpl = async (dir) => (dir === HOME.path ? [subfolder(dir, 'Photos')] : []);
    const view = await renderLoaded();

    await pickFolder(view, 'Photos');
    const name = () =>
      view.getByRole('textbox', { name: 'Share name Home › Photos' }) as HTMLInputElement;
    assert.equal(applyButton(view).disabled, false);

    // Windows tells shares apart by name alone, case included.
    fireEvent.change(name(), { target: { value: 'docs' } });
    view.getByText('This share name is taken by another shared folder.');
    assert.equal(applyButton(view).disabled, true);

    fireEvent.change(name(), { target: { value: 'Photos' } });
    assert.equal(applyButton(view).disabled, false);
  });

  it('says so when the chosen folder is already in the list', async () => {
    listImpl = async (dir) => (dir === HOME.path ? [subfolder(dir, 'Docs'), subfolder(dir, 'Photos')] : []);
    const view = await renderLoaded();

    await pickFolder(view, 'Docs');
    view.getByText('This folder is already in the list.');
    assert.equal(view.getAllByText('Home › Docs').length, 1);
    assert.equal(applyButton(view).disabled, true);

    // The notice goes with the next choice that is fine.
    await pickFolder(view, 'Photos');
    assert.equal(view.queryAllByText('This folder is already in the list.').length, 0);
    view.getByText('Home › Photos');
  });

  it('adds a user whose password travels once and is dropped after the apply', async () => {
    const { getByLabelText, getByRole, getByText, queryAllByText } = await renderLoaded();

    fireEvent.click(getByRole('button', { name: 'Add user' }));
    assert.equal((getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled, true);
    fireEvent.change(getByLabelText('User name'), { target: { value: 'writer' } });
    fireEvent.change(getByLabelText('Password'), { target: { value: 'pw-123' } });
    fireEvent.click(getByRole('button', { name: 'Add' }));

    getByText('writer');
    getByText('The password is set when you apply.');
    fireEvent.click(getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      getByText('Sharing is set up.');
    });
    assert.deepEqual(applyCalls[0], {
      kind: 'shares',
      shares: [{ folderPath: DOCS, shareName: 'Docs' }],
      users: [{ name: 'reader' }, { name: 'writer', password: 'pw-123' }],
    });
    assert.equal(queryAllByText('The password is set when you apply.').length, 0);
    assert.equal((getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, true);
  });

  it('changing a password sends it for that user only', async () => {
    const { getByRole, getByLabelText } = await renderLoaded();

    fireEvent.click(getByRole('button', { name: 'Change password' }));
    fireEvent.change(getByLabelText('Password reader'), { target: { value: 'new-pw' } });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    fireEvent.click(getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      assert.equal(applyCalls.length, 1);
    });
    assert.equal(applyCalls[0].kind, 'shares');
    assert.deepEqual(applyCalls[0].users, [{ name: 'reader', password: 'new-pw' }]);
  });

  it('removing the user whose password is being edited closes that row, so Apply works again', async () => {
    // `writer` may open nothing, so removing them is not asked about.
    statusImpl = async () => twoUsers();
    const { getAllByRole, getByLabelText, getByRole, queryAllByLabelText } = await renderLoaded();

    fireEvent.click(getAllByRole('button', { name: 'Change password' })[1]);
    getByLabelText('Password writer');
    // The password row is open: nothing may be applied meanwhile.
    assert.equal((getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, true);
    fireEvent.click(getByRole('button', { name: 'Remove writer' }));

    // The row went with its user instead of waiting for a Save/Cancel that can
    // no longer be reached.
    assert.equal(queryAllByLabelText('Password writer').length, 0);
    assert.equal((getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, false);
    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      assert.equal(applyCalls.length, 1);
    });
    // Dropping a user from the list is what deletes their account.
    assert.deepEqual(applyCalls[0].users, [{ name: 'reader' }]);
  });

  it('asks before removing a share user who can open a folder, and names those folders', async () => {
    statusImpl = async () => twoUsers();
    const view = await renderLoaded();

    // `writer` can open nothing: they go without a question.
    fireEvent.click(view.getByRole('button', { name: 'Remove writer' }));
    assert.equal(view.queryAllByText('writer').length, 0);
    assert.equal(view.queryAllByRole('dialog').length, 0);

    // `reader` may open Docs: their account goes with them, so it is asked.
    fireEvent.click(view.getByRole('button', { name: 'Remove reader' }));
    await waitFor(() => view.getByRole('dialog'));
    view.getByText('Remove share user reader?');
    view.getByText('Their Windows account is deleted; they can no longer open:');
    // Once behind the dialog, once in its list.
    assert.equal(view.getAllByText('Home › Docs').length, 2);
    // Nothing may be applied while the question is open. The open dialog hides
    // the page from role queries, so the button is asked for as hidden.
    const applyBehind = view.getByRole('button', { name: 'Apply', hidden: true });
    assert.equal((applyBehind as HTMLButtonElement).disabled, true);

    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    // The closed question keeps the page hidden from role queries for a moment longer.
    await waitFor(() => view.getByRole('button', { name: 'Remove reader' }));
    view.getByText('reader');

    fireEvent.click(view.getByRole('button', { name: 'Remove reader' }));
    await waitFor(() => view.getByRole('dialog'));
    fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitFor(() => assert.equal(applyButton(view).disabled, false));
    assert.equal(view.queryAllByText('reader').length, 0);
    fireEvent.click(applyButton(view));
    await waitFor(() => assert.equal(applyCalls.length, 1));
    // Both went: `writer` without a question, `reader` after it.
    assert.deepEqual(applyCalls[0].users, []);
  });

  it('generates a user name and a password for the new user', async () => {
    const { getByLabelText, getByRole } = await renderLoaded();

    fireEvent.click(getByRole('button', { name: 'Add user' }));
    assert.equal((getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled, true);
    fireEvent.click(getByRole('button', { name: 'Generate name and password' }));

    const name = (getByLabelText('User name') as HTMLInputElement).value;
    assert.match(name, /^[a-z]+-[a-z]+-\d{2}$/);
    // No look-alike characters, so it survives being read off a message.
    assert.match((getByLabelText('Password') as HTMLInputElement).value, /^[A-Za-z2-9]{12}$/);
    assert.equal((getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled, false);

    // Clicking again draws another pair.
    fireEvent.click(getByRole('button', { name: 'Generate name and password' }));
    assert.notEqual((getByLabelText('User name') as HTMLInputElement).value, name);
    const addedName = (getByLabelText('User name') as HTMLInputElement).value;
    fireEvent.click(getByRole('button', { name: 'Add' }));
    assert.equal(applyCalls.length, 0);

    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      assert.equal(applyCalls.length, 1);
    });
    assert.ok(applyCalls[0].users?.some((u) => u.name === addedName));
  });

  it('copies a user sign-in with its password, before and after the apply', async () => {
    const { getByLabelText, getByRole, getByText } = await renderLoaded();
    // `writer` may open no folder yet, so the sign-in names no address.
    const expected = 'Folder sharing sign-in\nUser name: writer\nPassword: pw-123';
    const copy = () => getByRole('button', { name: 'Copy user name and password writer' });

    fireEvent.click(getByRole('button', { name: 'Add user' }));
    fireEvent.change(getByLabelText('User name'), { target: { value: 'writer' } });
    fireEvent.change(getByLabelText('Password'), { target: { value: 'pw-123' } });
    fireEvent.click(getByRole('button', { name: 'Add' }));

    fireEvent.click(copy());
    assert.deepEqual(copiedText, [expected]);

    // The draft drops the password on apply; the copy must still hand it out.
    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      getByText('Sharing is set up.');
    });
    fireEvent.click(copy());
    assert.deepEqual(copiedText, [expected, expected]);
  });

  it('copies only the user name while no password is known, with the one address they may open', async () => {
    const { getByLabelText, getByRole, getByText, queryAllByRole } = await renderLoaded();
    // `reader` comes from the persisted config, so nothing remembers its password.
    const nameOnlyLabel =
      'Copy user name (the password is not kept; set a new one to copy it) reader';
    const nameOnly = () => getByRole('button', { name: nameOnlyLabel });
    fireEvent.click(nameOnly());
    assert.deepEqual(copiedText, [
      'Folder sharing sign-in\nAddress: \\\\OFFICE\\Docs\nUser name: reader',
    ]);

    // A password set here is copyable from the moment it is typed.
    fireEvent.click(getByRole('button', { name: 'Change password' }));
    fireEvent.change(getByLabelText('Password reader'), { target: { value: 'new-pw' } });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    const withPassword =
      'Folder sharing sign-in\nAddress: \\\\OFFICE\\Docs\nUser name: reader\nPassword: new-pw';
    fireEvent.click(getByRole('button', { name: 'Copy user name and password reader' }));
    assert.equal(copiedText[1], withPassword);
    assert.equal(queryAllByRole('button', { name: nameOnlyLabel }).length, 0);

    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      getByText('Sharing is set up.');
    });
    fireEvent.click(getByRole('button', { name: 'Copy user name and password reader' }));
    assert.equal(copiedText[2], withPassword);
  });

  it('names no address on the sign-in when the user may open several folders', async () => {
    statusImpl = async () => {
      const base = status();
      const docs = base.config.shares[0];
      return status({
        config: {
          users: base.config.users,
          shares: [
            ...(docs ? [docs] : []),
            { folderPath: PICS, shareName: 'My Pics', users: [{ name: 'reader', permission: 'read' }] },
          ],
        },
        actual: [...base.actual, { path: PICS, access: [] }],
      });
    };
    const { getByRole } = await renderLoaded();

    fireEvent.click(
      getByRole('button', {
        name: 'Copy user name (the password is not kept; set a new one to copy it) reader',
      })
    );
    assert.deepEqual(copiedText, ['Folder sharing sign-in\nUser name: reader']);
  });

  it('ends every copy feedback on its own timer; none stays stuck', async () => {
    const { getAllByRole, getByRole, getByText, queryAllByText } = await renderLoaded();
    fireEvent.click(getAllByRole('button', { name: 'Copy address' })[0]);
    fireEvent.click(
      getByRole('button', {
        name: 'Copy user name (the password is not kept; set a new one to copy it) reader',
      })
    );
    assert.equal(copiedText.length, 2);

    // Both feedbacks are over after their moment: copying the user's sign-in
    // used to cancel the address's timer and leave it "copied" for good.
    await new Promise((resolve) => setTimeout(resolve, 1700));
    fireEvent.mouseOver(getAllByRole('button', { name: 'Copy address' })[0]);
    await waitFor(() => getByText('Copy address'));
    assert.equal(queryAllByText('Address copied').length, 0);
  });

  it('forgets a password once its user is removed', async () => {
    statusImpl = async () => twoUsers();
    rememberSharePassword('reader', 'old-pw');
    rememberSharePassword('writer', 'kept-pw');
    const view = await renderLoaded();

    fireEvent.click(view.getByRole('button', { name: 'Remove reader' }));
    await waitFor(() => view.getByRole('dialog'));
    fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    // The closed question keeps the page hidden from role queries for a moment longer.
    fireEvent.click(await waitFor(() => applyButton(view)));
    await waitFor(() => {
      view.getByText('Sharing is set up.');
    });
    assert.equal(knownSharePassword('reader'), null);
    assert.equal(knownSharePassword('writer'), 'kept-pw');

    // The last one gone: nothing of theirs stays behind either.
    fireEvent.click(view.getByRole('button', { name: 'Remove writer' }));
    fireEvent.click(applyButton(view));
    await waitFor(() => {
      view.getByText('No share users yet.');
    });
    assert.equal(knownSharePassword('writer'), null);
  });

  it('picks a folder from a location and suggests its share name', async () => {
    statusImpl = async () => status({ config: EMPTY_CONFIG, actual: [], accounts: [] });
    const listed: string[] = [];
    listImpl = async (dir) => {
      listed.push(dir);
      if (dir === HOME.path) return [subfolder(dir, 'zeta'), subfolder(dir, 'Photos')];
      if (dir === 'C:\\Users\\me\\Photos') return [subfolder(dir, 'My Pics')];
      return [];
    };
    const view = await renderLoaded();
    view.getByText('No shared folders yet.');

    fireEvent.click(view.getByRole('button', { name: 'Add folder' }));
    // Opens on the first location; its subfolders are listed in name order.
    await waitFor(() => {
      view.getByRole('button', { name: 'Photos' });
    });
    assert.deepEqual(listed, [HOME.path]);
    assert.equal(view.getByRole('list').textContent, 'Photoszeta');
    fireEvent.click(view.getByRole('button', { name: 'Photos' }));
    await waitFor(() => {
      view.getByRole('button', { name: 'My Pics' });
    });
    fireEvent.click(view.getByRole('button', { name: 'My Pics' }));
    await waitFor(() => {
      view.getByText('No subfolders');
    });
    assert.deepEqual(listed.slice(1), ['C:\\Users\\me\\Photos', 'C:\\Users\\me\\Photos\\My Pics']);
    await waitFor(() => assert.equal(view.queryAllByText('Use this folder').length, 1));
    fireEvent.click(view.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => assert.equal(view.queryAllByText('Use this folder').length, 0));
    // The row names the folder by its location path.
    view.getByText('Home › Photos › My Pics');
    assert.equal(
      (view.getByRole('textbox', { name: 'Share name Home › Photos › My Pics' }) as HTMLInputElement)
        .value,
      'My Pics'
    );
    // Who may open it is decided in the folder's workbench: a share needs no user here.
    assert.equal(applyButton(view).disabled, false);

    // Picking again from the breadcrumb root (the location's top folder, which is
    // shareable too): the untouched suggestion follows the folder.
    fireEvent.click(view.getByRole('button', { name: 'Add folder' }));
    await waitFor(() => {
      view.getByRole('button', { name: 'zeta' });
    });
    fireEvent.click(view.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => assert.equal(view.queryAllByText('Use this folder').length, 0));
    view.getByText('Home');
    // The name comes from the folder's own last path segment, not the location name.
    assert.equal(
      (view.getByRole('textbox', { name: 'Share name Home' }) as HTMLInputElement).value,
      'me'
    );
  });

  it('opens the picker on its first location, switches location at its top and cancels untouched', async () => {
    statusImpl = async () => status({ config: EMPTY_CONFIG, actual: [], accounts: [] });
    listImpl = async (dir) => (dir === MEDIA.path ? [subfolder(dir, 'Clips')] : []);
    const view = await renderLoaded();

    fireEvent.click(view.getByRole('button', { name: 'Add folder' }));
    await waitFor(() => {
      view.getByRole('dialog');
    });
    const up = () => view.getByRole('button', { name: 'Up one level' }) as HTMLButtonElement;
    // The first location's top folder: "up" has nowhere to go.
    assert.equal(up().disabled, true);

    // Another location starts at its own top folder.
    fireEvent.mouseDown(view.getByRole('combobox', { name: 'Location' }));
    fireEvent.click(view.getByRole('option', { name: 'Media' }));
    await waitFor(() => {
      view.getByRole('button', { name: 'Clips' });
    });
    assert.equal(up().disabled, true);
    fireEvent.click(view.getByRole('button', { name: 'Clips' }));
    await waitFor(() => {
      assert.equal(up().disabled, false);
    });
    fireEvent.click(up());
    await waitFor(() => {
      view.getByRole('button', { name: 'Clips' });
    });
    assert.equal(up().disabled, true);

    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => assert.equal(view.queryAllByText('Use this folder').length, 0));
    view.getByText('No shared folders yet.');
    assert.equal(applyButton(view).disabled, true);
  });

  it('shows a folder outside every location as its full path', async () => {
    statusImpl = async () =>
      status({
        config: { users: [{ name: 'reader' }], shares: [{ folderPath: 'C:\\Windows', shareName: 'Windows', users: [] }] },
        actual: [{ path: 'C:\\Windows', access: [] }],
        accounts: [],
      });
    const { getByRole, getByText } = await renderLoaded();

    getByText('C:\\Windows');
    assert.equal(
      (getByRole('textbox', { name: 'Share name C:\\Windows' }) as HTMLInputElement).value,
      'Windows'
    );
  });

  it('shows the Windows-only notice elsewhere and keeps everything off-limits', async () => {
    statusImpl = async () =>
      status({ platform: 'darwin', supported: false, computerName: null, config: EMPTY_CONFIG, actual: [], accounts: [] });
    const { getByRole, getByText } = await renderLoaded((view) =>
      view.getByText('Folder sharing is only available on Windows.')
    );

    getByText('Folder sharing is only available on Windows.');
    assert.equal((getByRole('button', { name: 'Add folder' }) as HTMLButtonElement).disabled, true);
    assert.equal((getByRole('button', { name: 'Add user' }) as HTMLButtonElement).disabled, true);
    assert.equal((getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, true);
    assert.equal(
      (getByRole('switch', { name: 'Keep the computer awake' }) as HTMLInputElement).disabled,
      true
    );
  });

  it('surfaces a failed apply, and a declined prompt that keeps the draft', async () => {
    const { getByRole, getByText, queryAllByText } = await renderLoaded();

    applyImpl = async () => {
      throw new Error('PowerShell exited with code 1');
    };
    fireEvent.click(getByRole('button', { name: 'Remove Home › Docs' }));
    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      getByText('Could not apply the sharing settings: PowerShell exited with code 1');
    });

    applyImpl = async () => ({ cancelled: true, warning: null, status: status() });
    fireEvent.click(getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      getByText('Cancelled: no administrator approval.');
    });
    assert.equal(queryAllByText('Could not apply the sharing settings: PowerShell exited with code 1').length, 0);
    // Windows changed nothing, and the draft is still there to be applied again.
    assert.equal(queryAllByText('Home › Docs').length, 0);
    assert.equal((getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, false);
  });

  it('reports a status query failure and a share that vanished from Windows', async () => {
    statusImpl = async () => status({ error: 'access denied' });
    const first = await renderLoaded();
    first.getByText('Could not read the sharing status: access denied');
    cleanup();

    statusImpl = async () => status({ actual: [null] });
    const second = await renderLoaded();
    second.getByText('The share no longer exists in Windows.');
    // Applying the list as it stands brings the share back.
    assert.equal((second.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled, false);
  });

  it('tells the rest of the app when sharing was applied', async () => {
    let changes = 0;
    const listener = (): void => {
      changes += 1;
    };
    window.addEventListener(SHARE_CHANGED_EVENT, listener);
    try {
      const view = await renderLoaded();
      fireEvent.click(view.getByRole('button', { name: 'Remove Home › Docs' }));
      fireEvent.click(applyButton(view));
      await waitFor(() => {
        view.getByText('Sharing is set up.');
      });
      assert.equal(changes, 1);
    } finally {
      window.removeEventListener(SHARE_CHANGED_EVENT, listener);
    }
  });

  it('shows the keep-awake switch off by default and turns it on at once, with nothing to apply', async () => {
    const view = await renderLoaded();
    const toggle = keepAwakeSwitch(view);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.checked, false);
    view.getByText('Windows does not put the computer to sleep on its own.');

    fireEvent.click(toggle);
    await waitFor(() => assert.deepEqual(keepAwakeCalls, [true]));
    await waitFor(() => assert.equal(toggle.checked, true));
    // It is the switch that changed, not the folders: no apply, nothing pending.
    assert.equal(applyCalls.length, 0);
    assert.equal(applyButton(view).disabled, true);
  });

  it('shows a switch that was saved on, and turns it off with false', async () => {
    statusImpl = async () => status({ config: { ...status().config, keepAwake: true } });
    const view = await renderLoaded();
    const toggle = keepAwakeSwitch(view);
    assert.equal(toggle.checked, true);

    fireEvent.click(toggle);
    await waitFor(() => assert.deepEqual(keepAwakeCalls, [false]));
    await waitFor(() => assert.equal(toggle.checked, false));
    // The shared folder is untouched by the switch.
    view.getByRole('button', { name: 'Remove Home › Docs' });
  });

  it('keeps unsaved edits of the folders when the switch is turned', async () => {
    const view = await renderLoaded();
    fireEvent.click(view.getByRole('button', { name: 'Remove Home › Docs' }));
    assert.equal(applyButton(view).disabled, false);

    fireEvent.click(keepAwakeSwitch(view));
    await waitFor(() => assert.deepEqual(keepAwakeCalls, [true]));
    await waitFor(() => assert.equal(keepAwakeSwitch(view).checked, true));
    // The removal is still a draft: nothing was sent for it, and Apply waits.
    assert.equal(applyCalls.length, 0);
    assert.equal(applyButton(view).disabled, false);
    assert.equal(view.queryAllByText('Home › Docs').length, 0);
  });

  it('a switch that cannot be turned reports it and stays where it was', async () => {
    const view = await renderLoaded();
    keepAwakeImpl = async () => {
      throw new Error('win-share.json: EACCES');
    };
    fireEvent.click(keepAwakeSwitch(view));
    await waitFor(() => {
      view.getByText('Could not change the keep-awake setting: win-share.json: EACCES');
    });
    assert.equal(keepAwakeSwitch(view).checked, false);
    assert.equal(keepAwakeSwitch(view).disabled, false);
  });
});
