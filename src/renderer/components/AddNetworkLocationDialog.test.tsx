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
import { subscribeAppNotices, type AppNotice } from '-/services/app-notice';

import type {
  RemoteShareList,
  ShareConnectRequest,
  ShareConnectResult,
  SmbHost,
} from '../../shared/win-share-types';

const require_ = createRequire(__filename);
const ipcPath = require_.resolve('-/services/ipc-api');
const savedIpcModule = require_.cache[ipcPath];
let AddNetworkLocationDialog: typeof import('./AddNetworkLocationDialog').default;
let cleanupDom: (() => void) | undefined;

let hostsImpl: () => Promise<SmbHost[]>;
let listImpl: (host: string) => Promise<RemoteShareList>;
let connectImpl: (req: ShareConnectRequest) => Promise<ShareConnectResult>;
const added: [string, string][] = [];

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
  });
  hostsImpl = async () => [
    { address: '192.168.1.20', name: 'OFFICE' },
    { address: '192.168.1.21', name: null },
  ];
  listImpl = async () => ({
    ok: true,
    shares: [
      { name: 'Docs', comment: 'Team documents' },
      { name: 'Photos', comment: '' },
    ],
  });
  connectImpl = async () => ({ ok: true, remembered: true });
  require_.cache[ipcPath] = {
    id: ipcPath,
    filename: ipcPath,
    loaded: true,
    exports: {
      ipcApi: {
        discoverShareHosts: () => hostsImpl(),
        listRemoteShares: (host: string) => listImpl(host),
        connectShare: (req: ShareConnectRequest) => connectImpl(req),
      },
    },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
  AddNetworkLocationDialog = (await import('./AddNetworkLocationDialog')).default;
});
afterEach(() => {
  cleanup();
  added.length = 0;
  hostsImpl = async () => [];
  listImpl = async () => ({ ok: true, shares: [] });
  connectImpl = async () => ({ ok: true, remembered: true });
});
after(() => {
  cleanupDom?.();
  if (savedIpcModule) require_.cache[ipcPath] = savedIpcModule;
  else delete require_.cache[ipcPath];
});

function renderDialog(open = true) {
  return render(
    <I18nextProvider i18n={i18next}>
      <AddNetworkLocationDialog
        open={open}
        onClose={() => undefined}
        onAdd={(name, path) => added.push([name, path])}
      />
    </I18nextProvider>
  );
}

