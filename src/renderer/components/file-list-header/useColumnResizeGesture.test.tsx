/**
 * The column-resize gesture on its own: preview while the pointer moves, one
 * commit on pointerup, and nothing left behind on cancel, lost capture or
 * unmount. The strip that hosts it (`RowColumnLabels`) has its own tests.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PointerEvent as ReactPointerEvent } from 'react';

import type { ResizableColumnKey } from './column-width';

type TestingLibrary = typeof import('@testing-library/react');
type GestureModule = typeof import('./useColumnResizeGesture');

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useColumnResizeGesture: GestureModule['useColumnResizeGesture'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  ({ useColumnResizeGesture } = await import('./useColumnResizeGesture'));
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

/** The pointer target the way the hook reads it: id, x and the capture API. */
function captureTarget(captureFails = false) {
  const element = document.createElement('div');
  const capture = { set: 0, release: 0 };
  element.setPointerCapture = () => {
    capture.set += 1;
    if (captureFails) throw new Error('pointer capture unavailable');
  };
  element.releasePointerCapture = () => {
    capture.release += 1;
    // Like a browser asked to release a pointer it never captured.
    if (captureFails) throw new Error('no active pointer capture');
  };
  return { element, capture };
}

/**
 * A pointer event the way the hook reads it; `prevented` counts the calls to
 * `preventDefault()`.
 */
type FakePointerEvent = ReactPointerEvent<HTMLElement> & { readonly prevented: number };

function pointer(
  element: HTMLElement,
  pointerId: number,
  clientX: number
): FakePointerEvent {
  const prevented: boolean[] = [];
  const event = {
    pointerId,
    clientX,
    currentTarget: element,
    preventDefault: () => prevented.push(true),
    stopPropagation: () => undefined,
  };
  return Object.defineProperty(event, 'prevented', {
    get: () => prevented.length,
  }) as unknown as FakePointerEvent;
}

