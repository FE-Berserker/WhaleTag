import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import type { DirEntry } from '../../../shared/ipc-types';
import type {
  TreeErrorNode,
  TreeNode,
} from '../../domain/directory-tree-rows';

import { createModuleInjector } from '../../test-support/module-cache';

type Rtl = typeof import('@testing-library/react');

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);

let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let i18next: typeof import('i18next').default;
let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let TreeRows!: typeof import('./TreeRows');
let TreeRow!: typeof import('./TreeRow');
/** Node's own `CustomEvent`; put back once jsdom is gone. */
let nodeCustomEvent: unknown;

/** Every path handed to the native drag bridge, in order. */
let nativeDrags: string[] = [];

const STAMP = '2026-01-01T00:00:00.000Z';

function dir(path: string): DirEntry {
  return {
    name: path.split('\\').pop() ?? path,
    path,
    isDirectory: true,
    isFile: false,
    size: 0,
    modified: STAMP,
    extension: '',
  };
}

function file(path: string): DirEntry {
  return { ...dir(path), isDirectory: false, isFile: true, size: 1, extension: 'txt' };
}

/** Render inside the i18n provider the row components read their texts from. */
function ui(node: ReactNode) {
  return rtl.render(<I18nextProvider i18n={i18next}>{node}</I18nextProvider>);
}

/** The MUI icon of a row, by the test id every MUI icon carries. */
function icon(view: ReturnType<Rtl['render']>, name: string): Element | null {
  return view.container.querySelector(`[data-testid="${name}Icon"]`);
}

const FOLDER = 'C:\\root\\photos';

type FolderProps = ComponentProps<typeof TreeRows.TreeFolderRow>;

function folderProps(overrides: Partial<FolderProps> = {}): FolderProps {
  return {
    name: 'photos',
    path: FOLDER,
    depth: 1,
    isExpanded: false,
    isCurrent: false,
    isLoading: false,
    entries: undefined,
    showFiles: true,
    showHiddenFiles: false,
    title: undefined,
    onOpen: () => {},
    onToggle: () => {},
    onContextMenu: () => {},
    ...overrides,
  };
}

/** The row button of a rendered tree row (the part the user clicks). */
function rowOf(view: ReturnType<Rtl['render']>, name: string): HTMLElement {
  const row = view.getByText(name).closest<HTMLElement>('[data-tree-row="true"]');
  assert.ok(row !== null, `the row of ${name} is rendered`);
  return row;
}

/** Listen for the drag-start notice the open extension reads. */
function listenForDragStart(): { seen: unknown[]; stop: () => void } {
  const seen: unknown[] = [];
  const listener = (e: Event) => seen.push((e as CustomEvent).detail);
  window.addEventListener('whale:extdrag-start', listener);
  return {
    seen,
    stop: () => window.removeEventListener('whale:extdrag-start', listener),
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  // global-jsdom leaves Node's `CustomEvent` in place; the rows dispatch on
  // jsdom's window, which only takes events jsdom itself created.
  nodeCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = window.CustomEvent;
  rtl = await import('@testing-library/react');
  i18next = (await import('i18next')).default;
  ({ I18nextProvider } = await import('react-i18next'));
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          expand: 'Expand',
          collapse: 'Collapse',
          folderLoadFailed: 'Could not load this folder',
          retry: 'Retry',
          dragIntoEditor: 'Drag into the editor',
        },
      },
    },
  });
  injector.inject('-/services/ipc-api', {
    ipcApi: {
      startFileDrag: (path: string) => {
        nativeDrags.push(path);
      },
    },
  });
  TreeRows = require_('./TreeRows');
  TreeRow = require_('./TreeRow');
});

afterEach(() => {
  rtl.cleanup();
  nativeDrags = [];
});
after(() => {
  injector.restore();
  (globalThis as { CustomEvent: unknown }).CustomEvent = nodeCustomEvent;
  cleanupDom?.();
});

