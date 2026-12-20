/**
 * The sandboxed extension frame on its own: its `src` comes from the extension
 * scheme, the sandbox token list stays clean (an invalid token would make
 * Chromium drop the whole attribute) and fullscreen is unlocked through the
 * Permissions-Policy `allow` alone; the wrapper swallows drops so the browser
 * never navigates to a dropped file; the boot overlay moves from spinner to
 * retry-able failure to nothing; a retry-key bump remounts the frame.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createElement } from 'react';
import type { ExtensionManifest } from '../../../shared/extension-types';
import type { ExtensionFrameProps as FrameProps } from './ExtensionFrame';
import { createModuleInjector } from '../../test-support/module-cache';

type TestingLibrary = typeof import('@testing-library/react');
type FrameModule = typeof import('./ExtensionFrame');

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let Frame: FrameModule['default'];
let cleanupDom: (() => void) | undefined;

const manifest: ExtensionManifest = {
  id: 'text-editor',
  name: 'Text Editor',
  type: 'editor',
  color: '#000000',
  fileTypes: ['txt'],
  entryPoint: 'index.html',
  enabled: true,
  isDefault: true,
};

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  inject('react-i18next', {
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  });
  ({ default: Frame } = await import('./ExtensionFrame'));
});

afterEach(() => cleanup());
after(() => {
  cleanupDom?.();
  restore();
});

/** Renders one frame: a previous one from the same test leaves the DOM. */
function renderFrame(overrides: Partial<FrameProps> = {}) {
  cleanup();
  const iframeRef: { current: HTMLIFrameElement | null } = { current: null };
  let retries = 0;
  const props: FrameProps = {
    iframeRef,
    retryKey: 0,
    manifest,
    title: 'host.txt — Text Editor',
    ready: false,
    loadFailed: false,
    onRetry: () => {
      retries += 1;
    },
    ...overrides,
  };
  const view = render(createElement(Frame, props));
  const frame = () => {
    const element = view.container.querySelector('iframe');
    assert.ok(element, 'the extension frame is rendered');
    return element;
  };
  const wrapper = () => {
    const element = view.container.firstElementChild;
    assert.ok(element, 'the drop-guard wrapper is rendered');
    return element;
  };
  return { view, props, iframeRef, frame, wrapper, retries: () => retries };
}

describe('ExtensionFrame', () => {
  it('loads the extension entry point from its own scheme in a clean sandbox', () => {
    const mounted = renderFrame();
    const frame = mounted.frame();

    assert.equal(frame.getAttribute('src'), 'whale-extension://text-editor/index.html');
    assert.equal(
      frame.getAttribute('sandbox'),
      'allow-same-origin allow-scripts allow-modals allow-downloads'
    );
    assert.equal(frame.getAttribute('allow'), 'fullscreen');
    assert.ok(
      frame.getAttribute('allowfullscreen') === null,
      'the legacy fullscreen attribute stays off: `allow` alone is authoritative'
    );
    assert.equal(frame.getAttribute('title'), 'host.txt — Text Editor');
    assert.equal(mounted.iframeRef.current, frame, 'the ref carries the element to the host');
  });

  it('swallows drops and drag-overs on the wrapper instead of letting the browser navigate', () => {
    const { wrapper } = renderFrame();

    assert.equal(fireEvent.dragOver(wrapper()), false, 'dragover is cancelled');
    assert.equal(fireEvent.drop(wrapper()), false, 'drop is cancelled');
  });

  it('moves the overlay from spinner to retry-able failure to nothing', () => {
    const loading = renderFrame();
    assert.ok(loading.view.container.querySelector('[role="progressbar"]'), 'spinner while booting');
    assert.ok(loading.view.queryByText('extLoadFailed') === null, 'no failure text yet');
    assert.ok(loading.view.queryByText('extRetry') === null, 'no retry yet');

    const failed = renderFrame({ loadFailed: true });
    assert.ok(failed.view.getByText('extLoadFailed'));
    assert.ok(failed.view.container.querySelector('[role="progressbar"]') === null, 'no spinner once failed');
    fireEvent.click(failed.view.getByText('extRetry'));
    assert.equal(failed.retries(), 1, 'retry asks the host for a fresh boot');

    const ready = renderFrame({ ready: true });
    assert.ok(ready.view.container.querySelector('[role="progressbar"]') === null, 'no spinner once ready');
    assert.ok(ready.view.queryByText('extLoadFailed') === null, 'no failure text once ready');
    assert.ok(ready.view.queryByText('extRetry') === null, 'no retry once ready');
  });

  it('remounts the frame when the retry key changes', () => {
    const mounted = renderFrame();
    const first = mounted.frame();

    mounted.view.rerender(createElement(Frame, { ...mounted.props, retryKey: 1 }));

    assert.ok(mounted.iframeRef.current !== null);
    assert.notEqual(mounted.frame(), first, 'a bumped key gives the extension a fresh document');
  });
});
