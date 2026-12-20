/**
 * `useHostEnvelopes` on its own — the outbound half: `postToExtension` wraps
 * every message in the protocol envelope and pins it to the extension's own
 * origin (never `*`), drops it while the frame has no window, keeps its
 * identity for the tab's lifetime, and the RPC handler follows it. The
 * envelopes the hook pushes on its own (document, view state, siblings) are
 * covered end to end by `ExtensionHost.test.ts`.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ExtensionManifest, HostMessage } from '../../../shared/extension-types';
import { extensionOrigin } from '../../../shared/extension-types';
import type { HostEnvelopeInputs } from './useHostEnvelopes';
import { createModuleInjector } from '../../test-support/module-cache';

type TestingLibrary = typeof import('@testing-library/react');
type EnvelopesModule = typeof import('./useHostEnvelopes');

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useHostEnvelopes: EnvelopesModule['useHostEnvelopes'];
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

/** Every `postMessage` the frame received: `[envelope, targetOrigin]`. */
type PostCall = [{ protocolVersion: number; source: string; message: HostMessage }, string];

function baseInputs(): HostEnvelopeInputs {
  return {
    manifest,
    iframeRef: { current: null },
    fileContentReadOnlyRef: { current: false },
    latestRevisionRef: { current: undefined },
    lastWrittenContentRef: { current: null },
    publishedSiblingsRef: { current: null },
    lastReloadTokenRef: { current: undefined },
    ready: false,
    filePath: '/tmp/host.txt',
    fileContent: 'disk',
    encoding: 'utf8',
    readOnly: false,
    theme: 'light',
    locale: 'en',
  };
}

/** Mount the hook with a real iframe behind the ref. */
function mountWithFrame() {
  const calls: PostCall[] = [];
  const iframe = document.createElement('iframe');
  // jsdom only gives a frame its window once the frame is in the document.
  document.body.appendChild(iframe);
  const frameWindow = iframe.contentWindow;
  assert.ok(frameWindow);
  Object.defineProperty(frameWindow, 'postMessage', {
    configurable: true,
    value: (envelope: PostCall[0], targetOrigin: string) => {
      calls.push([envelope, targetOrigin]);
    },
  });
  const iframeRef: { current: HTMLIFrameElement | null } = { current: iframe };
  const inputs = { ...baseInputs(), iframeRef };
  const view = renderHook((props: HostEnvelopeInputs) => useHostEnvelopes(props), {
    initialProps: inputs,
  });
  return { view, inputs, calls, iframeRef };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  // The real RPC cases talk to Main; a probe is enough to see which post
  // channel they are bound to.
  inject('./rpc-cases', {
    createRpcHandler:
      (post: (message: HostMessage) => void) =>
      (message: { type: string }) => {
        if (message.type !== 'rpcProbe') return false;
        post({ type: 'fileEmbed', path: '/probe', name: 'probe', thumbnailDataUrl: '' });
        return true;
      },
  });
  ({ useHostEnvelopes } = await import('./useHostEnvelopes'));
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
after(() => {
  cleanupDom?.();
  restore();
});

describe('useHostEnvelopes outbound channel', () => {
  it('wraps every message in the envelope and pins it to the extension origin', () => {
    const { view, calls } = mountWithFrame();

    act(() => {
      view.result.current.postToExtension({ type: 'requestSave', path: '/tmp/host.txt' });
    });

    assert.deepEqual(calls, [
      [
        {
          protocolVersion: 1,
          source: 'host',
          message: { type: 'requestSave', path: '/tmp/host.txt' },
        },
        extensionOrigin('text-editor'),
      ],
    ]);
    assert.notEqual(calls[0][1], '*', 'file contents never travel to a wildcard origin');
  });

  it('drops the message while the frame has no window', () => {
    const { view, inputs, iframeRef, calls } = mountWithFrame();

    iframeRef.current = null;
    act(() => {
      view.result.current.postToExtension({ type: 'requestSave', path: '/tmp/host.txt' });
    });
    iframeRef.current = { contentWindow: null } as unknown as HTMLIFrameElement;
    act(() => {
      view.result.current.postToExtension({ type: 'requestSave', path: '/tmp/host.txt' });
    });

    assert.deepEqual(calls, []);
    assert.equal(inputs.ready, false, 'fixture stays not-ready: no envelopes of its own');
  });

  it('keeps postToExtension for the tab lifetime and re-pins it for another extension', () => {
    const { view, inputs, calls } = mountWithFrame();
    const firstPost = view.result.current.postToExtension;
    const firstRpc = view.result.current.handleRpc;

    view.rerender({ ...inputs, fileContent: 'changed', readOnly: true });
    assert.equal(view.result.current.postToExtension, firstPost);
    assert.equal(view.result.current.handleRpc, firstRpc);

    view.rerender({ ...inputs, manifest: { ...manifest, id: 'other-tool' } });
    assert.notEqual(view.result.current.postToExtension, firstPost);
    assert.notEqual(view.result.current.handleRpc, firstRpc);
    act(() => {
      view.result.current.postToExtension({ type: 'requestSave', path: '/tmp/host.txt' });
    });
    assert.equal(calls[0][1], extensionOrigin('other-tool'));
  });

  it('binds the RPC handler to this post channel', () => {
    const { view, calls } = mountWithFrame();

    assert.equal(view.result.current.handleRpc({ type: 'ready' }), false, 'not an RPC case');
    assert.deepEqual(calls, []);
    assert.equal(view.result.current.handleRpc({ type: 'rpcProbe' } as never), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], extensionOrigin('text-editor'));
  });
});
