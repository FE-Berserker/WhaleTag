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

import { GRID_CELL_FOOTER, gridLayout } from './grid-layout';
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
function resizeTo(width: number, height = 600): void {
  act(() => observer!.callback(
    [{ contentRect: { width, height } } as unknown as ResizeObserverEntry],
    observer as unknown as ResizeObserver
  ));
}

interface ProbeProps {
  attached?: boolean;
  viewMode: ViewMode;
  focusIndex?: number | null;
  visibleCount?: number;
  seen: { current: FileListLayout | null };
}

function Probe({
  attached = true,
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
  return attached ? <div ref={layout.gridContainerRef} data-testid="grid-container" /> : null;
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
    resizeTo(1000);
    // A cell plus its 8 px gutter is 108 px: floor((1000 + 8) / 108) = 9
    // columns, each stretched to floor(1000 / 9) = 111 px.
    assert.equal(current().gridColumns, 9);
    assert.equal(current().gridColumnWidth, 111);

    resizeTo(50);
    assert.equal(current().gridColumns, 1);
    assert.equal(current().gridColumnWidth, 50);
  });

  it('can place the whole first screen before the initial observer notification', () => {
    const previous = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({ width: 640, height: 400 } as DOMRect);
    try {
      const { current, rerender } = mount({ attached: false });
      assert.equal(current().gridViewport, null);
      rerender({ attached: true });
      assert.equal(current().gridColumns, 6);
      assert.equal(current().gridViewport?.height, 400);
      const first = current().gridContainerRef;
      resizeTo(640, 400);
      assert.equal(current().gridContainerRef, first);
      resizeTo(0, 0);
      assert.equal(current().gridColumns, 6, 'hidden tabs retain their layout');
      rerender({ attached: false });
      assert.equal(current().gridViewport, null);
      assert.equal(disconnections, 1);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = previous;
    }
  });

  it('reserves scrollbars only when needed and reflows on zoom', () => {
    const viewport = { width: 640, height: 368, scrollbar: 15 };
    const exact = gridLayout(viewport, 100, 12);
    assert.equal(exact.gridColumns, 6);
    assert.equal(exact.gridColumnWidth, 106);
    const overflow = gridLayout(viewport, 100, 13);
    assert.equal(overflow.gridColumns, 5);
    assert.equal(overflow.gridColumnWidth, 125);
    assert.equal(gridLayout({ ...viewport, scrollbar: 0 }, 100, 13).gridColumns, 6);
    assert.equal(gridLayout(viewport, 160, 12).gridColumns, 3);
  });

  it('restores single-column focus after a hidden grid first becomes measurable', () => {
    installRefs();
    mount({ focusIndex: 4 });
    assert.equal(scrolls.length, 0);
    resizeTo(80);
    assert.deepEqual(scrolls[0], ['cell', {
      rowIndex: 4, columnIndex: 0, rowAlign: 'smart', columnAlign: 'smart', behavior: 'auto',
    }]);
  });

  it('measures the grid container while the grid is shown, and stops when it is left', () => {
    const { current, rerender } = mount();
    assert.ok(observer, 'the container is observed in grid view');
    assert.equal(observed, 1);
    resizeTo(640);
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
    const { rerender } = mount({ focusIndex: null });
    resizeTo(400); // 3 columns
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
