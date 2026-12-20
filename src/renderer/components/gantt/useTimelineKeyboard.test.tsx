/**
 * Co-located tests for the keyboard slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): traversal follows the flattened lane order, arrows commit
 * a one-day shift of the focused bar, Space opens the period dialog through
 * the click path, and read-only locations allow focus moves but no writes.
 * The key map itself is covered by `useGanttKeyboardNavigation.test.tsx`.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import { periodWithShift, type GanttChartRow, type GanttPeriod } from '../../domain/gantt';
import { useTimelineKeyboard } from './useTimelineKeyboard';
import type { DisplayRow } from './useTimelineLanes';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let cleanupDom: (() => void) | undefined;

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: 'txt',
  };
}

function row(name: string, startKey = '2030-01-10', endKey = startKey): GanttChartRow {
  return {
    entry: entry(name),
    period: { startKey, endKey },
    thumbDataUrl: null,
    stageValue: null,
    tags: [],
  };
}

/** `scheduled` is sorted by start day; `displayRows` may follow another order. */
const SCHEDULED = [row('a.txt', '2030-01-10'), row('b.txt', '2030-01-12'), row('c.txt', '2030-01-14')];
const BY_NAME = new Map(SCHEDULED.map((r) => [r.entry.name, r]));

function display(names: string[]): DisplayRow[] {
  return names.map((name, laneIndex) => ({ chartRow: BY_NAME.get(name)!, laneIndex }));
}

interface Calls {
  commit: [DirEntry, GanttPeriod][];
  click: { entry: DirEntry; event: React.PointerEvent }[];
  jump: number;
  prevented: string[];
}

function key(calls: Calls, k: string, modifiers: Partial<React.KeyboardEvent> = {}) {
  return {
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault: () => calls.prevented.push(k),
    ...modifiers,
  } as unknown as React.KeyboardEvent;
}

interface Mounted {
  press(k: string, modifiers?: Partial<React.KeyboardEvent>): void;
  focused(): string | null;
  tabIndex(name: string): number;
  calls: Calls;
}

function mount(displayRows: DisplayRow[], readOnly = false): Mounted {
  const calls: Calls = { commit: [], click: [], jump: 0, prevented: [] };
  const { result } = renderHook(() =>
    useTimelineKeyboard({
      scheduled: SCHEDULED,
      displayRows,
      onClick: (clickedEntry, event) => calls.click.push({ entry: clickedEntry, event }),
      onCommit: (entry, next) => calls.commit.push([entry, next]),
      onJumpToToday: () => {
        calls.jump += 1;
      },
      readOnly,
    })
  );
  return {
    press: (k, modifiers) => {
      act(() => result.current.onKeyDown(key(calls, k, modifiers)));
    },
    focused: () => result.current.focusedPath,
    tabIndex: (name) => result.current.tabIndexFor(BY_NAME.get(name)!.entry.path),
    calls,
  };
}

