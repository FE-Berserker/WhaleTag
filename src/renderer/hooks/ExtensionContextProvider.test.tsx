import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createElement, useEffect, useRef } from 'react';
import type { ConfirmDiscardChoice } from '-/components/ConfirmDiscardDialog';
import type { DirEntry } from '../../shared/ipc-types';
import type { ExtensionManifest } from '../../shared/extension-types';

type TestingLibrary = typeof import('@testing-library/react');
type ProviderModule = typeof import('./ExtensionContextProvider');
type ExtensionContextValue = ReturnType<ProviderModule['useExtensionContext']>;
type ExtensionActions = ReturnType<ProviderModule['useExtensionActions']>;
type ExtensionTabs = ReturnType<ProviderModule['useExtensionTabs']>;

let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let act: TestingLibrary['act'];
let Provider: ProviderModule['ExtensionContextProvider'];
let useExtensionContext: ProviderModule['useExtensionContext'];
let useExtensionActions: ProviderModule['useExtensionActions'];
let useExtensionTabs: ProviderModule['useExtensionTabs'];
let useShowFileBrowser: ProviderModule['useShowFileBrowser'];

const require_ = createRequire(__filename);
const BINARY_BASE64 = 'AAECf4D+/w=='; // 7 bytes
const savedCache = new Map<string, NodeJS.Module | undefined>();
let jsdomCleanup: (() => void) | null = null;

const dispatched: Array<{ type: string; payload?: unknown }> = [];
const notices: string[] = [];
const readFileBase64Calls: string[] = [];
const readTextFileCalls: string[] = [];
let legacyReadCalls = 0;
let loadRegistryImpl: () => Promise<unknown>;
let readFileBase64Impl: (filePath: string) => Promise<string>;
let readTextFileImpl: (filePath: string) => Promise<string>;
let probeCtx: ExtensionContextValue | null = null;
let probeActions: ExtensionActions | null = null;
let probeTabs: ExtensionTabs | null = null;
let showFiles: () => void;
let confirmClose: ((choice: ConfirmDiscardChoice) => void) | null = null;
let flushEditors: (() => Promise<void>) | null = null;

const location = {
  id: 'loc-1',
  name: 'root',
  path: 'C:/root',
  isReadOnly: false,
};

const fakeState = {
  extensions: {
    registry: null,
    userDefaults: {},
    enabledOverrides: {},
    editState: {} as Record<string, { dirty: boolean }>,
  },
};

const mockDispatch = (action: { type: string; payload?: unknown }) => {
  dispatched.push(action);
  return action;
};

const mockTranslate = (key: string, options?: { message?: string }) =>
  options?.message ? `${key}: ${options.message}` : key;

const fakeStore = { getState: () => fakeState };

const savedManifest: ExtensionManifest = {
  id: 'heic-viewer',
  name: 'HEIC Viewer',
  type: 'viewer',
  color: '#000000',
  fileTypes: ['heic'],
  entryPoint: 'index.html',
  enabled: true,
  isDefault: true,
};

function makeEntry(name: string, ext: string): DirEntry {
  return {
    name,
    path: `C:/root/${name}`,
    isDirectory: false,
    isFile: true,
    size: 100,
    modified: '2026-01-01T00:00:00.000Z',
    extension: ext,
  };
}

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  savedCache.set(modulePath, require_.cache[modulePath]);
  const existing = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
}

