/**
 * A file dragged in from Windows Explorer onto a Kanban column crosses TWO
 * nested native-file drop targets: FileList's outer one
 * (`useExternalFileDrop`) and the column's own one (`KanbanView`). dnd-core
 * runs `drop` on every target under the pointer, innermost first, so this is
 * where "one drag" could still mean "two imports".
 *
 * The chain is driven the way react-dnd's HTML5 backend drives a real drag:
 * every connected target under the pointer is hovered, outermost first, and
 * the drop then runs through all of them. Everything between the pointer and
 * the IPC stub is production code: the view, the hook, the IO provider
 * (docs/19 P3-38).
 */

import globalJsdom from 'global-jsdom';
import { createRequire } from 'node:module';

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import type { FileCellData } from '../file-cell';
import type { DirEntry } from '../../../shared/ipc-types';
import type { WorkflowStage } from '../../domain/workflow';
import type { DragDropManager } from '-/services/dnd-testing';
import { NO_FOCUS } from '../focus-store';
import { createModuleInjector } from '../../test-support/module-cache';

const require_ = createRequire(__filename);

type Act = typeof import('@testing-library/react').act;
type Render = typeof import('@testing-library/react').render;
type View = ReturnType<Render>;

let cleanupDom: (() => void) | undefined;
let restore: () => void;
let act: Act;
let cleanup: () => void;
let render: Render;
let flush: () => Promise<void>;
let Tree: () => ReactElement;
let drivenManager: () => DragDropManager;
let targetIds: (manager: DragDropManager) => { outer: string[]; columns: string[] };
/** `NativeTypes.FILE`: the react-dnd type of files dragged in from outside the page. */
let nativeFileType: string;
let todayPeriodTag: string;

/** What the IPC stub saw: one entry per `fs:importExternal` call. */
let imports: Array<{ files: File[]; destDir: string }>;
/** One entry per sidecar write: `[path, tags]`. */
let sidecarWrites: Array<[string, string[]]>;
/** FileList's own snackbar: `[text, severity]`. */
let notices: Array<[string, string | undefined]>;

const STAGES: WorkflowStage[] = [
  { id: '1', value: 'not-started', color: '#6b7280' },
  { id: '2', value: 'in-progress', color: '#3b82f6' },
  { id: '3', value: 'completed', color: '#22c55e' },
];

