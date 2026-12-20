import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SyntheticEvent } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { SHARE_MESSAGE_SCHEMA, type ShareMessage } from '../../../shared/share-messages';
import { MessageTabs, type TabValue } from './MessageTabs';

let cleanupDom: (() => void) | undefined;

function note(id: string): ShareMessage {
  return {
    schema: SHARE_MESSAGE_SCHEMA,
    id,
    author: 'alice',
    mentions: ['bob'],
    text: id,
    createdAt: '2026-12-18T08:00:00.000Z',
  };
}

function renderTabs(unread: ShareMessage[], onTabChange: (event: SyntheticEvent, next: TabValue) => void) {
  return render(
    <I18nextProvider i18n={i18next}>
      <MessageTabs tab="unread" onTabChange={onTabChange} unread={unread} />
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  // Keys stand for their texts.
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('MessageTabs', () => {
  it('names the three tabs and counts the unread one', () => {
    const screen = renderTabs([note('m-1'), note('m-2')], () => {});
    screen.getByTestId('share-message-tabs');
    for (const label of ['msgTabUnread', 'msgTabRead', 'msgTabSent']) screen.getByText(label);
    screen.getByText('2');
  });

  it('counts nothing when no note is unread', () => {
    const screen = renderTabs([], () => {});
    screen.getByText('msgTabUnread');
    assert.ok(screen.queryByText('2') === null, 'no count without unread notes');
  });

  it('tells which tab was picked', () => {
    const picked: TabValue[] = [];
    const screen = renderTabs([], (_event, next) => picked.push(next));
    fireEvent.click(screen.getByText('msgTabRead'));
    fireEvent.click(screen.getByText('msgTabSent'));
    assert.deepEqual(picked, ['read', 'sent']);
  });
});
