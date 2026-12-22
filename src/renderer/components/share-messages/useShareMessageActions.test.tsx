import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import type { ConfirmRequest } from '../ConfirmDialogProvider';
import type { WhaleLocation } from '../../../shared/ipc-types';
import {
  SHARE_MESSAGE_SCHEMA,
  type ShareDeleteRequest,
  type ShareIdentityRequest,
  type ShareMessage,
  type ShareMessagesView,
  type SharePostRequest,
  type ShareReadRequest,
} from '../../../shared/share-messages';
import type { useShareMessageActions } from './useShareMessageActions';

type Options = Parameters<typeof useShareMessageActions>[0];

const require_ = createRequire(__filename);
const { inject } = createModuleInjector(require_);
let hook: typeof import('./useShareMessageActions').useShareMessageActions;
let cleanupDom: (() => void) | undefined;

const location: WhaleLocation = {
  id: 'loc-1',
  name: 'Team',
  path: 'C:\\Users\\me\\Team',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const note: ShareMessage = {
  schema: SHARE_MESSAGE_SCHEMA,
  id: 'm1',
  author: 'bob',
  mentions: ['alice'],
  text: 'look',
  createdAt: '2026-12-18T08:00:00.000Z',
};

const posts: SharePostRequest[] = [];
const reads: ShareReadRequest[] = [];
const deletes: ShareDeleteRequest[] = [];
const identities: ShareIdentityRequest[] = [];
/** The questions asked before a delete, and what answers them (yes unless set). */
const confirmations: ConfirmRequest[] = [];
let confirmImpl: ((request: ConfirmRequest) => Promise<boolean>) | null = null;
/** What the changes were told of: that they went through, unless a test says else. */
let wentThrough = true;
/** The changes run, to know that one was asked for. */
let changes = 0;

/** Lets what a click set out land. */
async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function actions(over: Partial<Options> = {}) {
  const texts: string[] = [];
  const tabs: string[] = [];
  const rechooses: boolean[] = [];
  const view = renderHook(() =>
    hook({
      location,
      file: undefined,
      compact: false,
      change: async (call: () => Promise<ShareMessagesView>) => {
        changes += 1;
        await call();
        return wentThrough;
      },
      canSend: true,
      body: 'look',
      mentions: ['alice'],
      choice: '',
      setText: (text: string) => texts.push(text),
      setTab: (tab: string) => tabs.push(tab),
      setRechoose: (rechoose: boolean) => rechooses.push(rechoose),
      ...over,
    })
  );
  return { ...view, texts, tabs, rechooses };
}

beforeEach(() => {
  posts.length = 0;
  reads.length = 0;
  deletes.length = 0;
  identities.length = 0;
  confirmations.length = 0;
  confirmImpl = null;
  wentThrough = true;
  changes = 0;
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          msgDelete: 'Delete note',
          msgDeleteConfirm: 'Hidden only for you; permanently deleted when every participant deletes it.',
          delete: 'Delete',
        },
      },
    },
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      postShareMessage: async (request: SharePostRequest) => {
        posts.push(request);
        return {} as ShareMessagesView;
      },
      readShareMessages: async (request: ShareReadRequest) => {
        reads.push(request);
        return {} as ShareMessagesView;
      },
      deleteShareMessage: async (request: ShareDeleteRequest) => {
        deletes.push(request);
        return {} as ShareMessagesView;
      },
      setShareMessageIdentity: async (request: ShareIdentityRequest) => {
        identities.push(request);
        return {} as ShareMessagesView;
      },
    },
  });
  inject('-/components/ConfirmDialogProvider', {
    useConfirmOptional: () => (request: ConfirmRequest) => {
      confirmations.push(request);
      return confirmImpl === null ? Promise.resolve(true) : confirmImpl(request);
    },
  });
  ({ useShareMessageActions: hook } = await import('./useShareMessageActions'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useShareMessageActions', () => {
  it('posts the note, clears the field and opens the sent tab for it', async () => {
    const { result, texts, tabs } = actions();
    await act(async () => {
      await result.current.submit();
    });
    assert.deepEqual(posts, [
      { locationPath: location.path, text: 'look', mentions: ['alice'] },
    ]);
    assert.deepEqual(texts, ['']);
    assert.deepEqual(tabs, ['sent']);
  });

  it('a note about the file of the properties tray names the file and keeps the tab', async () => {
    const { result, tabs } = actions({ file: 'C:\\Users\\me\\Team\\a.txt', compact: true });
    await act(async () => {
      await result.current.submit();
    });
    assert.deepEqual(posts, [
      { locationPath: location.path, text: 'look', mentions: ['alice'], file: 'C:\\Users\\me\\Team\\a.txt' },
    ]);
    assert.deepEqual(tabs, []);
  });

  it('posts nothing that cannot be sent, and keeps the text of a note that did not go through', async () => {
    const blocked = actions({ canSend: false });
    await act(async () => {
      await blocked.result.current.submit();
    });
    assert.deepEqual(posts, []);
    assert.equal(changes, 0);
    cleanup();
    wentThrough = false;
    const failed = actions();
    await act(async () => {
      await failed.result.current.submit();
    });
    assert.equal(posts.length, 1, 'the note was tried');
    assert.deepEqual(failed.texts, [], 'the text stays to be sent again');
    assert.deepEqual(failed.tabs, []);
  });

  it('marks a note as read', () => {
    const { result } = actions();
    act(() => result.current.markRead('m1'));
    assert.deepEqual(reads, [{ locationPath: location.path, ids: ['m1'] }]);
  });

  it('asks before a note is deleted, and says what that means', async () => {
    let { result } = actions({ file: 'C:\\Users\\me\\Team\\a.txt' });
    confirmImpl = async () => false;
    act(() => result.current.remove(note));
    await settled();
    assert.deepEqual(deletes, [], 'a note is not deleted on a no');
    assert.equal(confirmations.length, 1);
    const asked = confirmations[0];
    assert.equal(asked.title, 'Delete note');
    assert.equal(asked.message, 'Hidden only for you; permanently deleted when every participant deletes it.');
    assert.equal(asked.confirmLabel, 'Delete');
    assert.equal(asked.danger, true);
    cleanup();
    confirmImpl = null;
    ({ result } = actions({ file: 'C:\\Users\\me\\Team\\a.txt' }));
    act(() => result.current.remove(note));
    await settled();
    assert.deepEqual(deletes, [
      { locationPath: location.path, id: 'm1', file: 'C:\\Users\\me\\Team\\a.txt' },
    ]);
  });

  it('chooses the account picked in the chooser, and only once one is', async () => {
    let view = actions({ choice: '' });
    await act(async () => {
      await view.result.current.choose();
    });
    assert.deepEqual(identities, []);
    cleanup();
    view = actions({ choice: 'carol' });
    await act(async () => {
      await view.result.current.choose();
    });
    assert.deepEqual(identities, [{ locationPath: location.path, name: 'carol' }]);
    assert.deepEqual(view.rechooses, [false], 'the chooser closes once the account is set');
  });

  it('keeps the chooser open when the account could not be set', async () => {
    wentThrough = false;
    const view = actions({ choice: 'carol' });
    await act(async () => {
      await view.result.current.choose();
    });
    assert.equal(identities.length, 1);
    assert.deepEqual(view.rechooses, []);
  });
});
