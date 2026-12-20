import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import { createModuleInjector } from '../test-support/module-cache';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let within: TestingLibrary['within'];
let act: TestingLibrary['act'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { DndProvider, useDrag } from 'react-dnd';

import type { ConfirmRequest } from './ConfirmDialogProvider';
import type { DirEntry, WhaleLocation } from '../../shared/ipc-types';
import {
  SHARE_MESSAGE_SCHEMA,
  type ShareDeleteRequest,
  type ShareIdentityRequest,
  type ShareMessage,
  type ShareMessagesView,
  type SharePostRequest,
  type ShareReadRequest,
} from '../../shared/share-messages';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';
import { DND_TYPE_TAG, type TagDragItem } from '-/services/dnd';
import { beginDrag, DrivenBackend, drivenBackend, type DragDropManager } from '-/services/dnd-testing';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
let ShareMessages: typeof import('./ShareMessages').default;
let cleanupDom: (() => void) | undefined;

const location: WhaleLocation = {
  id: 'loc-1',
  name: 'Team',
  path: 'C:\\Users\\me\\Team',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const participants = [
  { name: 'alice', role: 'owner' } as const,
  { name: 'bob', role: 'member' } as const,
  { name: 'carol', role: 'member' } as const,
];

function message(
  id: string,
  author: string,
  mentions: string[],
  text: string,
  extra: Partial<ShareMessage> = {}
): ShareMessage {
  return {
    schema: SHARE_MESSAGE_SCHEMA,
    id,
    author,
    mentions,
    text,
    createdAt: '2026-12-18T08:00:00.000Z',
    ...extra,
  };
}

function view(overrides: Partial<ShareMessagesView> = {}): ShareMessagesView {
  return {
    messages: [],
    participants,
    identity: 'bob',
    identityLocked: true,
    canWrite: true,
    readIds: [],
    ...overrides,
  };
}

/** A file as a folder's listing tells of it. */
function held(path: string): DirEntry {
  return {
    name: path.slice(path.lastIndexOf('\\') + 1),
    path,
    isDirectory: false,
    isFile: true,
    size: 10,
    modified: '2026-12-18T07:00:00.000Z',
    extension: 'txt',
  };
}

let getImpl: (request: { locationPath: string; file?: string }) => Promise<ShareMessagesView>;
/** The reads of the share, to know when one asked for came back. */
let gets = 0;
/** While set, a change on the share answers only once the promise it returns is released. */
let changeGate: (
  | ((request: { locationPath: string; file?: string; ids?: string[] }) => Promise<void> | null)
  | null) = null;
/** What a change answers with: the view it started from, plus what it changed. */
let reply: ShareMessagesView;
const posts: SharePostRequest[] = [];
const reads: ShareReadRequest[] = [];
const deletes: ShareDeleteRequest[] = [];
/** A failed delete while set. */
let deleteError: Error | null = null;
/** The questions asked before a delete, and what answers them (yes unless set). */
const confirmations: ConfirmRequest[] = [];
let confirmImpl: ((req: ConfirmRequest) => Promise<boolean>) | null = null;
const identities: ShareIdentityRequest[] = [];
const opened: string[] = [];
/** The folders whose entries were asked for, to find a message's file. */
const listed: string[] = [];
/** What the folder holds; a file left out of it counts as gone. */
let entries: DirEntry[] = [];
/** A folder whose listing fails while it is set. */
let failing: string | null = null;
/** Forgets the listings held for the boards; every test starts with none. */
let forgetListings: () => void;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    // Keys stand for their texts, except the two that are filled in.
    resources: {
      en: {
        translation: {
          msgError: 'Messages: {{message}}',
          msgFileMessages_one: 'One message about this file',
          msgFileMessages_other: '{{count}} messages about this file',
          msgMoreNotes_one: 'One more message',
          msgMoreNotes_other: '{{count}} more messages',
          msgMoreCards: 'Show more ({{count}} more files)',
        },
      },
    },
  });
  reply = view();
  getImpl = async () => reply;
  // A file's size goes through the app's formatter, which carries the app's
  // i18n bundle: keep the bare instance of this file.
  inject('-/i18n', { __esModule: true, default: i18next });
    inject('-/services/ipc-api', {
    ipcApi: {
      getShareMessages: (request: { locationPath: string; file?: string }) => {
        gets += 1;
        return getImpl(request);
      },
      postShareMessage: (request: SharePostRequest) => {
        posts.push(request);
        const gate = changeGate?.(request) ?? null;
        return gate ? gate.then(() => view()) : Promise.resolve(view());
      },
      readShareMessages: async (request: ShareReadRequest) => {
        reads.push(request);
        const answer = { ...reply, readIds: [...reply.readIds, ...request.ids] };
        const gate = changeGate?.(request) ?? null;
        if (gate) await gate;
        return answer;
      },
      deleteShareMessage: async (request: ShareDeleteRequest) => {
        deletes.push(request);
        if (deleteError) throw deleteError;
        return { ...reply, messages: reply.messages.filter((m) => m.id !== request.id) };
      },
      setShareMessageIdentity: async (request: ShareIdentityRequest) => {
        identities.push(request);
        return view({ identity: request.name });
      },
      listDirectory: async (dir: string): Promise<DirEntry[]> => {
        listed.push(dir);
        if (dir === failing) throw new Error('denied');
        return entries;
      },
      openNative: async (path: string) => {
        opened.push(path);
      },
    },
  });
  inject('-/components/ConfirmDialogProvider', {
    useConfirmOptional: () => (req: ConfirmRequest) => {
      confirmations.push(req);
      return confirmImpl ? confirmImpl(req) : Promise.resolve(true);
    },
  });
  forgetListings = (await import('-/services/share-listing-cache')).forgetListings;
  ShareMessages = (await import('./ShareMessages')).default;
});

afterEach(() => {
  cleanup();
  forgetListings();
  reply = view();
  getImpl = async () => reply;
  changeGate = null;
  gets = 0;
  posts.length = 0;
  reads.length = 0;
  deletes.length = 0;
  deleteError = null;
  confirmations.length = 0;
  confirmImpl = null;
  identities.length = 0;
  opened.length = 0;
  listed.length = 0;
  entries = [];
  failing = null;
});

