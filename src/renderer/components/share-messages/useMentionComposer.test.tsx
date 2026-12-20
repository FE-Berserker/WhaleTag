import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];

import { SHARE_MESSAGE_MAX_LENGTH, type ShareParticipant } from '../../../shared/share-messages';
import { useMentionComposer } from './useMentionComposer';

interface Props {
  who: string | null;
  people: ShareParticipant[];
}

const alice: ShareParticipant = { name: 'alice', role: 'owner' };
const bob: ShareParticipant = { name: 'bob', role: 'member' };
const carol: ShareParticipant = { name: 'carol', role: 'member' };

function composer(over: Partial<Props> = {}) {
  return renderHook(
    (props: Props) => useMentionComposer({ participants: props.people, identity: props.who }),
    { initialProps: { who: 'bob', people: [alice, bob, carol], ...over } }
  );
}

/** A field on the page for the composer to hold, as its textarea is. */
function field(text: string): HTMLTextAreaElement {
  const field = document.createElement('textarea');
  field.value = text;
  document.body.append(field);
  return field;
}

let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
// jsdom posts its `select` / `selectionchange` timers when a field takes the
// focus; they must fire while the window still exists (docs/09 §41).
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  cleanupDom?.();
});

describe('useMentionComposer', () => {
  it('offers the other accounts for the @ being typed', () => {
    const { result } = composer();
    act(() => result.current.follow('Hi @al', 6));
    assert.deepEqual(result.current.query, { at: 3, typed: 'al', caret: 6 });
    assert.deepEqual(
      result.current.candidates.map((p) => p.name),
      ['alice']
    );
    assert.equal(result.current.listOpen, true);
    assert.equal(result.current.highlightedIndex, 0);
    // The account writing is offered to nobody.
    act(() => result.current.follow('Hi @', 4));
    assert.deepEqual(
      result.current.candidates.map((p) => p.name),
      ['alice', 'carol']
    );
  });

  it('closes the list once the mention is no longer being typed', () => {
    const { result } = composer();
    act(() => result.current.follow('Hi @al', 6));
    act(() => result.current.follow('Hi @al plain', 12));
    assert.equal(result.current.query, null);
    assert.equal(result.current.listOpen, false);
    assert.deepEqual(result.current.candidates, []);
  });

  it('keeps the list closed in the word an Escape closed, until the caret leaves it', () => {
    const { result } = composer();
    act(() => result.current.follow('Hi @al', 6));
    // What Escape does: the word is remembered, the list closed.
    act(() => {
      result.current.dismissedAt.current = 3;
      result.current.setQuery(null);
    });
    act(() => result.current.follow('Hi @ali', 7));
    assert.equal(result.current.query, null, 'the list stays closed in that word');
    act(() => result.current.follow('Hi @ali ', 8));
    assert.equal(result.current.dismissedAt.current, null, 'leaving the word forgets the Escape');
    act(() => result.current.follow('Hi @ali', 7));
    assert.deepEqual(result.current.query, { at: 3, typed: 'ali', caret: 7 });
  });

  it('keeps the list closed when nobody matches', () => {
    const { result } = composer();
    act(() => result.current.follow('Hi @zz', 6));
    assert.deepEqual(result.current.candidates, []);
    assert.equal(result.current.listOpen, false);
  });

  it('completes the mention where the caret is, and puts the caret behind the name', () => {
    const { result } = composer();
    const input = field('hey @Alice, look');
    Object.assign(result.current.inputRef, { current: input });
    act(() => result.current.setText('hey @al, look'));
    act(() => result.current.follow('hey @al, look', 7));
    act(() => result.current.complete('Alice'));
    assert.equal(result.current.text, 'hey @Alice, look');
    assert.equal(input.selectionStart, 10);
    assert.equal(result.current.query, null);
    assert.equal(result.current.listOpen, false);
  });

  it('takes no completion while no list is open', () => {
    const { result } = composer();
    act(() => result.current.setText('hey @al'));
    act(() => result.current.complete('Alice'));
    assert.equal(result.current.text, 'hey @al');
  });

  it("keeps a completion to the message's length", () => {
    const { result } = composer();
    const text = `${'x'.repeat(SHARE_MESSAGE_MAX_LENGTH - 4)} @al`;
    act(() => result.current.setText(text));
    act(() => result.current.follow(text, text.length));
    act(() => result.current.complete('Alice'));
    assert.equal(result.current.text.length, SHARE_MESSAGE_MAX_LENGTH);
    assert.equal(result.current.text.slice(-4), ' @Al');
  });

  it('picks an account for the button menu at the caret, and the field takes the focus', () => {
    const { result } = composer();
    const input = field('hey @alice ');
    input.setSelectionRange(3, 3);
    Object.assign(result.current.inputRef, { current: input });
    act(() => result.current.setText('hey '));
    act(() => result.current.setAnchor(document.body));
    act(() => result.current.pick('alice'));
    assert.equal(result.current.text, 'hey @alice ');
    assert.equal(result.current.anchor, null, 'the menu is closed');
    assert.equal(document.activeElement, input, 'the field takes the focus once the menu is gone');
    assert.equal(input.selectionStart, 10, 'the caret stands behind the name, before the space');
  });

  it('puts a dropped account where the caret is, with no menu to close first', () => {
    const { result } = composer();
    const input = field('hey @alice ');
    input.setSelectionRange(99, 99);
    Object.assign(result.current.inputRef, { current: input });
    act(() => result.current.setText('hey '));
    act(() => result.current.pick('alice'));
    assert.equal(result.current.text, 'hey @alice ');
    assert.equal(document.activeElement, input);
  });

  it('holds the highlight inside a list that shrank', () => {
    const { result, rerender } = composer();
    act(() => result.current.follow('Hi @', 4));
    act(() => result.current.setActive(1));
    assert.equal(result.current.highlightedIndex, 1);
    // A change on the share read while the list is open: one account fewer.
    rerender({ who: 'bob', people: [alice, bob] });
    assert.deepEqual(
      result.current.candidates.map((p) => p.name),
      ['alice']
    );
    assert.equal(result.current.highlightedIndex, 0);
  });
});
