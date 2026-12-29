import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../test-support/module-cache';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let act: TestingLibrary['act'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
let Provider: typeof import('react-redux').Provider;
import { createStore } from 'redux';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
const queries: string[] = [];
const navigation: ('showFileBrowser' | string[])[] = [];
let hits: { path: string; name: string; isDir: boolean }[] = [];
let componentId = '';
let cleanupDom: (() => void) | undefined;
let SearchBarComponent: typeof import('./SearchBar').default;
let advancedError: Error | null = null;
let advancedReady = false;
let pending: Promise<void> | undefined;
let activeLocation: { id: string; path: string } | null = null;
/** What the injected full-text search returns for the current test. */
let fulltextResult: {
  hits: { path: string; name: string; snippet: string }[];
  failedRoots: string[];
} = { hits: [], failedRoots: [] };

before(async () => {
  cleanupDom = globalJsdom();
  ({ Provider } = await import('react-redux'));
  ({ act, cleanup, fireEvent, render, waitFor } = await import(
    '@testing-library/react'
  ));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: { search: 'Search' } } },
  });
  inject('-/hooks/LocationIndexContextProvider', {
    useLocationIndexContext: () => ({
      status: 'ready',
      progress: null,
      build: async () => undefined,
      search: async (query: string) => {
        queries.push(query);
        if (pending) await pending;
        return hits;
      },
    }),
  });
  inject('-/hooks/ExtensionContextProvider', {
    useShowFileBrowser: () => () => navigation.push('showFileBrowser'),
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      currentLocation: activeLocation,
      navigateTo: (...args: string[]) => navigation.push(args),
      navigateToInLocation: (...args: string[]) => navigation.push(args),
    }),
  });
  inject('-/components/AdvancedSearchDialog', {
    __esModule: true,
    default: () => {
      if (advancedError) throw advancedError;
      return advancedReady ? <div>Advanced search recovered</div> : null;
    },
  });
  inject('-/services/fulltext-search', {
    searchAllFulltext: async () => {
      if (pending) await pending;
      return fulltextResult;
    },
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      openNative: async (path: string) => navigation.push(['openNative', path]),
    },
  });

  componentId = require_.resolve('./SearchBar');
  delete require_.cache[componentId];
  SearchBarComponent = require_('./SearchBar')
    .default as typeof import('./SearchBar').default;
});

afterEach(() => {
  cleanup();
  queries.length = 0;
  navigation.length = 0;
  hits = [];
  pending = undefined;
  activeLocation = null;
  advancedError = null;
  advancedReady = false;
  fulltextResult = { hits: [], failedRoots: [] };
});
after(() => {
  if (componentId) delete require_.cache[componentId];
  restoreInjectedModules();
  cleanupDom?.();
});

