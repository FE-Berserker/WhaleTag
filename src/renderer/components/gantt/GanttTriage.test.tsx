/**
 * Co-located tests for the Triage tray extracted from `GanttView.tsx` into
 * `gantt/GanttTriage.tsx` (docs/19 P3-28): the unscheduled cards and their
 * count, the empty caption, the read-only lock, the hand-off of a card's
 * context menu, the drop-active styling, and the one-shot breathing outline
 * driven by `useTriageBreathingHint`. `EntryCard` is replaced by a probe and
 * react-dnd by a monitor the test flips, so the tray's states are reached
 * without synthesising HTML5 drag events.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import { createModuleInjector } from '../../test-support/module-cache';

type TriageModule = typeof import('./GanttTriage');
type EntryCardProps = ComponentProps<
  typeof import('-/components/EntryCard')['default']
>;
type TestingLibrary = typeof import('@testing-library/react');
type RenderResult = ReturnType<TestingLibrary['render']>;

let GanttTriage: TriageModule['default'];
let TRIAGE_HINT_KEY: string;
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

/** What the react-dnd monitor will report on the next render. */
let monitorState: { isOver: boolean; canDrop: boolean } = {
  isOver: false,
  canDrop: true,
};

const t = ((key: string) => key) as unknown as TFunction;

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
const B = entry('b.txt');

/** Stands in for the card: records its path and forwards the menu request. */
function EntryCardProbe({ entry, renderContextMenu }: EntryCardProps) {
  return (
    <div
      data-testid="gantt-triage-card"
      data-path={entry.path}
      onContextMenu={(e) => renderContextMenu?.(entry, e.clientX, e.clientY)}
    />
  );
}

interface Options {
  triage?: DirEntry[];
  scheduledCount?: number;
  readOnly?: boolean;
}

interface Mounted {
  view: RenderResult;
  opened: [DirEntry, number, number][];
  rerender: (next: Options) => void;
}

function mountTriage(triage: DirEntry[], options: Options = {}): Mounted {
  const opened: [DirEntry, number, number][] = [];
  const data = { entries: triage } as unknown as FileCellData;
  const tree = (p: Options) => (
    <GanttTriage
      data={data}
      triage={p.triage ?? triage}
      // A non-zero default keeps the breathing hint out of the other tests.
      scheduledCount={p.scheduledCount ?? 1}
      readOnly={p.readOnly ?? false}
      t={t}
      openEntryMenu={(entry, x, y) => opened.push([entry, x, y])}
    />
  );
  const view = render(tree(options));
  return {
    view,
    opened,
    rerender: (next) => view.rerender(tree({ ...options, ...next })),
  };
}

/** The CSS declarations emotion attached to `el` through its own class. */
function cssOf(el: Element): string {
  const token = Array.from(el.classList).find((c) => c.startsWith('css-'));
  assert.ok(token, 'the element carries no emotion class');
  for (const sheet of Array.from(document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (
        rule instanceof CSSStyleRule &&
        rule.selectorText.split(',').some((s) => s.trim() === `.${token}`)
      ) {
        return rule.style.cssText;
      }
    }
  }
  throw new Error(`no rule found for .${token}`);
}

function backgroundColor(el: Element): string | undefined {
  return /background-color:\s*([^;]+)/.exec(cssOf(el))?.[1];
}

