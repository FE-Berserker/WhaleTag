/**
 * Co-located tests for the Triage slice extracted from `GanttView.tsx` into
 * `gantt/useGanttTriage.ts` (docs/19 P3-28): the drop spec — read-only
 * locations refuse the drop, native OS files import without a date tag, and
 * internal cards have their period cleared in one batch — and the one-shot
 * per-session breathing hint. react-dnd and the IO-actions context are
 * replaced at the module boundary, so the drop spec is exercised directly
 * instead of through jsdom's HTML5 drag events.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import type { FileDragItem } from '-/services/dnd';
import { createModuleInjector } from '../../test-support/module-cache';

type TriageModule = typeof import('./useGanttTriage');
type TestingLibrary = typeof import('@testing-library/react');
type DropResult = ReturnType<TriageModule['useTriageDrop']>;

let useTriageDrop: TriageModule['useTriageDrop'];
let useTriageBreathingHint: TriageModule['useTriageBreathingHint'];
let TRIAGE_HINT_KEY: string;
/** The two drag types the tray accepts — taken from the real modules. */
let acceptTypes: [string, string];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

// ─── Stubs at the module boundary ─────────────────────────────────────

interface DropMonitor {
  isOver(): boolean;
  canDrop(): boolean;
}

interface DropSpec {
  accept: unknown[];
  canDrop: () => boolean;
  drop: (item: FileDragItem | { files: File[] }) => void;
  collect: (monitor: DropMonitor) => { isOver: boolean; canDrop: boolean };
}

/** The spec the hook last handed to `useDrop`, captured by the stub. */
let dropSpec: DropSpec | null = null;
/** What the react-dnd monitor will report on the next render. */
let monitorState: { isOver: boolean; canDrop: boolean } = {
  isOver: false,
  canDrop: true,
};

let importCalls: { files: File[]; options: { tagToApply: string | null } }[] =
  [];

// ─── Helpers ──────────────────────────────────────────────────────────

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
const MISSING = entry('missing.txt');

/** Only the fields the drop spec reads; the rest of the host bag is irrelevant. */
function dataWith(overrides: {
  entries?: DirEntry[];
  resolveEntry?: (path: string) => DirEntry | undefined;
  onRemoveEntryDateTags?: (sources: DirEntry[]) => void;
  onRemoveEntryDateTag?: (entry: DirEntry) => void;
} = {}): FileCellData {
  return {
    entries: [A, B],
    tagsByName: new Map(),
    ...overrides,
  } as unknown as FileCellData;
}

function card(paths: string[]): FileDragItem {
  return { paths } as FileDragItem;
}

function spec(): DropSpec {
  if (!dropSpec) throw new Error('useDrop was not called');
  return dropSpec;
}

interface Seen {
  current: DropResult | null;
}

function DropProbe({
  seen,
  data,
  readOnly,
}: {
  seen: Seen;
  data: FileCellData;
  readOnly: boolean;
}) {
  seen.current = useTriageDrop(data, readOnly);
  return null;
}

function mountDrop(data: FileCellData, readOnly = false): DropResult {
  const seen: Seen = { current: null };
  render(<DropProbe seen={seen} data={data} readOnly={readOnly} />);
  if (!seen.current) throw new Error('hook not rendered');
  return seen.current;
}

function HintProbe({
  seen,
  scheduledCount,
  triageCount,
}: {
  seen: { current: boolean | null };
  scheduledCount: number;
  triageCount: number;
}) {
  seen.current = useTriageBreathingHint(scheduledCount, triageCount);
  return null;
}

function mountHint(scheduledCount: number, triageCount: number): boolean {
  const seen: { current: boolean | null } = { current: null };
  render(
    <HintProbe
      seen={seen}
      scheduledCount={scheduledCount}
      triageCount={triageCount}
    />
  );
  if (seen.current === null) throw new Error('hook not rendered');
  return seen.current;
}

// ─── useTriageDrop ────────────────────────────────────────────────────

