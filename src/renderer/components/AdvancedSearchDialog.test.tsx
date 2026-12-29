import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { StrictMode } from 'react';
import type { AnyAction } from 'redux';
import { createModuleInjector } from '../test-support/module-cache';
import type {
  AdvancedSearchCursor,
  AdvancedSearchPage,
  IndexEntry,
} from '../../shared/ipc-types';
import { emptyQuery, type SearchQuery } from '../../shared/search-query';
import savedSearchesReducer, {
  type SavedSearchesState,
  type SmartCollection,
} from '../reducers/savedsearches';
import type { DirectoryUIValue } from '../hooks/DirectoryContentContextProvider';
import en from '../locales/en/common.json';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
let cleanupDom: (() => void) | undefined;
let act: typeof import('@testing-library/react').act;
let cleanup: typeof import('@testing-library/react').cleanup;
let fireEvent: typeof import('@testing-library/react').fireEvent;
let render: typeof import('@testing-library/react').render;
let waitFor: typeof import('@testing-library/react').waitFor;
let AdvancedSearchDialog: typeof import('./AdvancedSearchDialog').default;
let DirectoryUIContext: typeof import('../hooks/DirectoryContentContextProvider').DirectoryUIContext;
let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let initReactI18next: typeof import('react-i18next').initReactI18next;
let i18next: typeof import('i18next').default;

interface Pending {
  root: string;
  query: SearchQuery;
  cursor?: AdvancedSearchCursor;
  resolve: (page: AdvancedSearchPage) => void;
  reject: (error: unknown) => void;
}
const requests: Pending[] = [];
const navigations: ('showFileBrowser' | string[])[] = [];
const library = { id: 'loc-1', path: '/lib', name: 'Library' };
let currentLocation: typeof library | null = library;
const next = { rowid: 912, version: 'a'.repeat(64) };

function page(
  entries: IndexEntry[],
  nextCursor: AdvancedSearchCursor | null = null
): AdvancedSearchPage {
  return { entries, hasMore: !!nextCursor, nextCursor, indexChanged: false };
}

function entry(index: number): IndexEntry {
  return {
    path: `/lib/file-${index}.md`,
    name: `file-${index}.md`,
    isDir: false,
  } as IndexEntry;
}

const state = {
  savedsearches: { items: [] } as SavedSearchesState,
  settings: { tagColors: {}, smartCollectionsEnabled: true },
  taglibrary: { groups: [] },
};

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  ({ I18nextProvider, initReactI18next } = await import('react-i18next'));
  ({ default: i18next } = await import('i18next'));

  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });

  inject('react-redux', {
    useSelector: (selector: (s: unknown) => unknown) => selector(state),
    useDispatch: () => (action: AnyAction) => {
      state.savedsearches = savedSearchesReducer(state.savedsearches, action);
    },
  });
  inject('-/hooks/ExtensionContextProvider', {
    useShowFileBrowser: () => () => navigations.push('showFileBrowser'),
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      currentLocation,
      navigateTo: (...args: string[]) => navigations.push(args),
    }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      indexTags: async () => [],
      advancedIndexPage: (root: string, query: SearchQuery, cursor?: AdvancedSearchCursor) =>
        new Promise<AdvancedSearchPage>((resolve, reject) => {
          requests.push({ root, query, cursor, resolve, reject });
        }),
    },
  });

  ({ default: AdvancedSearchDialog } = await import('./AdvancedSearchDialog'));
  ({ DirectoryUIContext } = await import('../hooks/DirectoryContentContextProvider'));
});

afterEach(() => {
  cleanup();
  requests.length = 0;
  state.savedsearches = { items: [] };
  state.settings.smartCollectionsEnabled = true;
  currentLocation = library;
  navigations.length = 0;
});

after(() => {
  restoreInjectedModules();
  cleanupDom?.();
});

function dialog(open = true, collection?: SmartCollection) {
  return (
    <I18nextProvider i18n={i18next}>
      <AdvancedSearchDialog open={open} collection={collection} onClose={() => undefined} />
    </I18nextProvider>
  );
}