describe('SearchBar IME search', () => {
  it('does not search for composing Enter or keyCode 229', async () => {
    const store = createStore(() => ({
      settings: { fulltextPaths: [] },
      locations: { items: [] },
    }));
    const view = render(
      <Provider store={store}>
        <I18nextProvider i18n={i18next}>
          <SearchBarComponent />
        </I18nextProvider>
      </Provider>
    );
    const input = view.getByPlaceholderText('Search');
    fireEvent.change(input, { target: { value: 'notes' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    assert.deepEqual(queries, []);

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => assert.deepEqual(queries, ['notes']));
  });
});

describe('SearchBar navigation', () => {
  for (const kind of ['folder', 'file', 'content', 'external']) {
    it(`only switches to the file list for in-app navigation (${kind})`, async () => {
      const fulltext = kind === 'content' || kind === 'external';
      activeLocation = { id: 'one', path: '/one' };
      hits = [{ path: 'sub/needle', name: 'needle', isDir: kind === 'folder' }];
      fulltextResult = {
        hits: [{ path: '/two/sub/needle', name: 'needle', snippet: 'body' }], failedRoots: [],
      };
      const store = createStore(() => ({
        settings: { fulltextPaths: ['/two'] },
        locations: { items: kind === 'external' ? [] : [{ id: 'two', path: '/two' }] },
      }));
      const view = render(<Provider store={store}>
        <I18nextProvider i18n={i18next}><SearchBarComponent /></I18nextProvider>
      </Provider>);
      const input = view.getByRole('textbox');
      if (fulltext) fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
      fireEvent.change(input, { target: { value: 'needle' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      const path = fulltext ? '/two/sub/needle' : '/one/sub/needle';
      const choice = await view.findByRole('button', { name: path });
      assert.equal(choice.title, path);
      assert.equal(view.getByTestId('search-result-parent').textContent, 'sub');
      assert.deepEqual(navigation, [], 'showing suggestions keeps the editor active');
      fireEvent.click(choice);
      if (kind === 'external') {
        assert.deepEqual(navigation, [['openNative', path]]);
      } else {
        assert.deepEqual(navigation, ['showFileBrowser',
          kind === 'folder' ? [path]
            : kind === 'file' ? ['/one/sub', path] : ['two', '/two/sub', path]]);
      }
      await waitFor(() => assert.ok(!view.queryByRole('list')));
    });
  }

  it('disambiguates root and nested filename hits and opens the keyboard choice on Windows', async () => {
    activeLocation = { id: 'photos', path: 'C:\\Photos' };
    hits = ['same.txt', 'one/same.txt', 'two/archive/same.txt'].map((path) => ({
      path, name: 'same.txt', isDir: false,
    }));
    const store = createStore(() => ({
      settings: { fulltextPaths: [] }, locations: { items: [] },
    }));
    const view = render(<Provider store={store}>
      <I18nextProvider i18n={i18next}><SearchBarComponent /></I18nextProvider>
    </Provider>);
    const input = view.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'same' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const path = 'C:\\Photos\\two\\archive\\same.txt';
    const choice = await view.findByRole('button', { name: path });
    assert.equal(choice.title, path);
    assert.equal(choice.querySelector('mark')?.textContent, 'same');
    assert.deepEqual(view.getAllByTestId('search-result-parent').map((el) => el.textContent),
      ['.', 'one', 'two/archive']);
    choice.focus();
    fireEvent.keyDown(choice, { key: 'Enter' });
    assert.deepEqual(navigation, ['showFileBrowser', ['C:\\Photos\\two\\archive', path]]);
    await waitFor(() => assert.ok(view.queryByRole('list') === null));
  });

  it('identifies overlapping names from distinct full-text roots without losing the snippet', async () => {
    const roots = ['/a/photos', '/b/photos'];
    fulltextResult.hits = roots.map((root) => ({
      path: root + '/album/same.md', name: 'same.md', snippet: 'a <mark>note</mark>',
    }));
    const store = createStore(() => ({
      settings: { fulltextPaths: roots },
      locations: { items: roots.map((path) => ({ id: path, name: 'Photos', path })) },
    }));
    const view = render(<Provider store={store}>
      <I18nextProvider i18n={i18next}><SearchBarComponent /></I18nextProvider>
    </Provider>);
    const input = view.getByRole('textbox');
    fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
    fireEvent.change(input, { target: { value: 'note' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const path = '/b/photos/album/same.md';
    const choice = await view.findByRole('button', { name: path, description: 'a note' });
    assert.equal(choice.title, path);
    assert.equal(choice.querySelector('mark')?.textContent, 'note');
    assert.deepEqual(view.getAllByTestId('search-result-parent').map((el) => el.textContent),
      ['album', 'album']);
    assert.deepEqual(view.getAllByTestId('search-result-root').map((el) => el.textContent), roots);
    choice.focus();
    fireEvent.keyDown(choice, { key: 'Enter' });
    assert.deepEqual(navigation, ['showFileBrowser', ['/b/photos', '/b/photos/album', path]]);
    await waitFor(() => assert.ok(view.queryByRole('list') === null));
  });
});

describe('SearchBar pending query invalidation', () => {
  for (const action of ['edit', 'escape', 'clear', 'mode', 'location', 'roots', 'advanced']) {
    it(`does not reopen an obsolete result after ${action}`, async () => {
      let release!: () => void;
      pending = new Promise<void>((resolve) => { release = resolve; });
      activeLocation = { id: 'one', path: '/one' };
      const initialState = { settings: { fulltextPaths: ['/one'] }, locations: { items: [] } };
      const store = createStore(
        (state: typeof initialState = initialState, ev) =>
          ev.type === 'switch' ? { ...state, settings: { fulltextPaths: ['/two'] } } : state
      );
      const tree = () => (
        <Provider store={store}>
          <I18nextProvider i18n={i18next}>
            <SearchBarComponent />
          </I18nextProvider>
        </Provider>
      );
      const view = render(tree());
      const input = view.getByRole('textbox');
      const content = action === 'escape' || action === 'mode' || action === 'roots';
      if (content) fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
      fireEvent.change(input, { target: { value: 'old' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      if (content) assert.ok(view.getByRole('progressbar'));
      else assert.deepEqual(queries, ['old']);
      if (action === 'edit') fireEvent.change(input, { target: { value: 'new' } });
      if (action === 'escape') fireEvent.keyDown(input, { key: 'Escape' });
      if (action === 'clear') fireEvent.click(view.getByRole('button', { name: 'clear' }));
      if (action === 'mode') fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
      if (action === 'advanced') {
        advancedReady = true;
        fireEvent.click(view.getByRole('button', { name: 'advancedSearch' }));
      }
      if (action === 'location') {
        activeLocation = { id: 'two', path: '/two' };
        view.rerender(tree());
      }
      if (action === 'roots') act(() => { store.dispatch({ type: 'switch' }); });
      assert.ok(view.queryByRole('progressbar') === null, 'busy indicator cleared immediately');
      await act(async () => { release(); await pending; });
      assert.ok(!document.querySelector('.MuiPopover-root'), 'old response must not open the popover');
    });
  }
});

describe('SearchBar advanced dialog recovery', () => {
  it('retries the lazy dialog when the toolbar button is clicked again', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    advancedError = new Error('advanced chunk failed');
    const store = createStore(() => ({
      settings: { fulltextPaths: [] },
      locations: { items: [] },
    }));
    const view = render(
      <Provider store={store}>
        <I18nextProvider i18n={i18next}>
          <SearchBarComponent />
        </I18nextProvider>
      </Provider>
    );

    const advancedButton = view.getByRole('button', {
      name: 'advancedSearch',
    });
    fireEvent.click(advancedButton);
    await waitFor(() => assert.ok(view.getByText('errorOccurred')));

    advancedError = null;
    advancedReady = true;
    fireEvent.click(advancedButton);
    await waitFor(() =>
      assert.ok(view.getByText('Advanced search recovered'))
    );
    assert.equal(view.queryByText('errorOccurred'), null);
  });
});

describe('SearchBar full-text snippet markup', () => {
  it('turns the literal <mark> tags of a snippet into highlights', async () => {
    fulltextResult = {
      hits: [
        {
          path: '/b/notes.md',
          name: 'notes.md',
          snippet: '…a <mark>note</mark> body with two <mark>note</mark>s…',
        },
      ],
      failedRoots: [],
    };
    const store = createStore(() => ({
      settings: { fulltextPaths: ['/b'] },
      locations: { items: [] },
    }));
    const view = render(
      <Provider store={store}>
        <I18nextProvider i18n={i18next}>
          <SearchBarComponent />
        </I18nextProvider>
      </Provider>
    );
    const input = view.getByRole('textbox');
    fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
    fireEvent.change(input, { target: { value: 'note' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // The popover renders in a portal, so look at <body>, not the container.
    await waitFor(() => assert.ok(document.querySelector('mark')));
    // The FTS5 markup never reaches the screen as literal text …
    assert.ok(!document.body.textContent.includes('<mark>'));
    // … only the matched words are highlighted, the rest stays plain text.
    assert.ok(document.body.textContent.includes('a note body with two notes'));
    assert.deepEqual(
      [...document.querySelectorAll('mark')].map((m) => m.textContent),
      ['note', 'note'],
    );
  });
});

describe('SearchBar full-text partial failure', () => {
  it('keeps the hits from healthy roots and warns that some roots failed', async () => {
    fulltextResult = {
      hits: [{ path: '/b/notes.md', name: 'notes.md', snippet: 'note body' }],
      failedRoots: ['/b'],
    };
    const store = createStore(() => ({
      settings: { fulltextPaths: ['/a', '/b'] },
      locations: { items: [] },
    }));
    const view = render(
      <Provider store={store}>
        <I18nextProvider i18n={i18next}>
          <SearchBarComponent />
        </I18nextProvider>
      </Provider>
    );

    // The placeholder switches to the content-search label when content mode
    // is on, so grab the input by role (not by the initial placeholder).
    const input = view.getByRole('textbox');
    fireEvent.click(view.getByRole('button', { name: 'searchContents' }));
    fireEvent.change(input, { target: { value: 'note' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // Results from the healthy root stay visible...
    await waitFor(() => assert.ok(view.getByText('notes.md')));
    // ...and the incomplete result set is announced instead of hidden.
    assert.ok(view.getByText('searchPartialFailure'));
  });
});
