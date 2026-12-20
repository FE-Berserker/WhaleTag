/**
 * The extension toolbar on its own: extension name + file name, and for
 * editors revision history and Save — Save goes through the host's channel and
 * is disabled whenever it cannot work (read-only, saving, frame not ready or
 * failed); viewers get neither. Rename never opens while read-only; Close
 * forwards to the host.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createElement } from 'react';
import type { ExtensionManifest, HostMessage } from '../../../shared/extension-types';
import type { ExtensionHostToolbarProps as ToolbarProps } from './ExtensionHostToolbar';
import { createModuleInjector } from '../../test-support/module-cache';

type TestingLibrary = typeof import('@testing-library/react');
type ToolbarModule = typeof import('./ExtensionHostToolbar');

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let Toolbar: ToolbarModule['default'];
let cleanupDom: (() => void) | undefined;

const manifest: ExtensionManifest = {
  id: 'text-editor',
  name: 'Text Editor',
  type: 'editor',
  color: '#123456',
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
  ({ default: Toolbar } = await import('./ExtensionHostToolbar'));
});

afterEach(() => cleanup());
after(() => {
  cleanupDom?.();
  restore();
});

/** Renders one toolbar: a previous one from the same test leaves the DOM. */
function renderToolbar(overrides: Partial<ToolbarProps> = {}) {
  cleanup();
  const posted: HostMessage[] = [];
  const renames: string[] = [];
  const closes: string[] = [];
  const historyRequests: string[] = [];
  const props: ToolbarProps = {
    manifest,
    title: 'Text Editor',
    fileName: 'host.txt',
    filePath: '/tmp/host.txt',
    readOnly: false,
    saving: false,
    ready: true,
    loadFailed: false,
    onRequestRevisionHistory: () => {
      historyRequests.push('history');
    },
    postToExtension: (message) => {
      posted.push(message);
    },
    onRename: () => {
      renames.push('rename');
    },
    onClose: async () => {
      closes.push('close');
      return 'closed';
    },
    ...overrides,
  };
  const view = render(createElement(Toolbar, props));
  return { view, props, posted, renames, closes, historyRequests };
}

type Mounted = ReturnType<typeof renderToolbar>;

/** The toolbar button that carries the test id, or wraps the icon that does. */
function buttonOf(mounted: Mounted, testId: string): HTMLButtonElement {
  const button = mounted.view.getByTestId(testId).closest('button');
  assert.ok(button, `${testId} must be a button, or sit inside one`);
  return button;
}

describe('ExtensionHostToolbar', () => {
  it('shows the extension name and the file name', () => {
    const { view } = renderToolbar();
    assert.ok(view.getByText('Text Editor'));
    assert.ok(view.getByText('host.txt'));
  });

  it('saves through the host channel for the open path', () => {
    const mounted = renderToolbar();
    fireEvent.click(buttonOf(mounted, 'SaveIcon'));
    assert.deepEqual(mounted.posted, [{ type: 'requestSave', path: '/tmp/host.txt' }]);
  });

  it('keeps Save disabled whenever it cannot work', () => {
    const blocked: Array<[Partial<ToolbarProps>, string]> = [
      [{ readOnly: true }, 'read-only file'],
      [{ saving: false, ready: false }, 'frame not ready'],
      [{ loadFailed: true }, 'failed frame'],
    ];
    for (const [overrides, why] of blocked) {
      const mounted = renderToolbar(overrides);
      assert.equal(buttonOf(mounted, 'SaveIcon').disabled, true, why);
      fireEvent.click(buttonOf(mounted, 'SaveIcon'));
      assert.deepEqual(mounted.posted, [], why);
    }
  });

  it('replaces Save with a progress indicator while a save is in flight', () => {
    const mounted = renderToolbar({ saving: true });
    assert.ok(mounted.view.queryByTestId('SaveIcon') === null, 'no Save icon while saving');
    assert.equal(mounted.view.container.querySelector('[role="progressbar"]') === null, false);
    assert.deepEqual(mounted.posted, []);
  });

  it('gives viewers neither history nor Save', () => {
    const mounted = renderToolbar({ manifest: { ...manifest, type: 'viewer' } });
    assert.ok(mounted.view.queryByTestId('HistoryIcon') === null, 'no history for a viewer');
    assert.ok(mounted.view.queryByTestId('SaveIcon') === null, 'no Save for a viewer');
  });

  it('follows read-only for history and rename, and forwards both', () => {
    const mounted = renderToolbar();
    assert.equal(buttonOf(mounted, 'HistoryIcon').disabled, false);
    fireEvent.click(buttonOf(mounted, 'HistoryIcon'));
    fireEvent.click(mounted.view.getByTestId('extension-rename'));
    assert.deepEqual(mounted.historyRequests, ['history']);
    assert.deepEqual(mounted.renames, ['rename']);

    const locked = renderToolbar({ readOnly: true });
    assert.equal(buttonOf(locked, 'HistoryIcon').disabled, true);
    assert.equal(buttonOf(locked, 'extension-rename').disabled, true);
    fireEvent.click(buttonOf(locked, 'extension-rename'));
    assert.deepEqual(locked.renames, []);
  });

  it('forwards Close to the host', () => {
    const mounted = renderToolbar();
    fireEvent.click(mounted.view.getByTestId('extension-close'));
    assert.deepEqual(mounted.closes, ['close']);
  });
});
