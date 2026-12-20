import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useChartSizeRange } from './useChartSizeRange';

type TestingLibrary = typeof import('@testing-library/react');
let render: TestingLibrary['render'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

/** The hook's result as of the last render. */
let sizeRange: [number, number] | null = null;

/** Stands in for ResizeObserver: keeps the element it was given until the test fires it. */
class FakeResizeObserver {
  static observers: FakeResizeObserver[] = [];
  el: Element | null = null;
  disconnected = false;
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.observers.push(this);
  }
  observe(el: Element) {
    this.el = el;
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  fire() {
    this.callback();
  }
}

const lastObserver = () => FakeResizeObserver.observers[FakeResizeObserver.observers.length - 1];
let rect = { width: 1200, height: 600 };

function Probe({ show }: { show: boolean }) {
  const hook = useChartSizeRange();
  sizeRange = hook.sizeRange;
  return show ? <div ref={hook.containerRef} data-testid="box" /> : null;
}

let originalObserver: typeof ResizeObserver | undefined;
let originalRect: typeof HTMLElement.prototype.getBoundingClientRect | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, act, cleanup } = await import('@testing-library/react'));
  originalObserver = globalThis.ResizeObserver;
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ width: rect.width, height: rect.height, top: 0, left: 0, right: rect.width, bottom: rect.height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
});
afterEach(() => {
  cleanup();
  FakeResizeObserver.observers = [];
  rect = { width: 1200, height: 600 };
});
after(() => {
  if (originalObserver) globalThis.ResizeObserver = originalObserver;
  if (originalRect) HTMLElement.prototype.getBoundingClientRect = originalRect;
  cleanupDom?.();
});

describe('useChartSizeRange', () => {
  it('scales the band off the shorter edge of the element, a twelfth of it within 14 to 72 px', () => {
    render(<Probe show />);
    assert.deepEqual(sizeRange, [20, 50]);
    assert.ok(lastObserver().el === document.querySelector('[data-testid="box"]'));
  });

  it('clamps the band for a tiny panel and for a very large one', () => {
    rect = { width: 100, height: 60 };
    render(<Probe show />);
    assert.deepEqual(sizeRange, [10, 14]);
    rect = { width: 4000, height: 2000 };
    act(() => lastObserver().fire());
    assert.deepEqual(sizeRange, [29, 72]);
  });

  it('keeps the default band while the element has no size, and keeps watching it', () => {
    rect = { width: 0, height: 0 };
    render(<Probe show />);
    assert.deepEqual(sizeRange, [14, 72]);
    assert.ok(lastObserver().el === document.querySelector('[data-testid="box"]'));
    rect = { width: 600, height: 300 };
    act(() => lastObserver().fire());
    assert.deepEqual(sizeRange, [10, 25]);
  });

  it('follows the band when the element is resized', () => {
    render(<Probe show />);
    assert.deepEqual(sizeRange, [20, 50]);
    rect = { width: 100, height: 60 };
    act(() => lastObserver().fire());
    assert.deepEqual(sizeRange, [10, 14]);
    assert.equal(FakeResizeObserver.observers.length, 1);
  });

  it('stops watching the element when the view unmounts', () => {
    const view = render(<Probe show />);
    view.unmount();
    assert.equal(FakeResizeObserver.observers[0].disconnected, true);
  });

  it('stops watching the element it no longer measures and watches the one that takes its place', () => {
    const view = render(<Probe show />);
    const first = document.querySelector('[data-testid="box"]');
    assert.ok(lastObserver().el === first);
    view.rerender(<Probe show={false} />);
    assert.equal(FakeResizeObserver.observers[0].disconnected, true);
    assert.equal(FakeResizeObserver.observers.length, 1);

    rect = { width: 100, height: 60 };
    view.rerender(<Probe show />);
    assert.equal(FakeResizeObserver.observers.length, 2);
    const second = document.querySelector('[data-testid="box"]');
    assert.ok(second !== null && second !== first);
    assert.ok(lastObserver().el === second);
    assert.deepEqual(sizeRange, [10, 14]);
  });
});
