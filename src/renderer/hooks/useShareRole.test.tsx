import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
import type { ShareLocationRole } from '../../shared/win-share-types';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';

const require_ = createRequire(__filename);
const ipcPath = require_.resolve('-/services/ipc-api');
const savedIpcModule = require_.cache[ipcPath];
let useShareRole: typeof import('./useShareRole').useShareRole;
let cleanupDom: (() => void) | undefined;

let roleImpl: (path: string) => Promise<ShareLocationRole | null> = async () => null;
const asked: string[] = [];
const allowedRootsPath = require_.resolve('-/services/allowed-roots');
const hookPath = require_.resolve('./useShareRole');
const savedAllowedRootsModule = require_.cache[allowedRootsPath];

/**
 * Re-imports the hook against a `waitForAllowedRoots` the test settles by
 * hand — the registration Root's effect pushes — and hands back the original
 * module for `restore`.
 */
function holdRootRegistration(): {
  release: () => void;
  restore: () => void;
} {
  let release: () => void = () => undefined;
  require_.cache[allowedRootsPath] = {
    id: allowedRootsPath,
    filename: allowedRootsPath,
    loaded: true,
    exports: {
      waitForAllowedRoots: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
  delete require_.cache[hookPath];
  const savedHook = useShareRole;
  useShareRole =
    (require_(hookPath) as typeof import('./useShareRole')).useShareRole;
  return {
    release: () => release(),
    restore: () => {
      useShareRole = savedHook;
      delete require_.cache[hookPath];
      if (savedAllowedRootsModule) {
        require_.cache[allowedRootsPath] = savedAllowedRootsModule;
      } else {
        delete require_.cache[allowedRootsPath];
      }
    },
  };
}

/** Prints the role as text so the test can read it ("pending" = not known yet). */
function Probe({ path }: { path: string | null }) {
  const role = useShareRole(path);
  return (
    <div>{`${path}:${role === undefined ? 'pending' : role ? role.kind : 'none'}`}</div>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render, waitFor } = await import('@testing-library/react'));
  require_.cache[ipcPath] = {
    id: ipcPath,
    filename: ipcPath,
    loaded: true,
    exports: {
      ipcApi: {
        describeShareLocation: (path: string) => {
          asked.push(path);
          return roleImpl(path);
        },
      },
    },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
  ({ useShareRole } = await import('./useShareRole'));
});
afterEach(() => {
  cleanup();
  asked.length = 0;
  roleImpl = async () => null;
});
after(() => {
  cleanupDom?.();
  if (savedIpcModule) require_.cache[ipcPath] = savedIpcModule;
  else delete require_.cache[ipcPath];
});

describe('useShareRole', () => {
  it('asks about the current location only, and again when it changes', async () => {
    roleImpl = async (path) =>
      path === '/a' ? { kind: 'admin', folderPath: '/a/shared' } : null;
    const view = render(<Probe path="/a" />);
    await waitFor(() => view.getByText('/a:admin'));
    assert.deepEqual(asked, ['/a']);

    view.rerender(<Probe path="/a" />);
    assert.deepEqual(asked, ['/a']);

    view.rerender(<Probe path="/b" />);
    await waitFor(() => view.getByText('/b:none'));
    assert.deepEqual(asked, ['/a', '/b']);
  });

  it('asks nothing without a location', () => {
    const view = render(<Probe path={null} />);
    assert.equal(view.getByText('null:none'), view.container.firstChild);
    assert.deepEqual(asked, []);
  });

  it('asks again after sharing was applied, and not for a mere re-render', async () => {
    roleImpl = async () => null;
    const view = render(<Probe path="/a" />);
    await waitFor(() => assert.deepEqual(asked, ['/a']));
    view.rerender(<Probe path="/a" />);
    assert.deepEqual(asked, ['/a']);

    roleImpl = async () => ({ kind: 'member', descriptor: descriptor() });
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => view.getByText('/a:member'));
    assert.deepEqual(asked, ['/a', '/a']);
  });

  it('drops an answer that was on its way when sharing changed', async () => {
    let release: (role: ShareLocationRole | null) => void = () => undefined;
    roleImpl = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const view = render(<Probe path="/a" />);
    await waitFor(() => assert.deepEqual(asked, ['/a']));

    // Sharing is applied while the first question is still open: the late
    // "nothing here" must not overwrite the fresh answer.
    roleImpl = async () => ({ kind: 'admin', folderPath: '/a/shared' });
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => view.getByText('/a:admin'));
    assert.deepEqual(asked, ['/a', '/a']);

    release(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    view.getByText('/a:admin');
  });

  it('is pending, not "no share", until the answer for this location arrives', async () => {
    let release: (role: ShareLocationRole | null) => void = () => undefined;
    roleImpl = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const view = render(<Probe path="/a" />);
    // Before Windows has answered, a caller must not conclude "no share" and
    // drop, say, the workbench view the folder was left on.
    view.getByText('/a:pending');
    await waitFor(() => assert.deepEqual(asked, ['/a']));

    release(null);
    await waitFor(() => view.getByText('/a:none'));

    // Another location starts over: the previous location's answer is not
    // reused, and it is not "no share" either until its own answer lands.
    roleImpl = async () => ({ kind: 'admin', folderPath: '/a/shared' });
    view.rerender(<Probe path="/b" />);
    await waitFor(() => view.getByText('/b:admin'));
    roleImpl = () => new Promise(() => undefined);
    view.rerender(<Probe path="/c" />);
    view.getByText('/c:pending');
  });

  it('is pending again while a share change is being asked about, not the previous answer', async () => {
    roleImpl = async () => ({ kind: 'admin', folderPath: '/a/shared' });
    const view = render(<Probe path="/a" />);
    await waitFor(() => view.getByText('/a:admin'));

    // Sharing was applied: until Windows has answered again, the old "admin"
    // may be out of date and must not be relied on.
    roleImpl = () => new Promise(() => undefined);
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => view.getByText('/a:pending'));
    await waitFor(() => assert.deepEqual(asked, ['/a', '/a']));
    view.getByText('/a:pending');
  });

  it('keeps no answer once the location is gone, and asks anew when one returns', async () => {
    roleImpl = async () => ({ kind: 'admin', folderPath: '/a/shared' });
    const view = render(<Probe path="/a" />);
    await waitFor(() => view.getByText('/a:admin'));

    view.rerender(<Probe path={null} />);
    assert.equal(view.getByText('null:none'), view.container.firstChild);

    roleImpl = () => new Promise(() => undefined);
    view.rerender(<Probe path="/a" />);
    view.getByText('/a:pending');
    await waitFor(() => assert.deepEqual(asked, ['/a', '/a']));
  });

  it('asks only once the locations are registered with the main process', async () => {
    // At startup this effect runs before Root pushes the location roots, and
    // main refuses the question outright until then. That refusal would read
    // as "no share", and nothing asks again while the location stays.
    const roots = holdRootRegistration();
    try {
      roleImpl = async () => ({ kind: 'admin', folderPath: '/a/shared' });
      const view = render(<Probe path="/a" />);
      await new Promise((resolve) => setTimeout(resolve, 20));
      view.getByText('/a:pending');
      assert.deepEqual(asked, []);

      roots.release();
      await waitFor(() => view.getByText('/a:admin'));
      assert.deepEqual(asked, ['/a']);
    } finally {
      roots.restore();
    }
  });

  it('drops a question still waiting for the roots when the location changed', async () => {
    // The location switched while the roots were being registered: the old
    // question is not asked at all, let alone allowed to answer for the new one.
    const roots = holdRootRegistration();
    try {
      roleImpl = async (path) =>
        path === '/b' ? { kind: 'member', descriptor: descriptor() } : null;
      const view = render(<Probe path="/a" />);
      await new Promise((resolve) => setTimeout(resolve, 20));
      view.rerender(<Probe path="/b" />);
      view.getByText('/b:pending');

      roots.release();
      await waitFor(() => view.getByText('/b:member'));
      assert.deepEqual(asked, ['/b']);
    } finally {
      roots.restore();
    }
  });

  it('keeps null when the location cannot be described', async () => {
    roleImpl = async () => {
      throw new Error('offline');
    };
    const view = render(<Probe path="/a" />);
    await waitFor(() => assert.deepEqual(asked, ['/a']));
    await waitFor(() => view.getByText('/a:none'));
  });
});

function descriptor() {
  return {
    schema: 'whaletag-share/1' as const,
    shareName: 'Docs',
    computerName: 'OFFICE',
    address: '\\\\OFFICE\\Docs',
    owner: 'alice',
    users: ['bob'],
    createdAt: '2024-01-02T03:04:05.000Z',
    updatedAt: '2024-01-02T03:04:05.000Z',
  };
}
