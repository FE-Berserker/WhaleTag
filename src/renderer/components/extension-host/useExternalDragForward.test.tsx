/**
 * `useExternalDragForward` on its own: the directory-tree drag start becomes an
 * `externalDrag` message with the item's path and image flag, both end signals
 * (the tree's custom event and the window-wide `dragend`) clear the overlay,
 * and the three window listeners follow the post function — neither stacked by
 * a re-render nor left behind after unmount.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostMessage } from '../../../shared/extension-types';

type TestingLibrary = typeof import('@testing-library/react');
type DragForwardModule = typeof import('./useExternalDragForward');

let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useExternalDragForward: DragForwardModule['useExternalDragForward'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, renderHook } = await import('@testing-library/react'));
  ({ useExternalDragForward } = await import('./useExternalDragForward'));
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

type Post = (message: HostMessage) => void;

/** The directory tree announces a drag with this window event. */
function fireDragStart(detail: unknown): void {
  window.dispatchEvent(
    new window.CustomEvent('whale:extdrag-start', { detail })
  );
}

function fireDragEnd(): void {
  window.dispatchEvent(new window.CustomEvent('whale:extdrag-end'));
}

function fireNativeDragEnd(): void {
  window.dispatchEvent(new window.Event('dragend'));
}

describe('useExternalDragForward', () => {
  it('forwards a drag start with its path, name and image flag', () => {
    const posted: HostMessage[] = [];
    const postToExtension: Post = (message) => {
      posted.push(message);
    };
    renderHook(() => useExternalDragForward({ postToExtension }));

    fireDragStart({ path: '/root/pic.png', name: 'pic.png' });
    fireDragStart({ path: '/root/docs', name: 'docs', isDirectory: true });
    fireDragStart({ path: '/root/notes.txt', name: 'notes.txt' });

    assert.deepEqual(posted, [
      {
        type: 'externalDrag',
        active: true,
        path: '/root/pic.png',
        name: 'pic.png',
        isImage: true,
        isDirectory: false,
      },
      {
        type: 'externalDrag',
        active: true,
        path: '/root/docs',
        name: 'docs',
        isImage: false,
        isDirectory: true,
      },
      {
        type: 'externalDrag',
        active: true,
        path: '/root/notes.txt',
        name: 'notes.txt',
        isImage: false,
        isDirectory: false,
      },
    ]);
  });

  it('ignores a start without a detail and clears the overlay on either end signal', () => {
    const posted: HostMessage[] = [];
    renderHook(() =>
      useExternalDragForward({
        postToExtension: (message) => {
          posted.push(message);
        },
      })
    );

    fireDragStart(undefined);
    assert.deepEqual(posted, [], 'no detail, no drag to announce');

    fireDragEnd();
    fireNativeDragEnd();
    assert.deepEqual(posted, [
      { type: 'externalDrag', active: false },
      { type: 'externalDrag', active: false },
    ]);
  });

  it('does not stack listeners when the host re-renders with the same post function', () => {
    const posted: HostMessage[] = [];
    const postToExtension: Post = (message) => {
      posted.push(message);
    };
    const view = renderHook(
      (props: { postToExtension: Post }) => useExternalDragForward(props),
      { initialProps: { postToExtension } }
    );

    view.rerender({ postToExtension });
    view.rerender({ postToExtension });

    fireNativeDragEnd();
    fireDragEnd();
    assert.equal(posted.length, 2, 'one end message per signal, not per past render');
  });

  it('resubscribes for a new post function and stays silent after unmount', () => {
    const first: HostMessage[] = [];
    const second: HostMessage[] = [];
    const view = renderHook(
      (props: { postToExtension: Post }) => useExternalDragForward(props),
      {
        initialProps: {
          postToExtension: (message) => {
            first.push(message);
          },
        },
      }
    );
    view.rerender({
      postToExtension: (message) => {
        second.push(message);
      },
    });

    fireDragStart({ path: '/root/a.txt', name: 'a.txt' });
    assert.equal(first.length, 0, 'the previous post function is no longer subscribed');
    assert.equal(second.length, 1);

    view.unmount();
    fireDragStart({ path: '/root/b.txt', name: 'b.txt' });
    fireNativeDragEnd();
    assert.equal(second.length, 1, 'nothing is posted after unmount');
  });
});