describe('useTriageDrop', () => {
  it('refuses the drop in a read-only location and accepts it otherwise', () => {
    mountDrop(dataWith(), true);
    assert.equal(spec().canDrop(), false);
    cleanup();
    mountDrop(dataWith());
    assert.equal(spec().canDrop(), true);
  });

  it('accepts both internal cards and native OS files', () => {
    mountDrop(dataWith());
    assert.deepEqual(spec().accept, acceptTypes);
  });

  it('imports native OS files without stamping a date tag', () => {
    mountDrop(dataWith());
    const file = new File(['x'], 'os.txt');
    spec().drop({ files: [file] });
    assert.deepEqual(importCalls, [
      { files: [file], options: { tagToApply: null } },
    ]);
  });

  it('clears the period of every dropped card in one batch', () => {
    const batches: DirEntry[][] = [];
    mountDrop(
      dataWith({
        onRemoveEntryDateTags: (sources) => batches.push(sources),
      })
    );
    spec().drop(card([B.path, A.path]));
    assert.deepEqual(batches, [[B, A]]);
  });

  it('resolves paths against the host and skips the ones it does not know', () => {
    const batches: DirEntry[][] = [];
    const map = new Map([
      [B.path, B],
      [MISSING.path, MISSING],
    ]);
    mountDrop(
      dataWith({
        // The host map knows the entry the directory listing lacks.
        resolveEntry: (path) => map.get(path),
        onRemoveEntryDateTags: (sources) => batches.push(sources),
      })
    );
    spec().drop(card([A.path, B.path, '/root/nowhere.txt']));
    // A.path falls back to the linear scan of `entries`.
    assert.deepEqual(batches, [[A, B]]);
  });

  it('does nothing when none of the paths resolve', () => {
    const batches: DirEntry[][] = [];
    mountDrop(
      dataWith({ onRemoveEntryDateTags: (sources) => batches.push(sources) })
    );
    spec().drop(card(['/root/nowhere.txt']));
    assert.deepEqual(batches, []);
  });

  it('falls back to the per-entry callback for a legacy host', () => {
    const singles: DirEntry[] = [];
    mountDrop(
      dataWith({ onRemoveEntryDateTag: (entry) => singles.push(entry) })
    );
    spec().drop(card([A.path, B.path]));
    assert.deepEqual(singles, [A, B]);
  });

  it('flags the tray only while a draggable hovers it and may be dropped', () => {
    monitorState = { isOver: false, canDrop: true };
    assert.equal(mountDrop(dataWith()).dropActive, false);
    cleanup();
    monitorState = { isOver: true, canDrop: false };
    assert.equal(mountDrop(dataWith()).dropActive, false);
    cleanup();
    monitorState = { isOver: true, canDrop: true };
    assert.equal(mountDrop(dataWith()).dropActive, true);
  });
});

// ─── useTriageBreathingHint ───────────────────────────────────────────

describe('useTriageBreathingHint', () => {
  it('breathes the first time an empty schedule has cards waiting', () => {
    assert.equal(mountHint(0, 2), true);
    assert.equal(sessionStorage.getItem(TRIAGE_HINT_KEY), '1');
  });

  it('breathes only once per session', () => {
    assert.equal(mountHint(0, 2), true);
    cleanup();
    assert.equal(mountHint(0, 3), false);
  });

  it('stays still while something is scheduled or nothing is waiting', () => {
    assert.equal(mountHint(1, 2), false);
    cleanup();
    assert.equal(mountHint(0, 0), false);
    assert.equal(sessionStorage.getItem(TRIAGE_HINT_KEY), null);
  });

  it('stops as soon as the schedule fills, before the timer fires', () => {
    const realSetTimeout = window.setTimeout;
    const realClearTimeout = window.clearTimeout;
    let cleared = false;
    window.setTimeout = (() => 1) as unknown as typeof window.setTimeout;
    window.clearTimeout = (() => {
      cleared = true;
    }) as unknown as typeof window.clearTimeout;
    try {
      const seen: { current: boolean | null } = { current: null };
      const tree = (scheduledCount: number) => (
        <HintProbe seen={seen} scheduledCount={scheduledCount} triageCount={1} />
      );
      const view = render(tree(0));
      assert.equal(seen.current, true);
      view.rerender(tree(1));
      assert.equal(seen.current, false);
      assert.equal(cleared, true, 'the hint timer was not disarmed');
    } finally {
      window.setTimeout = realSetTimeout;
      window.clearTimeout = realClearTimeout;
    }
  });

  it('stops breathing when the hint timer fires', () => {
    const realSetTimeout = window.setTimeout;
    const realClearTimeout = window.clearTimeout;
    let fired: (() => void) | null = null;
    window.setTimeout = ((fn: () => void) => {
      fired = fn;
      return 1;
    }) as unknown as typeof window.setTimeout;
    window.clearTimeout = (() => undefined) as unknown as typeof window.clearTimeout;
    try {
      const seen: { current: boolean | null } = { current: null };
      render(
        <HintProbe seen={seen} scheduledCount={0} triageCount={1} />
      );
      assert.equal(seen.current, true);
      if (!fired) throw new Error('the hint timer was not armed');
      act(() => fired?.());
      assert.equal(seen.current, false);
    } finally {
      window.setTimeout = realSetTimeout;
      window.clearTimeout = realClearTimeout;
    }
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));

  inject('react-dnd', {
    __esModule: true,
    useDrop: (specFactory: () => DropSpec) => {
      dropSpec = specFactory();
      return [
        { isOver: monitorState.isOver, canDrop: monitorState.canDrop },
        (node: unknown) => node,
      ];
    },
  });
  inject('-/hooks/IOActionsContextProvider', {
    __esModule: true,
    useIOActionsContext: () => ({
      importExternalFiles: async (
        files: File[],
        options: { tagToApply: string | null }
      ) => {
        importCalls.push({ files, options });
      },
    }),
  });
  const triage = require_('./useGanttTriage') as TriageModule;
  ({ useTriageDrop, useTriageBreathingHint, TRIAGE_HINT_KEY } = triage);
  const { DND_TYPE_FILE } = require_('-/services/dnd') as typeof import('-/services/dnd');
  const { NativeTypes } = require_('react-dnd-html5-backend') as typeof import('react-dnd-html5-backend');
  acceptTypes = [DND_TYPE_FILE, NativeTypes.FILE];
});
afterEach(() => {
  cleanup();
  dropSpec = null;
  importCalls = [];
  monitorState = { isOver: false, canDrop: true };
  sessionStorage.clear();
});
after(() => {
  restore();
  cleanupDom?.();
});
