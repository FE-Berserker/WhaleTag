import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];

import type { WhaleLocation } from '../../../shared/ipc-types';
import {
  SHARE_MESSAGE_SCHEMA,
  type ShareMessage,
  type ShareMessagesView,
} from '../../../shared/share-messages';
import { SHARE_CHANGED_EVENT } from '../../domain/share-network';

const require_ = createRequire(__filename);
const { inject } = createModuleInjector(require_);
let hook: typeof import('./useShareMessagesView').useShareMessagesView;
let cleanupDom: (() => void) | undefined;

const location: WhaleLocation = {
  id: 'loc-1',
  name: 'Team',
  path: 'C:\\Users\\me\\Team',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function message(id: string, author: string, mentions: string[], file?: string): ShareMessage {
  return {
    schema: SHARE_MESSAGE_SCHEMA,
    id,
    author,
    mentions,
    text: `note ${id}`,
    createdAt: '2026-12-18T08:00:00.000Z',
    ...(file ? { file } : {}),
  };
}

function view(overrides: Partial<ShareMessagesView> = {}): ShareMessagesView {
  return {
    messages: [],
    participants: [
      { name: 'alice', role: 'owner' },
      { name: 'bob', role: 'member' },
    ],
    identity: 'bob',
    identityLocked: true,
    canWrite: true,
    readIds: [],
    ...overrides,
  };
}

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

/** What the share was asked for, in order. */
let asked: { locationPath: string; file?: string }[] = [];
/** What a read answers; replaced by a test that needs another answer. */
let reply: ShareMessagesView;
let failReads: Error | null = null;
/** While set, the first read answers only once the promise is released. */
let pendingFirst: Promise<ShareMessagesView> | null = null;

/** Lets what is on its way land. */
async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function stand(file: string | undefined) {
  return renderHook((props: { file: string | undefined }) => hook({ location, file: props.file }), {
    initialProps: { file },
  });
}

const changed = () =>
  act(() => {
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
  });

beforeEach(() => {
  asked = [];
  reply = view();
  failReads = null;
  pendingFirst = null;
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  inject('-/services/ipc-api', {
    ipcApi: {
      getShareMessages: (request: { locationPath: string; file?: string }) => {
        asked.push(request);
        if (asked.length === 1 && pendingFirst !== null) return pendingFirst;
        return failReads === null ? Promise.resolve(reply) : Promise.reject(failReads);
      },
    },
  });
  ({ useShareMessagesView: hook } = await import('./useShareMessagesView'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useShareMessagesView', () => {
  it('polls promptly and reads again as soon as the window becomes active', async () => {
    const originalSetInterval = window.setInterval;
    const originalClearInterval = window.clearInterval;
    let tick: (() => void) | null = null;
    let delay: number | undefined;
    window.setInterval = ((handler: TimerHandler, timeout?: number) => {
      if (typeof handler === 'function') tick = () => handler();
      delay = timeout;
      return 1;
    }) as typeof window.setInterval;
    window.clearInterval = (() => undefined) as typeof window.clearInterval;
    const rendered = stand(undefined);
    try {
      await settled();
      assert.equal(asked.length, 1);
      assert.equal(delay, 5_000, 'a shared note should appear within seconds, not half a minute');

      await act(async () => tick?.());
      assert.equal(asked.length, 2, 'the visible panel polls the share');
      await act(async () => {
        window.dispatchEvent(new window.Event('focus'));
      });
      assert.equal(asked.length, 3, 'returning to the window reads immediately');
      await act(async () => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      assert.equal(asked.length, 4, 'making the window visible also reads immediately');
    } finally {
      rendered.unmount();
      window.setInterval = originalSetInterval;
      window.clearInterval = originalClearInterval;
    }
  });

  it('coalesces window events during a read and finishes with the newest snapshot', async () => {
    const first = gate<ShareMessagesView>();
    pendingFirst = first.promise;
    const { result } = stand(undefined);
    act(() => {
      window.dispatchEvent(new window.Event('focus'));
      document.dispatchEvent(new window.Event('visibilitychange'));
    });
    assert.equal(asked.length, 1, 'window events do not start overlapping reads');

    reply = view({ messages: [message('newest', 'alice', [])] });
    await act(async () => {
      first.release(view({ messages: [message('old', 'alice', [])] }));
    });
    await settled();
    assert.equal(asked.length, 2, 'the events are made up by one fresh read');
    assert.equal(result.current.view, reply, 'the fresh snapshot is the one left on screen');
  });

  it('reads the share once the panel stands somewhere, and again when the share says it changed', async () => {
    const { result, rerender } = stand(undefined);
    assert.deepEqual(asked, [{ locationPath: location.path }]);
    assert.equal(result.current.view, null, 'nothing is shown before the first read');
    await settled();
    assert.equal(result.current.view, reply);
    changed();
    assert.equal(asked.length, 2, 'a change on the share is read');
    // Narrowed to a file, every read asks for that file.
    rerender({ file: 'C:\\Users\\me\\Team\\a.txt' });
    assert.deepEqual(asked[2], { locationPath: location.path, file: 'C:\\Users\\me\\Team\\a.txt' });
    assert.equal(result.current.error, null);
    assert.equal(result.current.busy, false);
  });

  it('sorts the messages into the three tabs, and counts the notes about a file', async () => {
    reply = view({
      messages: [
        message('m1', 'alice', ['bob'], 'a.txt'),
        message('m2', 'alice', ['bob'], 'a.txt'),
        message('m3', 'alice', ['carol']),
        message('m4', 'bob', ['alice']),
        message('m5', 'alice', []),
      ],
      readIds: ['m2'],
    });
    const { result } = stand(undefined);
    await settled();
    const ids = (messages: ShareMessage[]) => messages.map((m) => m.id);
    assert.deepEqual(ids(result.current.unread), ['m1', 'm5']);
    assert.deepEqual(ids(result.current.read), ['m2']);
    assert.deepEqual(ids(result.current.sent), ['m4']);
    assert.equal(result.current.about('a.txt'), 2, 'the notes about the file, read or not');
    assert.equal(result.current.about(undefined), 2, 'the notes about no file');
    assert.equal(result.current.identity, 'bob');
    assert.equal(result.current.mine(reply.messages[3]), true);
    assert.equal(result.current.mine(reply.messages[0]), false);
    assert.equal(result.current.deletable(reply.messages[3]), true, 'own notes may be deleted');
    assert.equal(result.current.canWriteMessages, true);
  });

  it('has nothing on the tabs before an account is chosen, and may write only where allowed', async () => {
    reply = view({ identity: null, canWrite: false });
    const { result } = stand(undefined);
    await settled();
    assert.equal(result.current.identity, null);
    assert.deepEqual(
      [result.current.unread, result.current.read, result.current.sent].map((tray) => tray.length),
      [0, 0, 0]
    );
    assert.equal(result.current.canWriteMessages, false);
  });

  it('starts no read while a change is on its way, and one follows once it has landed', async () => {
    const { result } = stand(undefined);
    await settled();
    const change = gate<ShareMessagesView>();
    let went: boolean | undefined;
    act(() => {
      void result.current.change(() => change.promise).then((yes) => {
        went = yes;
      });
    });
    assert.equal(result.current.busy, true);
    changed();
    assert.equal(asked.length, 1, 'no read starts while a change is on its way: it would see the old state');
    const after = view({ messages: [message('m1', 'bob', [])] });
    reply = after;
    await act(async () => {
      change.release(after);
    });
    assert.equal(went, true);
    assert.equal(result.current.busy, false);
    assert.equal(result.current.view, after, "the change's answer is the view");
    assert.equal(asked.length, 2, 'the read passed over is made up for once the change has landed');
  });

  it('shows nothing a read brought from before a change, and reads again after it', async () => {
    const first = gate<ShareMessagesView>();
    pendingFirst = first.promise;
    const { result } = stand(undefined);
    // The first read is still on its way when a change begins.
    const change = gate<ShareMessagesView>();
    act(() => {
      void result.current.change(() => change.promise);
    });
    const before = view({ messages: [message('old', 'alice', ['bob'])] });
    await act(async () => {
      first.release(before);
    });
    assert.equal(result.current.view, null, 'what a read brought from before the change is not shown');
    assert.equal(asked.length, 1, 'no read starts while the change is on its way');
    const after = view({ messages: [message('new', 'alice', ['bob'])] });
    reply = after;
    await act(async () => {
      change.release(after);
    });
    assert.equal(result.current.view, after);
    assert.equal(asked.length, 2, 'the state after the change was read once more');
  });

  it('gives an older answer way to a newer one', async () => {
    const { result } = stand(undefined);
    await settled();
    const older = gate<ShareMessagesView>();
    const newer = gate<ShareMessagesView>();
    act(() => {
      void result.current.change(() => older.promise);
    });
    act(() => {
      void result.current.change(() => newer.promise);
    });
    assert.equal(result.current.busy, true);
    const latest = view({ messages: [message('new', 'bob', [])] });
    reply = latest;
    const readsBefore = asked.length;
    await act(async () => {
      newer.release(latest);
    });
    assert.equal(result.current.view, latest);
    assert.equal(result.current.busy, true, 'the older change is still on its way');
    await act(async () => {
      older.release(view({ messages: [message('stale', 'bob', [])] }));
    });
    assert.equal(result.current.view, latest, "an older answer landing later is not the state");
    assert.equal(result.current.busy, false);
    assert.equal(asked.length, readsBefore + 1, 'the answer passed over is made up for by a read');
  });

  it('takes no answer for a place the panel has left, nor once it is gone', async () => {
    const { result, rerender, unmount } = stand(undefined);
    await settled();
    const change = gate<ShareMessagesView>();
    act(() => {
      void result.current.change(() => change.promise);
    });
    rerender({ file: 'C:\\Users\\me\\Team\\a.txt' });
    reply = view({ messages: [message('here', 'bob', [])] });
    await act(async () => {
      change.release(view({ messages: [message('there', 'bob', [])] }));
    });
    assert.deepEqual(
      result.current.sent.map((m) => m.id),
      ['here'],
      "the answer made for the other place is made up for by a read"
    );
    assert.deepEqual(asked[asked.length - 1], { locationPath: location.path, file: 'C:\\Users\\me\\Team\\a.txt' });
    const gone = gate<ShareMessagesView>();
    act(() => {
      void result.current.change(() => gone.promise);
    });
    unmount();
    await act(async () => {
      gone.release(view());
    });
    assert.equal(asked.length, 2, 'nothing is read for a panel that is gone');
  });

  it('clears a failed read with the next good one, and keeps a failed change until the next change', async () => {
    failReads = new Error('offline');
    const { result } = stand(undefined);
    await settled();
    // Read through a function: what an assertion found out stands for the rest
    // of the test otherwise, and the error changes after each of them.
    const error = () => result.current.error;
    assert.deepEqual(error(), { source: 'read', message: 'offline' });
    failReads = null;
    changed();
    await settled();
    assert.ok(error() === null, 'a good read clears a failed one');
    let went: boolean | undefined;
    await act(async () => {
      went = await result.current.change(async () => {
        throw new Error('denied');
      });
    });
    assert.equal(went, false);
    assert.deepEqual(error(), { source: 'write', message: 'denied' });
    changed();
    await settled();
    assert.equal(error()?.source, 'write', 'a good read does not clear a failed change');
    const fixed = view({ messages: [message('m1', 'bob', [])] });
    reply = fixed;
    await act(async () => {
      went = await result.current.change(async () => fixed);
    });
    assert.equal(went, true);
    assert.ok(error() === null, 'the next change clears it');
    assert.equal(result.current.view, fixed);
  });
});
