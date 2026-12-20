/**
 * React-level contract of `useUndoStack` (the pure state machine behind it
 * is covered next to this file in `useUndoStack.test.ts`).
 *
 * `push` / `undo` / `clear` are stable, but the returned object is not: it is
 * re-memoised whenever the stack length changes. An effect that keys on the
 * object therefore re-runs after every push — Mapique's "clear the history on
 * directory change" effect did exactly that and wiped the stack right after
 * each geo mutation, so the Snackbar's Undo button stayed disabled for good.
 * These tests pin the contract so a change to either half of it has to be a
 * conscious one.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useEffect, useRef } from 'react';

import { useUndoStack, type UndoStack } from './useUndoStack';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

interface Counters {
  /** Times the effect keyed on the returned object has run. */
  objectEffectRuns: { current: number } | null;
  /** Times the effect keyed on the three functions has run. */
  functionEffectRuns: { current: number } | null;
}

/** What the probe hands out in place of a consumer component. */
interface Seen extends Counters {
  stack: UndoStack<string> | null;
}

function Probe({ seen }: { seen: Seen }) {
  const stack = useUndoStack<string>();
  const objectEffectRuns = useRef(0);
  const functionEffectRuns = useRef(0);
  const { push, undo, clear } = stack;
  useEffect(() => {
    objectEffectRuns.current += 1;
  }, [stack]);
  useEffect(() => {
    functionEffectRuns.current += 1;
  }, [push, undo, clear]);
  seen.stack = stack;
  seen.objectEffectRuns = objectEffectRuns;
  seen.functionEffectRuns = functionEffectRuns;
  return null;
}

function read(counter: { current: number } | null): number {
  if (!counter) throw new Error('hook not rendered');
  return counter.current;
}

function mount() {
  const seen: Seen = {
    stack: null,
    objectEffectRuns: null,
    functionEffectRuns: null,
  };
  render(<Probe seen={seen} />);
  return {
    seen,
    current: (): UndoStack<string> => {
      if (!seen.stack) throw new Error('hook not rendered');
      return seen.stack;
    },
    objectRuns: () => read(seen.objectEffectRuns),
    functionRuns: () => read(seen.functionEffectRuns),
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useUndoStack (React binding)', () => {
  it('keeps push, undo and clear stable while the object changes with the length', () => {
    const m = mount();
    const empty = m.current();
    assert.equal(empty.canUndo, false);

    act(() => empty.push('a'));
    const one = m.current();
    assert.notEqual(one, empty);
    assert.equal(one.canUndo, true);
    assert.equal(one.push, empty.push);
    assert.equal(one.undo, empty.undo);
    assert.equal(one.clear, empty.clear);

    let popped: string | null = 'not run';
    act(() => {
      popped = one.undo();
    });
    assert.equal(popped, 'a');
    const backEmpty = m.current();
    assert.notEqual(backEmpty, one);
    assert.equal(backEmpty.canUndo, false);
    assert.equal(backEmpty.push, empty.push);

    // Undo on an empty stack changes nothing, so the object survives.
    act(() => backEmpty.undo());
    assert.equal(m.current(), backEmpty);
  });

  it('re-runs an effect keyed on the object after every push, undo and clear', () => {
    const m = mount();
    assert.equal(m.objectRuns(), 1);
    act(() => m.current().push('a'));
    assert.equal(m.objectRuns(), 2);
    act(() => m.current().undo());
    assert.equal(m.objectRuns(), 3);
    act(() => m.current().push('b'));
    assert.equal(m.objectRuns(), 4);
    act(() => m.current().clear());
    assert.equal(m.objectRuns(), 5);
  });

  it('does not re-run an effect keyed on the three functions', () => {
    const m = mount();
    assert.equal(m.functionRuns(), 1);
    act(() => m.current().push('a'));
    act(() => m.current().undo());
    act(() => m.current().push('b'));
    act(() => m.current().clear());
    assert.equal(m.functionRuns(), 1);
  });
});