describe('TreeFolderRow', () => {
  it('hides the chevron once the listing shows there is nothing to expand', () => {
    const empty = ui(<TreeRows.TreeFolderRow {...folderProps({ entries: [] })} />);
    assert.ok(
      empty.queryByRole('button', { name: 'Expand' }) === null,
      'an empty folder offers no expand button'
    );
    assert.ok(icon(empty, 'ChevronRight') === null);
    rtl.cleanup();

    // Until the first listing arrives the folder is assumed expandable.
    const unknown = ui(<TreeRows.TreeFolderRow {...folderProps()} />);
    unknown.getByRole('button', { name: 'Expand' });
    assert.ok(icon(unknown, 'ChevronRight') !== null);
    rtl.cleanup();

    // Only entries the tree would actually list count.
    const hidden = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({ entries: [file(`${FOLDER}\\a.txt`)], showFiles: false })}
      />
    );
    assert.ok(
      hidden.queryByRole('button', { name: 'Expand' }) === null,
      'a folder holding only files is not expandable while files are hidden'
    );
    rtl.cleanup();

    const dot = ui(<TreeRows.TreeFolderRow {...folderProps({ entries: [file(`${FOLDER}\\.git`)] })} />);
    assert.ok(
      dot.queryByRole('button', { name: 'Expand' }) === null,
      'a dot-entry alone is not expandable unless hidden files are shown'
    );
    rtl.cleanup();

    const dotShown = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({ entries: [file(`${FOLDER}\\.git`)], showHiddenFiles: true })}
      />
    );
    dotShown.getByRole('button', { name: 'Expand' });
  });

  it('shows the spinner instead of the chevron while the first listing is pending', () => {
    const loading = ui(<TreeRows.TreeFolderRow {...folderProps({ isLoading: true })} />);
    assert.ok(
      loading.container.querySelector('.MuiCircularProgress-root') !== null,
      'a spinner stands in for the chevron'
    );
    assert.ok(icon(loading, 'ChevronRight') === null, 'no chevron next to the spinner');

    const loaded = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({ isLoading: false, entries: [dir(`${FOLDER}\\2026`)] })}
      />
    );
    assert.ok(loaded.container.querySelector('.MuiCircularProgress-root') === null);
    assert.ok(icon(loaded, 'ChevronRight') !== null);
  });

  it('announces the chevron by what a click will do and flips it when expanded', () => {
    const collapsed = ui(<TreeRows.TreeFolderRow {...folderProps()} />);
    collapsed.getByRole('button', { name: 'Expand' });
    assert.ok(icon(collapsed, 'ExpandMore') === null);
    rtl.cleanup();

    const expanded = ui(
      <TreeRows.TreeFolderRow {...folderProps({ isExpanded: true })} />
    );
    expanded.getByRole('button', { name: 'Collapse' });
    assert.ok(icon(expanded, 'ExpandMore') !== null);
  });

  it('opens the folder on a click and expands it only when it is collapsed', () => {
    const calls: string[] = [];
    const view = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({
          isExpanded: false,
          onOpen: () => calls.push('open'),
          onToggle: () => calls.push('toggle'),
        })}
      />
    );
    rtl.fireEvent.click(rowOf(view, 'photos'));
    assert.deepEqual(calls, ['open', 'toggle']);

    calls.length = 0;
    view.rerender(
      <I18nextProvider i18n={i18next}>
        <TreeRows.TreeFolderRow
          {...folderProps({
            isExpanded: true,
            onOpen: () => calls.push('open'),
            onToggle: () => calls.push('toggle'),
          })}
        />
      </I18nextProvider>
    );
    rtl.fireEvent.click(rowOf(view, 'photos'));
    assert.deepEqual(calls, ['open'], 'an expanded folder is not toggled shut');
  });

  it('lets the chevron expand without opening the folder', () => {
    const calls: string[] = [];
    const view = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({
          onOpen: () => calls.push('open'),
          onToggle: () => calls.push('toggle'),
        })}
      />
    );
    rtl.fireEvent.click(view.getByRole('button', { name: 'Expand' }));
    assert.deepEqual(calls, ['toggle']);
  });

  it('marks only the folder the list is standing in with the open glyph', () => {
    const current = ui(<TreeRows.TreeFolderRow {...folderProps({ isCurrent: true })} />);
    assert.ok(icon(current, 'FolderOpen') !== null);
    assert.ok(icon(current, 'Folder') === null);
    assert.ok(
      rowOf(current, 'photos').classList.contains('Mui-selected'),
      'the current folder is the selected row'
    );
    rtl.cleanup();

    const other = ui(<TreeRows.TreeFolderRow {...folderProps({ isCurrent: false })} />);
    assert.ok(icon(other, 'FolderOpen') === null);
    assert.ok(icon(other, 'Folder') !== null);
    assert.ok(!rowOf(other, 'photos').classList.contains('Mui-selected'));
  });

  it('gives a right-click to the owner as a position and keeps the browser menu away', () => {
    const positions: Array<[number, number]> = [];
    const view = ui(
      <TreeRows.TreeFolderRow
        {...folderProps({ onContextMenu: (x, y) => positions.push([x, y]) })}
      />
    );
    const row = rowOf(view, 'photos');
    const event = rtl.createEvent.contextMenu(row, { clientX: 120, clientY: 40 });
    rtl.fireEvent(row, event);
    assert.deepEqual(positions, [[120, 40]]);
    assert.ok(event.defaultPrevented, "the browser's own menu is suppressed");
  });

  it('starts a native drag for the folder and tells the open extension what it is', () => {
    const { seen, stop } = listenForDragStart();
    try {
      const view = ui(<TreeRows.TreeFolderRow {...folderProps()} />);
      const row = rowOf(view, 'photos');
      const event = rtl.createEvent.dragStart(row);
      rtl.fireEvent(row, event);
      assert.ok(event.defaultPrevented);
      assert.deepEqual(nativeDrags, [FOLDER]);
      assert.deepEqual(seen, [{ path: FOLDER, name: 'photos', isDirectory: true }]);
    } finally {
      stop();
    }
  });

  it('indents a nested folder deeper than a top-level one', () => {
    const shallow = ui(<TreeRows.TreeFolderRow {...folderProps({ depth: 0 })} />);
    const shallowPad = window.getComputedStyle(rowOf(shallow, 'photos')).paddingLeft;
    assert.notEqual(shallowPad, '', 'the row padding comes from its styles');
    rtl.cleanup();
    const deep = ui(<TreeRows.TreeFolderRow {...folderProps({ depth: 3 })} />);
    const deepPad = window.getComputedStyle(rowOf(deep, 'photos')).paddingLeft;
    assert.notEqual(deepPad, shallowPad);
    assert.ok(
      parseFloat(deepPad) > parseFloat(shallowPad),
      `${deepPad} should be wider than ${shallowPad}`
    );
  });
});

