/**
 * Co-located tests for the drop-target slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): the scroller accepts internal cards and native OS files,
 * read-only locations refuse the drop, a native drop imports the files with
 * today's period tag, an internal drop schedules every resolvable card on
 * today, and the callback ref feeds both the forwarded scroller ref and the
 * react-dnd connector. react-dnd and the IO-actions context are replaced at
 * the module boundary, so the drop spec is exercised directly instead of
 * through jsdom's HTML5 drag events.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { DirEntry } from '../../../shared/ipc-types';
import { periodTagFromRange, todayKey } from '../../domain/gantt';
import type { FileDragItem } from '-/services/dnd';
import { createModuleInjector } from '../../test-support/module-cache';

type DropModule = typeof import('./useTimelineDropTarget');
type HookOptions = Parameters<DropModule['useTimelineDropTarget']>[0];
type DropResult = ReturnType<DropModule['useTimelineDropTarget']>;
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

let useTimelineDropTarget: DropModule['useTimelineDropTarget'];
/** The two drag types the timeline accepts — taken from the real modules. */
let acceptTypes: [string, string];

// ─── Stubs at the module boundary ─────────────────────────────────────

interface DropSpec {
  accept: unknown[];
  canDrop: () => boolean;
  drop: (item: FileDragItem | { files: File[] }) => void;
  collect: (monitor: { isOver(): boolean; canDrop(): boolean }) => {
    isOver: boolean;
    canDrop: boolean;
  };
}

/** The spec the hook last handed to `useDrop`, captured by the stub. */
let dropSpec: DropSpec | null = null;
/** Nodes the hook passed to the react-dnd connector. */
let connectorNodes: unknown[] = [];
/** What the stub monitor reports; the hook only forwards it. */
const monitorState = { isOver: false, canDrop: true };

type ImportOptions = { tagToApply: string | null };
let importCalls: { files: File[]; options: ImportOptions }[] = [];
/** Whether the next import resolves or rejects. */
let importRejects = false;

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
const HIDDEN = entry('hidden.txt');

function spec(): DropSpec {
  if (!dropSpec) throw new Error('useDrop was not called');
  return dropSpec;
}

interface Seen {
  current: DropResult | null;
}

function DropProbe({ seen, args }: { seen: Seen; args: HookOptions }) {
  seen.current = useTimelineDropTarget(args);
  return null;
}

function mount(overrides: Partial<HookOptions> = {}): DropResult {
  const seen: Seen = { current: null };
  const args: HookOptions = {
    scrollerRef: { current: null },
    readOnly: false,
    entries: [A, B],
    onDropEntry: () => undefined,
    ...overrides,
  };
  render(<DropProbe seen={seen} args={args} />);
  if (!seen.current) throw new Error('hook not rendered');
  return seen.current;
}

function card(paths: string[]): FileDragItem {
  return { paths } as FileDragItem;
}

const todayTag = () => periodTagFromRange({ startKey: todayKey(), endKey: todayKey() });

// ─── useTimelineDropTarget ────────────────────────────────────────────

describe('useTimelineDropTarget', () => {
  it('accepts both internal cards and native OS files', () => {
    mount();
    assert.deepEqual(spec().accept, acceptTypes);
  });

  it('refuses the drop in a read-only location and accepts it otherwise', () => {
    mount({ readOnly: true });
    assert.equal(spec().canDrop(), false);
    cleanup();
    mount();
    assert.equal(spec().canDrop(), true);
  });

  it('forwards the react-dnd monitor state', () => {
    mount();
    assert.deepEqual(
      spec().collect({ isOver: () => true, canDrop: () => false }),
      { isOver: true, canDrop: false }
    );
  });

  it('imports native OS files with today as their period', () => {
    mount();
    const file = new File(['x'], 'os.txt');
    spec().drop({ files: [file] });
    assert.deepEqual(importCalls, [{ files: [file], options: { tagToApply: todayTag() } }]);
    assert.ok(importCalls[0].options.tagToApply !== null);
  });

  it('keeps a failed import from becoming an unhandled rejection', async () => {
    mount();
    importRejects = true;
    assert.doesNotThrow(() => spec().drop({ files: [new File(['x'], 'os.txt')] }));
    // Let the rejection travel through the hook's catch.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(importCalls.length, 1);
  });

  it('schedules every dropped card on today, in drop order', () => {
    const drops: [DirEntry, string | null][] = [];
    mount({ onDropEntry: (e, day) => drops.push([e, day]) });
    spec().drop(card([B.path, A.path]));
    assert.deepEqual(drops, [
      [B, todayKey()],
      [A, todayKey()],
    ]);
  });

  it('resolves paths against the resolver first, then the entries list', () => {
    const drops: [DirEntry, string | null][] = [];
    const visible = new Map([
      [HIDDEN.path, HIDDEN],
      [B.path, B],
    ]);
    mount({
      resolveEntry: (path) => visible.get(path),
      onDropEntry: (e, day) => drops.push([e, day]),
    });
    spec().drop(card([HIDDEN.path, B.path, A.path, '/root/nowhere.txt']));
    assert.deepEqual(
      drops.map(([e]) => e.name),
      ['hidden.txt', 'b.txt', 'a.txt']
    );
  });

  it('does nothing when none of the paths resolve', () => {
    const drops: [DirEntry, string | null][] = [];
    mount({ onDropEntry: (e, day) => drops.push([e, day]) });
    spec().drop(card(['/root/nowhere.txt']));
    assert.deepEqual(drops, []);
  });

  it('feeds the callback ref to the forwarded scroller ref and the connector', () => {
    const scrollerRef: { current: HTMLDivElement | null } = { current: null };
    const result = mount({ scrollerRef });
    const node = document.createElement('div');
    assert.equal(scrollerRef.current, null);
    result.setScrollerNode(node);
    assert.equal(scrollerRef.current, node);
    assert.deepEqual(connectorNodes, [node]);
    result.setScrollerNode(null);
    assert.equal(scrollerRef.current, null);
    assert.deepEqual(connectorNodes, [node, null]);
    assert.equal(typeof result.dropRef, 'function');
  });
});

// ─── Setup ────────────────────────────────────────────────────────────

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));

  inject('react-dnd', {
    __esModule: true,
    useDrop: (specFactory: () => DropSpec) => {
      dropSpec = specFactory();
      return [
        { isOver: monitorState.isOver, canDrop: monitorState.canDrop },
        (node: unknown) => {
          connectorNodes.push(node);
        },
      ];
    },
  });
  inject('-/hooks/IOActionsContextProvider', {
    __esModule: true,
    useIOActionsContext: () => ({
      importExternalFiles: async (files: File[], options: ImportOptions) => {
        importCalls.push({ files, options });
        if (importRejects) throw new Error('import failed');
      },
    }),
  });
  ({ useTimelineDropTarget } = require_('./useTimelineDropTarget') as DropModule);
  const { DND_TYPE_FILE } = require_('-/services/dnd') as typeof import('-/services/dnd');
  const { NativeTypes } = require_('react-dnd-html5-backend') as typeof import('react-dnd-html5-backend');
  acceptTypes = [DND_TYPE_FILE, NativeTypes.FILE];
});
afterEach(() => {
  cleanup();
  dropSpec = null;
  connectorNodes = [];
  importCalls = [];
  importRejects = false;
});
after(() => {
  restore();
  cleanupDom?.();
});
