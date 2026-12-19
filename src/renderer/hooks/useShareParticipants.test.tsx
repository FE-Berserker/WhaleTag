import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { WhaleLocation } from '../../shared/ipc-types';
import type { ShareLocationRole } from '../../shared/win-share-types';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];

const require_ = createRequire(__filename);
const savedModules = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let useShareParticipants: typeof import('./useShareParticipants').useShareParticipants;

const team: WhaleLocation = {
  id: 'loc-1',
  name: 'Team',
  path: 'C:\\Users\\me\\Team',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const users = [
  { name: 'alice', role: 'owner' },
  { name: 'bob', role: 'member' },
];

/** What Windows answers about the location; a throwing function stands for a failure. */
let role: ShareLocationRole | null | (() => never);
/** Whether reading the share fails while set. */
let readFails: boolean;
const asked: string[] = [];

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

function Probe({ location }: { location: WhaleLocation | null }) {
  const found = useShareParticipants(location);
  return <span data-testid="names">{found.map((user) => user.name).join(',')}</span>;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render, waitFor } = await import('@testing-library/react'));
  inject('-/services/ipc-api', {
    ipcApi: {
      describeShareLocation: async (path: string) => {
        asked.push(`role ${path}`);
        return typeof role === 'function' ? role() : role;
      },
      getShareMessages: async (request: { locationPath: string }) => {
        asked.push(`users ${request.locationPath}`);
        if (readFails) throw new Error('offline');
        return { messages: [], participants: users, identity: 'bob', identityLocked: true, canWrite: true, readIds: [] };
      },
    },
  });
  useShareParticipants = (await import('./useShareParticipants')).useShareParticipants;
});

afterEach(() => {
  cleanup();
  role = null;
  readFails = false;
  asked.length = 0;
});

after(() => {
  cleanupDom?.();
  for (const [id, original] of savedModules) {
    if (original) require_.cache[id] = original;
    else delete require_.cache[id];
  }
});

describe('useShareParticipants', () => {
  it('has no chips without a location, and asks nothing', async () => {
    render(<Probe location={null} />);
    await waitFor(() => assert.equal(asked.length, 0));
  });

  it('has no chips for an ordinary location, and never reads its messages', async () => {
    render(<Probe location={team} />);
    await waitFor(() => assert.deepEqual(asked, [`role ${team.path}`]));
  });

  it('lists the accounts of the share the location takes part in', async () => {
    role = { kind: 'admin', folderPath: team.path };
    const screen = render(<Probe location={team} />);
    await waitFor(() => assert.equal(screen.getByTestId('names').textContent, 'alice,bob'));
    assert.deepEqual(asked, [`role ${team.path}`, `users ${team.path}`]);
  });

  it('asks again when sharing changes', async () => {
    role = { kind: 'admin', folderPath: team.path };
    render(<Probe location={team} />);
    await waitFor(() => assert.equal(asked.length, 2));
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => assert.equal(asked.length, 4));
  });

  it('has no chips while Windows cannot say, or the share cannot be read', async () => {
    role = () => {
      throw new Error('offline');
    };
    const failed = render(<Probe location={team} />);
    await waitFor(() => assert.equal(asked.length, 1));
    assert.equal(failed.getByTestId('names').textContent, '');

    cleanup();
    role = { kind: 'admin', folderPath: team.path };
    readFails = true;
    const unread = render(<Probe location={team} />);
    await waitFor(() => assert.equal(asked.length, 3));
    assert.equal(unread.getByTestId('names').textContent, '');
  });
});