describe('TreeFileRow', () => {
  it('opens the file on a double-click only', () => {
    const entry = file('C:\\root\\notes.txt');
    const opened: DirEntry[] = [];
    const view = ui(
      <TreeRows.TreeFileRow
        entry={entry}
        depth={0}
        title="Drag into the editor"
        onOpen={(e) => opened.push(e)}
        onContextMenu={() => {}}
      />
    );
    const row = rowOf(view, 'notes.txt');
    assert.equal(row.getAttribute('title'), 'Drag into the editor');
    rtl.fireEvent.click(row);
    assert.deepEqual(opened, []);
    // What the double-click leaves behind at the document level.
    const reached: string[] = [];
    const probe = (e: Event) => reached.push(e.type);
    document.addEventListener('dblclick', probe);
    rtl.fireEvent.doubleClick(row);
    document.removeEventListener('dblclick', probe);
    assert.deepEqual(opened, [entry]);
    assert.deepEqual(reached, [], 'the double-click does not bubble to the tree');
  });

  it('gives a right-click to the owner and starts a native drag as a file', () => {
    const positions: Array<[number, number]> = [];
    const { seen, stop } = listenForDragStart();
    try {
      const entry = file('C:\\root\\notes.txt');
      const view = ui(
        <TreeRows.TreeFileRow
          entry={entry}
          depth={0}
          title="Drag into the editor"
          onOpen={() => {}}
          onContextMenu={(x, y) => positions.push([x, y])}
        />
      );
      const row = rowOf(view, 'notes.txt');
      rtl.fireEvent(
        row,
        rtl.createEvent.contextMenu(row, { clientX: 10, clientY: 220 })
      );
      assert.deepEqual(positions, [[10, 220]]);
      rtl.fireEvent(row, rtl.createEvent.dragStart(row));
      assert.deepEqual(nativeDrags, ['C:\\root\\notes.txt']);
      assert.deepEqual(seen, [
        { path: 'C:\\root\\notes.txt', name: 'notes.txt', isDirectory: false },
      ]);
    } finally {
      stop();
    }
  });
});