describe('AddNetworkLocationDialog', () => {
  it('walks from a discovered computer to its shares and adds the chosen one', async () => {
    const calls: ShareConnectRequest[] = [];
    connectImpl = async (req) => {
      calls.push(req);
      return { ok: true, remembered: true };
    };
    const view = renderDialog();
    const address = view.getByLabelText('sharePath') as HTMLInputElement;
    const name = view.getByLabelText('locationName') as HTMLInputElement;
    const add = (view.getByRole('button', { name: 'add' }) as HTMLButtonElement);
    assert.equal(add.disabled, true);

    await waitFor(() => view.getByText('OFFICE (192.168.1.20)'));
    view.getByText('192.168.1.21');
    fireEvent.click(view.getByText('OFFICE (192.168.1.20)'));
    await waitFor(() => assert.equal(address.value, '\\\\OFFICE'));
    await waitFor(() => view.getByText('Docs'));
    view.getByText('Team documents');
    assert.equal(add.disabled, true);

    fireEvent.click(view.getByText('Docs'));
    assert.equal(address.value, '\\\\OFFICE\\Docs');
    assert.equal(name.value, 'Docs');
    assert.equal(add.disabled, false);

    fireEvent.click(add);
    await waitFor(() => assert.deepEqual(added, [['Docs', '\\\\OFFICE\\Docs']]));
    assert.deepEqual(calls, [
      {
        host: 'OFFICE',
        share: 'Docs',
        userName: '',
        password: '',
        remember: true,
        force: false,
      },
    ]);
  });

  it('sends the typed account and password once, trimmed', async () => {
    const calls: ShareConnectRequest[] = [];
    connectImpl = async (req) => {
      calls.push(req);
      return { ok: true, remembered: false };
    };
    const view = renderDialog();
    const address = view.getByLabelText('sharePath') as HTMLInputElement;
    fireEvent.change(address, { target: { value: 'photos-server\\Pictures' } });
    fireEvent.change(view.getByLabelText('shareUsername'), { target: { value: ' bob ' } });
    fireEvent.change(view.getByLabelText('sharePassword'), { target: { value: 'secret' } });
    fireEvent.click(view.getByRole('checkbox'));
    fireEvent.click((view.getByRole('button', { name: 'add' }) as HTMLButtonElement));
    await waitFor(() =>
      assert.deepEqual(added, [['Pictures', '\\\\photos-server\\Pictures']])
    );
    assert.deepEqual(calls, [
      {
        host: 'photos-server',
        share: 'Pictures',
        userName: 'bob',
        password: 'secret',
        remember: false,
        force: false,
      },
    ]);
  });

  it('explains a refused account and offers to drop the old sessions on 1219', async () => {
    const calls: ShareConnectRequest[] = [];
    connectImpl = async (req) => {
      calls.push(req);
      return { ok: false, code: calls.length === 1 ? 1219 : 1326 };
    };
    const view = renderDialog();
    fireEvent.change(view.getByLabelText('sharePath'), {
      target: { value: '\\\\OFFICE\\Docs' },
    });
    fireEvent.click((view.getByRole('button', { name: 'add' }) as HTMLButtonElement));
    await waitFor(() => view.getByText('shareErrSessionConflict'));
    const retry = view.getByRole('button', { name: 'networkRetryForce' });
    fireEvent.click(retry);
    await waitFor(() => view.getByText('shareErrCredentials'));
    assert.equal(view.queryByRole('button', { name: 'networkRetryForce' }), null);
    assert.deepEqual(
      calls.map((c) => c.force),
      [false, true]
    );
    assert.deepEqual(added, []);
  });

  it('shows the PowerShell diagnostic behind an unknown connection error', async () => {
    connectImpl = async () => ({
      ok: false,
      code: -1,
      message: 'Add-Type: ambiguous FILETIME reference',
    });
    const view = renderDialog();
    fireEvent.change(view.getByLabelText('sharePath'), {
      target: { value: '\\\\OFFICE\\Docs' },
    });
    fireEvent.click(view.getByRole('button', { name: 'add' }));
    await waitFor(() => view.getByText(/shareErrUnknown/));
    view.getByText(/ambiguous FILETIME reference/);
  });

  it('tells, as a notice, when Windows kept the credentials it already had for that computer', async () => {
    connectImpl = async () => ({
      ok: true,
      remembered: false,
      credentialConflict: 'OFFICE\\alice',
    });
    const notices: AppNotice[] = [];
    const unsubscribe = subscribeAppNotices((notice) => notices.push(notice));
    try {
      const view = renderDialog();
      fireEvent.change(view.getByLabelText('sharePath'), {
        target: { value: '\\\\OFFICE\\Docs' },
      });
      fireEvent.change(view.getByLabelText('shareUsername'), { target: { value: 'bob' } });
      fireEvent.change(view.getByLabelText('sharePassword'), { target: { value: 'secret' } });
      fireEvent.click(view.getByRole('button', { name: 'add' }));
      // Connected all the same: the location is added, nothing blocks —
      // the word about the untouched credentials goes out as an info notice.
      await waitFor(() => assert.deepEqual(added, [['Docs', '\\\\OFFICE\\Docs']]));
      await waitFor(() => assert.equal(notices.length, 1));
      assert.equal(notices[0].severity, 'info');
      assert.equal(notices[0].message, 'shareConnectCredentialConflict');
    } finally {
      unsubscribe();
    }
  });

  it('adds the location without a notice when the typed credentials were the ones used', async () => {
    const notices: AppNotice[] = [];
    const unsubscribe = subscribeAppNotices((notice) => notices.push(notice));
    try {
      const view = renderDialog();
      fireEvent.change(view.getByLabelText('sharePath'), {
        target: { value: '\\\\OFFICE\\Docs' },
      });
      fireEvent.click(view.getByRole('button', { name: 'add' }));
      await waitFor(() => assert.deepEqual(added, [['Docs', '\\\\OFFICE\\Docs']]));
      assert.deepEqual(notices, []);
    } finally {
      unsubscribe();
    }
  });

  it('signs in to the computer before listing shares it hides from anonymous users', async () => {
    const calls: ShareConnectRequest[] = [];
    const lists: string[] = [];
    listImpl = async (host) => {
      lists.push(host);
      return calls.length === 0
        ? { ok: false, code: 5, needsCredentials: true }
        : { ok: true, shares: [{ name: 'Secret', comment: '' }] };
    };
    connectImpl = async (req) => {
      calls.push(req);
      return { ok: true, remembered: true };
    };
    const view = renderDialog();
    fireEvent.change(view.getByLabelText('sharePath'), { target: { value: 'OFFICE\\' } });
    await waitFor(() => view.getByText('networkNeedsCredentials'));
    const list = (view.getByRole('button', { name: 'networkListShares' }) as HTMLButtonElement);
    assert.equal(list.disabled, true);

    fireEvent.change(view.getByLabelText('shareUsername'), { target: { value: 'bob' } });
    fireEvent.change(view.getByLabelText('sharePassword'), { target: { value: 'pw' } });
    fireEvent.click(list);
    await waitFor(() => view.getByText('Secret'));
    assert.deepEqual(calls, [
      { host: 'OFFICE', share: 'IPC$', userName: 'bob', password: 'pw', remember: true, force: false },
    ]);
    assert.deepEqual(lists, ['OFFICE', 'OFFICE']);
  });

  it('shows why a computer could not be listed and keeps going when discovery fails', async () => {
    hostsImpl = async () => {
      throw new Error('discovery failed');
    };
    listImpl = async () => ({ ok: false, code: 53, needsCredentials: false });
    const view = renderDialog();
    await waitFor(() => view.getByText('networkNoHosts'));
    fireEvent.change(view.getByLabelText('sharePath'), { target: { value: 'nowhere\\Docs' } });
    await waitFor(() => view.getByText('shareErrNotFound'));
  });

  it('renders nothing while closed', () => {
    const view = renderDialog(false);
    assert.equal(view.queryByRole('dialog'), null);
  });
});
