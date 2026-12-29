import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { trackThumbnail } from './thumbnail-viewport';

describe('thumbnail viewport', () => {
  it('gives visible cells priority, follows direction and cancels intermediate jumps', async () => {
    const original = globalThis.ResizeObserver;
    const request = globalThis.requestAnimationFrame;
    const cancel = globalThis.cancelAnimationFrame;
    let frame: FrameRequestCallback | undefined;
    globalThis.requestAnimationFrame = (callback) => { frame = callback; return 1; };
    globalThis.cancelAnimationFrame = () => { frame = undefined; };
    let disconnected = false;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() { disconnected = true; }
    };
    const target = Object.assign(new EventTarget(), {
      scrollTop: 0, clientHeight: 200,
      getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
    });
    const events: string[] = [];
    const watch = (top: number, id: string) => trackThumbnail(
      target as unknown as HTMLElement,
      { getBoundingClientRect: () => ({ top, bottom: top + 30 }) } as Element,
      (visible, prefetch) => events.push(id + (visible ? prefetch ? ':ahead' : ':visible' : ':off'))
    );
    const move = async (offset: number) => {
      target.scrollTop = offset;
      target.dispatchEvent(new Event('scroll'));
      await Promise.resolve();
    };
    const detach = [watch(220, 'below'), watch(-50, 'above'), watch(40, 'middle')];
    try {
      await Promise.resolve();
      assert.ok(events.includes('middle:visible'));
      assert.ok(!events.some((event) => event.endsWith(':ahead')));
      events.length = 0;
      await move(30);
      assert.deepEqual(events, ['below:ahead']);
      await move(10);
      assert.deepEqual(events.slice(-2), ['below:off', 'above:ahead']);
      await move(800);
      await move(1500);
      events.length = 0;
      frame!(0);
      await Promise.resolve();
      assert.deepEqual(events, ['middle:visible', 'below:ahead']);
    } finally {
      detach.forEach((release) => release());
      await Promise.resolve();
      globalThis.ResizeObserver = original;
      globalThis.requestAnimationFrame = request;
      globalThis.cancelAnimationFrame = cancel;
    }
    assert.ok(disconnected);
  });
});