describe('TreeErrorRow', () => {
  it('names the failure and retries the folder without waking the row underneath', () => {
    const node: TreeErrorNode = {
      kind: 'error',
      path: 'C:\\root\\locked',
      depth: 1,
      message: 'EACCES: permission denied',
    };
    const retried: string[] = [];
    const bubbled: string[] = [];
    const view = ui(
      <div onClick={() => bubbled.push('row')}>
        <TreeRows.TreeErrorRow node={node} onRetry={(path) => retried.push(path)} />
      </div>
    );
    const text = view.getByText('Could not load this folder');
    assert.equal(text.getAttribute('title'), 'EACCES: permission denied');
    const retry = view.getByRole('button', { name: 'Retry' });
    rtl.fireEvent(retry, rtl.createEvent.click(retry));
    assert.deepEqual(retried, ['C:\\root\\locked']);
    assert.deepEqual(bubbled, [], 'the retry is not also a click on the folder row');
  });
});

describe('TreeRow (the virtualizer row component)', () => {
  const nodes: TreeNode[] = [
    { kind: 'folder', name: 'a', path: 'C:\\root\\a', depth: 0 },
    { kind: 'file', entry: file('C:\\root\\r.txt'), depth: 0 },
    { kind: 'error', path: 'C:\\root\\b', depth: 0, message: 'boom' },
  ];
  const style: CSSProperties = { position: 'absolute', top: 64, height: 32 };
  const renderers = {
    renderFolder: (n: { name: string }) => <span data-kind="folder">{n.name}</span>,
    renderFile: (n: { entry: DirEntry }) => <span data-kind="file">{n.entry.name}</span>,
    renderError: (n: { message: string }) => <span data-kind="error">{n.message}</span>,
  };

  function mount(index: number) {
    return rtl.render(
      <TreeRow.TreeRow index={index} style={style} nodes={nodes} {...renderers} />
    );
  }

  it('hands each node to the renderer of its kind, inside the virtualizer box', () => {
    const view = mount(0);
    const kind = () => view.container.querySelector<HTMLElement>('[data-kind]');
    assert.equal(kind()?.dataset.kind, 'folder');
    assert.equal(kind()?.textContent, 'a');

    view.rerender(<TreeRow.TreeRow index={1} style={style} nodes={nodes} {...renderers} />);
    assert.equal(kind()?.dataset.kind, 'file');
    assert.equal(kind()?.textContent, 'r.txt');

    view.rerender(<TreeRow.TreeRow index={2} style={style} nodes={nodes} {...renderers} />);
    assert.equal(kind()?.dataset.kind, 'error');
    assert.equal(kind()?.textContent, 'boom');
  });

  it('sizes its box from the virtualizer and renders nothing past the end of the list', () => {
    const view = mount(0);
    const box = view.container.firstElementChild;
    assert.ok(box instanceof HTMLDivElement, 'the row sits in a div');
    assert.equal(box.style.position, 'absolute');
    assert.equal(box.style.top, '64px');
    assert.equal(box.style.height, '32px');

    view.rerender(
      <TreeRow.TreeRow index={nodes.length} style={style} nodes={nodes} {...renderers} />
    );
    assert.ok(view.container.querySelector('[data-kind]') === null, 'no row past the end');
    assert.equal(view.container.textContent, '');
  });
});
