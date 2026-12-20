import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { SHARE_MESSAGE_SCHEMA, type ShareMessage, type ShareParticipant } from '../../../shared/share-messages';

const require_ = createRequire(__filename);
const { inject } = createModuleInjector(require_);
let TrayNotes: typeof import('./TrayNotes').TrayNotes;
let CARD_NOTES_SHOWN: number;
let cleanupDom: (() => void) | undefined;

const participants: ShareParticipant[] = [
  { name: 'alice', role: 'owner' },
  { name: 'bob', role: 'member' },
];

function note(id: string): ShareMessage {
  return {
    schema: SHARE_MESSAGE_SCHEMA,
    id,
    author: 'alice',
    mentions: ['bob'],
    text: `note ${id}`,
    createdAt: '2026-12-18T08:00:00.000Z',
  };
}

function notes(count: number): ShareMessage[] {
  return Array.from({ length: count }, (_, i) => note(`n-${i + 1}`));
}

function renderNotes(
  messages: ShareMessage[],
  deletable: (message: ShareMessage) => boolean = () => false,
  onDelete: ((message: ShareMessage) => void) | undefined = undefined
) {
  return render(
    <I18nextProvider i18n={i18next}>
      <TrayNotes
        messages={messages}
        participants={participants}
        mine={(message) => message.id === 'n-1'}
        deletable={deletable}
        onDelete={onDelete}
      />
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    // Keys stand for their texts, except the ones that are filled in.
    resources: {
      en: {
        translation: {
          msgMoreNotes_one: 'One more message',
          msgMoreNotes_other: '{{count}} more messages',
        },
      },
    },
  });
  // The notes go through the app's formatter, which carries the app's i18n
  // bundle: keep the bare instance of this file.
  inject('-/i18n', { __esModule: true, default: i18next });
  ({ CARD_NOTES_SHOWN } = await import('../ShareMessageNotes'));
  // The notes' card goes through the app's formatter, which carries the app's
  // i18n bundle: keep the bare instance of this file.
  inject('-/i18n', { __esModule: true, default: i18next });
  ({ TrayNotes } = await import('./TrayNotes'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('TrayNotes', () => {
  it('shows the first notes and folds the rest behind a line that lays them out', () => {
    const screen = renderNotes(notes(6));
    screen.getByTestId('share-message-notes');
    assert.equal(screen.getAllByTestId('share-message-item').length, CARD_NOTES_SHOWN);
    screen.getByText('2 more messages');
    fireEvent.click(screen.getByTestId('share-message-more-notes'));
    assert.equal(screen.getAllByTestId('share-message-item').length, 6);
    // The same line folds them again.
    screen.getByText('msgNoteCollapse');
    fireEvent.click(screen.getByTestId('share-message-more-notes'));
    assert.equal(screen.getAllByTestId('share-message-item').length, CARD_NOTES_SHOWN);
  });

  it('lays no line when the notes all fit', () => {
    const screen = renderNotes(notes(CARD_NOTES_SHOWN));
    assert.equal(screen.getAllByTestId('share-message-item').length, CARD_NOTES_SHOWN);
    assert.ok(screen.queryByTestId('share-message-more-notes') === null, 'nothing is folded away');
  });

  it('offers to delete the notes this account may delete, and never to mark one read', () => {
    const deleted: ShareMessage[] = [];
    const screen = renderNotes(
      notes(3),
      (message) => message.id !== 'n-2',
      (message) => deleted.push(message)
    );
    const buttons = screen.getAllByTestId('share-message-delete');
    assert.equal(buttons.length, 2);
    // The tray marks nothing as read: its notes are read the moment they are shown.
    assert.equal(screen.queryAllByTestId('share-message-read').length, 0);
    fireEvent.click(buttons[1]);
    assert.deepEqual(
      deleted.map((message) => message.id),
      ['n-3']
    );
  });

  it('tells whose notes they are, and which are this account\'s own', () => {
    const screen = renderNotes(notes(2));
    screen.getByText('msgMe');
    // The other note carries its author's name on the header line.
    assert.equal(screen.getAllByText('alice').length, 1);
  });
});