function startSearch(view: ReturnType<typeof render>, name = 'Search'): Pending {
  const before = requests.length;
  fireEvent.click(view.getByRole('button', { name }));
  assert.equal(requests.length, before + 1, `expected one page request for ${name}`);
  return requests[before];
}

const review: SmartCollection = {
  id: 'review', name: 'For review',
  locationId: library.id, rootPath: library.path,
  viewMode: 'gallery', sort: { key: 'modified', dir: 'desc' },
  query: {
    text: 'photo', tags: ['first', 'second'], tagMatch: 'any', excludeTags: ['approved'],
    type: 'files', extensions: ['jpg', 'png'], sizeMinBytes: 7, sizeMaxBytes: 400000,
    modifiedAfter: 1234567, modifiedBefore: 987654321,
  },
};

describe('AdvancedSearchDialog smart collections', () => {
  it('requires a location and filters, and can hide pinning without hiding ordinary save', async () => {
    const view = render(dialog());
    const pin = () => view.getByRole('button', { name: 'Pin smart collection' });
    assert.ok(pin().hasAttribute('disabled'));
    fireEvent.change(view.getByLabelText('File name contains'), { target: { value: 'photo' } });
    assert.ok(!pin().hasAttribute('disabled'));
    fireEvent.change(view.getByLabelText(en.minSizeMb), { target: { value: '1e24' } });
    assert.ok(pin().hasAttribute('disabled'));
    fireEvent.change(view.getByLabelText(en.minSizeMb), { target: { value: '' } });
    currentLocation = null;
    view.rerender(dialog());
    assert.ok(pin().hasAttribute('disabled'));
    state.settings.smartCollectionsEnabled = false;
    view.rerender(dialog());
    assert.ok(view.queryByRole('button', { name: 'Pin smart collection' }) === null);
    fireEvent.click(view.getByRole('button', { name: 'Save search' }));
    fireEvent.change(view.getByLabelText('Search name'), { target: { value: 'Ordinary' } });
    fireEvent.click(view.getByRole('button', { name: 'OK' }));
    await waitFor(() => assert.equal(view.baseElement.querySelectorAll('[role="dialog"]').length, 1));
    assert.deepEqual(state.savedsearches.items[0].query, { ...emptyQuery(), text: 'photo' });
    assert.equal(state.savedsearches.collections, undefined);
  });

  it('pins the exact saved filters and directory preferences without mutating either', async () => {
    const saved = { id: 's1', name: 'Saved files', query: review.query };
    state.savedsearches.items.push(saved);
    const directory = { viewMode: review.viewMode, sort: review.sort } as DirectoryUIValue;
    const view = render(
      <DirectoryUIContext.Provider value={directory}>
        {dialog()}
      </DirectoryUIContext.Provider>
    );
    const first = startSearch(view, saved.name);
    await act(async () => first.resolve(page([entry(1)], next)));
    fireEvent.click(view.getByRole('button', { name: 'Pin smart collection' }));
    fireEvent.change(view.getByLabelText('Collection name'), { target: { value: ' For review ' } });
    fireEvent.click(view.getByRole('button', { name: 'OK' }));
    await waitFor(() => assert.equal(view.baseElement.querySelectorAll('[role="dialog"]').length, 1));
    const pinned = state.savedsearches.collections?.[0];
    assert.ok(pinned?.id);
    assert.deepEqual(pinned, { ...review, id: pinned.id });
    assert.deepEqual(state.savedsearches.items, [saved]);
    assert.deepEqual(navigations, []);
  });

  it('cancels a pending pin when the root changes', async () => {
    const view = render(dialog());
    fireEvent.change(view.getByLabelText('File name contains'), { target: { value: 'photo' } });
    fireEvent.click(view.getByRole('button', { name: 'Pin smart collection' }));
    fireEvent.change(view.getByLabelText('Collection name'), { target: { value: 'Abandoned' } });
    currentLocation = { ...library, path: '/other' };
    view.rerender(dialog());
    await waitFor(() => assert.equal(view.baseElement.querySelectorAll('[role="dialog"]').length, 1));
    assert.ok(view.queryByRole('dialog', { name: 'Pin smart collection' }) === null);
    assert.equal(state.savedsearches.collections, undefined);
  });

  it('previews on the bound root once, pages exact filters, and drops late rows after edits', async () => {
    const view = render(<StrictMode>{dialog(true, review)}</StrictMode>);
    view.rerender(<StrictMode>{dialog(true, { ...review })}</StrictMode>);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].root, library.path);
    assert.deepEqual(requests[0].query, review.query);
    assert.equal(view.getByTestId('smart-collection-preview').title, library.path);
    assert.match(view.getByTestId('smart-collection-preview').textContent ?? '', /For review.*Library/);
    view.getByDisplayValue('photo');
    view.getByDisplayValue('jpg, png');
    await act(async () => requests[0].resolve(page([entry(1)], next)));
    const second = startSearch(view, 'Load more');
    assert.deepEqual(second.query, review.query);
    assert.deepEqual(second.cursor, next);
    fireEvent.change(view.getByLabelText('File name contains'), { target: { value: 'edited' } });
    await act(async () => second.resolve(page([entry(2)])));
    assert.ok(view.queryByTestId('smart-collection-preview') === null);
    assert.ok(view.queryByRole('list') === null);
    assert.equal(requests.length, 2);
    assert.equal(review.query.text, 'photo');
  });

  it('never previews on a replacement location and reopens without the previous cursor', async () => {
    currentLocation = { ...library, id: 'replacement' };
    const view = render(dialog(true, review));
    assert.ok(view.queryByRole('dialog') === null);
    currentLocation = { ...library, path: '/other' };
    view.rerender(dialog(true, review));
    assert.equal(requests.length, 0);
    currentLocation = library;
    view.rerender(dialog(true, review));
    assert.equal(requests.length, 1);
    await act(async () => requests[0].resolve(page([entry(1)], next)));
    const stale = startSearch(view, 'Load more');
    view.rerender(dialog(false, review));
    view.rerender(dialog(true, review));
    assert.equal(requests.length, 3);
    assert.equal(requests[2].cursor, undefined);
    await act(async () => requests[2].resolve(page([entry(3)])));
    await act(async () => stale.resolve(page([entry(2)])));
    assert.ok(view.queryByText('file-2.md') === null);
    view.getByText('file-3.md');
  });
});

