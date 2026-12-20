/**
 * The FolderViz toolbar on its own: the chart-type and filter toggles, the
 * search box with its clear button, and the disabled states of the global
 * file toggles, refresh and the three export buttons.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import type { FolderVizToolbarProps } from './FolderVizToolbar';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let FolderVizToolbar: typeof import('./FolderVizToolbar').default;
let cleanupDom: (() => void) | undefined;

const t = ((key: string) => key) as unknown as TFunction;

/** Chart-type toggles in bar order, then the mode filter. */
const CHART_TYPES = ['folderVizTree', 'folderVizRadial', 'folderVizTreemap', 'folderVizSunburst'];
const FILTERS = ['folderVizFilterAll', 'folderVizFilterDir', 'folderVizFilterFile'];
/** Buttons with an aria-label, in bar order after the filter. */
const LABELLED = [
  'folderVizExpandAll',
  'folderVizCollapseAll',
  'folderVizRefresh',
  'folderVizCopy',
];

function mount(overrides: Partial<FolderVizToolbarProps> = {}) {
  // Several cases mount twice to compare disabled states: drop the previous
  // tree first, or `getAllByRole` answers with ITS buttons.
  cleanup();
  const calls: Record<string, unknown[][]> = {};
  const cb =
    (name: string) =>
    (...args: unknown[]): void => {
      calls[name] = calls[name] ?? [];
      calls[name].push(args);
    };
  const view = render(
    <FolderVizToolbar
      t={t}
      vizType="tree"
      onVizTypeChange={cb('vizType')}
      filterMode="all"
      onFilterModeChange={cb('filterMode')}
      query=""
      onQueryChange={cb('query')}
      loading={false}
      hasTree
      hiddenCount={0}
      saving={false}
      readOnly={false}
      onExpandAllFiles={cb('expand')}
      onCollapseAllFiles={cb('collapse')}
      onRefresh={cb('refresh')}
      onCopyToClipboard={cb('copy')}
      onSave={cb('save')}
      onSaveAs={cb('saveAs')}
      {...overrides}
    />
  );
  const button = (name: string): HTMLButtonElement =>
    view.getByRole('button', { name }) as HTMLButtonElement;
  const all = (): HTMLButtonElement[] => view.getAllByRole('button') as HTMLButtonElement[];
  /** save and save-as carry no aria-label (Tooltip only): they close the bar. */
  const saveButtons = (): [HTMLButtonElement, HTMLButtonElement] => {
    const buttons = all();
    return [buttons[buttons.length - 2], buttons[buttons.length - 1]];
  };
  const disabled = (el: HTMLButtonElement): boolean => el.disabled === true;
  /**
   * How often a callback ran. Never `deepEqual` a click handler's arguments:
   * React hands it a SyntheticEvent, and formatting a mismatched jsdom event
   * exhausts the heap (AGENTS.md → docs/09 §41).
   */
  const count = (name: string): number => (calls[name] ?? []).length;
  return { view, calls, button, all, saveButtons, disabled, count };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  ({ default: FolderVizToolbar } = await import('./FolderVizToolbar'));
});

afterEach(() => {
  cleanup();
});

after(() => cleanupDom?.());

