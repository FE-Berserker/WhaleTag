/**
 * The workbench (a location's share board, docs/22 §6.2) is one more
 * perspective of the view switcher, offered for a location that takes part
 * in folder sharing only. Mounts the real header; jsdom has no layout, so
 * `ResizeObserver` is replaced by a stub that reports a chosen width.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import type { ViewMode } from '../../shared/whale-meta';
import type { FileListHeaderProps } from './FileListHeader';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let within: TestingLibrary['within'];
let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let Header: typeof import('./FileListHeader').default;
let cleanupDom: (() => void) | undefined;
let originalResizeObserver: typeof ResizeObserver | undefined;
/** What the stubbed ResizeObserver reports for the header. */
let headerWidth = 1200;

const SPECIALIZED = [
  'viewTask',
  'viewCalendar',
  'viewFolderViz',
  'viewMapique',
  'viewTagCloud',
  'viewKnowledgeGraph',
] as const;

before(async () => {
  cleanupDom = globalJsdom();
  originalResizeObserver = globalThis.ResizeObserver;
  class ResizeObserverStub {
    private readonly callback: (entries: { contentRect: { width: number } }[]) => void;

    constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
      this.callback = callback;
    }

    observe(): void {
      this.callback([{ contentRect: { width: headerWidth } }]);
    }

    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

  await i18next.init({
    lng: 'en',
    resources: {
      en: {
        translation: Object.fromEntries([
          ['viewList', 'List'],
          ['viewGrid', 'Grid'],
          ['viewGallery', 'Gallery'],
          ['viewWorkbench', 'Workbench'],
          ['more', 'More'],
          ...SPECIALIZED.map((key) => [key, key]),
        ]),
      },
    },
    interpolation: { escapeValue: false },
  });
  ({ cleanup, fireEvent, render, within } = await import('@testing-library/react'));
  ({ I18nextProvider } = await import('react-i18next'));
  ({ default: Header } = await import('./FileListHeader'));
});

afterEach(() => {
  cleanup();
  headerWidth = 1200;
});
after(() => {
  cleanupDom?.();
  if (originalResizeObserver) globalThis.ResizeObserver = originalResizeObserver;
  else delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

function renderHeader(overrides: Partial<FileListHeaderProps> = {}) {
  const changed: ViewMode[] = [];
  const props: FileListHeaderProps = {
    sort: { key: 'name', dir: 'asc' },
    setSort: () => undefined,
    sortKeys: ['name'],
    viewMode: 'list',
    setViewMode: (mode) => changed.push(mode),
    entrySize: 120,
    setEntrySize: () => undefined,
    minEntrySize: 60,
    maxEntrySize: 400,
    entrySizeStep: 10,
    listRowDensity: 'normal',
    onChangeListRowDensity: () => undefined,
    selectedCount: 0,
    hiddenSelectedCount: 0,
    onClearSelection: () => undefined,
    listSelectAllState: 'unchecked',
    onToggleSelectAll: () => undefined,
    visibleCount: 3,
    rowThumbSize: 40,
    columnLabels: { name: 'Name', tags: 'Tags', size: 'Size', modified: 'Modified' },
    columnWidths: { name: 300, size: 80, modified: 150 },
    hiddenColumns: [],
    setColumnWidth: () => undefined,
    toggleColumn: () => undefined,
    listZebra: false,
    onToggleListZebra: () => undefined,
    listDateFormat: 'absolute',
    onToggleListDateFormat: () => undefined,
    galleryShowTags: false,
    onToggleGalleryShowTags: () => undefined,
    ...overrides,
  };
  const view = render(
    <I18nextProvider i18n={i18next}>
      <Header {...props} />
    </I18nextProvider>
  );
  // The group of view toggles, found through its "List" button (the header
  // holds other button groups too).
  const group = view.getByRole('button', { name: 'List' }).closest('[role="group"]');
  assert.ok(group, 'the view toggles live in one group');
  return { view, changed, group: within(group as HTMLElement) };
}

describe('FileListHeader — workbench perspective', () => {
  it('offers exactly the usual views when the location takes part in no share', () => {
    const { view, group } = renderHeader();
    assert.equal(group.queryByRole('button', { name: 'Workbench' }), null);
    // list / grid / gallery + the six specialized perspectives
    assert.equal(group.getAllByRole('button').length, 9);
    assert.equal(view.queryByTestId('view-overflow'), null);
  });

  it('adds the workbench beside the other perspectives for a shared location', () => {
    const { group, changed } = renderHeader({ workbench: true });
    assert.equal(group.getAllByRole('button').length, 10, 'nine views plus the workbench');
    for (const key of SPECIALIZED) assert.ok(group.getByRole('button', { name: key }));

    const workbench = group.getByRole('button', { name: 'Workbench' });
    assert.equal(workbench.getAttribute('aria-pressed'), 'false');
    fireEvent.click(workbench);
    assert.deepEqual(changed, ['workbench']);
  });

  it('shows the workbench as the active view', () => {
    const { group } = renderHeader({ workbench: true, viewMode: 'workbench' });
    assert.equal(group.getByRole('button', { name: 'Workbench' }).getAttribute('aria-pressed'), 'true');
    assert.equal(group.getByRole('button', { name: 'List' }).getAttribute('aria-pressed'), 'false');
  });

  it('keeps the workbench reachable from the overflow menu when the header is narrow', () => {
    headerWidth = 500;
    const { view, group, changed } = renderHeader({ workbench: true });
    assert.equal(group.getAllByRole('button').length, 3, 'only list / grid / gallery stay inline');
    assert.equal(group.queryByRole('button', { name: 'Workbench' }), null);

    fireEvent.click(view.getByTestId('view-overflow'));
    fireEvent.click(view.getByRole('menuitem', { name: 'Workbench' }));
    assert.deepEqual(changed, ['workbench']);
  });
});