describe('useTimelineKeyboard', () => {
  it('moves the focus down the traversal order and makes only that bar tabbable', () => {
    const view = mount(display(['a.txt', 'b.txt', 'c.txt']));
    assert.equal(view.focused(), null);
    assert.equal(view.tabIndex('a.txt'), -1);
    view.press('ArrowDown');
    assert.equal(view.focused(), BY_NAME.get('a.txt')!.entry.path);
    assert.equal(view.tabIndex('a.txt'), 0);
    assert.equal(view.tabIndex('b.txt'), -1);
    view.press('ArrowDown');
    assert.equal(view.focused(), BY_NAME.get('b.txt')!.entry.path);
    view.press('ArrowUp');
    assert.equal(view.focused(), BY_NAME.get('a.txt')!.entry.path);
    assert.deepEqual(view.calls.prevented, ['ArrowDown', 'ArrowDown', 'ArrowUp']);
  });

  it('wraps around at both ends and follows the lane order, not the schedule order', () => {
    const view = mount(display(['c.txt', 'a.txt', 'b.txt']));
    view.press('ArrowUp');
    assert.equal(view.focused(), BY_NAME.get('b.txt')!.entry.path);
    view.press('ArrowDown');
    assert.equal(view.focused(), BY_NAME.get('c.txt')!.entry.path);
    view.press('ArrowDown');
    assert.equal(view.focused(), BY_NAME.get('a.txt')!.entry.path);
  });

  it('does nothing on an empty timeline', () => {
    const view = mount([]);
    view.press('ArrowDown');
    view.press('ArrowRight');
    assert.equal(view.focused(), null);
    assert.deepEqual(view.calls.commit, []);
  });

  it('commits a one-day shift of the focused bar through onCommit', () => {
    const view = mount(display(['a.txt', 'b.txt', 'c.txt']));
    view.press('ArrowRight');
    assert.deepEqual(view.calls.commit, [], 'nothing is focused yet');
    view.press('ArrowDown');
    view.press('ArrowDown');
    view.press('ArrowRight');
    const b = BY_NAME.get('b.txt')!;
    assert.deepEqual(view.calls.commit, [[b.entry, periodWithShift(b.period, 1)]]);
    assert.deepEqual(view.calls.commit[0][1], { startKey: '2030-01-13', endKey: '2030-01-13' });
    view.press('ArrowLeft');
    view.press('ArrowLeft');
    // Both left presses shift the *scheduled* period: the hook only reports,
    // the owner persists, so the second press repeats the same proposal.
    const shiftedBack = [b.entry, periodWithShift(b.period, -1)];
    assert.deepEqual(view.calls.commit[1], shiftedBack);
    assert.deepEqual(view.calls.commit[2], shiftedBack);
    assert.deepEqual(view.calls.commit[1][1], { startKey: '2030-01-11', endKey: '2030-01-11' });
  });

  it('opens the period dialog of the focused bar through the click path', () => {
    const view = mount(display(['a.txt', 'b.txt']));
    view.press(' ');
    // A length check, not `deepEqual([], ...)`: that assertion narrows the
    // array to `never[]` for the rest of the test.
    assert.equal(view.calls.click.length, 0);
    view.press('ArrowDown');
    view.press(' ');
    assert.equal(view.calls.click.length, 1);
    const [{ entry: clicked, event }] = view.calls.click;
    assert.equal(clicked, BY_NAME.get('a.txt')!.entry);
    assert.equal(event.clientX, 0);
    assert.equal(event.clientY, 0);
    event.preventDefault();
    event.stopPropagation();
  });

  it('jumps to today on T and clears the focus on Escape', () => {
    const view = mount(display(['a.txt']));
    view.press('t');
    view.press('T');
    assert.equal(view.calls.jump, 2);
    view.press('ArrowDown');
    assert.notEqual(view.focused(), null);
    view.press('Escape');
    assert.equal(view.focused(), null);
    assert.equal(view.tabIndex('a.txt'), -1);
  });

  it('lets a read-only location move the focus but never commit or open the dialog', () => {
    const view = mount(display(['a.txt', 'b.txt']), true);
    view.press('ArrowDown');
    view.press('ArrowRight');
    view.press('ArrowLeft');
    view.press(' ');
    assert.equal(view.focused(), BY_NAME.get('a.txt')!.entry.path);
    assert.deepEqual(view.calls.commit, []);
    assert.deepEqual(view.calls.click, []);
    view.press('t');
    assert.equal(view.calls.jump, 1);
  });

  it('ignores modifier chords and unrelated keys', () => {
    const view = mount(display(['a.txt']));
    view.press('ArrowDown', { ctrlKey: true });
    view.press('ArrowDown', { metaKey: true });
    view.press('ArrowDown', { altKey: true });
    view.press('Enter');
    view.press('t', { ctrlKey: true });
    assert.equal(view.focused(), null);
    assert.equal(view.calls.jump, 0);
    assert.deepEqual(view.calls.prevented, []);
    // Shift is not a bail-out modifier on its own.
    view.press('ArrowDown', { shiftKey: true });
    assert.equal(view.focused(), BY_NAME.get('a.txt')!.entry.path);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