after(() => {
  cleanupDom?.();
  restoreInjectedModules();
});

function panelElement(props: Partial<ComponentProps<typeof ShareMessages>> = {}) {
  return (
    <I18nextProvider i18n={i18next}>
      <DndProvider backend={drivenBackend}>
        <ShareMessages location={location} {...props} />
      </DndProvider>
    </I18nextProvider>
  );
}

function renderPanel(props: Partial<ComponentProps<typeof ShareMessages>> = {}) {
  return render(panelElement(props));
}

describe('ShareMessages', () => {
  it('lists what is for this account on the unread tab and moves a message to read', async () => {
    const asked: { locationPath: string; file?: string }[] = [];
    const forBob = message('m-1', 'alice', ['bob'], 'first for bob');
    const read = message('m-2', 'carol', ['bob'], 'already read');
    const forCarol = message('m-3', 'alice', ['carol'], 'not for bob');
    reply = view({ messages: [forBob, read, forCarol], readIds: ['m-2'] });
    getImpl = async (request) => {
      asked.push(request);
      return reply;
    };
    const screen = renderPanel();
    await screen.findByText('first for bob');
    assert.deepEqual(asked, [{ locationPath: 'C:\\Users\\me\\Team' }]);
    screen.getByText('msgTitle');
    screen.getByText('msgPostingAs');
    screen.getByText('alice');
    // The unread tab shows one message and counts it.
    assert.equal(screen.getAllByTestId('share-message-read').length, 1);
    assert.equal(screen.queryByText('already read'), null);
    assert.equal(screen.queryByText('not for bob'), null);

    fireEvent.click(screen.getByTestId('share-message-read'));
    await waitFor(() => assert.equal(reads.length, 1));
    assert.deepEqual(reads[0], { locationPath: 'C:\\Users\\me\\Team', ids: ['m-1'] });
    // The answer already says it was read.
    await waitFor(() => assert.equal(screen.queryByText('first for bob'), null));
    screen.getByText('msgUnreadEmpty');

    fireEvent.click(screen.getByText('msgTabRead'));
    screen.getByText('already read');
    screen.getByText('first for bob');
    assert.equal(screen.queryByText('msgUnreadEmpty'), null);
  });

  it("lists this account's own messages on the sent tab and on no other, with nothing to mark as read", async () => {
    const forBob = message('m-1', 'alice', ['bob'], 'first for bob');
    const own = message('m-2', 'Bob', ['alice'], 'mine to alice');
    const ownToAll = message('m-3', 'bob', [], 'mine to all');
    const forCarol = message('m-4', 'alice', ['carol'], 'not for bob');
    reply = view({ messages: [forBob, own, ownToAll, forCarol] });
    const screen = renderPanel();
    await screen.findByText('first for bob');
    // Neither on the unread tab nor on the read tab.
    assert.equal(screen.queryByText('mine to alice'), null);
    assert.equal(screen.queryByText('mine to all'), null);
    fireEvent.click(screen.getByText('msgTabRead'));
    assert.equal(screen.queryByText('mine to alice'), null);
    assert.equal(screen.queryByText('mine to all'), null);

    fireEvent.click(screen.getByText('msgTabSent'));
    screen.getByText('mine to alice');
    screen.getByText('mine to all');
    assert.equal(screen.queryByText('first for bob'), null);
    assert.equal(screen.queryByText('not for bob'), null);
    // The notes are this account's own, whatever the case of its name, and none is to mark as read.
    assert.equal(screen.getAllByText('msgMe').length, 2);
    assert.equal(screen.queryByTestId('share-message-read'), null);
    // This computer shares the folder: the own notes may be deleted here as on any tab.
    assert.equal(screen.getAllByTestId('share-message-delete').length, 2);

    // Back on the unread tab the sent ones are gone again.
    fireEvent.click(screen.getByText('msgTabUnread'));
    screen.getByText('first for bob');
    assert.equal(screen.queryByText('mine to alice'), null);
  });

  it('opens the sent tab for a note sent from here, and lists it there once the share says so', async () => {
    const unread = message('m-0', 'alice', ['bob'], 'an unread one');
    const own = message('m-1', 'bob', ['alice'], 'please look at it');
    reply = view({ messages: [unread] });
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    await screen.findByText('an unread one');
    fireEvent.change(input, { target: { value: '@Alice please look at it' } });
    fireEvent.click(screen.getByTestId('share-message-send'));
    await waitFor(() => assert.equal(posts.length, 1));
    // The answer of the change holds nothing yet: the sent tab is open and says so,
    // and the unread note is not on it.
    await screen.findByText('msgSentEmpty');
    assert.equal(screen.getByText('msgTabSent').closest('[role="tab"]')?.getAttribute('aria-selected'), 'true');
    assert.equal(screen.queryByText('an unread one'), null);

    // A read that brings the note shows it where the sender looks for it.
    reply = view({ messages: [unread, own] });
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await screen.findByText(own.text);
    assert.equal(screen.queryByText('an unread one'), null);
    fireEvent.click(screen.getByText('msgTabUnread'));
    screen.getByText('an unread one');
    assert.equal(screen.queryByText(own.text), null);
  });

  it('posts a message with the @names it addresses and clears the field', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, true);
    fireEvent.change(input, { target: { value: '@Alice please look at report.docx' } });
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, false);
    fireEvent.click(screen.getByTestId('share-message-send'));
    await waitFor(() => assert.equal(posts.length, 1));
    assert.deepEqual(posts[0], {
      locationPath: 'C:\\Users\\me\\Team',
      text: '@Alice please look at report.docx',
      mentions: ['alice'],
    });
    await waitFor(() => assert.equal(input.value, ''));
  });

  it('refuses a message that addresses somebody not in the share', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@dave hello' } });
    screen.getByText('msgUnknownMention');
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, true);
  });

  it('keeps send off until somebody else is addressed, and says so', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'hello everyone' } });
    screen.getByText('msgNeedMention');
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, true);
    // The sender's own name addresses nobody else.
    fireEvent.change(input, { target: { value: '@bob note to self' } });
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, true);
    fireEvent.change(input, { target: { value: '@bob @alice hello everyone' } });
    assert.equal(screen.queryByText('msgNeedMention'), null);
    assert.equal((screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, false);
  });

  it('inserts @name from the button at the caret', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'hey' } });
    input.setSelectionRange(3, 3);
    fireEvent.click(screen.getByTestId('share-message-mention'));
    fireEvent.click(await screen.findByText('carol'));
    assert.equal(input.value, 'hey @carol ');
    // The field keeps the caret at the end of the name, ready for what comes after it.
    const focused = () => document.activeElement;
    await waitFor(() =>
      assert.ok(
        focused() === input,
        `the field is not focused: ${focused()?.tagName} .${focused()?.getAttribute('class')} [${focused()?.getAttribute('data-testid')}]`
      )
    );
    assert.ok(input.selectionStart === 11, `caret at ${input.selectionStart}`);
    // Nobody addresses themselves.
    assert.equal(screen.queryByText('bob'), null);
  });

  it('offers the other accounts as soon as @ is typed, and completes with Enter', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    const names = () => screen.getAllByTestId('share-message-candidate').map((el) => el.textContent);
    assert.equal(screen.queryByTestId('share-message-candidate'), null);

    fireEvent.change(input, { target: { value: 'hey @' } });
    await screen.findAllByTestId('share-message-candidate');
    // Everybody else, in alphabetical order.
    assert.deepEqual(names(), ['alice', 'carol']);
    assert.equal(screen.getByRole('listbox', { name: 'msgMentionList' }) !== null, true);

    // Walking down highlights carol; Enter completes with her, the caret behind the space.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    assert.equal(screen.getAllByTestId('share-message-candidate')[1].getAttribute('aria-selected'), 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    assert.equal(input.value, 'hey @carol ');
    assert.equal(input.selectionStart, 11);
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
    // Nothing was posted by it.
    assert.equal(posts.length, 0);
  });

  it('a click on a candidate survives a host that takes focus on mouse down', async () => {
    // The file list under the panel focuses itself on any mouse down that
    // reaches it; the list is a portal, so React would still bubble to it.
    const thief = document.createElement('div');
    thief.tabIndex = -1;
    document.body.appendChild(thief);
    const screen = render(<div onMouseDown={() => thief.focus()}>{panelElement()}</div>);
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    input.focus();
    assert.equal(document.activeElement, input);

    fireEvent.change(input, { target: { value: '@al' } });
    const candidate = await screen.findByTestId('share-message-candidate');
    // A real click: mouse down, mouse up, then click on the same element.
    fireEvent.mouseDown(candidate);
    assert.equal(
      document.activeElement === input,
      true,
      'the field keeps the focus while a candidate is pressed'
    );
    fireEvent.mouseUp(candidate);
    fireEvent.click(candidate);
    assert.equal(input.value, '@alice ');
    assert.equal(document.activeElement, input);
    thief.remove();
  });

  it('narrows the list to what is typed behind the @, and a click or Tab completes', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    const names = () => screen.getAllByTestId('share-message-candidate').map((el) => el.textContent);

    fireEvent.change(input, { target: { value: '@a' } });
    await screen.findAllByTestId('share-message-candidate');
    // Those beginning with it first, then those with it inside.
    assert.deepEqual(names(), ['alice', 'carol']);
    fireEvent.change(input, { target: { value: '@al' } });
    assert.deepEqual(names(), ['alice']);
    fireEvent.change(input, { target: { value: '@ca' } });
    assert.deepEqual(names(), ['carol']);
    fireEvent.click(screen.getByTestId('share-message-candidate'));
    assert.equal(input.value, '@carol ');

    fireEvent.change(input, { target: { value: '@carol @' } });
    await screen.findAllByTestId('share-message-candidate');
    // From the first, up wraps around to the last.
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Tab' });
    assert.equal(input.value, '@carol @carol ');
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
  });

  it('keeps the list closed after Escape while the mention is typed on, and offers nobody inside a word', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: '@' } });
    await screen.findAllByTestId('share-message-candidate');
    fireEvent.keyDown(input, { key: 'Escape' });
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
    fireEvent.change(input, { target: { value: '@al' } });
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
    // The field left: whatever is typed afterwards starts over.
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: 'hey @al' } });
    await screen.findAllByTestId('share-message-candidate');
    fireEvent.blur(input);
    assert.equal(screen.queryByTestId('share-message-candidate'), null);

    // An @ inside a word or an e-mail address offers nobody.
    fireEvent.change(input, { target: { value: 'mail me@al' } });
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
    fireEvent.change(input, { target: { value: 'me@a.com ' } });
    assert.equal(screen.queryByTestId('share-message-candidate'), null);
  });

  it('asks which account this is on somebody else\'s share before showing the messages', async () => {
    getImpl = async () =>
      view({
        identity: null,
        identityLocked: false,
        messages: [message('m-1', 'alice', ['bob'], 'for bob')],
      });
    const screen = renderPanel();
    await screen.findByText('msgChooseHint');
    assert.equal(screen.queryByTestId('share-message-input'), null);
    assert.equal(screen.queryByTestId('share-message-tabs'), null);
    fireEvent.mouseDown(within(screen.getByTestId('share-message-identity')).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'carol' }));
    fireEvent.click(screen.getByText('msgChooseConfirm'));
    await waitFor(() => assert.deepEqual(identities, [{ locationPath: 'C:\\Users\\me\\Team', name: 'carol' }]));
    await screen.findByTestId('share-message-input');
    // The answer names carol: the chooser is gone and the tabs are up.
    await waitFor(() => assert.equal(screen.queryByText('msgChooseHint'), null));
    screen.getByTestId('share-message-tabs');
  });

  it('lets an account that may only read see the messages but not write', async () => {
    getImpl = async () =>
      view({ canWrite: false, messages: [message('m-1', 'alice', ['bob'], 'read only')] });
    const screen = renderPanel();
    await screen.findByText('read only');
    screen.getByText('msgReadOnly');
    assert.equal(screen.queryByTestId('share-message-input'), null);
  });

  it('lets the account be changed on somebody else\'s share, and cancelled', async () => {
    getImpl = async () => view({ identity: 'carol', identityLocked: false });
    const screen = renderPanel();
    fireEvent.click(await screen.findByTestId('share-message-identity-chip'));
    screen.getByText('msgChooseHint');
    fireEvent.click(screen.getByText('cancel'));
    await waitFor(() => assert.equal(screen.queryByText('msgChooseHint'), null));
    assert.equal(identities.length, 0);
    fireEvent.click(screen.getByTestId('share-message-identity-chip'));
    fireEvent.mouseDown(within(screen.getByTestId('share-message-identity')).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'bob' }));
    fireEvent.click(screen.getByText('msgChooseConfirm'));
    await waitFor(() =>
      assert.deepEqual(identities, [{ locationPath: 'C:\\Users\\me\\Team', name: 'bob' }])
    );
  });

  it('keeps the account fixed where this computer shares the folder', async () => {
    const screen = renderPanel();
    // identityLocked by default: the chip is a label, not a control.
    const chip = await screen.findByTestId('share-message-identity-chip');
    assert.equal(chip.getAttribute('role'), null);
  });

  it('shows, in the properties tray, every message about the one file and posts with that file', async () => {
    const file = 'C:\\Users\\me\\Team\\docs\\a.txt';
    const asked: { locationPath: string; file?: string }[] = [];
    getImpl = async (request) => {
      asked.push(request);
      return view({
        messages: [message('m-1', 'alice', ['carol'], 'about a.txt', { file: 'docs\\a.txt' })],
      });
    };
    const screen = renderPanel({ file, shareRoot: 'C:\\Users\\me\\Team' });
    await screen.findByText('about a.txt');
    assert.deepEqual(asked, [{ locationPath: 'C:\\Users\\me\\Team', file }]);
    assert.equal(screen.queryByTestId('share-message-tabs'), null);
    assert.equal(screen.queryByText('msgTitle'), null);
    assert.equal(screen.queryByTestId('share-message-read'), null);

    fireEvent.change(screen.getByTestId('share-message-input'), { target: { value: '@alice done' } });
    fireEvent.click(screen.getByTestId('share-message-send'));
    await waitFor(() => assert.equal(posts.length, 1));
    assert.deepEqual(posts[0], {
      locationPath: 'C:\\Users\\me\\Team',
      file,
      text: '@alice done',
      mentions: ['alice'],
    });
  });

  it('groups the messages under their file: one card with as many notes, to open or to show in the list', async () => {
    reply = view({
      messages: [
        message('m-1', 'alice', ['bob'], 'look here', { file: 'docs\\a.txt' }),
        message('m-2', 'carol', ['bob'], 'and again', { file: 'docs\\a.txt' }),
        message('m-3', 'alice', ['bob'], 'no file in this one'),
        message('m-4', 'carol', ['bob'], 'gone with this', { file: 'docs\\gone.txt' }),
        // About the same file, but meant for somebody else, and the own note.
        message('m-5', 'alice', ['carol'], 'not for this account', { file: 'docs\\a.txt' }),
        message('m-6', 'bob', ['alice'], 'the own note', { file: 'docs\\a.txt' }),
      ],
    });
    entries = [
      {
        name: 'a.txt',
        path: 'C:\\Users\\me\\Team\\docs\\a.txt',
        isDirectory: false,
        isFile: true,
        size: 2048,
        modified: '2026-12-18T07:00:00.000Z',
        extension: 'txt',
      },
    ];
    const shown: string[] = [];
    const screen = renderPanel({
      shareRoot: 'C:\\Users\\me\\Team',
      onShowInList: (path) => shown.push(path),
    });
    const cards = await screen.findByTestId('share-message-groups');
    const [a, none, gone] = await within(cards).findAllByTestId('share-message-group');
    // Two messages about one file: one card, two notes on it.
    await within(a).findByText('a.txt');
    assert.equal(within(a).getAllByTestId('share-message-item').length, 2);
    within(a).getByText('look here');
    within(a).getByText('and again');
    // The count is of what this account is shown: the own note counts, it is on the sent tab.
    within(a).getByText('3 messages about this file');
    // Both files lie in one folder, asked for once.
    assert.deepEqual(listed, ['C:\\Users\\me\\Team\\docs']);
    // Messages about no file: a card of their own.
    within(none).getByText('msgNoFileGroup');
    assert.equal(within(none).getAllByTestId('share-message-item').length, 1);
    assert.equal(within(none).queryByTestId('share-message-open'), null);
    // A file that is gone: said so, and nothing to open.
    await within(gone).findByText('msgFileMissing');
    assert.equal(within(gone).queryByTestId('share-message-open'), null);
    assert.equal(within(gone).queryByTestId('share-message-show'), null);

    fireEvent.click(within(a).getByTestId('share-message-open'));
    await waitFor(() => assert.deepEqual(opened, ['C:\\Users\\me\\Team\\docs\\a.txt']));
    fireEvent.click(within(a).getByTestId('share-message-show'));
    assert.deepEqual(shown, ['C:\\Users\\me\\Team\\docs\\a.txt']);

    // Marking as read takes the note off the card, which stays with the other note.
    fireEvent.click(within(a).getAllByTestId('share-message-read')[0]);
    await waitFor(() => assert.equal(within(a).getAllByTestId('share-message-item').length, 1));
    within(a).getByText('and again');
  });

  it('reads every folder once and all at once, and nothing more for a board mounted again', async () => {
    const about = [
      message('m-1', 'alice', ['bob'], 'one', { file: 'docs\\a.txt' }),
      message('m-2', 'carol', ['bob'], 'two', { file: 'pics\\b.txt' }),
      message('m-3', 'alice', ['bob'], 'three', { file: 'c.md' }),
    ];
    reply = view({ messages: about });
    entries = [held('C:\\Users\\me\\Team\\docs\\a.txt'), held('C:\\Users\\me\\Team\\pics\\b.txt'), held('C:\\Users\\me\\Team\\c.md')];
    const first = renderPanel({ shareRoot: 'C:\\Users\\me\\Team' });
    await first.findByText('c.md');
    assert.deepEqual([...listed].sort(), [
      'C:\\Users\\me\\Team',
      'C:\\Users\\me\\Team\\docs',
      'C:\\Users\\me\\Team\\pics',
    ]);

    // The share read again, as it is every half minute: the listings are
    // young, so they are taken as they were read.
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await waitFor(() => assert.equal(gets, 2));
    await first.findByText('c.md');
    assert.equal(listed.length, 3);

    // Another board, as on the other tab or on coming back to the view: the
    // files show off the held listings at once — no placeholder, no read.
    first.unmount();
    const second = renderPanel({ shareRoot: 'C:\\Users\\me\\Team' });
    const cards = await second.findByTestId('share-message-groups');
    assert.equal(cards.querySelector('.MuiSkeleton-root'), null);
    within(cards).getByText('a.txt');
    within(cards).getByText('b.txt');
    assert.equal(listed.length, 3);
  });

  it('says on its cards which folder could not be read, and leaves the other cards be', async () => {
    reply = view({
      messages: [
        message('m-1', 'alice', ['bob'], 'one', { file: 'docs\\a.txt' }),
        message('m-2', 'carol', ['bob'], 'two', { file: 'pics\\b.png' }),
      ],
    });
    entries = [held('C:\\Users\\me\\Team\\docs\\a.txt')];
    failing = 'C:\\Users\\me\\Team\\pics';
    const screen = renderPanel({ shareRoot: 'C:\\Users\\me\\Team' });
    const cards = await screen.findByTestId('share-message-groups');
    const [a, b] = await within(cards).findAllByTestId('share-message-group');
    await within(b).findByText('Messages: denied');
    within(a).getByText('a.txt');
    assert.equal(within(a).queryByText('Messages: denied'), null);
    assert.equal(within(b).queryByTestId('share-message-open'), null);
  });

  it('offers no way to a message file that leaves the shared folder, and asks for no folder', async () => {
    // The stored messages are checked before they get here; should one slip
    // through all the same, nothing on its card leads out of the share.
    reply = view({
      messages: [
        message('m-1', 'carol', ['bob'], 'climbs out', { file: '..\\Secret\\plan.txt' }),
        message('m-2', 'carol', ['bob'], 'climbs back in', { file: '..\\Team\\docs\\plan.txt' }),
        message('m-3', 'carol', ['bob'], 'names a drive', { file: 'D:\\elsewhere\\plan.txt' }),
      ],
    });
    const shown: string[] = [];
    const screen = renderPanel({
      shareRoot: 'C:\\Users\\me\\Team',
      onShowInList: (path) => shown.push(path),
    });
    const cards = await screen.findByTestId('share-message-groups');
    const groups = await within(cards).findAllByTestId('share-message-group');
    assert.equal(groups.length, 3);
    for (const card of groups) {
      await within(card).findByText('msgFileMissing');
      assert.equal(within(card).queryByTestId('share-message-open'), null);
      assert.equal(within(card).queryByTestId('share-message-show'), null);
    }
    assert.deepEqual(listed, []);
    assert.deepEqual(opened, []);
    assert.deepEqual(shown, []);
  });

  it('has no card while there is no message', async () => {
    const screen = renderPanel({ shareRoot: 'C:\\Users\\me\\Team' });
    await screen.findByText('msgUnreadEmpty');
    assert.equal(screen.queryByTestId('share-message-groups'), null);
  });

  it('shows why the share could not be read', async () => {
    let screen = renderPanel();
    await screen.findByTestId('share-message-input');

    cleanup();
    getImpl = async () => {
      throw new Error('share offline');
    };
    screen = renderPanel();
    // The reason itself is on screen, and there is nothing to type into.
    await screen.findByText('Messages: share offline');
    assert.equal(screen.queryByTestId('share-message-input'), null);
    assert.equal(screen.queryAllByTestId('share-message-item').length, 0);
  });

  it('reads the share again when it changed elsewhere', async () => {
    const screen = renderPanel();
    await screen.findByTestId('share-message-input');
    assert.equal(screen.queryByText('new note'), null);
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'new note')] });
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    await screen.findByText('new note');
  });

  it('reads the share again after a change, when a read came up while the change was on its way', async () => {
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'unread note')] });
    const screen = renderPanel();
    await screen.findByText('unread note');
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    changeGate = () => gate;
    fireEvent.click(screen.getByTestId('share-message-read'));
    await waitFor(() => assert.equal(reads.length, 1));
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'unread note')], readIds: ['m-1'] });
    // A read now would see the state from before the change: it waits for it.
    window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    assert.equal(gets, 1);

    release();
    // ... and comes right after the change has landed.
    await waitFor(() => assert.equal(gets, 2));
    await waitFor(() => assert.equal(screen.queryByText('unread note'), null));
  });

  it('reads the share again when a change failed while a read was on its way', async () => {
    const first = message('m-1', 'alice', ['bob'], 'first note');
    reply = view({ messages: [first] });
    const screen = renderPanel();
    await screen.findByText('first note');
    const before = gets;

    // A read sets out — the share changed elsewhere — and is held on the way.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    getImpl = () => {
      const answer = reply;
      return gate.then(() => answer);
    };
    act(() => {
      window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    });
    assert.equal(gets, before + 1);

    // A change made meanwhile fails: the view is still the one from before.
    deleteError = new Error('share offline');
    fireEvent.click(screen.getByTestId('share-message-delete'));
    await screen.findByText('Messages: share offline');
    screen.getByText('first note');
    assert.equal(gets, before + 1);

    // The held read brings the state from before the change: it is dropped,
    // and the share is read again for what it holds now.
    reply = view({ messages: [first, message('m-2', 'carol', ['bob'], 'second note')] });
    release();
    await screen.findByText('second note');
    assert.equal(gets, before + 2);
  });

  it('keeps the answer of a change made for another file out of the panel', async () => {
    const root = 'C:\\Users\\me\\Team';
    const fileOf = (relative: string): string => `${root}\\${relative}`;
    reply = view({
      messages: [],
    });
    getImpl = async (request) =>
      view({
        messages: reply.messages.filter((m) => fileOf(m.file ?? '') === request.file),
      });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    changeGate = (request) => (request.file === fileOf('a.txt') ? gate : null);

    const screen = renderPanel({ file: fileOf('a.txt'), shareRoot: root });
    await screen.findByTestId('share-message-input');
    fireEvent.change(screen.getByTestId('share-message-input'), { target: { value: '@alice about a' } });
    fireEvent.click(screen.getByTestId('share-message-send'));
    await waitFor(() => assert.equal(posts.length, 1));
    reply = view({
      messages: [
        message('m-2', 'alice', ['alice'], 'about a', { file: 'a.txt' }),
        message('m-3', 'alice', ['alice'], 'about b', { file: 'b.txt' }),
      ],
    });
    // The tray moves on to another file while the change is on its way.
    screen.rerender(panelElement({ file: fileOf('b.txt'), shareRoot: root }));
    assert.equal(screen.queryByText('about a'), null);

    release();
    // The change was made for a.txt: its answer must not land in b.txt's tray.
    // The read of b.txt waited for the change, and shows b.txt's note alone.
    await screen.findByText('about b');
    assert.equal(screen.queryByText('about a'), null);
  });

  it('does not put the state of an older change back when a newer one landed first', async () => {
    const first = message('m-1', 'alice', ['bob'], 'first note');
    const second = message('m-2', 'carol', ['bob'], 'second note');
    reply = view({ messages: [first, second] });
    const screen = renderPanel();
    await screen.findByText('first note');
    await screen.findByText('second note');
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first note's answer is held back; the second's comes straight away.
    changeGate = (request) => (request.ids?.[0] === 'm-1' ? gate : null);

    fireEvent.click(screen.getAllByTestId('share-message-read')[0]);
    fireEvent.click(screen.getAllByTestId('share-message-read')[1]);
    await waitFor(() => assert.equal(reads.length, 2));
    await waitFor(() => assert.equal(screen.queryByText('second note'), null));
    screen.getByText('first note');

    // Both changes reached the share; the older answer, landing last, is the
    // state from before the second one and must not be shown.
    reply = view({ messages: [first, second], readIds: ['m-1', 'm-2'] });
    const before = gets;
    release();
    await act(async () => {
      await gate;
    });
    assert.equal(screen.queryByText('second note'), null);
    await waitFor(() => assert.equal(gets, before + 1));
    screen.getByText('msgUnreadEmpty');
  });

  it('closes the @ being typed when a name is picked from the button, so Enter cannot complete the stale one', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@al' } });
    await waitFor(() => assert.equal(screen.getAllByTestId('share-message-candidate').length, 1));

    fireEvent.click(screen.getByTestId('share-message-mention'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'carol' }));
    await waitFor(() => assert.equal(input.value, '@al @carol '));
    // The list of the `@al` that was being typed is over with the insertion.
    await waitFor(() => assert.equal(screen.queryByTestId('share-message-candidate'), null));

    fireEvent.keyDown(input, { key: 'Enter' });
    assert.equal(input.value, '@al @carol ');
    assert.equal(posts.length, 0);
  });

  it('completes with the last account left when the list shrank under the highlighted one', async () => {
    const screen = renderPanel();
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@' } });
    await waitFor(() => assert.equal(screen.getAllByTestId('share-message-candidate').length, 2));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    assert.equal(screen.getAllByTestId('share-message-candidate')[1].getAttribute('aria-selected'), 'true');

    // carol leaves the share while the list is open: alice is what is left.
    reply = view({ participants: [{ name: 'alice', role: 'owner' }] });
    act(() => {
      window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
    });
    await waitFor(() =>
      assert.deepEqual(
        screen.getAllByTestId('share-message-candidate').map((option) => option.textContent),
        ['alice']
      )
    );
    assert.equal(screen.getByTestId('share-message-candidate').getAttribute('aria-selected'), 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => assert.equal(input.value, '@alice '));
  });

  it('keeps a card to its first notes until the rest are asked for', async () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      message(`m-${i}`, i % 2 === 0 ? 'alice' : 'carol', ['bob'], `note ${i}`, {
        file: 'docs\\a.txt',
      })
    );
    reply = view({ messages: six });
    const screen = renderPanel();
    const card = within(await screen.findByTestId('share-message-groups')).getByTestId(
      'share-message-group'
    );
    assert.equal(within(card).getAllByTestId('share-message-item').length, 4);
    within(card).getByText('note 0');
    assert.equal(within(card).queryByText('note 4'), null);
    const more = within(card).getByTestId('share-message-more-notes');
    assert.equal(more.textContent, '2 more messages');

    fireEvent.click(more);
    assert.equal(within(card).getAllByTestId('share-message-item').length, 6);
    within(card).getByText('note 5');
    assert.equal(within(card).getByTestId('share-message-more-notes').textContent, 'msgNoteCollapse');

    fireEvent.click(within(card).getByTestId('share-message-more-notes'));
    assert.equal(within(card).getAllByTestId('share-message-item').length, 4);
  });

  it('folds a long note to its first lines until it is opened', async () => {
    // The figures of a layout, which jsdom has none of: a text is taller than
    // the room it is given when it is long.
    const element = HTMLElement.prototype as { scrollHeight?: number; clientHeight?: number };
    const tall = (el: HTMLElement): boolean =>
      el.dataset.testid === 'share-message-text' && (el.textContent ?? '').length > 200;
    Object.defineProperty(element, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return tall(this) ? 300 : 100;
      },
    });
    Object.defineProperty(element, 'clientHeight', {
      configurable: true,
      get() {
        return 100;
      },
    });
    class ResizeObserverStub {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        queueMicrotask(this.callback);
      }
      disconnect(): void {}
    }
    const watching = globalThis.ResizeObserver;
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
    try {
      reply = view({
        messages: [
          message('m-1', 'alice', ['bob'], `@bob ${'a long story '.repeat(60)}`),
          message('m-2', 'carol', ['bob'], 'a short one'),
        ],
      });
      const screen = renderPanel();
      const [long, short] = await screen.findAllByTestId('share-message-text');
      assert.equal(long.getAttribute('data-clamped'), 'true');
      assert.equal(short.getAttribute('data-clamped'), 'true');
      // Only the long one runs past its lines.
      const toggle = await screen.findByTestId('share-message-toggle');
      assert.equal(toggle.textContent, 'msgNoteExpand');

      fireEvent.click(toggle);
      assert.equal(long.getAttribute('data-clamped'), null);
      assert.equal(short.getAttribute('data-clamped'), 'true');
      const close = screen.getByTestId('share-message-toggle');
      assert.equal(close.textContent, 'msgNoteCollapse');

      fireEvent.click(close);
      assert.equal(long.getAttribute('data-clamped'), 'true');
      assert.equal(screen.getByTestId('share-message-toggle').textContent, 'msgNoteExpand');
    } finally {
      globalThis.ResizeObserver = watching;
      delete element.scrollHeight;
      delete element.clientHeight;
    }
  });

  it('lays out twenty cards at a time, and looks for no file of the rest', async () => {
    const files = Array.from({ length: 25 }, (_, i) => (i < 20 ? `docs\\f${i}.txt` : `elsewhere\\g${i}.txt`));
    reply = view({
      messages: [
        ...files.map((file, i) => message(`u-${i}`, 'alice', ['bob'], `new ${i}`, { file })),
        ...files.map((file, i) => message(`r-${i}`, 'carol', ['bob'], `old ${i}`, { file })),
      ],
      readIds: files.map((_, i) => `r-${i}`),
    });
    const screen = renderPanel({ shareRoot: 'C:\\Users\\me\\Team' });
    const cards = await screen.findByTestId('share-message-groups');
    await waitFor(() => assert.equal(within(cards).getAllByTestId('share-message-group').length, 20));
    assert.equal(within(cards).queryByText('new 24'), null);
    await waitFor(() => assert.deepEqual(listed, ['C:\\Users\\me\\Team\\docs']));
    const more = screen.getByTestId('share-message-more-cards');
    assert.equal(more.textContent, 'Show more (5 more files)');

    fireEvent.click(more);
    assert.equal(within(cards).getAllByTestId('share-message-group').length, 25);
    within(cards).getByText('new 24');
    assert.equal(screen.queryByTestId('share-message-more-cards'), null);
    // The folder of the new cards is asked for, once.
    await waitFor(() => assert.equal(listed.filter((dir) => dir.endsWith('elsewhere')).length, 1));

    // The other tab starts its board over.
    fireEvent.click(screen.getByText('msgTabRead'));
    const read = screen.getByTestId('share-message-groups');
    assert.equal(within(read).getAllByTestId('share-message-group').length, 20);
    within(read).getByText('old 0');
    assert.equal(within(read).queryByText('old 24'), null);
    assert.equal(screen.getByTestId('share-message-more-cards').textContent, 'Show more (5 more files)');
  });

  it('lays every card over as many rows of the board as it is tall, so that the cards pack', async () => {
    const { BOARD_CARD_GAP, BOARD_ROW_UNIT, CARD_PAD, rowsForCard } = await import('./ShareMessageNotes');
    const step = BOARD_ROW_UNIT + BOARD_CARD_GAP;
    // The shortest card: padding alone.
    assert.equal(rowsForCard(0), Math.ceil((2 * CARD_PAD + BOARD_CARD_GAP) / step));
    // A card that makes whole rows takes exactly them; one a pixel taller takes one more.
    const tenRows = 10 * step - BOARD_CARD_GAP - 2 * CARD_PAD;
    assert.equal(rowsForCard(tenRows), 10);
    assert.equal(rowsForCard(tenRows + 1), 11);
    assert.equal(rowsForCard(tenRows - 1), 10);

    // Every card on the board is itself a cell of the grid, where its rows
    // count. (A room without layout measures nothing, and keeps no style,
    // so the rows themselves are not to be read here.)
    reply = view({
      messages: [
        message('m-1', 'alice', ['bob'], 'one', { file: 'docs\\a.txt' }),
        message('m-2', 'carol', [], 'two', { file: 'docs\\b.txt' }),
      ],
    });
    const screen = renderPanel();
    const cards = await screen.findByTestId('share-message-groups');
    const laid = within(cards).getAllByTestId('share-message-group');
    assert.equal(laid.length, 2);
    for (const card of laid) {
      assert.equal(card.parentElement, cards);
    }
  });

  it('keeps the notes in the properties tray to the first ones until the rest are asked for', async () => {
    const five = Array.from({ length: 5 }, (_, i) =>
      message(`m-${i}`, 'alice', ['carol'], `note ${i}`, { file: 'docs\\a.txt' })
    );
    reply = view({ messages: five });
    const screen = renderPanel({ file: 'C:\\Users\\me\\Team\\docs\\a.txt' });
    const notes = await screen.findByTestId('share-message-notes');
    assert.equal(within(notes).getAllByTestId('share-message-item').length, 4);
    assert.equal(within(notes).queryByText('note 4'), null);
    fireEvent.click(within(notes).getByTestId('share-message-more-notes'));
    assert.equal(within(notes).getAllByTestId('share-message-item').length, 5);
  });
});