/** Renders inside the provider and hands the live context to the test. */
function Probe(props: { onReady?: (ctx: ExtensionContextValue) => void }) {
  const ctx = useExtensionContext();
  probeCtx = ctx;
  showFiles = useShowFileBrowser();
  const onReadyRef = useRef(props.onReady);
  onReadyRef.current = props.onReady;
  useEffect(() => {
    onReadyRef.current?.(ctx);
    // Mount-only: the first context value already has stable handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createElement(
    'span',
    { 'data-testid': 'probe-error' },
    ctx.error ?? 'none'
  );
}

/** Subscribes to the two halves separately and hands both to the test. */
function HalvesProbe() {
  probeActions = useExtensionActions();
  probeTabs = useExtensionTabs();
  return null;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Flush async provider effects through React's act queue. */
async function flushAll(): Promise<void> {
  await act(async () => {
    await flush();
  });
}

before(async () => {
  jsdomCleanup = globalJsdom() as unknown as () => void;
  loadRegistryImpl = async () => null;
  readFileBase64Impl = async () => BINARY_BASE64;
  readTextFileImpl = async () => 'text';
  injectMock('-/services/ipc-api', {
    ipcApi: {
      loadExtensionRegistry: () => loadRegistryImpl(),
      readFileBase64: (filePath: string) => {
        readFileBase64Calls.push(filePath);
        return readFileBase64Impl(filePath);
      },
      readTextFile: (filePath: string) => {
        readTextFileCalls.push(filePath);
        return readTextFileImpl(filePath);
      },
      readFile: async () => {
        legacyReadCalls += 1;
        throw new Error('legacy byte-array read must not be used');
      },
      onDirChanged: () => () => {},
      openNative: async () => undefined,
    },
  });
  injectMock('-/services/app-notice', {
    notifyApp: (message: string) => {
      notices.push(message);
    },
  });
  injectMock('-/services/extension-save-flush', {
    registerExtensionSaveFlush: (handler: typeof flushEditors) => {
      flushEditors = handler;
    },
  });
  injectMock('-/services/extension-dispatch', {
    selectExtension: () => null,
  });
  injectMock('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({ currentLocation: location }),
  });
  injectMock('-/components/ConfirmDiscardDialog', {
    __esModule: true,
    default: (props: { open: boolean; onChoose: typeof confirmClose }) => {
      confirmClose = props.open ? props.onChoose : null;
      return null;
    },
  });
  injectMock('react-redux', {
    useDispatch: () => mockDispatch,
    useSelector: (selector: (state: unknown) => unknown) => selector(fakeState),
    useStore: () => fakeStore,
  });
  injectMock('react-i18next', {
    useTranslation: () => ({ t: mockTranslate, i18n: { language: 'en' } }),
  });

  try {
    delete require_.cache[require_.resolve('./ExtensionContextProvider')];
  } catch {
    // Not loaded yet.
  }
  const mod = require_('./ExtensionContextProvider') as ProviderModule;
  Provider = mod.ExtensionContextProvider;
  useExtensionContext = mod.useExtensionContext;
  useExtensionActions = mod.useExtensionActions;
  useExtensionTabs = mod.useExtensionTabs;
  useShowFileBrowser = mod.useShowFileBrowser;

  ({ cleanup, render, act } = await import('@testing-library/react'));
});

afterEach(() => {
  cleanup();
  probeCtx = null;
  probeActions = null;
  probeTabs = null;
  confirmClose = null;
  flushEditors = null;
  fakeState.extensions.editState = {};
  dispatched.length = 0;
  notices.length = 0;
  readFileBase64Calls.length = 0;
  readTextFileCalls.length = 0;
  legacyReadCalls = 0;
  loadRegistryImpl = async () => null;
  readFileBase64Impl = async () => BINARY_BASE64;
  readTextFileImpl = async () => 'text';
});

after(() => {
  jsdomCleanup?.();
  for (const [modulePath, original] of savedCache.entries()) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
});

const textManifest: ExtensionManifest = {
  ...savedManifest,
  id: 'text-editor',
  fileTypes: ['txt'],
};

describe('ExtensionContextProvider file browser', () => {
  async function closeDirty(id: string, choice: ConfirmDiscardChoice) {
    let closing!: ReturnType<ExtensionContextValue['closeTab']>;
    act(() => {
      assert.ok(probeCtx);
      closing = probeCtx.closeTab(id);
    });
    assert.equal(probeCtx?.activeTabId, id, 'show the document being closed');
    await act(async () => {
      assert.ok(confirmClose, 'dirty tab must prompt');
      confirmClose(choice);
      await closing;
    });
    assert.equal(probeCtx?.activeTabId, null, 'return to the located file');
    return closing;
  }

  it('keeps hidden tabs available for window save and reactivation without a reread', async () => {
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);
    const reveal = showFiles;
    const file = makeEntry('notes.txt', 'txt');
    await act(async () => probeCtx!.openWithExtension(file, textManifest));
    const tab = probeCtx.tabs[0];
    const saves: string[] = [];
    fakeState.extensions.editState[tab.id] = { dirty: true };
    probeCtx.registerSaveCurrent(tab.id, async () => {
      saves.push(tab.id);
      return true;
    });

    act(reveal);
    assert.equal(showFiles, reveal);
    assert.equal(probeCtx.activeTabId, null);
    assert.equal(probeCtx.activeView, null);
    assert.ok(probeCtx.tabs[0] === tab);
    assert.deepEqual(saves, []);
    assert.ok(flushEditors);
    await flushEditors();
    assert.deepEqual(saves, [tab.id]);
    await act(async () => probeCtx!.openWithExtension(file, textManifest));
    assert.equal(probeCtx.activeTabId, tab.id);
    assert.deepEqual(readTextFileCalls, [file.path]);
  });

  for (const choice of ['save', 'discard'] as const) {
    it(`returns to the browser after cancel, failed save and ${choice} of a hidden tab`, async () => {
      render(createElement(Provider, null, createElement(Probe, {})));
      assert.ok(probeCtx);
      await act(async () => {
        await probeCtx!.openWithExtension(makeEntry('keep.txt', 'txt'), textManifest);
        await probeCtx!.openWithExtension(makeEntry('draft.txt', 'txt'), textManifest);
      });
      const id = probeCtx.tabs[0].id;
      fakeState.extensions.editState[id] = { dirty: true };
      act(showFiles);
      assert.equal(await closeDirty(id, 'cancel'), 'cancelled');
      probeCtx.registerSaveCurrent(id, async () => false);
      assert.equal(await closeDirty(id, 'save'), 'cancelled');
      assert.equal(probeCtx.tabs.length, 2);
      let saved = false;
      probeCtx.registerSaveCurrent(id, async () => {
        saved = true;
        fakeState.extensions.editState[id].dirty = false;
        return true;
      });
      assert.equal(await closeDirty(id, choice), 'closed');
      assert.equal(saved, choice === 'save');
      assert.deepEqual(probeCtx.tabs.map((tab) => tab.title), ['keep.txt']);
    });
  }

  it('does not obscure a result revealed while a save fails', async () => {
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);
    await act(async () =>
      probeCtx!.openWithExtension(makeEntry('draft.txt', 'txt'), textManifest)
    );
    const id = probeCtx.tabs[0].id;
    fakeState.extensions.editState[id] = { dirty: true };
    let finishSave!: (ok: boolean) => void;
    probeCtx.registerSaveCurrent(id, () => new Promise<boolean>((resolve) => {
      finishSave = resolve;
    }));
    let closing!: ReturnType<ExtensionContextValue['closeTab']>;
    act(() => {
      closing = probeCtx!.closeTab(id);
    });
    await act(async () => {
      assert.ok(confirmClose);
      confirmClose('save');
    });
    act(showFiles);
    await act(async () => {
      finishSave(false);
      assert.equal(await closing, 'cancelled');
    });
    assert.equal(probeCtx.activeTabId, null);
    assert.equal(probeCtx.tabs[0].id, id);
  });

  it('stays on files when a read fails either side of a reveal', async () => {
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);
    await act(async () =>
      probeCtx!.openWithExtension(makeEntry('keep.txt', 'txt'), textManifest)
    );
    const broken = makeEntry('broken.txt', 'txt');
    readTextFileImpl = async () => {
      throw new Error('denied');
    };
    await act(async () => {
      const opening = probeCtx!.openWithExtension(broken, textManifest);
      showFiles();
      await opening;
    });
    assert.equal(probeCtx.activeTabId, null);
    await act(async () => probeCtx!.openWithExtension(broken, textManifest));
    assert.equal(probeCtx.activeTabId, null);
    assert.equal(probeCtx.tabs.length, 1);
    assert.equal(probeCtx.error, 'denied');
  });
});

