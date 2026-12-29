/**
 * Zoom + pan on its own: the wheel clamp, the button step, the reset on
 * navigation, and the drag gesture's lifecycle. `MediaLightbox.keys.test.tsx`
 * covers the keyboard side through the component.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { UseImageZoomPanOptions } from './useImageZoomPan';

type TestingLibrary = typeof import('@testing-library/react');
type ZoomPanModule = typeof import('./useImageZoomPan');

type Props = UseImageZoomPanOptions;

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let renderHook: TestingLibrary['renderHook'];
let useImageZoomPan: ZoomPanModule['useImageZoomPan'];
let cleanupDom: (() => void) | undefined;

const initial: Props = {
  open: true,
  mediaKey: '/album/a.jpg',
  isVideo: false,
};

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render, renderHook } = await import('@testing-library/react'));
  ({ useImageZoomPan } = await import('./useImageZoomPan'));
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

/** Give the hook an image as React would when the loaded node commits. */
function mount(props: Partial<Props> = {}) {
  const view = renderHook((p: Props) => useImageZoomPan(p), {
    initialProps: { ...initial, ...props },
  });
  const img = document.createElement('img');
  view.result.current.imgRef(img);
  return { view, img };
}

type Mounted = ReturnType<typeof mount>;

/** One wheel notch on the image; negative zooms in. Returns the event. */
function wheel(img: HTMLImageElement, deltaY: number): WheelEvent {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  act(() => {
    img.dispatchEvent(event);
  });
  return event;
}

/** The hook's zoom right now. Takes the renderHook view, not the mount pair. */
function zoomOf(view: { result: { current: { zoom: number } } }): number {
  return view.result.current.zoom;
}