describe('ShareMessages: deleting', () => {
  const noteOf = (screen: ReturnType<typeof renderPanel>, text: string): HTMLElement => {
    const note = screen.getByText(text).closest('[data-testid="share-message-item"]');
    assert.ok(note, text);
    return note as HTMLElement;
  };

  it('offers to delete where this computer shares the folder, and not where it may not', async () => {
    const one = message('m-1', 'alice', ['bob'], 'one');
    const two = message('m-2', 'carol', [], 'two');
    // On its own share the account may delete anybody's.
    reply = view({ messages: [one, two] });
    const own = renderPanel();
    await own.findByText('one');
    assert.equal(own.getAllByTestId('share-message-delete').length, 2);
    own.unmount();

    // On somebody else's share the board lists other accounts' messages: none to delete.
    reply = view({ messages: [one, two], identityLocked: false });
    const member = renderPanel();
    await member.findByText('one');
    assert.equal(member.queryByTestId('share-message-delete'), null);
    member.unmount();

    // Nor anything where the account may only read.
    reply = view({ messages: [one, two], canWrite: false });
    const reader = renderPanel();
    await reader.findByText('one');
    assert.equal(reader.queryByTestId('share-message-delete'), null);
  });

  it('offers to delete its own notes in the properties tray, whatever the case of the name', async () => {
    const mine = message('m-1', 'Bob', ['alice'], 'mine', { file: 'docs\\a.txt' });
    const theirs = message('m-2', 'alice', ['bob'], 'theirs', { file: 'docs\\a.txt' });
    reply = view({ messages: [mine, theirs], identityLocked: false });
    const screen = renderPanel({ file: 'C:\\Users\\me\\Team\\docs\\a.txt' });
    await screen.findByText('mine');
    within(noteOf(screen, 'mine')).getByTestId('share-message-delete');
    assert.equal(within(noteOf(screen, 'theirs')).queryByTestId('share-message-delete'), null);
  });

  it('asks before deleting, then drops the note', async () => {
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'one'), message('m-2', 'carol', [], 'two')] });
    const screen = renderPanel();
    await screen.findByText('one');
    fireEvent.click(within(noteOf(screen, 'one')).getByTestId('share-message-delete'));
    assert.deepEqual(confirmations, [
      { title: 'msgDelete', message: 'msgDeleteConfirm', confirmLabel: 'delete', danger: true },
    ]);
    assert.deepEqual(deletes, [], 'nothing before the answer');
    await waitFor(() => assert.deepEqual(deletes, [{ locationPath: 'C:\\Users\\me\\Team', id: 'm-1' }]));
    // The answer no longer has it.
    await waitFor(() => assert.equal(screen.queryByText('one'), null));
    screen.getByText('two');
  });

  it('keeps the note when the answer is no', async () => {
    confirmImpl = async () => false;
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'stay')] });
    const screen = renderPanel();
    fireEvent.click(await screen.findByTestId('share-message-delete'));
    await waitFor(() => assert.equal(confirmations.length, 1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(deletes, []);
    screen.getByText('stay');
  });

  it('shows a delete that failed and keeps the note', async () => {
    deleteError = new Error('file in use');
    reply = view({ messages: [message('m-1', 'alice', ['bob'], 'stay')] });
    const screen = renderPanel();
    fireEvent.click(await screen.findByTestId('share-message-delete'));
    await screen.findByText('Messages: file in use');
    screen.getByText('stay');
  });

  it('asks about the file in the properties tray, as it lists them', async () => {
    reply = view({ messages: [message('m-9', 'alice', ['bob'], 'about', { file: 'docs\\a.txt' })] });
    const screen = renderPanel({ file: 'C:\\Users\\me\\Team\\docs\\a.txt' });
    fireEvent.click(await screen.findByTestId('share-message-delete'));
    await waitFor(() =>
      assert.deepEqual(deletes, [
        { locationPath: 'C:\\Users\\me\\Team', id: 'm-9', file: 'C:\\Users\\me\\Team\\docs\\a.txt' },
      ])
    );
    await waitFor(() => assert.equal(screen.queryByText('about'), null));
    screen.getByText('msgFileEmpty');
  });
});