function makeData(): FileCellData {
  const entry: DirEntry = {
    name: 'plain.txt',
    path: '/root/plain.txt',
    isFile: true,
    isDirectory: false,
    size: 8,
    modified: '2001-02-03T04:05:06.000Z',
    extension: 'txt',
  };
  return {
    entries: [entry],
    tagsByName: new Map(),
    descByName: new Map(),
    activeTag: null,
    tagColors: { 'not-started': '#6b7280', 'in-progress': '#3b82f6', completed: '#22c55e' },
    groups: [
      {
        id: 'g-workflow',
        title: 'Workflow',
        expanded: true,
        color: '#008000',
        tags: ['not-started', 'in-progress', 'completed'],
      },
    ],
    readOnly: false,
    // Only the column header asks for a text.
    t: ((key: string) => key) as FileCellData['t'],
    thumbCache: new Map(),
    isSelected: () => false,
    focusStore: NO_FOCUS,
    columnWidths: { name: 240, size: 64, modified: 96 },
    hiddenColumns: [],
    listZebra: false,
    listDateFormat: 'absolute',
    inlineRenameEntry: null,
    startInlineRename: () => {},
    cancelInlineRename: () => {},
    commitInlineRename: async () => {},
    selectedPaths: new Set<string>(),
    resolveEntry: (p) => (p === entry.path ? entry : undefined),
    onSelectRow: () => {},
    onOpen: () => {},
    onClickTag: () => {},
    onTagContextMenu: () => {},
    onDropTag: () => {},
    onDropFiles: () => {},
    onContextEntry: () => {},
    onCreateTagged: () => {},
    onCopy: () => {},
    onMove: () => {},
    onRename: () => {},
    onDelete: () => {},
    onSetEntryDateTag: () => {},
    onRemoveEntryDateTag: () => {},
    onMoveToColumn: () => {},
    onAddTag: () => {},
    onRemoveTag: () => {},
    onMoreFileActions: () => {},
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  // jsdom has none of these; KanbanView asks for them when it mounts.
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window !== 'undefined' && !window.matchMedia) {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (
      query: string
    ) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
  flush = async () => {
    // The import is a short promise chain: importer → sidecar → notices.
    for (let round = 0; round < 4; round += 1) {
      await act(async () => {
        for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      });
    }
  };

  const i18next = (await import('i18next')).default;
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { common: {} } },
  });

  imports = [];
  sidecarWrites = [];
  notices = [];
  const injector = createModuleInjector(require_);
  restore = () => injector.restore();
  injector.inject('-/services/ipc-api', {
    ipcApi: {
      importExternalFiles: async (files: File[], destDir: string) => {
        imports.push({ files, destDir });
        return {
          copied: files.length,
          errors: [],
          importedPaths: files.map((file) => `${destDir}/${file.name}`),
        };
      },
      writeSidecar: async (filePath: string, data: { tags: string[] }) => {
        sidecarWrites.push([filePath, data.tags]);
      },
      editTags: async (edits: { filePath: string; add: string[]; remove: string[] }[]) =>
        edits.map(({ filePath, add, remove }) => {
          assert.deepEqual(remove, []);
          sidecarWrites.push([filePath, add]);
          return { tags: ['existing', ...add] };
        }),
    },
  });

  const { Provider } = await import('react-redux');
  const { createStore } = await import('redux');
  const { DndProvider } = await import('react-dnd');
  const { NativeTypes } = await import('react-dnd-html5-backend');
  const { drivenBackend, DrivenBackend } = await import('-/services/dnd-testing');
  nativeFileType = NativeTypes.FILE;
  const { IOActionsContextProvider, useIOActionsContext } = await import(
    '-/hooks/IOActionsContextProvider'
  );
  const { CurrentLocationContext } = await import('-/hooks/CurrentLocationContextProvider');
  const { DirectoryContentContext, DirectoryUIContext } = await import(
    '-/hooks/DirectoryContentContextProvider'
  );
  const { DirectoryTreeRefreshContextProvider } = await import(
    '-/hooks/DirectoryTreeRefreshContextProvider'
  );
  const { PeriodTagDialogProvider } = await import('../PeriodTagDialog');
  const { I18nextProvider, useTranslation } = await import('react-i18next');
  const { default: KanbanView } = await import('../KanbanView');
  const { useExternalFileDrop } = await import('./useExternalFileDrop');
  const { todayKey, periodTagFromRange } = await import('../../domain/gantt');

  const store = createStore(() => ({
    settings: { officeThumbnailEnabled: false, sofficePath: null },
    workflow: { stages: [] },
  }));
  const directory = {
    entries: [],
    dirs: [],
    loading: false,
    error: null,
    sort: { key: 'name' as const, dir: 'asc' as const },
    setSort: () => {},
    refresh: async () => {},
    applySidecarUpdates: () => {},
    viewMode: 'task' as const,
    entrySize: 160,
    setViewMode: () => {},
    setEntrySize: () => {},
    tagsByName: new Map<string, string[]>(),
    descByName: new Map<string, string>(),
    geoByName: new Map<string, { lat: number; lng: number } | null>(),
    recursiveTruncated: false,
  };
  const location = {
    currentLocation: null,
    currentDirectoryPath: '/root',
    openLocation: () => {},
    navigateTo: () => {},
    navigateToInLocation: () => {},
    goUp: async () => {},
    canGoBack: false,
    canGoForward: false,
    goBack: () => {},
    goForward: () => {},
  };

  // FileList's side of the nesting: the outer drop surface with its overlay.
  function DropSurface({ children }: { children: ReactElement }) {
    const { importExternalFiles } = useIOActionsContext();
    const { t } = useTranslation();
    const { isFileOver, nativeDropRef } = useExternalFileDrop({
      viewMode: 'task',
      currentDirectoryPath: '/root',
      readOnly: false,
      importExternalFiles,
      showNotice: (text, severity) => notices.push([text, severity]),
      t,
    });
    return (
      <div ref={nativeDropRef} data-testid="drop-surface">
        {isFileOver && <div data-testid="drop-overlay">Drop to copy into this folder</div>}
        {children}
      </div>
    );
  }
  DropSurface.displayName = 'DropSurface';
  Tree = function BoardTree() {
    return (
      <I18nextProvider i18n={i18next} defaultNS="common">
        <Provider store={store}>
          <DndProvider backend={drivenBackend}>
            <PeriodTagDialogProvider>
              <CurrentLocationContext.Provider value={location}>
                <DirectoryContentContext.Provider value={directory}>
                  <DirectoryUIContext.Provider value={directory}>
                    <DirectoryTreeRefreshContextProvider>
                      <IOActionsContextProvider>
                        <DropSurface>
                          <KanbanView data={makeData()} stages={STAGES} onMoveToColumn={() => {}} />
                        </DropSurface>
                      </IOActionsContextProvider>
                    </DirectoryTreeRefreshContextProvider>
                  </DirectoryUIContext.Provider>
                </DirectoryContentContext.Provider>
              </CurrentLocationContext.Provider>
            </PeriodTagDialogProvider>
          </DndProvider>
        </Provider>
      </I18nextProvider>
    );
  };

  DrivenBackend.last = null;
  drivenManager = () => {
    const manager = DrivenBackend.last?.manager as DragDropManager | undefined;
    assert.ok(manager, 'the tree was rendered with the driven backend');
    return manager;
  };

  targetIds = (manager) => {
    const registry = manager.getRegistry();
    // The registry's id maps are not part of dnd-core's public types
    // (same cast as `beginDrag` in `-/services/dnd-testing`).
    const maps = registry as unknown as { dropTargets: Map<string, string> };
    const outer: string[] = [];
    const columns: string[] = [];
    for (const id of maps.dropTargets.keys()) {
      const type = registry.getTargetType(id);
      const types = Array.isArray(type) ? type : [type];
      // A column header's tag chip is a drop target too — for tags, not files.
      if (!types.includes(nativeFileType)) continue;
      // The surface takes native files only; a column also takes cards.
      if (types.length === 1) outer.push(id);
      else columns.push(id);
    }
    return { outer, columns };
  };

  const today = todayKey();
  todayPeriodTag = periodTagFromRange({ startKey: today, endKey: today });
});

