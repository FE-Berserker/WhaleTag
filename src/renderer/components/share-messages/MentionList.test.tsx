import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps, RefObject } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { ShareParticipant } from '../../../shared/share-messages';
import { MentionList } from './MentionList';

let cleanupDom: (() => void) | undefined;
let field: HTMLTextAreaElement;

const candidates: ShareParticipant[] = [
  { name: 'alice', role: 'owner' },
  { name: 'albert', role: 'member' },
];

/**
 * What an option says: its own words. MUI puts the style sheet of an icon
 * next to it, and that is text too as far as `textContent` goes.
 */
function words(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (!(node instanceof Element) || node.tagName === 'STYLE' || node.tagName === 'svg') return '';
  return [...node.childNodes].map(words).join('');
}

function renderList(over: Partial<ComponentProps<typeof MentionList>> = {}) {
  const completed: string[] = [];
  const reached: unknown[] = [];
  const screen = render(
    <div data-testid="around" onMouseDown={(event) => reached.push(event)}>
      <I18nextProvider i18n={i18next}>
        <MentionList
          listOpen
          inputRef={{ current: field } as RefObject<HTMLInputElement | HTMLTextAreaElement>}
          query={{ at: 0, typed: 'al', caret: 3 }}
          candidates={candidates}
          highlightedIndex={1}
          highlighted={{ current: null }}
          complete={(name) => completed.push(name)}
          {...over}
        />
      </I18nextProvider>
    </div>
  );
  return { screen, completed, reached };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } } });
  // The list is put under a field that stands somewhere on the page.
  field = document.createElement('textarea');
  document.body.appendChild(field);
});
afterEach(() => cleanup());
after(() => {
  cleanupDom?.();
  field.remove();
});

describe('MentionList', () => {
  it('offers the accounts for the @ being typed, under the field, with the typed part set in bold', () => {
    const { screen, completed } = renderList();
    screen.getByRole('listbox', { name: 'msgMentionList' });
    const options = screen.getAllByTestId('share-message-candidate');
    assert.equal(options.length, 2);
    assert.equal(options[1].getAttribute('aria-selected'), 'true');
    assert.equal(options[0].getAttribute('aria-selected'), 'false');
    const bold = [...options[0].querySelectorAll('span')].at(-1);
    assert.equal(bold?.textContent, 'al');
    assert.equal(words(options[1]), 'albert');
    fireEvent.click(options[0]);
    assert.deepEqual(completed, ['alice']);
  });

  it('keeps its clicks from reaching what lies around, and the field keeps its caret', () => {
    const { screen, reached } = renderList();
    // The mouse down that picks an account must not focus the list.
    assert.equal(fireEvent.mouseDown(screen.getAllByTestId('share-message-candidate')[0]), false);
    fireEvent.mouseDown(screen.getByTestId('share-message-mentions'));
    assert.equal(reached.length, 0, 'nothing around the list hears its mouse down');
  });

  it('shows nothing while the list is closed', () => {
    const { screen } = renderList({ listOpen: false });
    assert.ok(screen.queryByRole('listbox') === null, 'no list');
    assert.equal(screen.queryAllByTestId('share-message-candidate').length, 0);
  });

  it('sets nothing in bold behind a bare @', () => {
    const { screen } = renderList({ query: { at: 0, typed: '', caret: 1 } });
    const option = screen.getAllByTestId('share-message-candidate')[0];
    assert.equal(words(option), 'alice');
    assert.equal(option.querySelectorAll('span').length, 0, 'the name alone, in no span');
  });
});