function near(actual: number, expected: number): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected about ${expected}, got ${actual}`
  );
}

describe('useImageZoomPan wheel', () => {
  it('follows the actual image node, including a remount with the same URL', () => {
    function Viewer({ id, open = true }: { id: string; open?: boolean }) {
      const { imgRef, zoom } = useImageZoomPan({ ...initial, open });
      return <img key={id} ref={imgRef} src="blob:a" alt="preview" data-zoom={zoom} />;
    }
    const view = render(<Viewer id="first" />);
    const first = view.getByAltText('preview') as HTMLImageElement;
    view.rerender(<Viewer id="replacement" />);
    const replacement = view.getByAltText('preview') as HTMLImageElement;
    assert.ok(first !== replacement);
    assert.ok(!wheel(first, -1).defaultPrevented, 'detached nodes must not consume input');
    assert.ok(wheel(replacement, -1).defaultPrevented);
    assert.equal(replacement.dataset.zoom, '1.15', 'one notch must have exactly one effect');
    view.rerender(<Viewer id="replacement" open={false} />);
    assert.ok(!wheel(replacement, -1).defaultPrevented, 'closing must release the wheel');
    view.rerender(<Viewer id="replacement" />);
    assert.ok(wheel(replacement, 1).defaultPrevented);
    view.unmount();
    assert.ok(!wheel(replacement, -1).defaultPrevented);
  });

  it('zooms by 1.15 per notch and owns the wheel on images', () => {
    const { view, img } = mount();
    assert.equal(zoomOf(view), 1);
    assert.equal(wheel(img, -100).defaultPrevented, true, 'the page must not scroll');
    near(zoomOf(view), 1.15);
    wheel(img, 100);
    near(zoomOf(view), 1);
  });

  it('clamps between 0.5x and 8x', () => {
    const { view, img } = mount();
    for (let i = 0; i < 40; i += 1) wheel(img, -1);
    assert.equal(zoomOf(view), 8);
    for (let i = 0; i < 80; i += 1) wheel(img, 1);
    assert.equal(zoomOf(view), 0.5);
  });

  it('leaves the wheel to the native video controls', () => {
    const { view, img } = mount({ isVideo: true });
    assert.equal(wheel(img, -100).defaultPrevented, false);
    assert.equal(zoomOf(view), 1);
  });
});

describe('useImageZoomPan controls', () => {
  it('steps by 1.25 and resets to fit', () => {
    const { view } = mount();
    act(() => view.result.current.zoomIn());
    assert.equal(zoomOf(view), 1.25);
    act(() => view.result.current.zoomOut());
    assert.equal(zoomOf(view), 1);
    act(() => view.result.current.zoomOut());
    assert.equal(zoomOf(view), 0.8);
    act(() => view.result.current.zoomIn());
    act(() => view.result.current.zoomIn());
    near(zoomOf(view), 1.25);

    act(() => view.result.current.reset());
    assert.equal(zoomOf(view), 1);
    assert.deepEqual(view.result.current.pan, { x: 0, y: 0 });
  });

  it('starts every item at fit', () => {
    const { view } = mount();
    act(() => view.result.current.zoomIn());
    view.rerender({ ...initial, mediaKey: '/album/b.jpg' });
    assert.equal(zoomOf(view), 1);
  });

  it('double-click toggles between fit and 2x, images only', () => {
    const { view } = mount();
    act(() => view.result.current.handleImgDoubleClick());
    assert.equal(zoomOf(view), 2);
    act(() => view.result.current.handleImgDoubleClick());
    assert.equal(zoomOf(view), 1);
    view.rerender({ ...initial, isVideo: true });
    act(() => view.result.current.handleImgDoubleClick());
    assert.equal(zoomOf(view), 1);
  });
});

describe('useImageZoomPan drag', () => {
  /** Mouse-down on the image, the way React would hand it to the hook. */
  function down(mounted: Mounted, x: number, y: number): MouseEvent {
    const event = new MouseEvent('mousedown', {
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      mounted.view.result.current.handleImgMouseDown(
        event as unknown as ReactMouseEvent<HTMLImageElement>
      );
    });
    return event;
  }

  function move(x: number, y: number): void {
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
    });
  }

  function up(): void {
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
  }

  it('ignores a drag at fit, pans when zoomed in, and stops on mouseup', () => {
    const mounted = mount();
    assert.equal(
      down(mounted, 10, 20).defaultPrevented,
      false,
      'at fit the click is left alone'
    );
    assert.equal(mounted.view.result.current.isDragging(), false);
    move(50, 60);
    assert.deepEqual(
      mounted.view.result.current.pan,
      { x: 0, y: 0 },
      'nothing is being dragged'
    );

    act(() => mounted.view.result.current.zoomIn());
    assert.equal(down(mounted, 10, 20).defaultPrevented, true);
    assert.equal(mounted.view.result.current.isDragging(), true);
    move(30, 25);
    assert.deepEqual(mounted.view.result.current.pan, { x: 20, y: 5 });

    up();
    assert.equal(mounted.view.result.current.isDragging(), false);
    move(90, 90);
    assert.deepEqual(
      mounted.view.result.current.pan,
      { x: 20, y: 5 },
      'the gesture ended on mouseup'
    );
  });

  it('a second mouse-down starts a new gesture instead of orphaning the first', () => {
    const mounted = mount();
    act(() => mounted.view.result.current.zoomIn());
    down(mounted, 10, 20);
    move(30, 25);
    assert.deepEqual(mounted.view.result.current.pan, { x: 20, y: 5 });

    down(mounted, 30, 25);
    move(90, 90);
    assert.deepEqual(mounted.view.result.current.pan, { x: 80, y: 70 }, 'from the new anchor');
    up();
    assert.equal(mounted.view.result.current.isDragging(), false);
  });

  it('closing or changing the item ends a gesture', () => {
    const mounted = mount();
    const { view } = mounted;
    act(() => view.result.current.zoomIn());
    down(mounted, 10, 20);
    assert.equal(view.result.current.isDragging(), true);
    view.rerender({ ...initial, mediaKey: '/album/b.jpg' });
    assert.equal(view.result.current.isDragging(), false);

    act(() => view.result.current.zoomIn());
    down(mounted, 10, 20);
    view.rerender({ ...initial, mediaKey: '/album/b.jpg', open: false });
    assert.equal(view.result.current.isDragging(), false);
  });
});