/** A window-level pointerup/cancel such as the capture fallback listens to. */
function windowPointer(type: 'pointerup' | 'pointercancel', pointerId: number, clientX: number) {
  const event = new MouseEvent(type, { clientX, bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
}

function watchWindowFallbackListeners() {
  const originalAdd = window.addEventListener;
  const originalRemove = window.removeEventListener;
  const types = new Set(['pointerup', 'pointercancel']);
  let active = 0;
  window.addEventListener = function (
    this: Window,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    if (types.has(type)) active += 1;
    return originalAdd.call(window, type, listener, options);
  } as typeof window.addEventListener;
  window.removeEventListener = function (
    this: Window,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) {
    if (types.has(type)) active -= 1;
    return originalRemove.call(window, type, listener, options);
  } as typeof window.removeEventListener;
  return {
    get active() {
      return active;
    },
    restore() {
      window.addEventListener = originalAdd;
      window.removeEventListener = originalRemove;
    },
  };
}

const WIDTHS: Record<ResizableColumnKey, number> = {
  name: 300,
  size: 80,
  modified: 150,
};

describe('useColumnResizeGesture', () => {
  it('previews locally and commits exactly the final width on pointerup', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget();

    assert.equal(result.current.renderedColumnWidths, WIDTHS);
    assert.equal(result.current.columnWidthPreview, null);

    const down = pointer(element, 1, 100);
    act(() => result.current.onResizePointerDown('name')(down));
    assert.equal(down.prevented, 1, 'a press on a handle must not start a text selection');
    assert.equal(capture.set, 1);
    assert.equal(document.body.style.cursor, 'col-resize');

    act(() => result.current.onResizePointerMove(pointer(element, 1, 130)));
    assert.equal(result.current.renderedColumnWidths.name, 330);
    assert.deepEqual(result.current.columnWidthPreview, {
      columnKey: 'name',
      width: 330,
    });
    act(() => result.current.onResizePointerMove(pointer(element, 1, 150)));
    assert.equal(result.current.renderedColumnWidths.name, 350);
    assert.deepEqual(commits, [], 'pointer moves must not persist');

    // No trailing move at the release coordinate: pointerup supplies the
    // final value itself.
    act(() =>
      result.current.finishResize({ pointerId: 1, clientX: 165 }, true)
    );
    assert.deepEqual(commits, [['name', 365]]);
    assert.equal(result.current.renderedColumnWidths, WIDTHS);
    assert.equal(result.current.columnWidthPreview, null);
    assert.equal(capture.release, 1);
    assert.equal(document.body.style.cursor, '');
    assert.deepEqual(WIDTHS, { name: 300, size: 80, modified: 150 });
  });

  it('ignores the moves and releases of another pointer, and a second press', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget();
    act(() =>
      result.current.onResizePointerDown('modified')(pointer(element, 1, 100))
    );
    const second = pointer(element, 2, 900);
    act(() => result.current.onResizePointerDown('modified')(second));
    assert.equal(second.prevented, 0, 'a second press does not start a drag');
    assert.equal(capture.set, 1);

    act(() => result.current.onResizePointerMove(pointer(element, 2, 500)));
    assert.equal(result.current.columnWidthPreview, null);
    act(() =>
      result.current.finishResize({ pointerId: 2, clientX: 500 }, true)
    );
    assert.deepEqual(commits, []);
    assert.equal(capture.release, 0, 'the running drag keeps its capture');
    assert.equal(document.body.style.cursor, 'col-resize');

    act(() => result.current.onResizePointerMove(pointer(element, 1, 130)));
    assert.equal(result.current.renderedColumnWidths.modified, 180);
    act(() =>
      result.current.finishResize({ pointerId: 1, clientX: 130 }, true)
    );
    assert.deepEqual(commits, [['modified', 180]]);
  });

  it('persists neither a click on the handle nor a drag back to its origin', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget();
    act(() => result.current.onResizePointerDown('size')(pointer(element, 1, 100)));
    act(() => result.current.finishResize({ pointerId: 1, clientX: 100 }, true));
    act(() => result.current.onResizePointerDown('size')(pointer(element, 2, 100)));
    act(() => result.current.onResizePointerMove(pointer(element, 2, 180)));
    assert.equal(result.current.renderedColumnWidths.size, 128, 'preview is clamped');
    act(() => result.current.finishResize({ pointerId: 2, clientX: 100 }, true));
    assert.deepEqual(commits, []);
    assert.equal(result.current.renderedColumnWidths, WIDTHS);
    assert.equal(capture.release, 2);
  });

  it('clamps the commit to the column bounds, like the preview', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element } = captureTarget();
    act(() => result.current.onResizePointerDown('name')(pointer(element, 1, 100)));
    act(() => result.current.onResizePointerMove(pointer(element, 1, -500)));
    assert.equal(result.current.renderedColumnWidths.name, 120);
    act(() => result.current.finishResize({ pointerId: 1, clientX: 5000 }, true));
    assert.deepEqual(commits, [['name', 600]]);
  });

  it('restores the controlled width on cancel and lost capture without committing', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget();
    act(() => result.current.onResizePointerDown('name')(pointer(element, 1, 100)));
    act(() => result.current.onResizePointerMove(pointer(element, 1, 160)));
    assert.equal(result.current.renderedColumnWidths.name, 360);
    act(() => result.current.finishResize({ pointerId: 1, clientX: 160 }, false));
    assert.equal(result.current.renderedColumnWidths, WIDTHS);
    assert.equal(capture.release, 1, 'pointercancel still owns its capture');

    act(() => result.current.onResizePointerDown('name')(pointer(element, 2, 100)));
    act(() => result.current.onResizePointerMove(pointer(element, 2, 160)));
    act(() =>
      result.current.finishResize({ pointerId: 2, clientX: 160 }, false, false)
    );
    assert.equal(result.current.renderedColumnWidths, WIDTHS);
    assert.equal(capture.release, 1, 'lostpointercapture must not release again');
    assert.equal(document.body.style.cursor, '');
    assert.deepEqual(commits, []);
  });

  it('falls back to window listeners when capture fails, and removes them', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result, unmount } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget(true);
    const listeners = watchWindowFallbackListeners();
    try {
      act(() =>
        result.current.onResizePointerDown('name')(pointer(element, 1, 100))
      );
      assert.equal(listeners.active, 2);

      act(() => {
        window.dispatchEvent(windowPointer('pointerup', 1, 150));
      });
      assert.deepEqual(commits, [['name', 350]]);
      assert.equal(listeners.active, 0);
      assert.equal(document.body.style.cursor, '');
      assert.equal(capture.release, 1, 'a refused capture release is swallowed');
      act(() => {
        window.dispatchEvent(windowPointer('pointerup', 1, 150));
      });
      assert.equal(commits.length, 1, 'a removed fallback cannot commit twice');

      act(() =>
        result.current.onResizePointerDown('name')(pointer(element, 2, 100))
      );
      assert.equal(listeners.active, 2);
      act(() => {
        window.dispatchEvent(windowPointer('pointercancel', 2, 150));
      });
      assert.equal(listeners.active, 0);
      assert.equal(commits.length, 1, 'cancellation must not commit');

      act(() =>
        result.current.onResizePointerDown('name')(pointer(element, 3, 100))
      );
      assert.equal(listeners.active, 2);
      act(() => unmount());
      assert.equal(listeners.active, 0);
      act(() => {
        window.dispatchEvent(windowPointer('pointerup', 3, 150));
      });
      assert.equal(commits.length, 1, 'unmount must remove the fallback');
    } finally {
      listeners.restore();
    }
  });

  it('cancels an active drag on unmount and releases its capture', () => {
    const commits: [ResizableColumnKey, number][] = [];
    const { result, unmount } = renderHook(() =>
      useColumnResizeGesture(WIDTHS, (columnKey, width) =>
        commits.push([columnKey, width])
      )
    );
    const { element, capture } = captureTarget();
    act(() => result.current.onResizePointerDown('size')(pointer(element, 1, 100)));
    act(() => result.current.onResizePointerMove(pointer(element, 1, 150)));
    assert.equal(result.current.renderedColumnWidths.size, 128);
    act(() => unmount());
    assert.deepEqual(commits, []);
    assert.equal(capture.release, 1);
    assert.equal(document.body.style.cursor, '');
  });
});
