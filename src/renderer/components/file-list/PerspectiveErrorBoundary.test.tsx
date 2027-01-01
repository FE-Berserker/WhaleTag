/**
 * A render error inside one file perspective (calendar, gantt, mapique, …)
 * must cost that view only — never climb to the root boundary and blank the
 * window. `PerspectiveErrorBoundary` is the local net; `FileListView` hangs
 * every non-list/grid view inside it and offers "Back to list".
 *
 * global-jsdom + node:test + @testing-library/react + i18next (keys echo).
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import { createRef } from 'react';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let waitFor: TestingLibrary['waitFor'];

let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let initReactI18next: typeof import('react-i18next').initReactI18next;
let i18next: typeof import('i18next').default;

type BoundaryModule = typeof import('./PerspectiveErrorBoundary');
type ViewModule = typeof import('./FileListView');
let PerspectiveErrorBoundary: BoundaryModule['default'];
let FileListView: ViewModule['default'];

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
let cleanupDom: (() => void) | undefined;

/** Throws while `crash` is true; otherwise shows `label`. */
function Flaky({ crash, label }: { crash: boolean; label: string }) {
  if (crash) throw new Error(`${label} exploded`);
  return <div data-testid="ok">{label}</div>;
}

/** React logs every caught render error; these tests trigger them on purpose. */
function silenceReact<T>(run: () => T): T {
  const original = console.error;
  console.error = () => {};
  try {
    return run();
  } finally {
    console.error = original;
  }
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react'));
  ({ I18nextProvider, initReactI18next } = await import('react-i18next'));
  ({ default: i18next } = await import('i18next'));
  ({ default: PerspectiveErrorBoundary } = await import('./PerspectiveErrorBoundary'));
  ({ default: FileListView } = await import('./FileListView'));

  await i18next.use(initReactI18next).init({
    resources: { en: { common: {} } },
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: ['common'],
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
});

after(() => {
  cleanupDom?.();
});

afterEach(() => {
  cleanup();
  restore();
  // The boundary reports through window.whale on purpose (diagnostics);
  // the test DOM has no bridge, which the component tolerates.
});

describe('PerspectiveErrorBoundary', () => {
  it('keeps a crashing view local and recovers on Retry', async () => {
    const back: string[] = [];
    const ui = (crash: boolean) => (
      <I18nextProvider i18n={i18next}>
        <PerspectiveErrorBoundary
          viewKey="calendar"
          onBack={() => back.push('calendar')}
        >
          <Flaky crash={crash} label="calendar" />
        </PerspectiveErrorBoundary>
        <div data-testid="neighbour">tree + list still here</div>
      </I18nextProvider>
    );

    const view = silenceReact(() => render(ui(true)));
    assert.ok(await screen.findByTestId('perspective-error'), 'local fallback shown');
    assert.equal(screen.getByTestId('neighbour').textContent, 'tree + list still here');
    assert.equal(screen.queryByTestId('ok'), null, 'crashed view is gone');

    fireEvent.click(screen.getByText('backToList'));
    assert.deepEqual(back, ['calendar']);

    // Same view, crash flag cleared → Retry must render it again.
    silenceReact(() => view.rerender(ui(false)));
    assert.ok(screen.getByTestId('perspective-error'), 'still failed until retry');
    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => assert.equal(screen.getByTestId('ok').textContent, 'calendar'));
    assert.equal(screen.queryByTestId('perspective-error'), null);
  });

  it('recovers by switching views alone (viewKey change resets)', async () => {
    const ui = (viewKey: string) => (
      <I18nextProvider i18n={i18next}>
        <PerspectiveErrorBoundary viewKey={viewKey}>
          <Flaky crash={viewKey === 'gantt'} label={viewKey} />
        </PerspectiveErrorBoundary>
      </I18nextProvider>
    );
    const view = silenceReact(() => render(ui('gantt')));
    assert.ok(await screen.findByTestId('perspective-error'));
    silenceReact(() => view.rerender(ui('kanban')));
    await waitFor(() => assert.equal(screen.getByTestId('ok').textContent, 'kanban'));
    assert.equal(screen.queryByTestId('perspective-error'), null);
    // And back into the crashing one: it fails again — locally.
    silenceReact(() => view.rerender(ui('gantt')));
    assert.ok(await screen.findByTestId('perspective-error'));
  });

  it('omits the back button when the host has nowhere to go', async () => {
    silenceReact(() =>
      render(
        <I18nextProvider i18n={i18next}>
          <PerspectiveErrorBoundary viewKey="matrix">
            <Flaky crash label="matrix" />
          </PerspectiveErrorBoundary>
        </I18nextProvider>
      )
    );
    assert.ok(await screen.findByTestId('perspective-error'));
    assert.ok(screen.getByText('retry'));
    assert.equal(screen.queryByText('backToList'), null);
  });
});