describe('FolderVizToolbar', () => {
  it('renders the title, the four chart types, the three filters and the action buttons', () => {
    const { view, all, button } = mount();
    assert.equal(view.getByText('folderViz').textContent, 'folderViz');
    for (const name of [...CHART_TYPES, ...FILTERS, ...LABELLED]) {
      assert.ok(button(name), `${name} is rendered`);
    }
    // 4 chart types + 3 filters + 4 labelled actions + save + save-as; the
    // search clear button only appears with a query.
    assert.equal(all().length, 13);
  });

  it('marks the selected chart type and filter as pressed', () => {
    const { button } = mount({ vizType: 'sunburst', filterMode: 'file' });
    assert.equal(button('folderVizSunburst').getAttribute('aria-pressed'), 'true');
    assert.equal(button('folderVizTree').getAttribute('aria-pressed'), 'false');
    assert.equal(button('folderVizFilterFile').getAttribute('aria-pressed'), 'true');
    assert.equal(button('folderVizFilterAll').getAttribute('aria-pressed'), 'false');
  });

  it('switches the chart type and the mode filter', () => {
    const { button, calls } = mount();
    fireEvent.click(button('folderVizTreemap'));
    fireEvent.click(button('folderVizFilterDir'));
    assert.deepEqual(calls.vizType, [['treemap']]);
    assert.deepEqual(calls.filterMode, [['dir']]);
  });

  it('forwards the search input and offers a clear button only with a query', () => {
    const empty = mount();
    assert.ok(empty.view.queryByRole('button', { name: 'folderVizSearchClear' }) === null);

    const { view, calls, button } = mount({ query: 'abc' });
    const box = view.getByRole('textbox', { name: 'folderVizSearch' }) as HTMLInputElement;
    assert.equal(box.value, 'abc');
    fireEvent.change(box, { target: { value: 'zzz' } });
    assert.deepEqual(calls.query, [['zzz']]);
    fireEvent.click(button('folderVizSearchClear'));
    assert.deepEqual(calls.query, [['zzz'], ['']]);
  });

  it('expand-all needs hidden files, a tree and an idle scan', () => {
    const idle = mount({ hiddenCount: 2 });
    assert.equal(idle.disabled(idle.button('folderVizExpandAll')), false);
    fireEvent.click(idle.button('folderVizExpandAll'));
    assert.equal(idle.count('expand'), 1);

    for (const overrides of [{ hiddenCount: 0 }, { hiddenCount: 2, hasTree: false }, { hiddenCount: 2, loading: true }]) {
      const state = mount(overrides);
      assert.equal(state.disabled(state.button('folderVizExpandAll')), true, JSON.stringify(overrides));
    }
  });

  it('collapse-all only needs a tree and an idle scan', () => {
    const idle = mount();
    assert.equal(idle.disabled(idle.button('folderVizCollapseAll')), false, 'no hidden files yet');
    fireEvent.click(idle.button('folderVizCollapseAll'));
    assert.equal(idle.count('collapse'), 1);

    for (const overrides of [{ hasTree: false }, { loading: true }]) {
      const state = mount(overrides);
      assert.equal(state.disabled(state.button('folderVizCollapseAll')), true, JSON.stringify(overrides));
    }
  });

  it('refresh delegates to the Provider and shows a spinner while loading', () => {
    const idle = mount();
    assert.equal(idle.disabled(idle.button('folderVizRefresh')), false);
    assert.ok(idle.view.queryByRole('progressbar') === null);
    fireEvent.click(idle.button('folderVizRefresh'));
    assert.equal(idle.count('refresh'), 1);

    const busy = mount({ loading: true });
    assert.equal(busy.disabled(busy.button('folderVizRefresh')), true);
    assert.ok(busy.view.getByRole('progressbar'), 'the refresh button turns into a spinner');
  });

  it('copy, save and save-as run with a chart on a writable location', async () => {
    let finished = 0;
    const { button, saveButtons, calls } = mount({
      onCopyToClipboard: async () => {
        finished += 1;
      },
    });
    const [save, saveAs] = saveButtons();
    assert.equal(button('folderVizCopy').disabled, false);
    assert.equal(save.disabled, false);
    assert.equal(saveAs.disabled, false);
    fireEvent.click(button('folderVizCopy'));
    fireEvent.click(save);
    fireEvent.click(saveAs);
    await Promise.resolve();
    assert.equal(finished, 1, 'an async callback is invoked, not merely awaited by React');
    assert.deepEqual(calls.save, [[]]);
    assert.deepEqual(calls.saveAs, [[]]);
  });

  it('copy, save and save-as are disabled without a chart, while busy, or read-only', () => {
    for (const overrides of [
      { readOnly: true },
      { hasTree: false },
      { loading: true },
      { saving: true },
    ]) {
      const state = mount(overrides);
      const [save, saveAs] = state.saveButtons();
      assert.equal(state.button('folderVizCopy').disabled, true, `copy ${JSON.stringify(overrides)}`);
      assert.equal(save.disabled, true, `save ${JSON.stringify(overrides)}`);
      assert.equal(saveAs.disabled, true, `saveAs ${JSON.stringify(overrides)}`);
    }
  });
});