describe('ExtensionContextProvider file reads', () => {
  it('opens binary files through Main base64, never btoa/ArrayBuffer in the renderer', async () => {
    const view = render(
      createElement(
        Provider,
        null,
        createElement(Probe, {
          onReady: (ctx) => {
            void ctx.openWithExtension(
              makeEntry('photo.heic', 'heic'),
              savedManifest
            );
          },
        })
      )
    );

    await flushAll();

    assert.deepEqual(readFileBase64Calls, ['C:/root/photo.heic']);
    assert.equal(legacyReadCalls, 0);
    assert.deepEqual(readTextFileCalls, []);
    assert.equal(probeCtx?.tabs.length, 1);
    const tab = probeCtx?.tabs[0];
    assert.ok(tab);
    assert.equal(tab.fileContent, BINARY_BASE64);
    assert.equal(tab.encoding, 'base64');
    assert.equal(tab.fileSize, 7);
    assert.equal(tab.manifestId, 'heic-viewer');
    void view;
  });

  it('opens text files as utf8 and reports decoded byte size', async () => {
    readTextFileImpl = async () => 'héllo';
    const view = render(
      createElement(
        Provider,
        null,
        createElement(Probe, {
          onReady: (ctx) => {
            void ctx.openWithExtension(
              makeEntry('notes.txt', 'txt'),
              { ...savedManifest, id: 'text-editor', fileTypes: ['txt'] }
            );
          },
        })
      )
    );

    await flushAll();

    assert.deepEqual(readTextFileCalls, ['C:/root/notes.txt']);
    assert.equal(legacyReadCalls, 0);
    const tab = probeCtx?.tabs[0];
    assert.ok(tab);
    assert.equal(tab.fileContent, 'héllo');
    assert.equal(tab.encoding, 'utf8');
    assert.equal(tab.fileSize, 6);
    void view;
  });

  it('mounts a pending tab before the read settles and fills in the bytes later', async () => {
    let resolveRead: (value: string) => void = () => {};
    readTextFileImpl = () =>
      new Promise<string>((resolve) => {
        resolveRead = resolve;
      });
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);

    void probeCtx.openWithExtension(makeEntry('notes.txt', 'txt'), textManifest);
    await flushAll();

    assert.equal(probeCtx?.tabs.length, 1);
    const pendingTab = probeCtx?.tabs[0];
    assert.ok(pendingTab);
    assert.equal(pendingTab.contentPending, true);
    assert.equal(pendingTab.fileContent, '');
    assert.equal(probeCtx?.activeTabId, pendingTab.id);

    resolveRead('héllo');
    await flushAll();

    assert.equal(probeCtx?.tabs.length, 1);
    assert.equal(probeCtx?.tabs[0].id, pendingTab.id);
    assert.equal(probeCtx?.tabs[0].contentPending, false);
    assert.equal(probeCtx?.tabs[0].fileContent, 'héllo');
    assert.equal(probeCtx?.tabs[0].fileSize, 6);
    assert.equal(probeCtx?.error, null);
  });

  it('drops the placeholder and restores the previous tab when the read fails', async () => {
    readTextFileImpl = async () => 'ready';
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);
    await probeCtx.openWithExtension(makeEntry('notes.txt', 'txt'), textManifest);
    await flushAll();
    const firstTabId = probeCtx?.tabs[0]?.id;
    assert.ok(firstTabId);

    let rejectRead: (error: Error) => void = () => {};
    readTextFileImpl = () =>
      new Promise<string>((_resolve, reject) => {
        rejectRead = reject;
      });
    const opening = probeCtx.openWithExtension(
      makeEntry('broken.txt', 'txt'),
      textManifest
    );
    await flushAll();
    assert.equal(probeCtx?.tabs.length, 2);
    assert.equal(probeCtx?.tabs[0].contentPending, true);

    assert.equal(dispatched.filter((a) => a.payload === 'open-file').length, 1);
    rejectRead(new Error('permission denied'));
    await opening;
    await flushAll();

    assert.equal(probeCtx?.tabs.length, 1);
    assert.equal(probeCtx?.tabs[0].id, firstTabId);
    assert.equal(probeCtx?.activeTabId, firstTabId);
    assert.equal(probeCtx?.error, 'permission denied');
    assert.equal(dispatched.filter((a) => a.payload === 'open-file').length, 1);
  });

  it('does not resurrect a pending tab that was closed before its read settled', async () => {
    let resolveRead: (value: string) => void = () => {};
    readTextFileImpl = () =>
      new Promise<string>((resolve) => {
        resolveRead = resolve;
      });
    render(createElement(Provider, null, createElement(Probe, {})));
    assert.ok(probeCtx);
    const opening = probeCtx.openWithExtension(
      makeEntry('notes.txt', 'txt'),
      textManifest
    );
    await flushAll();
    const pendingId = probeCtx?.tabs[0]?.id;
    assert.ok(pendingId);

    const outcome = await probeCtx.closeTab(pendingId);
    assert.equal(outcome, 'closed');
    resolveRead('late bytes');
    await opening;
    await flushAll();

    assert.equal(probeCtx?.tabs.length, 0);
    assert.equal(probeCtx?.activeTabId, null);
    assert.equal(probeCtx?.error, null);
  });
});

