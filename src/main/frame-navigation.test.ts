import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installFrameNavigationGuard, isAllowedSubframeNavigation } from './frame-navigation';

type Details = { preventDefault: () => void; isMainFrame: boolean; url: string };
type Handler = (details: Details) => void;

function guard(): { navigate: (details: { isMainFrame: boolean; url: string }) => number } {
  const handlers = new Map<string, Handler>();
  installFrameNavigationGuard({
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
  } as unknown as Electron.WebContents);
  const handler = handlers.get('will-frame-navigate');
  assert.ok(handler, 'will-frame-navigate is registered');
  return {
    navigate(details) {
      let prevented = 0;
      handler!({ preventDefault: () => { prevented += 1; }, ...details });
      return prevented;
    },
  };
}

describe('isAllowedSubframeNavigation', () => {
  it('lets a frame stay on the extension scheme', () => {
    assert.equal(isAllowedSubframeNavigation('whale-extension://drawio-editor/index.html'), true);
    assert.equal(isAllowedSubframeNavigation('whale-extension://drawio-editor/embed/svg.html'), true);
  });

  it('allows the blank and in-memory documents extensions create', () => {
    assert.equal(isAllowedSubframeNavigation('about:blank'), true);
    assert.equal(isAllowedSubframeNavigation('about:srcdoc'), true);
    assert.equal(isAllowedSubframeNavigation('blob:whale-extension://html-viewer/8f3c'), true);
  });

  it('refuses data: frames together with the shell CSP (no frame-src data:)', () => {
    assert.equal(isAllowedSubframeNavigation('data:text/html,<b>hi</b>'), false);
    assert.equal(isAllowedSubframeNavigation('data:image/svg+xml,<svg/>'), false);
  });

  it('refuses the web, the local disk and anything unparsable', () => {
    assert.equal(isAllowedSubframeNavigation('https://evil.example/'), false);
    assert.equal(isAllowedSubframeNavigation('http://localhost:4002/'), false);
    assert.equal(isAllowedSubframeNavigation('file:///C:/Windows/win.ini'), false);
    assert.equal(isAllowedSubframeNavigation('javascript:alert(1)'), false);
    assert.equal(isAllowedSubframeNavigation('not a url'), false);
    assert.equal(isAllowedSubframeNavigation(''), false);
  });
});

describe('installFrameNavigationGuard', () => {
  it('blocks a sub-frame that tries to leave, and leaves the main frame to will-navigate', () => {
    const { navigate } = guard();
    assert.equal(navigate({ isMainFrame: false, url: 'https://evil.example/' }), 1);
    assert.equal(navigate({ isMainFrame: false, url: 'file:///C:/secret.txt' }), 1);
    assert.equal(navigate({ isMainFrame: true, url: 'https://evil.example/' }), 0);
  });

  it('does not interfere with ordinary extension frame traffic', () => {
    const { navigate } = guard();
    assert.equal(navigate({ isMainFrame: false, url: 'whale-extension://text-editor/index.html' }), 0);
    assert.equal(navigate({ isMainFrame: false, url: 'about:blank' }), 0);
    assert.equal(navigate({ isMainFrame: false, url: 'blob:whale-extension://html-viewer/x' }), 0);
  });
});