describe('GanttTriage', () => {
  it('always renders the tray, with one card per unscheduled entry in order', () => {
    const { view } = mountTriage([A, B]);
    assert.ok(view.getByTestId('gantt-triage'));
    assert.deepEqual(
      view
        .getAllByTestId('gantt-triage-card')
        .map((node) => node.getAttribute('data-path')),
      [A.path, B.path]
    );
    assert.equal(view.getByText('ganttNoSchedule').textContent, 'ganttNoSchedule');
    assert.equal(view.getByText('2').textContent, '2');
  });

  it('stays mounted with the empty caption when nothing waits', () => {
    const { view } = mountTriage([]);
    assert.ok(view.getByTestId('gantt-triage'));
    assert.ok(
      view.queryByTestId('gantt-triage-card') === null,
      'no card is rendered for an empty tray'
    );
    assert.equal(
      view.getByText('ganttTriageEmpty').textContent,
      'ganttTriageEmpty'
    );
    assert.equal(view.getByText('0').textContent, '0');
  });

  it('shows the lock only in a read-only location', () => {
    assert.ok(mountTriage([A], { readOnly: true }).view.getByTestId('gantt-triage-readonly'));
    cleanup();
    assert.ok(
      mountTriage([A]).view.queryByTestId('gantt-triage-readonly') === null,
      'no lock in a writable location'
    );
  });

  it('hands a card’s context menu to the view with the pointer position', () => {
    const { view, opened } = mountTriage([A]);
    fireEvent.contextMenu(view.getByTestId('gantt-triage-card'), {
      clientX: 300,
      clientY: 120,
    });
    assert.deepEqual(opened, [[A, 300, 120]]);
  });

  it('highlights the tray only while a draggable hovers it and may be dropped', () => {
    const idle = mountTriage([]).view.getByTestId('gantt-triage');
    assert.ok(!/outline:\s*[1-9]/.test(cssOf(idle)), cssOf(idle));
    const idleBackground = backgroundColor(idle);
    assert.ok(idleBackground, 'the idle tray has a background');
    cleanup();

    monitorState = { isOver: true, canDrop: false };
    const refused = mountTriage([]).view.getByTestId('gantt-triage');
    assert.ok(!/outline:\s*[1-9]/.test(cssOf(refused)), cssOf(refused));
    assert.equal(backgroundColor(refused), idleBackground);
    cleanup();

    monitorState = { isOver: true, canDrop: true };
    const active = mountTriage([]).view.getByTestId('gantt-triage');
    assert.match(cssOf(active), /outline:\s*2px/);
    assert.notEqual(backgroundColor(active), idleBackground);
  });

  it('breathes once per session while the schedule is empty and cards wait', () => {
    const { view, rerender } = mountTriage([A], { scheduledCount: 0 });
    const root = view.getByTestId('gantt-triage');
    assert.match(
      cssOf(root),
      /animation:\s*whale-gantt-breath 1\.2s ease-in-out 0s 3/
    );
    assert.equal(sessionStorage.getItem(TRIAGE_HINT_KEY), '1');
    // Filling the schedule switches the outline off again …
    rerender({ scheduledCount: 2 });
    assert.ok(!cssOf(root).includes('animation'), cssOf(root));
    // … and a later empty schedule does not breathe again this session.
    cleanup();
    const again = mountTriage([A], { scheduledCount: 0 }).view.getByTestId(
      'gantt-triage'
    );
    assert.ok(!cssOf(again).includes('animation'), cssOf(again));
  });

  it('stays still while something is scheduled or nothing waits', () => {
    const scheduled = mountTriage([A], { scheduledCount: 2 }).view.getByTestId(
      'gantt-triage'
    );
    assert.ok(!cssOf(scheduled).includes('animation'), cssOf(scheduled));
    cleanup();
    const empty = mountTriage([], { scheduledCount: 0 }).view.getByTestId(
      'gantt-triage'
    );
    assert.ok(!cssOf(empty).includes('animation'), cssOf(empty));
    assert.equal(sessionStorage.getItem(TRIAGE_HINT_KEY), null);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));

  inject('react-dnd', {
    __esModule: true,
    useDrop: (_specFactory: () => unknown) => [
      { isOver: monitorState.isOver, canDrop: monitorState.canDrop },
      (node: unknown) => node,
    ],
  });
  inject('-/components/EntryCard', {
    __esModule: true,
    default: EntryCardProbe,
  });
  // The tray's drop target imports dropped files through the IO context.
  inject('-/hooks/IOActionsContextProvider', {
    __esModule: true,
    useIOActionsContext: () => ({
      importExternalFiles: async () => undefined,
    }),
  });
  const triageModule = require_('./useGanttTriage') as {
    TRIAGE_HINT_KEY: string;
  };
  TRIAGE_HINT_KEY = triageModule.TRIAGE_HINT_KEY;
  GanttTriage = (require_('./GanttTriage') as TriageModule).default;
});
afterEach(() => {
  cleanup();
  monitorState = { isOver: false, canDrop: true };
  sessionStorage.clear();
});
after(() => {
  restore();
  cleanupDom?.();
});
