import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { ShareMessagesView } from '../../../shared/share-messages';
import type { FileMessageGroup } from '../../domain/share-mentions';

const require_ = createRequire(__filename);
const { inject } = createModuleInjector(require_);
let MessageBoard: typeof import('./MessageBoard').MessageBoard;
let BOARD_CARDS_SHOWN: number;
let cleanupDom: (() => void) | undefined;

const view: ShareMessagesView = {
  messages: [],
  participants: [
    { name: 'alice', role: 'owner' },
    { name: 'bob', role: 'member' },
  ],
  identity: 'bob',
  identityLocked: true,
  canWrite: true,
  readIds: [],
};

/** As many cards as a share with many files has: one file per card. */
function manyFiles(count: number): FileMessageGroup[] {
  return Array.from({ length: count }, (_, i) => ({ file: `docs\\f${i}.txt`, messages: [] }));
}

function renderBoard(groups: FileMessageGroup[], over: Partial<ComponentProps<typeof MessageBoard>> = {}) {
  const errors: string[] = [];
  const screen = render(
    <I18nextProvider i18n={i18next}>
      <MessageBoard
        groups={groups}
        view={view}
        mine={() => false}
        about={() => 0}
        shareRoot={undefined}
        onShowInList={undefined}
        onMarkRead={undefined}
        deletable={() => false}
        onDelete={undefined}
        onError={(message) => errors.push(message)}
        {...over}
      />
    </I18nextProvider>
  );
  return { screen, errors };
}

const cards = (screen: ReturnType<typeof render>) => screen.getAllByTestId('share-message-group').length;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    // Keys stand for their texts, except the one that is filled in.
    resources: { en: { translation: { msgMoreCards: 'Show more ({{count}} more files)' } } },
  });
  // The cards go through the app's formatter, which carries the app's i18n
  // bundle: keep the bare instance of this file.
  inject('-/i18n', { __esModule: true, default: i18next });
  ({ BOARD_CARDS_SHOWN } = await import('../ShareMessageNotes'));
  ({ MessageBoard } = await import('./MessageBoard'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('MessageBoard', () => {
  it('lays out the cards a lot at a time, and the next lot behind a line', () => {
    const { screen } = renderBoard(manyFiles(BOARD_CARDS_SHOWN + 5));
    screen.getByTestId('share-message-groups');
    assert.equal(cards(screen), BOARD_CARDS_SHOWN);
    fireEvent.click(screen.getByText(`Show more (5 more files)`));
    assert.equal(cards(screen), BOARD_CARDS_SHOWN + 5);
    assert.ok(screen.queryByTestId('share-message-more-cards') === null, 'every card is laid out');
  });

  it('lays no line when the cards fit', () => {
    const { screen } = renderBoard(manyFiles(7));
    assert.equal(cards(screen), 7);
    assert.ok(screen.queryByTestId('share-message-more-cards') === null, 'nothing waits behind a line');
  });

  it('gives the messages about no file a card of their own', () => {
    const { screen } = renderBoard([
      { file: undefined, messages: [] },
      ...manyFiles(2),
    ]);
    assert.equal(cards(screen), 3);
    // No file to look for: the card says nothing of a file gone.
    assert.ok(screen.queryByText('msgFileMissing') === null, 'no missing file is claimed');
  });

  it('says so when the file a card is about lies outside the share', async () => {
    const { screen } = renderBoard([{ file: '..\\elsewhere\\a.txt', messages: [] }], {
      shareRoot: 'C:\\Users\\me\\Team',
    });
    await waitFor(() => screen.getByText('msgFileMissing'));
    assert.equal(screen.getAllByTestId('share-message-group').length, 1);
  });
});
