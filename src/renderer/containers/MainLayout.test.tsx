import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../test-support/module-cache';
import type { ReactNode } from 'react';
import type { MetadataRetry } from '../../shared/ipc-types';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let within: TestingLibrary['within'];

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
let cleanupDom: (() => void) | undefined;
let componentId = '';
let MainLayout: typeof import('./MainLayout').default;
let panelShouldFail = true;
const activated: string[] = [];
const closed: string[] = [];
let pending: MetadataRetry[] = [];
const retryCalls: string[][] = [];
const cleanupCalls: string[] = [];
let refreshed = 0;
function editorTab(id: string) {
  return {
    id,
    title: id,
    filePath: `/${id}.excalidraw`,
    manifest: { fileTypes: ['excalidraw'] },
    lastAccessed: 1,
  };
}
const extensionState = {
  activeTabId: 'one' as string | null,
  tabs: [editorTab('one'), editorTab('two')],
  reloadTokens: {},
  editState: {} as Record<string, { dirty: boolean }>,
};

function PassChildren({ children }: { children: ReactNode }) {
  return children;
}

function Empty(): null {
  return null;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor, within } = await import(
    '@testing-library/react'
  ));
  inject('react-redux', {
    useDispatch: () => () => undefined,
    useSelector: (
      selector: (state: {
        settings: { themeMode: string };
        extensions: { editState: Record<string, { dirty: boolean }> };
      }) => unknown
    ) =>
      selector({
        settings: { themeMode: 'light' },
        extensions: { editState: extensionState.editState },
      }),
  });
  const t = (key: string) => key;
  inject('react-i18next', {
    useTranslation: () => ({ t }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      onMetadataRetriesChanged: () => () => undefined,
      listMetadataRetries: async () => ({ items: pending }),
      resumeMoveCleanup: async (id: string) => {
        cleanupCalls.push(id);
        pending = pending.filter((item) => item.id !== id);
        return { metadataSynced: true };
      },
      retryMetadata: async (ids: string[]) => {
        retryCalls.push(ids);
        pending = pending.filter(({ id }) => !ids.includes(id));
        return ids.length;
      },
    },
  });
  inject('-/hooks/DirectoryTreeRefreshContextProvider', {
    useDirectoryTreeRefresh: () => ({ refreshTree: () => undefined }),
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({ currentLocation: { path: '/root' } }),
  });
  inject('-/hooks/DirectoryContentContextProvider', {
    useDirectoryContent: () => ({ entries: [] }),
    useDirectoryContentContext: () => ({ refresh: async () => { refreshed++; } }),
    useDirectoryUI: () => ({ viewMode: 'list' }),
  });
  inject('-/hooks/ExtensionContextProvider', {
    useExtensionHasActiveView: () => extensionState.activeTabId !== null,
    useExtensionContext: () => ({
      ...extensionState,
      showFileBrowser: () => {
        extensionState.activeTabId = null;
      },
      activateTab: (id: string) => {
        activated.push(id);
        extensionState.activeTabId = id;
      },
      closeTab: async (id: string) => {
        closed.push(id);
        return 'closed';
      },
    }),
  });
  inject('-/components/PeriodTagDialog', {
    PeriodTagDialogProvider: PassChildren,
  });
  inject('-/components/SettingsDialogProvider', {
    SettingsDialogProvider: PassChildren,
  });
  inject('-/theme/useResolvedThemeMode', {
    useResolvedThemeMode: () => 'light',
  });
  inject('-/components/Sidebar', {
    __esModule: true,
    default: Empty,
    SidebarActionsBar: Empty,
  });
  for (const spec of [
    '-/components/DirectoryTree',
    '-/components/FileToolbar',
    '-/components/TitleBar',
    '-/components/WelcomePanel',
    '-/components/TipsBanner',
    '-/components/GettingStartedStrip',
    '-/components/AddLocationDialog',
    '-/components/McpApprovalDialog',
    '-/components/FirstRunDialog',
    '-/components/RevisionHistoryDialog',
  ]) {
    inject(spec, { __esModule: true, default: Empty });
  }
  inject('-/components/FileList', {
    __esModule: true,
    default: () => <div role="list">FileList mounted</div>,
  });
  inject('-/components/ExtensionHost', {
    __esModule: true,
    default: ({ tabId }: { tabId: string }) => {
      if (panelShouldFail) throw new Error('extension chunk failed');
      return <iframe title={tabId} />;
    },
  });

  componentId = require_.resolve('./MainLayout');
  delete require_.cache[componentId];
  MainLayout = require_('./MainLayout').default as typeof import('./MainLayout').default;
});

beforeEach(() => {
  panelShouldFail = true;
  extensionState.activeTabId = 'one';
  extensionState.tabs = [editorTab('one'), editorTab('two')];
  extensionState.editState = {};
  activated.length = 0;
  closed.length = 0;
  pending = [];
  retryCalls.length = 0;
  cleanupCalls.length = 0;
  refreshed = 0;
});

