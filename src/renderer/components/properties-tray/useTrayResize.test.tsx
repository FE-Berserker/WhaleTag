import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';

type TestingLibrary = typeof import('@testing-library/react');
type ResizeModule = typeof import('./useTrayResize');
type Resize = ReturnType<ResizeModule['useTrayResize']>;

interface Mounted {
  view: {
    result: { current: unknown };
    rerender: (props: { width: number; maxWidth?: number }) => void;
    unmount: () => void;
  };
  changes: number[];
}

interface FakeKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  stopped: number;
  prevented: number;
  stopPropagation(): void;
  preventDefault(): void;
}

interface FakePointer {
  pointerId: number;
  clientX: number;
  currentTarget: HTMLElement;
  prevented: number;
  preventDefault(): void;
}

const require_ = createRequire(__filename);
let renderHook: TestingLibrary['renderHook'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let useTrayResize: ResizeModule['useTrayResize'];
let MIN_WIDTH = 0;
let MAX_WIDTH = 0;
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, act, cleanup } = await import('@testing-library/react'));
  const module = require_('./useTrayResize');
  ({ useTrayResize, MIN_WIDTH, MAX_WIDTH } = module);
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

function mount(width = 400, maxWidth?: number): Mounted {
  const changes: number[] = [];
  const view = renderHook(
    (props: { width: number; maxWidth?: number }) =>
      useTrayResize({
        width: props.width,
        maxWidth: props.maxWidth,
        onWidthChange: (next) => changes.push(next),
      }),
    { initialProps: { width, maxWidth } }
  );
  return {
    view: view as unknown as Mounted['view'],
    changes,
  };
}

const current = (m: Mounted): Resize => m.view.result.current as Resize;

function key(name: string, mods: Partial<FakeKey> = {}): FakeKey {
  const event: FakeKey = {
    key: name,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
    stopped: 0,
    prevented: 0,
    stopPropagation: () => {
      event.stopped += 1;
    },
    preventDefault: () => {
      event.prevented += 1;
    },
  };
  return event;
}

const asKey = (event: FakeKey) =>
  event as unknown as ReactKeyboardEvent<HTMLElement>;

function press(m: Mounted, event: FakeKey): void {
  act(() => current(m).handleResizeKeyDown(asKey(event)));
}

function pointer(
  element: HTMLElement,
  pointerId: number,
  clientX: number
): FakePointer {
  const event: FakePointer = {
    pointerId,
    clientX,
    currentTarget: element,
    prevented: 0,
    preventDefault: () => {
      event.prevented += 1;
    },
  };
  return event;
}

const asPointer = (event: FakePointer) =>
  event as unknown as ReactPointerEvent<HTMLElement>;

/** The separator. Without capture support (jsdom's default) the gesture listens on the window. */
function handle(captures = true) {
  const element = document.createElement('div');
  const captured: number[] = [];
  const released: number[] = [];
  if (captures) {
    element.setPointerCapture = (id: number) => {
      captured.push(id);
    };
    element.releasePointerCapture = (id: number) => {
      released.push(id);
    };
  } else {
    Object.defineProperty(element, 'setPointerCapture', {
      value: undefined,
      configurable: true,
    });
  }
  return { element, captured, released };
}

function windowPointer(type: string, pointerId: number, clientX: number): void {
  const event = new window.Event(type);
  Object.assign(event, { pointerId, clientX });
  window.dispatchEvent(event);
}

