import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { SHARE_MESSAGE_MAX_LENGTH, type ShareParticipant } from '../../../shared/share-messages';
import { Composer } from './Composer';
import type { useMentionComposer } from './useMentionComposer';

type ComposerShape = ReturnType<typeof useMentionComposer>;

let cleanupDom: (() => void) | undefined;

/** What the composer was asked to do, by the name of what it holds. */
type Calls = Record<string, unknown[][]>;

/** A composer of the test's own, with what it was asked to do. */
type Shape = ComposerShape & { calls: Calls };

/**
 * What a composer was asked to do by `name`: nothing, as `undefined`, or
 * the arguments of every call. Read through a function: an assertion on the
 * bare property would have its answer stand for the rest of the test.
 */
const asked = (calls: Calls, name: string): unknown[][] | undefined => calls[name];

function composer(over: Partial<ComposerShape> = {}): Shape {
  const calls: Calls = {};
  const spy = (name: string) => (...args: unknown[]) => {
    (calls[name] ??= []).push(args);
  };
  const shape: ComposerShape = {
    text: '',
    setText: spy('setText'),
    inputRef: { current: null },
    anchor: null,
    setAnchor: spy('setAnchor'),
    query: null,
    setQuery: spy('setQuery'),
    active: 0,
    setActive: spy('setActive'),
    dismissedAt: { current: null },
    highlighted: { current: null },
    pick: () => undefined,
    follow: spy('follow'),
    complete: spy('complete'),
    candidates: [],
    listOpen: false,
    highlightedIndex: 0,
    ...over,
  };
  return Object.assign(shape, { calls });
}

const addressable: ShareParticipant[] = [
  { name: 'alice', role: 'owner' },
  { name: 'carol', role: 'member' },
];

function renderComposer(shape: Shape, over: Partial<ComponentProps<typeof Composer>> = {}) {
  const reached: unknown[] = [];
  const screen = render(
    <div onKeyDown={(event) => reached.push(event)}>
      <I18nextProvider i18n={i18next}>
        <Composer
          composer={shape}
          compact={false}
          busy={false}
          canSend={false}
          addressed={false}
          addressable={addressable}
          unknown={[]}
          body=""
          submit={async () => {
            (shape.calls.submit ??= []).push([]);
          }}
          {...over}
        />
      </I18nextProvider>
    </div>
  );
  return { screen, calls: shape.calls, reached };
}

function fieldOf(screen: ReturnType<typeof render>) {
  return screen.getByTestId('share-message-input') as HTMLTextAreaElement;
}

function keyDown(field: HTMLElement, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { get: () => init.keyCode });
  }
  fireEvent(field, event);
  return event.defaultPrevented;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: { msgUnknownMention: 'Unknown: {{names}}' } } },
  });
});
afterEach(() => cleanup());
// jsdom posts its `select` / `selectionchange` timers when a field takes the
// focus; they must fire while the window still exists (docs/09 §41).
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  cleanupDom?.();
});