afterEach(() => cleanup());
after(() => {
  if (componentId) delete require_.cache[componentId];
  restoreInjectedModules();
  cleanupDom?.();
});

describe('MainLayout extension stage', () => {
  it('retries selected metadata without re-opening the editor or replaying a file operation', async () => {
    panelShouldFail = false;
    pending = ['a', 'b', 'c'].map((id) => ({ id, target: '/root/' + id, status: 'pending' }));
    const view = render(<MainLayout />);
    const editor = await view.findByTitle('one');
    const bar = within(await view.findByTestId('metadata-retry'));
    fireEvent.click(bar.getByRole('button', { name: 'expand' }));
    fireEvent.click(bar.getAllByRole('button', { name: 'retry' })[1]);
    await waitFor(() => assert.ok(bar.queryByText('/root/b') === null, 'only b was completed'));
    assert.deepEqual(retryCalls, [['b']]);
    assert.ok(bar.getByText('/root/a'));
    fireEvent.click(bar.getByRole('button', { name: 'metadataRetryAll' }));
    await waitFor(() => assert.ok(view.queryByTestId('metadata-retry') === null, 'all tasks were completed'));
    assert.deepEqual(retryCalls, [['b'], ['a', 'c']]);
    assert.equal(refreshed, 2);
    assert.ok(view.getByTitle('one') === editor);
  });

  it('only offers inspection and dismissal for copies without saved destination identities', async () => {
    panelShouldFail = false;
    pending = [
      { id: 'check', target: '/root/dest', cleanupSource: '/root/original', status: 'pending', copyCheck: 'matching' },
      { id: 'part', target: '/root/other', cleanupSource: '/root/source', status: 'failed', copyCheck: 'incomplete' },
    ];
    const view = render(<MainLayout />);
    const bar = within(await view.findByTestId('metadata-retry'));
    assert.ok(await bar.findByText('moveCopyMatching'));
    assert.ok(bar.getByText('moveCopyIncomplete'));
    assert.ok(bar.queryByRole('button', { name: 'moveCleanupResume' }) === null);
    assert.ok(bar.queryByRole('button', { name: 'metadataRetryAll' }) === null);
    assert.equal(bar.getAllByRole('button', { name: 'moveCleanupDismiss' }).length, 2);
    pending = [{ ...pending[0], copyCheck: 'changed' }];
    fireEvent.click(bar.getByRole('button', { name: 'moveCopyRecheck' }));
    assert.ok(await bar.findByText('moveCopyChanged'));
    assert.deepEqual(cleanupCalls, []);
    assert.deepEqual(retryCalls, []);
  });

  it('offers individual cleanup for a verified copy but keeps it out of tag retries', async () => {
    panelShouldFail = false;
    pending = [
      { id: 'verified', target: '/root/to', cleanupSource: '/root/from', status: 'pending', copyCheck: 'owned' },
      { id: 'old', target: '/root/old', cleanupSource: '/root/source', status: 'failed', copyCheck: 'matching' },
    ];
    const view = render(<MainLayout />);
    const bar = within(await view.findByTestId('metadata-retry'));
    assert.ok(await bar.findByText('moveCopyOwned'));
    assert.ok(bar.getByText('moveCopyMatching'));
    assert.ok(bar.queryByRole('button', { name: 'metadataRetryAll' }) === null);
    fireEvent.click(bar.getByRole('button', { name: 'moveCleanupResume' }));
    await waitFor(() => assert.ok(bar.queryByText('moveCopyOwned') === null));
    assert.ok(bar.queryByRole('button', { name: 'moveCleanupResume' }) === null);
    assert.ok(bar.getByText('moveCopyMatching'));
    assert.deepEqual(cleanupCalls, ['verified']);
    assert.deepEqual(retryCalls, []);
  });

  it('keeps move cleanup separate from retrying all tags and sends only the selected ID', async () => {
    panelShouldFail = false;
    pending = [
      { id: 'clean', target: '/root/dest', cleanupSource: '/root/original', status: 'pending' },
      { id: 'a', target: '/root/a', status: 'pending' },
      { id: 'b', target: '/root/b', status: 'pending' },
    ];
    const view = render(<MainLayout />);
    const bar = within(await view.findByTestId('metadata-retry'));
    assert.ok(await bar.findByText('moveCleanupHint'));
    assert.ok(bar.getByText('/root/original → /root/dest'));
    fireEvent.click(bar.getByRole('button', { name: 'metadataRetryAll' }));
    await waitFor(() => assert.ok(bar.queryByText('/root/a') === null));
    assert.deepEqual(retryCalls, [['a', 'b']]);
    assert.deepEqual(cleanupCalls, []);
    assert.ok(bar.queryByRole('button', { name: 'metadataRetryOne' }) === null);
    fireEvent.click(bar.getByRole('button', { name: 'moveCleanupResume' }));
    await waitFor(() => assert.ok(view.queryByTestId('metadata-retry') === null));
    assert.deepEqual(cleanupCalls, ['clean']);
    assert.equal(refreshed, 2);
  });

  it('keeps uncertain writes visible and out of individual and batch retries', async () => {
    panelShouldFail = false;
    pending = [
      { id: 'check', target: '/root/check', status: 'review' },
      { id: 'a', target: '/root/a', status: 'pending' },
      { id: 'b', target: '/root/b', status: 'pending' },
    ];
    const view = render(<MainLayout />);
    const bar = within(await view.findByTestId('metadata-retry'));
    assert.ok(await bar.findByText('metadataRetryReview'));
    assert.equal(bar.getAllByRole('button', { name: 'retry' }).length, 2);
    fireEvent.click(bar.getByRole('button', { name: 'metadataRetryAll' }));
    await waitFor(() => assert.ok(bar.queryByText('/root/a') === null, 'safe items completed'));
    assert.deepEqual(retryCalls, [['a', 'b']]);
    assert.ok(bar.getByText('/root/check'));
    assert.ok(bar.queryByRole('button', { name: 'metadataRetryOne' }) === null);
    assert.ok(bar.getByRole('button', { name: 'metadataRetryDismiss' }));
  });

  it('reveals the file list and keeps the tab strip and editor frames alive', async () => {
    panelShouldFail = false;
    // The active clean editor is still mounted beyond the four dirty slots.
    for (const id of ['two', 'three', 'four', 'five']) {
      extensionState.editState[id] = { dirty: true };
      if (id !== 'two') extensionState.tabs.push(editorTab(id));
    }
    const view = render(<MainLayout />);
    const first = await view.findByTitle('one');
    const draft = view.getByTitle('two') as HTMLIFrameElement;
    const buffer = draft.contentDocument!.body;
    buffer.textContent = 'unsaved';
    assert.ok(view.queryByRole('list') === null, 'editor hides the list');

    fireEvent.click(view.getByRole('button', { name: 'files', pressed: false }));
    view.rerender(<MainLayout />);
    assert.ok(view.getByRole('list'));
    assert.ok(view.getByRole('button', { name: 'files', pressed: true }));
    assert.ok(view.queryByRole('tab', { selected: true }) === null);
    assert.ok(view.getByTitle('one') === first, 'clean editor was retained');
    const tab = view.getByRole('tab', { name: /^two/ });
    assert.ok(tab.textContent?.includes('•'), 'dirty marker is still visible');
    fireEvent.click(tab);
    view.rerender(<MainLayout />);
    assert.deepEqual(activated, ['two']);
    assert.deepEqual(closed, []);
    assert.ok(view.queryByRole('list') === null);
    assert.ok(view.getByRole('tab', { name: /^two/, selected: true }));
    assert.ok(view.getByTitle('two') === draft, 'same editor iframe');
    assert.equal(draft.contentDocument?.body.textContent, 'unsaved');
  });

  it('keeps tab controls reachable without remounting healthy tabs on a switch', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const view = render(<MainLayout />);
    await waitFor(() => assert.ok(view.getByText('errorOccurred')));
    assert.ok(view.getByText('FileList mounted'));

    const firstTab = view.getByRole('tab', { name: /^one/ });
    fireEvent.click(within(firstTab).getByRole('button', { name: 'close' }));
    assert.deepEqual(closed, ['one']);

    panelShouldFail = false;
    fireEvent.click(view.getByRole('tab', { name: /^two/ }));
    // The real provider rerenders consumers after activateTab updates its state.
    view.rerender(<MainLayout />);
    assert.deepEqual(activated, ['two']);
    assert.ok(view.getByText('errorOccurred'));
    assert.ok(view.queryByTitle('two') === null);
    assert.ok(view.getByText('FileList mounted'));
  });

  it('rearms the lazy panel after the last tab is closed', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const view = render(<MainLayout />);
    await waitFor(() => assert.ok(view.getByText('errorOccurred')));

    panelShouldFail = false;
    extensionState.activeTabId = null;
    extensionState.tabs = [];
    view.rerender(<MainLayout />);
    assert.ok(view.queryByRole('tablist') === null);
    extensionState.activeTabId = 'one';
    extensionState.tabs = [editorTab('one')];
    view.rerender(<MainLayout />);

    await view.findByTitle('one');
    assert.ok(view.queryByText('errorOccurred') === null);
  });

  it('retries the lazy panel from the local fallback', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const view = render(<MainLayout />);
    await waitFor(() => assert.ok(view.getByText('errorOccurred')));

    panelShouldFail = false;
    fireEvent.click(view.getByRole('button', { name: 'retry' }));
    await view.findByTitle('one');
  });
});