describe('useTrayResize', () => {
  it('clamps the persisted width to the tray limits', () => {
    assert.equal(current(mount(100)).displayedWidth, MIN_WIDTH);
    assert.equal(current(mount(999)).displayedWidth, MAX_WIDTH);
    assert.equal(current(mount(400)).displayedWidth, 400);
  });

  it('limits the width to available space without overwriting the saved size', () => {
    const m = mount(460, 350);
    assert.equal(current(m).displayedWidth, 350);
    press(m, key('ArrowLeft'));
    assert.deepEqual(m.changes, []);
    m.view.rerender({ width: 460, maxWidth: 110 });
    assert.equal(current(m).displayedWidth, MIN_WIDTH);
    m.view.rerender({ width: 460, maxWidth: 800 });
    assert.equal(current(m).displayedWidth, 460);
    assert.equal(current(m).widthLimit, MAX_WIDTH);
    assert.deepEqual(m.changes, []);
    m.view.rerender({ width: 460, maxWidth: 350 });
    press(m, key('ArrowRight'));
    assert.deepEqual(m.changes, [340]);
  });

  it('caps drag previews and cancels a pending fallback commit when space changes', () => {
    const m = mount(300, 360);
    const h = handle(false);
    const dragLeft = () => {
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 400))));
    };
    dragLeft();
    assert.equal(current(m).displayedWidth, 360);
    act(() => windowPointer('pointerup', 7, 400));
    assert.deepEqual(m.changes, [360]);
    dragLeft();
    m.view.rerender({ width: 300, maxWidth: 310 });
    act(() => windowPointer('pointerup', 7, 400));
    assert.equal(current(m).displayedWidth, 300);
    assert.deepEqual(m.changes, [360]);
  });

  describe('the arrow keys', () => {
    it('move the width by one step per press', () => {
      const m = mount(400);
      press(m, key('ArrowRight'));
      press(m, key('ArrowLeft'));
      // The tray sits on the right: ArrowRight pushes the separator right
      // (narrower tray), ArrowLeft pulls it back (wider tray).
      assert.deepEqual(m.changes, [390, 410]);
    });

    it('stay inside the limits', () => {
      const wide = mount(595);
      press(wide, key('ArrowLeft'));
      assert.deepEqual(wide.changes, [MAX_WIDTH]);
      const narrow = mount(265);
      press(narrow, key('ArrowRight'));
      assert.deepEqual(narrow.changes, [MIN_WIDTH]);
    });

    it('ignore other keys', () => {
      const m = mount(400);
      const enter = key('Enter');
      press(m, enter);
      assert.deepEqual(m.changes, []);
      assert.equal(enter.prevented, 0, 'Enter keeps its native effect');
      assert.equal(enter.stopped, 1, 'list shortcuts still stay away');
    });

    it('let modified keys through to the list without giving up the resize', () => {
      const m = mount(400);
      const plain = key('ArrowLeft');
      press(m, plain);
      assert.equal(plain.stopped, 1);
      const modified = key('ArrowRight', { ctrlKey: true });
      press(m, modified);
      assert.equal(modified.stopped, 0, 'a Ctrl chord belongs to the list');
      assert.deepEqual(m.changes, [410, 390], 'the chord still resizes the tray');
    });
  });

  describe('a pointer drag', () => {
    it('previews while dragging and commits once on release', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      assert.deepEqual(h.captured, [7]);
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 460))));
      assert.equal(current(m).displayedWidth, 440, 'the tray follows the pointer');
      assert.deepEqual(m.changes, [], 'nothing is persisted during the drag');
      act(() => current(m).finishResize({ pointerId: 7, clientX: 450 }, true));
      assert.deepEqual(m.changes, [450]);
      assert.equal(
        current(m).displayedWidth,
        400,
        'the preview gives way to the persisted width'
      );
      assert.deepEqual(h.released, [7]);
    });

    it('ignores the moves of another pointer', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).previewResize(asPointer(pointer(h.element, 9, 100))));
      assert.equal(current(m).displayedWidth, 400);
    });

    it('ignores a second gesture started during a drag', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      const second = pointer(h.element, 8, 100);
      act(() => current(m).startResize(asPointer(second)));
      assert.equal(second.prevented, 0, 'the drag in progress keeps the gesture');
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 460))));
      assert.equal(current(m).displayedWidth, 440, 'measured from the first press');
    });

    it('keeps the preview and the result inside the limits', () => {
      const m = mount(590);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 100))));
      assert.equal(current(m).displayedWidth, MAX_WIDTH);
      act(() => current(m).finishResize({ pointerId: 7, clientX: 100 }, true));
      assert.deepEqual(m.changes, [MAX_WIDTH]);
    });

    it('commits nothing when the pointer did not move', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).finishResize({ pointerId: 7, clientX: 500 }, true));
      assert.deepEqual(m.changes, []);
      assert.deepEqual(h.released, [7]);
    });

    it('commits nothing when the gesture is cancelled', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 420))));
      act(() => current(m).finishResize({ pointerId: 7, clientX: 420 }, false));
      assert.deepEqual(m.changes, []);
      assert.equal(current(m).displayedWidth, 400);
    });

    it('ignores the release of another pointer', () => {
      const m = mount(400);
      const h = handle();
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).finishResize({ pointerId: 8, clientX: 450 }, true));
      assert.deepEqual(m.changes, []);
      assert.deepEqual(h.released, [], 'the drag is still in progress');
      act(() => current(m).finishResize({ pointerId: 7, clientX: 450 }, true));
      assert.deepEqual(m.changes, [450]);
    });
  });

  describe('without pointer capture', () => {
    it('listens on the window for the release, and stops afterwards', () => {
      const m = mount(400);
      const h = handle(false);
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => current(m).previewResize(asPointer(pointer(h.element, 7, 420))));
      assert.equal(current(m).displayedWidth, 480, 'moves still preview');
      act(() => windowPointer('pointerup', 7, 420));
      assert.deepEqual(m.changes, [480]);
      assert.equal(current(m).displayedWidth, 400);
      act(() => windowPointer('pointerup', 7, 300));
      assert.deepEqual(m.changes, [480], 'the window listeners are gone');
    });

    it('treats a cancel as no change', () => {
      const m = mount(400);
      const h = handle(false);
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      act(() => windowPointer('pointercancel', 7, 420));
      assert.deepEqual(m.changes, []);
      act(() => windowPointer('pointerup', 7, 420));
      assert.deepEqual(m.changes, [], 'the cancelled gesture is over');
    });

    it('drops the window listeners on unmount', () => {
      const m = mount(400);
      const h = handle(false);
      act(() => current(m).startResize(asPointer(pointer(h.element, 7, 500))));
      m.view.unmount();
      act(() => windowPointer('pointerup', 7, 420));
      assert.deepEqual(m.changes, []);
    });
  });
});
