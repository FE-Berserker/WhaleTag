/**
 * Co-located tests for the timeline callbacks extracted from `GanttView.tsx`
 * into `gantt/useGanttTimelineActions.ts` (docs/19 P3-28): a day drop and a
 * drag commit both become a period tag through the host's
 * `onSetEntryDateTag`, a single click opens the shared period dialog
 * anchored at the pointer, and the handlers keep their identity across
 * re-renders so memoised rows bail out (P1-5). The dialog hook is replaced
 * at the module boundary.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { PointerEvent as ReactPointerEvent } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import { createModuleInjector } from '../../test-support/module-cache';

type ActionsModule = typeof import('./useGanttTimelineActions');
type TestingLibrary = typeof import('@testing-library/react');
type TimelineActions = ReturnType<
  ActionsModule['useGanttTimelineActions']
>;

let useGanttTimelineActions: ActionsModule['useGanttTimelineActions'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

/** What the stubbed `usePeriodTagDialog` was asked to open. */
interface DialogRequest {
  defaultStart: string;
  defaultEnd: string;
  anchorPosition?: { top: number; left: number };
  onConfirm: (tag: string) => void;
}
let opened: DialogRequest[] = [];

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
const A = entry('a.txt');
const A_PERIOD = '20260704-20260706';

/** Only the fields the hook reads; the rest of the host bag is irrelevant. */
function dataWith(overrides: {
  tags?: Record<string, string[]>;
  onSetEntryDateTag?: (entry: DirEntry, tag: string) => void;
} = {}): FileCellData {
  return {
    entries: [A],
    tagsByName: new Map(Object.entries(overrides.tags ?? {})),
    onSetEntryDateTag: overrides.onSetEntryDateTag,
  } as unknown as FileCellData;
}

function pointer(clientX: number, clientY: number): ReactPointerEvent {
  return { clientX, clientY } as unknown as ReactPointerEvent;
}

interface Seen {
  current: TimelineActions | null;
}

function ActionsProbe({
  seen,
  data,
  readOnly,
}: {
  seen: Seen;
  data: FileCellData;
  readOnly: boolean;
}) {
  seen.current = useGanttTimelineActions(data, readOnly, data.tagsByName);
  return null;
}

function mountActions(data: FileCellData, readOnly = false) {
  const seen: Seen = { current: null };
  const probe = (nextData: FileCellData, nextReadOnly: boolean) => (
    <ActionsProbe seen={seen} data={nextData} readOnly={nextReadOnly} />
  );
  const view = render(probe(data, readOnly));
  const current = (): TimelineActions => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return {
    current,
    rerender: () => view.rerender(probe(data, readOnly)),
  };
}

/** A host that records every period-tag write. */
function recorder(): {
  data: FileCellData;
  calls: [DirEntry, string][];
} {
  const calls: [DirEntry, string][] = [];
  return {
    calls,
    data: dataWith({
      onSetEntryDateTag: (entry, tag) => calls.push([entry, tag]),
    }),
  };
}

describe('useGanttTimelineActions', () => {
  it('drops an unscheduled file as a one-day period on the target day', () => {
    const { data, calls } = recorder();
    const { current } = mountActions(data);
    act(() => current().handleDropEntry(A, '2026-07-05'));
    assert.deepEqual(calls, [[A, '20260705-20260705']]);
  });

  it('ignores a drop without a day, in a read-only location, or without a host callback', () => {
    const { data, calls } = recorder();
    const { current } = mountActions(data);
    act(() => current().handleDropEntry(A, null));
    assert.deepEqual(calls, []);

    const readOnly = recorder();
    const readOnlyView = mountActions(readOnly.data, true);
    act(() => readOnlyView.current().handleDropEntry(A, '2026-07-05'));
    assert.deepEqual(readOnly.calls, []);

    const noHost = dataWith();
    assert.doesNotThrow(() =>
      mountActions(noHost).current().handleDropEntry(A, '2026-07-05')
    );
  });

  it('commits a drag or resize as the entry’s new period', () => {
    const { data, calls } = recorder();
    const { current } = mountActions(data);
    act(() =>
      current().handleCommit(A, { startKey: '2026-07-01', endKey: '2026-07-03' })
    );
    assert.deepEqual(calls, [[A, '20260701-20260703']]);
  });

  it('opens the period dialog from the clicked bar, anchored at the pointer', () => {
    const { data, calls } = recorder();
    data.tagsByName.set(A.path, [A_PERIOD]);
    const { current } = mountActions(data);
    act(() => current().handleClickPeriod(A, pointer(100, 50)));
    assert.equal(opened.length, 1);
    assert.equal(opened[0].defaultStart, '2026-07-04');
    assert.equal(opened[0].defaultEnd, '2026-07-06');
    assert.deepEqual(opened[0].anchorPosition, { top: 58, left: 108 });
    // Confirming writes the new period for the entry that was clicked.
    act(() => opened[0].onConfirm('20260710-20260712'));
    assert.deepEqual(calls, [[A, '20260710-20260712']]);
    // The targets are consumed: a second confirm must not write again.
    act(() => opened[0].onConfirm('20260701-20260701'));
    assert.deepEqual(calls, [[A, '20260710-20260712']]);
  });

  it('keeps the period dialog closed when it should', () => {
    const withPeriod = dataWith({ tags: { [A.path]: [A_PERIOD] } });
    const readOnlyView = mountActions(withPeriod, true);
    act(() => readOnlyView.current().handleClickPeriod(A, pointer(1, 1)));
    // Read-only alone is not enough: a host without a write callback stays
    // closed too.
    const noHostView = mountActions(withPeriod);
    act(() => noHostView.current().handleClickPeriod(A, pointer(1, 1)));
    const withoutPeriod = recorder();
    const noPeriodView = mountActions(withoutPeriod.data);
    act(() => noPeriodView.current().handleClickPeriod(A, pointer(1, 1)));
    assert.equal(opened.length, 0);
  });

  it('keeps the timeline handlers stable across re-renders (P1-5)', () => {
    const { data } = recorder();
    const { current, rerender } = mountActions(data);
    const before = current();
    rerender();
    assert.equal(current().handleDropEntry, before.handleDropEntry);
    assert.equal(current().handleCommit, before.handleCommit);
    assert.equal(current().handleClickPeriod, before.handleClickPeriod);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  // One shared function, like the real hook's `useCallback`-backed
  // `openDialog`: a fresh one per render would break handler stability.
  const openDialog = (request: DialogRequest): void => {
    opened.push(request);
  };
  inject('../PeriodTagDialog', {
    __esModule: true,
    usePeriodTagDialog: () => ({ openDialog }),
  });
  useGanttTimelineActions = (require_('./useGanttTimelineActions') as ActionsModule)
    .useGanttTimelineActions;
});
afterEach(() => {
  cleanup();
  opened = [];
});
after(() => {
  restore();
  cleanupDom?.();
});