/** Something dragged over the panel, as the sidebar's user chips are. */
function DraggedChip({ item }: { item: TagDragItem }) {
  const [, ref] = useDrag(() => ({ type: DND_TYPE_TAG, item }));
  return <span ref={ref}>chip</span>;
}

describe('ShareMessages with a dragged chip', () => {
  function renderWithChip(
    item: TagDragItem,
    props: Partial<ComponentProps<typeof ShareMessages>> = {}
  ) {
    return render(
      <I18nextProvider i18n={i18next}>
        <DndProvider backend={drivenBackend}>
          <DraggedChip item={item} />
          <ShareMessages location={location} {...props} />
        </DndProvider>
      </I18nextProvider>
    );
  }

  /** Drags the chip over the panel. */
  function dragOver(): NonNullable<ReturnType<typeof beginDrag>> {
    const drag = beginDrag(DrivenBackend.last?.manager as DragDropManager);
    assert.ok(drag, 'the chip is a drag source');
    return drag;
  }

  it("takes a share user's chip as a mention in the field", async () => {
    const screen = renderWithChip({ tag: '@alice', mention: 'alice' });
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    const drag = dragOver();
    assert.equal(drag.accepted(), true);
    await screen.findByTestId('share-message-drop-hint');
    act(() => {
      drag.drop();
      drag.end();
    });
    await waitFor(() => assert.equal(input.value, '@alice '));
    assert.equal(screen.queryByTestId('share-message-drop-hint'), null);
  });

  it('does the same in the properties tray', async () => {
    const screen = renderWithChip(
      { tag: '@carol', mention: 'carol' },
      { file: 'C:\\Users\\me\\Team\\a.txt' }
    );
    const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
    const drag = dragOver();
    await screen.findByTestId('share-message-drop-hint');
    act(() => {
      drag.drop();
      drag.end();
    });
    await waitFor(() => assert.equal(input.value, '@carol '));
  });

  it('takes a plain tag, or a chip of somebody outside the share, for nothing', async () => {
    const items: TagDragItem[] = [{ tag: 'urgent' }, { tag: '@dave', mention: 'dave' }];
    for (const item of items) {
      const screen = renderWithChip(item);
      const input = (await screen.findByTestId('share-message-input')) as HTMLTextAreaElement;
      const drag = dragOver();
      assert.equal(drag.accepted(), false);
      assert.equal(screen.queryByTestId('share-message-drop-hint'), null);
      act(() => {
        drag.drop();
        drag.end();
      });
      assert.equal(input.value, '');
      cleanup();
    }
  });

  it('takes no chip where this account may only read', async () => {
    reply = view({ canWrite: false });
    const screen = renderWithChip({ tag: '@alice', mention: 'alice' });
    await screen.findByText('msgReadOnly');
    const drag = dragOver();
    assert.equal(drag.accepted(), false);
    assert.equal(screen.queryByTestId('share-message-drop-hint'), null);
    act(() => drag.end());
  });
});