describe('ExtensionContextProvider split contexts', () => {
  it('keeps the actions value stable while the tab half follows the tabs', async () => {
    const view = render(
      createElement(Provider, null, createElement(HalvesProbe))
    );
    const actionsBefore = probeActions;
    const tabsBefore = probeTabs;
    assert.ok(actionsBefore && tabsBefore);
    assert.equal(tabsBefore.tabs.length, 0);

    void actionsBefore.openWithExtension(makeEntry('notes.txt', 'txt'), {
      ...savedManifest,
      id: 'text-editor',
      fileTypes: ['txt'],
    });
    await flushAll();

    assert.equal(probeTabs?.tabs.length, 1);
    assert.notEqual(probeTabs, tabsBefore, 'the tab half changed');
    assert.equal(probeActions, actionsBefore, 'the actions half did not');
    assert.equal(
      probeActions?.openWithExtension,
      actionsBefore.openWithExtension
    );

    void view;
  });
});

describe('ExtensionContextProvider registry failures', () => {
  it('surfaces a broken registry instead of pretending there are no extensions', async (context) => {
    context.mock.method(console, 'error', () => undefined);
    loadRegistryImpl = async () => {
      throw new Error('Malformed extension registry at C:/root/registry.json');
    };

    const view = render(
      createElement(Provider, null, createElement(Probe, {}))
    );
    await flushAll();

    assert.deepEqual(notices, ['extensionRegistryError']);
    assert.equal(probeCtx?.error, 'extensionRegistryError');
    assert.ok(
      view.queryByTestId('probe-error')?.textContent === 'extensionRegistryError'
    );
    const registryDispatch = dispatched.find(
      (action) => action.type === 'extensions/LOAD_EXTENSION_REGISTRY'
    );
    assert.ok(registryDispatch, 'renderer must still clear the registry');
    assert.equal(registryDispatch.payload, null);
  });

  it('treats a missing registry as a legitimate empty install', async () => {
    loadRegistryImpl = async () => null;

    render(createElement(Provider, null, createElement(Probe, {})));
    await flushAll();

    assert.deepEqual(notices, []);
    assert.equal(probeCtx?.error, null);
    assert.deepEqual(probeCtx?.registry, null);
  });

  it('dispatches a loaded registry without a notice', async () => {
    const registry = {
      extensions: [savedManifest],
      generatedAt: '2026-01-01T00:00:00.000Z',
    };
    loadRegistryImpl = async () => registry;

    render(createElement(Provider, null, createElement(Probe, {})));
    await flushAll();

    assert.deepEqual(notices, []);
    const registryDispatch = dispatched.find(
      (action) => action.type === 'extensions/LOAD_EXTENSION_REGISTRY'
    );
    assert.deepEqual(registryDispatch?.payload, registry);
  });
});