describe('AdvancedSearchDialog search and pagination', () => {
  for (const isDir of [false, true]) {
    it(`shows files before locating a nested ${isDir ? 'folder' : 'file'}`, async () => {
      const view = render(dialog());
      const request = startSearch(view);
      const name = isDir ? 'folder' : 'file-5.md';
      const path = `sub/${name}`;
      request.resolve(page([{ ...entry(5), path, name, isDir }]));
      const result = await view.findByText(name);
      assert.deepEqual(navigations, [], 'results should not hide an editor yet');
      fireEvent.click(result);
      assert.deepEqual(navigations, [
        'showFileBrowser',
        isDir ? [`/lib/${path}`] : ['/lib/sub', `/lib/${path}`],
      ]);
    });
  }

  it('marks the dialog busy until the query resolves', async () => {
    const view = render(dialog());
    const request = startSearch(view);

    // The button no longer looks dead while main runs the SQL.
    const busyButton = await view.findByRole('button', { name: 'Searching…' });
    assert.equal((busyButton as HTMLButtonElement).disabled, true);
    view.getByRole('progressbar', { name: 'Searching…' });

    request.resolve(page([entry(1)]));
    await view.findByText('1 result');
    assert.equal(
      view.getByRole('button', { name: 'Search' }).hasAttribute('disabled'),
      false
    );
  });

  for (const total of [299, 300, 301, 315]) {
    it(`reports the bounded first page for ${total} matches without guessing the total`, async () => {
      const view = render(dialog());
      const request = startSearch(view);
      const matches = Array.from({ length: total }, (_, i) => entry(i + 1));
      // IPC returns at most 300 entries, even when the SQL probe found more.
      await act(async () =>
        request.resolve(page(matches.slice(0, 300), total > 300 ? next : null))
      );

      const summary = view.getByRole('status');
      assert.equal(
        summary.textContent,
        total > 300
          ? 'Showing the first 300 results. More matches are available.'
          : `${total} results`
      );
      assert.equal(view.getByRole('list').dataset.count, String(Math.min(total, 300)));
      assert.ok(view.queryByText('file-301.md') === null);
      assert.ok(view.baseElement.querySelector('[aria-busy="true"]') === null);
      if (total > 300) {
        assert.ok(view.queryByText('300 results') === null);
        const more = startSearch(view, 'Load more');
        assert.deepEqual(more.cursor, next);
        assert.deepEqual(more.query, request.query);
        assert.equal(more.root, request.root);
        await act(async () => more.resolve(page(matches.slice(300))));
        assert.equal(view.getByRole('status').textContent, `${total} results`);
        assert.equal(view.getByRole('list').dataset.count, String(total));
      }
      assert.ok(view.queryByRole('button', { name: 'Load more' }) === null);
    });
  }

  it('clears the old summary while searching, on failure and on reset', async () => {
    const view = render(dialog());
    const first = startSearch(view);
    await act(async () => first.resolve(page([entry(1)], next)));
    assert.match(view.getByRole('status').textContent ?? '', /More matches/);

    const fresh = startSearch(view);
    assert.equal(fresh.cursor, undefined);
    assert.ok(view.queryByRole('status') === null);
    await act(async () => fresh.reject(new Error('offline')));
    view.getByText('Search failed: offline');
    assert.ok(view.queryByText('file-1.md') === null);
    assert.ok(view.queryByRole('status') === null);
    fireEvent.click(view.getByRole('button', { name: 'Reset' }));
    assert.ok(view.queryByRole('alert') === null);

    const retry = startSearch(view);
    await act(async () => retry.resolve(page([entry(2)], next)));
    assert.match(view.getByRole('status').textContent ?? '', /More matches/);
    fireEvent.click(view.getByRole('button', { name: 'Reset' }));
    assert.ok(view.queryByRole('status') === null);
    assert.ok(view.queryByText('file-2.md') === null);
  });

  it('ignores a late first page after filters change and a new search finishes', async () => {
    const view = render(dialog());
    const stale = startSearch(view);
    fireEvent.change(view.getByLabelText('File name contains'), {
      target: { value: '315' },
    });
    const latest = startSearch(view);
    await act(async () => latest.resolve(page([entry(315)])));
    await act(async () => stale.resolve(page([entry(1)], next)));
    assert.equal(view.getByRole('status').textContent, '1 result');
    view.getByText('file-315.md');
    assert.ok(view.queryByText('file-1.md') === null);
  });

  it('appends same-name hits in order, advances the cursor and blocks double clicks', async () => {
    const view = render(dialog());
    const first = startSearch(view);
    const hit = (dir: string) => ({ ...entry(2), path: `${dir}/file-2.md` });
    await act(async () => first.resolve(page([hit('a')], next)));
    const second = startSearch(view, 'Load more');
    const button = view.getByRole('button', { name: 'Load more' });
    assert.ok(button.hasAttribute('disabled'));
    fireEvent.click(button);
    assert.equal(requests.length, 2);
    assert.equal(view.getByRole('list').dataset.count, '1');
    const last = { ...next, rowid: 42 };
    await act(async () => second.resolve(page([hit('b')], last)));
    assert.match(view.getByRole('status').textContent ?? '', /first 2 results/);
    const third = startSearch(view, 'Load more');
    assert.deepEqual(third.cursor, last);
    await act(async () => third.resolve(page([hit('c')])));
    assert.equal(view.getByRole('status').textContent, '3 results');
    assert.deepEqual(
      view.getAllByTestId('search-result-parent').map((node) => node.textContent),
      ['a', 'b', 'c']
    );
    const choice = view.getByRole('button', { name: '/lib/c/file-2.md' });
    assert.equal(choice.title, '/lib/c/file-2.md');
    fireEvent.click(choice);
    assert.deepEqual(navigations, ['showFileBrowser', ['/lib/c', '/lib/c/file-2.md']]);
  });

  it('keeps loaded hits and retries the same cursor after a page error', async () => {
    const view = render(dialog());
    const first = startSearch(view);
    await act(async () => first.resolve(page([entry(1)], next)));
    const second = startSearch(view, 'Load more');
    await act(async () => second.reject(new Error('offline')));
    view.getByText('Search failed: offline');
    view.getByText('file-1.md');
    assert.ok(view.queryByRole('button', { name: 'Load more' }) === null);
    const retry = startSearch(view, 'Retry');
    assert.deepEqual(retry.cursor, next);
    assert.deepEqual(retry.query, first.query);
    await act(async () => retry.resolve(page([entry(2)])));
    assert.ok(view.queryByRole('alert') === null);
    assert.equal(view.getByRole('status').textContent, '2 results');
    view.getByText('file-1.md');
    view.getByText('file-2.md');
  });

  it('drops all old hits when the index changes and refreshes from the first page', async () => {
    const view = render(dialog());
    fireEvent.change(view.getByLabelText('File name contains'), {
      target: { value: 'file' },
    });
    const first = startSearch(view);
    await act(async () => first.resolve(page([entry(1)], next)));
    const second = startSearch(view, 'Load more');
    await act(async () => second.resolve({ ...page([]), indexChanged: true }));
    assert.equal(
      view.getByRole('status').textContent,
      'The index has changed. Refresh the results to continue.'
    );
    assert.ok(view.queryByRole('list') === null);
    assert.ok(view.queryByRole('button', { name: 'Load more' }) === null);
    const refresh = startSearch(view, 'Refresh results');
    assert.equal(refresh.cursor, undefined);
    assert.deepEqual(refresh.query, first.query);
    await act(async () => refresh.resolve(page([entry(5)])));
    assert.equal(view.getByRole('status').textContent, '1 result');
    view.getByText('file-5.md');
    assert.ok(view.queryByText('file-1.md') === null);
    assert.ok(view.queryByRole('button', { name: 'Refresh results' }) === null);
  });

  it('switches to a saved query mid-page and preserves its exact filters on continuation', async () => {
    const query = { ...emptyQuery(), text: 'file', modifiedAfter: 1234567 };
    state.savedsearches.items.push({ id: 's1', name: 'Saved files', query });
    const view = render(dialog());
    const first = startSearch(view);
    await act(async () => first.resolve(page([entry(1)], next)));
    const stale = startSearch(view, 'Load more');
    const saved = startSearch(view, 'Saved files');
    assert.deepEqual(saved.query, query);
    assert.equal(saved.cursor, undefined);
    await act(async () => stale.resolve({ ...page([]), indexChanged: true }));
    view.getByRole('progressbar');
    assert.ok(view.queryByRole('status') === null);
    await act(async () => saved.resolve(page([entry(8)], next)));
    const more = startSearch(view, 'Load more');
    assert.deepEqual(more.query, query);
    await act(async () => more.resolve(page([entry(9)])));
    assert.equal(view.getByRole('status').textContent, '2 results');
    assert.ok(view.queryByText('file-1.md') === null);
  });

  for (const action of ['reset', 'change location', 'close and reopen', 'edit filters']) {
    it(`discards an outstanding next page on ${action}`, async () => {
      const view = render(dialog());
      const initial = startSearch(view);
      await act(async () => initial.resolve(page([entry(1)], next)));
      const stale = startSearch(view, 'Load more');
      if (action === 'reset') {
        fireEvent.click(view.getByRole('button', { name: 'Reset' }));
      } else if (action === 'change location') {
        currentLocation = { ...library, path: '/other' };
        view.rerender(dialog());
      } else if (action === 'edit filters') {
        fireEvent.click(view.getByRole('button', { name: 'Folders' }));
      } else {
        view.rerender(dialog(false));
        view.rerender(dialog());
      }
      assert.ok(view.queryByRole('progressbar') === null);
      await act(async () => stale.resolve(page([entry(2)], next)));
      assert.ok(view.queryByRole('status') === null);
      assert.ok(view.queryByRole('list') === null);
      assert.ok(view.queryByRole('button', { name: 'Load more' }) === null);
    });
  }
});
