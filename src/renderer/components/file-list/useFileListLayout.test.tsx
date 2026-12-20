/**
 * Co-located tests for the grid layout + keyboard scrolling block extracted
 * from `FileList.tsx` into `file-list/useFileListLayout.ts` (P2 FileList
 * split): the column math derived from the measured viewport width, the
 * container observer that feeds it, and the effect that keeps the focused
 * row / cell inside the viewport. jsdom has no ResizeObserver, so a minimal
 * fake stands in for it.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRef } from 'react';
import type { GridImperativeAPI, ListImperativeAPI } from 'react-window';

import { GRID_CELL_FOOTER } from '-/components/GridCell';
import type { ViewMode } from '../../../shared/whale-meta';
import {
  useFileListLayout,
  type FileListLayout,
} from './useFileListLayout';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const ENTRY_SIZE = 100;

let observer: FakeResizeObserver | null = null;
let observed = 0;
let disconnections = 0;
let savedResizeObserver: unknown;

/** Stands in for jsdom's missing ResizeObserver; hands its callback to the test. */
function rememberObserver(instance: FakeResizeObserver): void {
  observer = instance;
}

class FakeResizeObserver {
  readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    rememberObserver(this);
  }
  observe(): void {
    observed += 1;
  }
  disconnect(): void {
    disconnections += 1;
  }
}

// `createRef` returns a read-only `RefObject`; the tests write `current`.
const listRef: { current: ListImperativeAPI | null } =
  createRef<ListImperativeAPI>();
const gridRef: { current: GridImperativeAPI | null } =
  createRef<GridImperativeAPI>();
const scrolls: Array<['row' | 'cell', unknown]> = [];
interface ProbeProps {
  viewMode: ViewMode;
  focusIndex?: number | null;
  visibleCount?: number;
  seen: { current: FileListLayout | null };
}

function Probe({
  viewMode,
  focusIndex = null,
  visibleCount = 10,
  seen,
}: ProbeProps) {
  const layout = useFileListLayout({
    viewMode,
    entrySize: ENTRY_SIZE,
    focusIndex,
    visibleCount,
    listRef,
    gridRef,
  });
  seen.current = layout;
  return <div ref={layout.gridContainerRef} data-testid="grid-container" />;
}

function mount(props: Partial<ProbeProps> = {}) {
  const seen = { current: null as FileListLayout | null };
  const view = render(<Probe viewMode="grid" {...props} seen={seen} />);
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  const rerender = (next: Partial<ProbeProps>) =>
    view.rerender(<Probe viewMode="grid" {...props} {...next} seen={seen} />);
  return { current, rerender };
}

function installRefs(): void {
  listRef.current = {
    scrollToRow: (args: unknown) => scrolls.push(['row', args]),
  } as unknown as ListImperativeAPI;
  gridRef.current = {
    scrollToCell: (args: unknown) => scrolls.push(['cell', args]),
  } as unknown as GridImperativeAPI;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  savedResizeObserver = globalThis.ResizeObserver;
  (globalThis as { ResizeObserver: unknown }).ResizeObserver =
    FakeResizeObserver;
});

afterEach(() => {
  cleanup();
  listRef.current = null;
  gridRef.current = null;
  scrolls.length = 0;
  observer = null;
  observed = 0;
  disconnections = 0;
});

after(() => {
  (globalThis as { ResizeObserver: unknown }).ResizeObserver =
    savedResizeObserver;
  cleanupDom?.();
});

describe('useFileListLayout', () => {
  it('starts with one column at the zoomed cell size until the viewport is measured', () => {
    const { current } = mount();
    assert.equal(current().gridColumns, 1);
    assert.equal(current().gridColumnWidth, ENTRY_SIZE);
    assert.equal(current().gridRowHeight, ENTRY_SIZE + GRID_CELL_FOOTER);
  });

  it('derives stretched columns from the measured viewport width', () => {
    const { current } = mount();
    act(() => current().handleGridResize(1000));
    // A cell plus its 8 px gutter is 108 px: floor((1000 + 8) / 108) = 9
    // columns, each stretched to floor(1000 / 9) = 111 px.
    assert.equal(current().gridColumns, 9);
    assert.equal(current().gridColumnWidth, 111);

    act(() => current().handleGridResize(50));
    assert.equal(current().gridColumns, 1);
    assert.equal(current().gridColumnWidth, 50);
  });

  it('keeps the resize handler stable across renders and view changes', () => {
    // No render count here: React already skips a same-value state update and
    // may still call the component once while doing so, so counting would
    // test React's internals. What react-window's Grid depends on is that the
    // `onResize` it subscribed with stays the same function.
    const { current, rerender } = mount();
    const first = current().handleGridResize;
    act(() => first(640));
    assert.equal(current().gridColumns, 6); // floor((640 + 8) / 108)
    act(() => first(640));
    assert.equal(current().gridColumns, 6);
    assert.equal(current().handleGridResize, first);
    rerender({ viewMode: 'list' });
    assert.equal(current().handleGridResize, first);
  });

  it('measures the grid container while the grid is shown, and stops when it is left', () => {
    const { current, rerender } = mount();
    assert.ok(observer, 'the container is observed in grid view');
    assert.equal(observed, 1);
    act(() => {
      observer!.callback(
        [{ contentRect: { width: 640 } } as unknown as ResizeObserverEntry],
        observer as unknown as ResizeObserver
      );
    });
    assert.equal(current().gridColumns, 6); // floor((640 + 8) / 108)
    rerender({ viewMode: 'list' });
    assert.equal(disconnections, 1);
  });

  it('does not observe anything outside the grid view', () => {
    mount({ viewMode: 'list' });
    assert.equal(observer, null);
  });

  it('scrolls the list to the focused row', () => {
    installRefs();
    mount({ viewMode: 'list', focusIndex: 3 });
    assert.deepEqual(scrolls, [
      ['row', { index: 3, align: 'smart', behavior: 'auto' }],
    ]);
  });

  it('scrolls the grid to the focused cell, derived from the column count', () => {
    installRefs();
    const { current, rerender } = mount({ focusIndex: null });
    act(() => current().handleGridResize(400)); // 3 columns
    rerender({ focusIndex: 7 });
    assert.deepEqual(scrolls, [
      [
        'cell',
        {
          rowIndex: 2,
          columnIndex: 1,
          rowAlign: 'smart',
          columnAlign: 'smart',
          behavior: 'auto',
        },
      ],
    ]);
  });

  it('leaves the scroll alone without a row to scroll to', () => {
    installRefs();
    const { rerender } = mount({
      viewMode: 'list',
      focusIndex: 0,
      visibleCount: 0,
    });
    rerender({ focusIndex: 5 });
    rerender({ viewMode: 'gallery', focusIndex: 0, visibleCount: 10 });
    assert.deepEqual(scrolls, []);
  });
});