describe('lazyPanel', () => {
  it('loads on mount, retries a rejected import and reuses the panel on prop changes', async () => {
    const { lazyPanel } = await import('./lazyPanel');
    let calls = 0;
    const Panel = lazyPanel(async () => {
      if (++calls === 1) throw new Error('panel chunk unavailable');
      return { default: Flaky };
    });
    const ui = (label: string) => (
      <I18nextProvider i18n={i18next}>
        <Panel crash={false} label={label} />
      </I18nextProvider>
    );

    assert.equal(calls, 0);
    const original = console.error;
    console.error = () => {};
    try {
      const view = render(ui('first'));
      fireEvent.click(await screen.findByText('retry'));
      assert.ok(await screen.findByText('first'));
      view.rerender(ui('second'));
      assert.ok(screen.getByText('second'));
      assert.equal(calls, 2);
    } finally {
      console.error = original;
    }
  });
});

describe('FileListView crash containment', () => {
  function CrashingGallery(): null {
    throw new Error('gallery exploded on an odd entry');
  }

  const minimalData = {
    entries: [],
    tagsByName: new Map(),
    tagColors: {},
    groups: [],
    thumbCache: new Map(),
    readOnly: false,
  } as unknown as Parameters<typeof FileListView>[0]['data'];

  function viewProps(viewMode: 'gallery' | 'list', onBackToList: () => void) {
    return {
      viewMode,
      data: minimalData,
      selectedPaths: new Set<string>(),
      entrySize: 120,
      rowHeight: 28,
      gridRowHeight: 150,
      gridColumns: 4,
      gridColumnWidth: 160,
      gridViewport: { width: 640, height: 480 },
      listRef: createRef<never>(),
      gridRef: createRef<never>(),
      stages: [],
      onMoveToColumn: () => {},
      onSelectGallery: () => {},
      onDeleteSelected: () => {},
      geoByName: new Map(),
      mapProvider: 'osm' as const,
      mapTileUrl: '',
      loading: false,
      galleryShowTags: false,
      onGpsFound: () => {},
      onSetGeo: () => {},
      onClearGeo: () => {},
      onAddTag: () => {},
      onRemoveTag: () => {},
      onBackToList,
    } as unknown as Parameters<typeof FileListView>[0];
  }

  const host = (props: Parameters<typeof FileListView>[0]) => (
    <I18nextProvider i18n={i18next}>
      <FileListView {...props} />
    </I18nextProvider>
  );

  it('a perspective that throws shows the local fallback; Back to list leads back to the list', async () => {
    inject('-/components/GalleryView', { __esModule: true, default: CrashingGallery });
    const back: string[] = [];
    const view = silenceReact(() => render(host(viewProps('gallery', () => back.push('list')))));

    assert.ok(await screen.findByTestId('perspective-error'));
    assert.equal(screen.queryByTestId('view-list'), null, 'the list is not what failed');

    fireEvent.click(screen.getByText('backToList'));
    assert.deepEqual(back, ['list']);

    // The host reacts by switching the view (FileList → setViewMode('list')):
    // the boundary that held the failure unmounts with the perspective.
    silenceReact(() => view.rerender(host(viewProps('list', () => back.push('list')))));
    await waitFor(() => assert.ok(screen.getByTestId('view-list')));
    assert.equal(screen.queryByTestId('perspective-error'), null);
    assert.deepEqual(back, ['list'], 'no extra callbacks from the re-render');
  });

  it('list and grid are not wrapped — nothing to recover to', async () => {
    const { container } = render(host(viewProps('list', () => {})));
    assert.ok(container.querySelector('[data-testid="view-list"]'));
    assert.equal(container.querySelector('[data-testid="perspective-error"]'), null);
  });

  it('Retry after a failed chunk load creates a fresh lazy instead of re-throwing the cached rejection', async () => {
    // `React.lazy` keeps a rejected import on its type: re-rendering the same
    // lazy would throw again forever. The host must rebuild the lazy on Retry.
    inject('-/components/GalleryView', {
      __esModule: true,
      get default() {
        throw new Error('chunk load failed');
      },
    });
    silenceReact(() => render(host(viewProps('gallery', () => {}))));
    assert.ok(await screen.findByTestId('perspective-error'), 'load failure is contained');

    inject('-/components/GalleryView', {
      __esModule: true,
      default: () => <div data-testid="ok-gallery">gallery</div>,
    });
    fireEvent.click(screen.getByText('retry'));
    assert.ok(await screen.findByTestId('ok-gallery'));
    assert.equal(screen.queryByTestId('perspective-error'), null);
  });
});