after(() => {
  cleanup?.();
  cleanupDom?.();
  restore();
});

/** What one drag caused: the IPC calls, sidecar writes and notices since it began. */
interface DragOutcome {
  imports: typeof imports;
  sidecarWrites: typeof sidecarWrites;
  notices: typeof notices;
}

/** Drive one drag of a native file: begin, hover the chain, optionally drop. */
async function dragFileOver(
  chain: (ids: { outer: string[]; columns: string[] }) => string[],
  {
    drop,
    onHover,
  }: { drop: boolean; onHover?: (view: View) => void | Promise<void> }
): Promise<{ view: View; outcome: DragOutcome }> {
  const view = render(<Tree />);
  const since = { imports: imports.length, sidecarWrites: sidecarWrites.length, notices: notices.length };
  const manager = drivenManager();
  const registry = manager.getRegistry();
  const actions = manager.getActions();
  // For a drag that comes in from outside the page the HTML5 backend has no
  // registered source; it begins the drag with the native item itself.
  const sourceId = registry.addSource(nativeFileType, {
    canDrag: () => true,
    isDragging: () => false,
    beginDrag: () => ({ files: [new File(['Whale'], 'dropped.txt')] }),
    endDrag: () => undefined,
  });
  await act(async () => {
    actions.beginDrag([sourceId]);
  });
  await act(async () => {
    actions.hover(chain(targetIds(manager)));
  });
  await onHover?.(view);
  if (drop) {
    await act(async () => {
      actions.drop();
    });
    await flush();
  }
  await act(async () => {
    actions.endDrag();
  });
  registry.removeSource(sourceId);
  return {
    view,
    outcome: {
      imports: imports.slice(since.imports),
      sidecarWrites: sidecarWrites.slice(since.sidecarWrites),
      notices: notices.slice(since.notices),
    },
  };
}

describe('a native-file drop on the board (FileList surface + Kanban column)', () => {
  it('registers one outer surface and one target per column', async () => {
    render(<Tree />);
    const ids = targetIds(drivenManager());
    assert.equal(ids.outer.length, 1, 'exactly one FileList drop surface');
    // Three stages plus the untagged column.
    assert.equal(ids.columns.length, 4, 'one drop target per column');
  });

  it('one drag onto a column is ONE import, stamped with the column tag', async () => {
    const {
      outcome: { imports: calls, sidecarWrites: sidecars, notices: toasts },
      view,
    } = await dragFileOver((ids) => [ids.outer[0], ids.columns[0]], { drop: true });

    assert.equal(
      calls.length,
      1,
      'the column took the drop; the surface must not import the same file again'
    );
    assert.deepEqual(
      calls[0].files.map((file) => file.name),
      ['dropped.txt']
    );
    assert.equal(calls[0].destDir, '/root');
    assert.deepEqual(
      sidecars,
      [['/root/dropped.txt', ['not-started']]],
      'the first column is "not-started"'
    );
    // Before the `didDrop` check the surface imported the file a second time
    // with the today period, and the two imports raced for the sidecar.
    assert.ok(
      !sidecars.some(([, tags]) => tags.includes(todayPeriodTag)),
      'the today tag must not be stamped over the column tag'
    );
    assert.deepEqual(toasts, [], 'a column drop is not announced through the list snackbar');
    assert.ok(view.queryByTestId('drop-overlay') === null, 'no overlay after the drop');
  });

  it('over a column the surface overlay stays away, so the column highlight shows', async () => {
    const { view } = await dragFileOver((ids) => [ids.outer[0], ids.columns[0]], { drop: false });
    assert.ok(
      view.queryByTestId('drop-overlay') === null,
      'the opaque overlay would cover the column highlight'
    );
  });

  it('beside the columns the surface is the innermost target and takes the drop itself', async () => {
    let overlayWhileHovering = false;
    const {
      outcome: { imports: calls, sidecarWrites: sidecars, notices: toasts },
      view,
    } = await dragFileOver((ids) => [ids.outer[0]], {
      drop: true,
      onHover: (hovered) => {
        overlayWhileHovering = hovered.queryByTestId('drop-overlay') !== null;
      },
    });
    assert.ok(
      overlayWhileHovering,
      'with no column under the pointer the surface shows its overlay'
    );
    assert.equal(calls.length, 1);
    assert.deepEqual(sidecars, [['/root/dropped.txt', [todayPeriodTag]]]);
    assert.deepEqual(toasts, [['importedItems', 'success']], 'a clean import is announced');
    assert.ok(view.queryByTestId('drop-overlay') === null, 'overlay gone after the drop');
  });
});
