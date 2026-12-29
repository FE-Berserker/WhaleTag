/**
 * The toolbar above the file list (docs/05 §6, docs/01 §12): sort menu, clear
 * selection, zoom, the per-view display toggles and the view switcher. The
 * view switcher's folding rules and the workbench perspective have their own
 * suite (FileListHeader.workbench.test.tsx). jsdom has no layout, so
 * `ResizeObserver` is replaced by a stub that reports a chosen width.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';

import type { ViewMode } from '../../shared/whale-meta';
import type { SortState } from '../hooks/DirectoryContentContextProvider';
import type { ListRowDensity } from '../reducers/settings';
import type { FileListHeaderProps } from './FileListHeader';

type TestingLibrary = typeof import('@testing-library/react');
type ReactI18next = typeof import('react-i18next');
type HeaderModule = typeof import('./FileListHeader');

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let I18nextProvider: ReactI18next['I18nextProvider'];
let Header: HeaderModule['default'];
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

  const { initReactI18next } = await import('react-i18next');
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: Object.fromEntries<string>([
          ['clearSelection', 'Clear selection'],
          ['settingsAppearance', 'Appearance'],
          ['actionSwitchView', 'Switch view'],
          ['sortBy', 'Sort by'],
          ['name', 'NAME'],
          ['size', 'SIZE'],
          ['modified', 'MODIFIED'],
          ['zoomOut', 'Zoom out'],
          ['zoomIn', 'Zoom in'],
          ['showGalleryTags', 'Show gallery tags'],
          ['hideGalleryTags', 'Hide gallery tags'],
          ['listRowDensity', 'Row density'],
          ['densityCompact', 'Compact'],
          ['densityNormal', 'Normal'],
          ['densityComfortable', 'Comfortable'],
          ['listZebra', 'Zebra stripes'],
          ['listDateFormat', 'Date format'],
          ['viewList', 'List'],
          ['viewGrid', 'Grid'],
          ['viewGallery', 'Gallery'],
          ['viewWorkbench', 'Workbench'],
          ['more', 'More'],
          ['nSelected', '{{count}} selected'],
          ['nSelectedHidden', '{{count}} hidden by the current filter'],
          ...SPECIALIZED.map((key) => [key, key] as const),
        ]),
      },
    },
    interpolation: { escapeValue: false },
  });
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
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
  const calls = {
    setSort: [] as SortState[],
    setEntrySize: [] as number[],
    setViewMode: [] as ViewMode[],
    density: [] as ListRowDensity[],
    toggles: [] as string[],
  };
  const props: FileListHeaderProps = {
    sort: { key: 'name', dir: 'asc' },
    setSort: (next) => calls.setSort.push(next),
    sortKeys: ['name', 'size', 'modified'],
    viewMode: 'list',
    setViewMode: (mode) => calls.setViewMode.push(mode),
    entrySize: 120,
    setEntrySize: (size) => calls.setEntrySize.push(size),
    minEntrySize: 60,
    maxEntrySize: 400,
    entrySizeStep: 10,
    listRowDensity: 'normal',
    onChangeListRowDensity: (density) => calls.density.push(density),
    selectedCount: 0,
    hiddenSelectedCount: 0,
    onClearSelection: () => calls.toggles.push('clearSelection'),
    listZebra: false,
    onToggleListZebra: () => calls.toggles.push('zebra'),
    listDateFormat: 'absolute',
    onToggleListDateFormat: () => calls.toggles.push('dateFormat'),
    galleryShowTags: false,
    onToggleGalleryShowTags: () => calls.toggles.push('galleryTags'),
    ...overrides,
  };
  const view = render(
    <I18nextProvider i18n={i18next}>
      <Header {...props} />
    </I18nextProvider>
  );
  return { view, calls, props };
}

describe('FileListHeader toolbar', () => {
  /**
   * Boolean form of "no such control": a failing `assert.equal(element, null)`
   * would make node print the whole jsdom node, which never finishes.
   */
  function absent(
    view: ReturnType<TestingLibrary['render']>,
    role: string,
    name: string | RegExp
  ) {
    return view.queryByRole(role, { name }) === null;
  }

  it('offers clear selection only while something is selected', () => {
    const none = renderHeader();
    assert.ok(absent(none.view, 'button', 'Clear selection'));
    none.view.unmount();

    const some = renderHeader({ selectedCount: 2, hiddenSelectedCount: 3 });
    some.view.getByText('2 selected');
    some.view.getByText('3 hidden by the current filter');
    fireEvent.click(some.view.getByRole('button', { name: 'Clear selection' }));
    assert.deepEqual(some.calls.toggles, ['clearSelection']);
  });

  it('sorts through the field menu: another key starts ascending, the active key flips', async () => {
    const { view, calls } = renderHeader();
    fireEvent.click(view.getByRole('button', { name: 'NAME' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'SIZE' }));
    assert.deepEqual(calls.setSort, [{ key: 'size', dir: 'asc' }]);

    fireEvent.click(view.getByRole('button', { name: 'NAME' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'NAME' }));
    assert.deepEqual(calls.setSort, [
      { key: 'size', dir: 'asc' },
      { key: 'name', dir: 'desc' },
    ]);
  });

  it('hides the sort control in views whose files have no row order', () => {
    const unordered: ViewMode[] = ['tagcloud', 'knowledge-graph', 'workbench'];
    for (const viewMode of unordered) {
      const { view } = renderHeader({ viewMode });
      assert.ok(absent(view, 'button', 'NAME'), viewMode);
      view.unmount();
    }
    renderHeader().view.getByRole('button', { name: 'NAME' });
  });

  it('steps the cell size within its bounds, in the grid and gallery views only', () => {
    const grid = renderHeader({ viewMode: 'grid' });
    fireEvent.click(grid.view.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(grid.view.getByRole('button', { name: 'Zoom in' }));
    assert.deepEqual(grid.calls.setEntrySize, [110, 130]);
    grid.view.unmount();

    const atMax = renderHeader({ viewMode: 'gallery', entrySize: 400 });
    const zoomIn = atMax.view.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement;
    assert.equal(zoomIn.disabled, true);
    atMax.view.unmount();
    const atMin = renderHeader({ viewMode: 'gallery', entrySize: 60 });
    const zoomOut = atMin.view.getByRole('button', { name: 'Zoom out' }) as HTMLButtonElement;
    assert.equal(zoomOut.disabled, true);
    atMin.view.unmount();

    const list = renderHeader();
    assert.ok(absent(list.view, 'button', 'Zoom in'));
    assert.ok(absent(list.view, 'button', 'Zoom out'));
  });

  it('toggles the gallery tag overlay in the gallery view only', () => {
    const off = renderHeader({ viewMode: 'gallery' });
    const show = off.view.getByRole('button', { name: 'Show gallery tags' });
    assert.equal(show.getAttribute('aria-pressed'), 'false');
    fireEvent.click(show);
    assert.deepEqual(off.calls.toggles, ['galleryTags']);
    off.view.unmount();

    const on = renderHeader({ viewMode: 'gallery', galleryShowTags: true });
    assert.equal(
      on.view.getByRole('button', { name: 'Hide gallery tags' }).getAttribute('aria-pressed'),
      'true'
    );
    on.view.unmount();

    const grid = renderHeader({ viewMode: 'grid' });
    assert.ok(absent(grid.view, 'button', /gallery tags/));
  });

  it('switches the list-row density and ignores a click on the active option', () => {
    const { view, calls } = renderHeader();
    const group = view.getByRole('group', { name: 'Row density' });
    assert.equal(group.getAttribute('aria-label'), 'Row density');
    fireEvent.click(view.getByRole('button', { name: 'Comfortable' }));
    assert.deepEqual(calls.density, ['comfortable']);
    // MUI reports the active toggle as null; the header keeps the setting.
    fireEvent.click(view.getByRole('button', { name: 'Normal' }));
    assert.deepEqual(calls.density, ['comfortable']);
    view.unmount();

    const grid = renderHeader({ viewMode: 'grid' });
    assert.ok(absent(grid.view, 'button', 'Compact'));
  });

  it('flips zebra striping and the date format in the list view only', () => {
    const { view, calls } = renderHeader();
    const zebra = view.getByRole('button', { name: 'Zebra stripes' });
    assert.equal(zebra.getAttribute('aria-pressed'), 'false');
    fireEvent.click(zebra);
    const dates = view.getByRole('button', { name: 'Date format' });
    assert.equal(dates.getAttribute('aria-pressed'), 'false');
    fireEvent.click(dates);
    assert.deepEqual(calls.toggles, ['zebra', 'dateFormat']);
    view.unmount();

    const relative = renderHeader({ listZebra: true, listDateFormat: 'relative' });
    assert.equal(
      relative.view.getByRole('button', { name: 'Zebra stripes' }).getAttribute('aria-pressed'),
      'true'
    );
    assert.equal(
      relative.view.getByRole('button', { name: 'Date format' }).getAttribute('aria-pressed'),
      'true'
    );
    relative.view.unmount();

    const grid = renderHeader({ viewMode: 'grid' });
    assert.ok(absent(grid.view, 'button', 'Zebra stripes'));
    assert.ok(absent(grid.view, 'button', 'Date format'));
  });

  it('switches the perspective inline; list, grid and gallery stay inline when folded', () => {
    const wide = renderHeader();
    fireEvent.click(wide.view.getByRole('button', { name: 'Grid' }));
    assert.deepEqual(wide.calls.setViewMode, ['grid']);
    assert.equal(wide.view.queryByTestId('view-overflow'), null, 'no overflow menu while wide');
    wide.view.unmount();

    headerWidth = 700;
    const narrow = renderHeader();
    assert.ok(narrow.view.getByTestId('view-overflow'), 'folds below 720 px');
    assert.ok(
      absent(narrow.view, 'button', 'viewTask'),
      'the specialized perspectives move into the menu'
    );
    for (const inline of ['List', 'Grid', 'Gallery']) {
      narrow.view.getByRole('button', { name: inline });
    }
  });

  it('labels the overflow trigger with the active perspective when one is folded away', () => {
    headerWidth = 700;
    const folded = renderHeader({ viewMode: 'tagcloud' });
    const trigger = folded.view.getByTestId('view-overflow');
    assert.equal(trigger.getAttribute('aria-label'), 'viewTagCloud');
    folded.view.unmount();

    const plain = renderHeader({ viewMode: 'list' });
    assert.equal(plain.view.getByTestId('view-overflow').getAttribute('aria-label'), 'More');
  });

  it('keeps both counts, clear, sort and all views available in a 180px header', async () => {
    headerWidth = 180;
    const { view, calls } = renderHeader({
      selectedCount: 10000, hiddenSelectedCount: 20000, workbench: true,
    });
    const summary = view.getByTestId('selection-summary');
    assert.ok(summary.textContent?.includes('10000 selected'));
    assert.ok(summary.textContent?.includes('20000 hidden by the current filter'));
    fireEvent.click(view.getByRole('button', { name: 'Clear selection' }));
    assert.deepEqual(calls.toggles, ['clearSelection']);
    fireEvent.click(view.getByRole('button', { name: 'Sort by' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'MODIFIED' }));
    await waitFor(() => assert.ok(view.queryByRole('menu') === null));
    assert.deepEqual(calls.setSort, [{ key: 'modified', dir: 'asc' }]);
    fireEvent.click(view.getByRole('button', { name: 'Switch view' }));
    assert.equal(view.getAllByRole('menuitem').length, 10);
    fireEvent.click(view.getByRole('menuitem', { name: 'Gallery' }));
    await waitFor(() => assert.ok(view.queryByRole('menu') === null));
    assert.deepEqual(calls.setViewMode, ['gallery']);
  });

  for (const width of [300, 484]) {
    it(`keeps primary views inline and moves secondary controls into Appearance at ${width}px`, async () => {
      headerWidth = width;
      const { view, calls } = renderHeader({ hiddenSelectedCount: 10000 });
      for (const name of ['List', 'Grid', 'Gallery', 'Clear selection']) {
        view.getByRole('button', { name });
      }
      view.getByText('0 selected');
      view.getByText('10000 hidden by the current filter');
      assert.ok(absent(view, 'button', 'Zebra stripes'));
      fireEvent.click(view.getByRole('button', { name: 'Appearance' }));
      const panel = await view.findByRole('dialog', { name: 'Appearance' });
      fireEvent.click(view.getByRole('button', { name: 'Compact' }));
      fireEvent.click(view.getByRole('button', { name: 'Zebra stripes' }));
      fireEvent.click(view.getByRole('button', { name: 'Date format' }));
      assert.deepEqual(calls.density, ['compact']);
      assert.deepEqual(calls.toggles, ['zebra', 'dateFormat']);
      fireEvent.keyDown(panel, { key: 'Escape' });
      await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
    });
  }

  it('keeps zoom and tag overlay actions in the compact gallery, without an empty panel in other views', async () => {
    headerWidth = 300;
    const { view, calls } = renderHeader({ viewMode: 'gallery' });
    fireEvent.click(view.getByRole('button', { name: 'Appearance' }));
    const panel = await view.findByRole('dialog', { name: 'Appearance' });
    fireEvent.click(view.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(view.getByRole('button', { name: 'Show gallery tags' }));
    assert.deepEqual(calls.setEntrySize, [130]);
    assert.deepEqual(calls.toggles, ['galleryTags']);
    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
    view.unmount();
    const calendar = renderHeader({ viewMode: 'calendar' });
    assert.ok(absent(calendar.view, 'button', 'Appearance'));
  });
});