describe('Composer', () => {
  it('shows the text and hands a change to the composer, kept to the share\'s limit', () => {
    const { screen, calls } = renderComposer(composer());
    const field = fieldOf(screen);
    fireEvent.change(field, { target: { value: 'hello', selectionStart: 5 } });
    assert.deepEqual(calls.setText, [['hello']]);
    assert.deepEqual(calls.follow, [['hello', 5]]);
    fireEvent.change(field, { target: { value: 'x'.repeat(SHARE_MESSAGE_MAX_LENGTH + 20) } });
    assert.equal((calls.setText[1]?.[0] as string).length, SHARE_MESSAGE_MAX_LENGTH);
    assert.equal((calls.follow[1]?.[0] as string).length, SHARE_MESSAGE_MAX_LENGTH);
  });

  it('reads the field itself when the caret moves', () => {
    const shape = composer();
    const { screen, calls } = renderComposer(shape);
    const field = fieldOf(screen);
    Object.assign(shape.inputRef, { current: field });
    field.value = 'abc';
    field.setSelectionRange(2, 2);
    fireEvent.select(field);
    assert.deepEqual(calls.follow, [['abc', 2]]);
  });

  it('keeps the send button on what the message still needs, and submits on a click', () => {
    const shape = composer();
    const closed = renderComposer(shape);
    const send = () => closed.screen.getByTestId('share-message-send') as HTMLButtonElement;
    assert.equal(send().disabled, true);
    fireEvent.click(send());
    assert.ok(asked(shape.calls, 'submit') === undefined, 'nothing is sent that cannot be');
    cleanup();
    const ready = renderComposer(shape, { canSend: true });
    assert.equal((ready.screen.getByTestId('share-message-send') as HTMLButtonElement).disabled, false);
    fireEvent.click(ready.screen.getByTestId('share-message-send'));
    assert.equal(asked(shape.calls, 'submit')?.length, 1);
  });

  it('says what a message still needs before it reaches anybody', () => {
    const shape = composer();
    const first = renderComposer(shape, { unknown: ['zed'] });
    first.screen.getByText('Unknown: zed');
    assert.ok(first.screen.queryByText('msgNeedMention') === null, 'an unknown @name is said first');
    cleanup();
    const second = renderComposer(shape);
    second.screen.getByText('msgNeedMention');
    cleanup();
    const third = renderComposer(shape, { addressed: true, body: 'abc' });
    third.screen.getByText(`3/${SHARE_MESSAGE_MAX_LENGTH}`);
    assert.ok(third.screen.queryByText('msgNeedMention') === null, 'a message that reaches somebody needs nothing');
  });

  it('is off while a change is on its way, and the button that offers the accounts follows them', () => {
    const shape = composer();
    const busy = renderComposer(shape, { busy: true });
    assert.equal(fieldOf(busy.screen).disabled, true);
    const mention = () => busy.screen.getByTestId('share-message-mention') as HTMLButtonElement;
    assert.equal(mention().disabled, false);
    fireEvent.click(mention());
    assert.equal(shape.calls.setAnchor?.length, 1);
    assert.equal((shape.calls.setAnchor?.[0]?.[0] as HTMLElement).tagName, 'BUTTON');
    cleanup();
    const bare = renderComposer(shape, { addressable: [] });
    assert.equal((bare.screen.getByTestId('share-message-mention') as HTMLButtonElement).disabled, true);
  });

  it('lets the list take the keys while it is open', () => {
    const candidates: ShareParticipant[] = [
      { name: 'alice', role: 'owner' },
      { name: 'carol', role: 'member' },
    ];
    const shape = composer({ listOpen: true, candidates, query: { at: 0, typed: 'a', caret: 2 } });
    const { screen, calls, reached } = renderComposer(shape);
    const field = fieldOf(screen);
    assert.equal(keyDown(field, { key: 'ArrowDown' }), true);
    assert.equal(keyDown(field, { key: 'ArrowUp' }), true);
    assert.deepEqual(calls.setActive, [[1], [1]]);
    assert.equal(keyDown(field, { key: 'Escape' }), true);
    assert.equal(shape.dismissedAt.current, 0);
    assert.deepEqual(calls.setQuery, [[null]]);
    assert.equal(keyDown(field, { key: 'Tab' }), true);
    assert.equal(keyDown(field, { key: 'Enter' }), true);
    assert.deepEqual(calls.complete, [['alice'], ['alice']]);
    assert.ok(asked(calls, 'submit') === undefined, 'the list takes the Enter, not the send button');
    // Enter with a modifier goes past the list to the send button.
    assert.equal(keyDown(field, { key: 'Enter', ctrlKey: true }), true);
    assert.equal(asked(calls, 'submit')?.length, 1);
    // Alt takes Enter out of both.
    assert.equal(keyDown(field, { key: 'Enter', altKey: true }), false);
    assert.equal(calls.complete.length, 2);
    assert.equal(asked(calls, 'submit')?.length, 1);
    assert.equal(reached.length, 0, "the list's shortcuts stay out of the tray around it");
  });

  it('sends on Enter with a modifier while the list is closed, and on nothing else', () => {
    const shape = composer();
    const { screen, calls } = renderComposer(shape);
    const field = fieldOf(screen);
    assert.equal(keyDown(field, { key: 'Enter' }), false);
    assert.equal(keyDown(field, { key: 'Tab' }), false);
    assert.ok(asked(calls, 'submit') === undefined);
    assert.equal(keyDown(field, { key: 'Enter', metaKey: true }), true);
    assert.equal(asked(calls, 'submit')?.length, 1);
  });

  it('takes no key that belongs to an IME composition', () => {
    const shape = composer();
    const { screen, calls } = renderComposer(shape);
    const field = fieldOf(screen);
    assert.equal(keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true }), false);
    assert.equal(keyDown(field, { key: 'Enter', ctrlKey: true, keyCode: 229 }), false);
    assert.ok(asked(calls, 'submit') === undefined, 'the confirm of a composition does not send');
  });
});
