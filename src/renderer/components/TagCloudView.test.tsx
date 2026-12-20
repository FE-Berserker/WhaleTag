/**
 * TagCloudView puts the tag-cloud parts together: this file checks the
 * seams between them — which chart is drawn for which state of the folder,
 * what a click on a word and a right-click do, and what the toolbar's
 * search does to the cloud. The chart itself is a stand-in that shows the
 * series it was given, and the contexts and the image export are stand-ins
 * too; the parts are checked in their own files under `tag-cloud/`.
 */
import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forwardRef } from 'react';
import type { TFunction } from 'i18next';
import type { FileCellData } from './file-cell';
import { createModuleInjector } from '../test-support/module-cache';

type ViewModule = typeof import('./TagCloudView');
type TestingLibrary = typeof import('@testing-library/react');

/** The stand-in chart stands in for the real option too: only what the tests read. */
interface LooseSeries {
  type: string;
  data?: Array<{ rawTag?: string }>;
  textStyle?: { color?: (p: { data?: { rawTag?: string } }) => string };
}
interface LooseOption {
  series: LooseSeries[];
}
interface ChartProps {
  option: unknown;
  onEvents?: Record<string, (params: unknown) => void>;
}

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

let TagCloudView: ViewModule['default'];
let render: TestingLibrary['render'];
let act: TestingLibrary['act'];
let fireEvent: TestingLibrary['fireEvent'];
let waitFor: TestingLibrary['waitFor'];
let within: TestingLibrary['within'];
let cleanup: TestingLibrary['cleanup'];

/** Every set of props the chart was last given, the newest last. */
const charts: ChartProps[] = [];
const MockChart = forwardRef<unknown, ChartProps>(function MockChart(props) {
  charts.push(props);
  const series = (props.option as LooseOption).series[0];
  const words = (series.data ?? []).map((word) => word.rawTag ?? '').filter(Boolean);
  return (
    <div
      data-testid="mock-chart"
      data-series={series.type}
      data-words={words.join(',')}
    />
  );
});

const t: TFunction = ((key: string, options?: Record<string, unknown>) =>
  options?.count !== undefined ? `${key}:${String(options.count)}` : key) as TFunction;

/** What the stand-ins answer; a test sets a field before it mounts the view. */
const state = {
  loading: false,
  error: null as string | null,
  copyOutcome: 'image' as 'image' | 'text',
};
let currentLocation: { id: string } | undefined = { id: 'loc-1' };

interface DataWithClicks extends FileCellData {
  clicked: string[];
}

function makeData(over: Partial<FileCellData> = {}): DataWithClicks {
  const clicked: string[] = [];
  return {
    entries: [{ path: 'a.txt' }, { path: 'b.txt' }, { path: 'c.txt' }],
    tagsByName: new Map([
      ['a.txt', ['design', 'draft']],
      ['b.txt', ['design', 'draft']],
      ['c.txt', ['design']],
    ]),
    tagColors: {},
    groups: [],
    activeTag: null,
    onClickTag: (tag: string) => {
      clicked.push(tag);
    },
    clicked,
    readOnly: false,
    t,
    ...over,
  } as unknown as DataWithClicks;
}

const latestChart = (): ChartProps => charts[charts.length - 1];

const mount = (data: FileCellData): ReturnType<TestingLibrary['render']> =>
  render(<TagCloudView data={data} />);

/** Turns the view to the matrix, the way the toolbar does. */
const showMatrix = (view: ReturnType<TestingLibrary['render']>): void => {
  fireEvent.click(
    within(view.getByLabelText('tagCloudViewMode')).getByRole('button', {
      name: 'tagCloudViewMatrix',
    }),
  );
};

before(async () => {
  const cleanupDom = globalJsdom('', { url: 'http://localhost/' });
  (globalThis as { __cleanupDom?: () => void }).__cleanupDom = cleanupDom;
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;

  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({ currentLocation }),
  });
  inject('-/hooks/DirectoryContentContextProvider', {
    useDirectoryUI: () => ({ loading: state.loading }),
  });
  inject('-/services/echarts-setup', { echarts: {} });
  inject('echarts-for-react', { __esModule: true, default: MockChart });
  inject('-/hooks/useImageExport', {
    base64FromDataUrl: (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1),
    useImageExport: () => ({
      saving: false,
      error: state.error,
      handleSave: async () => undefined,
      handleSaveAs: async () => undefined,
      handleCopyToClipboard: async () => state.copyOutcome,
    }),
  });

  ({ render, act, fireEvent, waitFor, within, cleanup } = await import(
    '@testing-library/react'
  ));
  TagCloudView = require_('./TagCloudView').default;
});

afterEach(() => {
  cleanup();
  state.loading = false;
  state.error = null;
  state.copyOutcome = 'image';
  currentLocation = { id: 'loc-1' };
  charts.length = 0;
  localStorage.clear();
});

after(() => {
  for (const key of Object.keys(require_.cache)) {
    if (key.includes('TagCloudView.test')) continue;
    if (/components[\\/]TagCloudView\.tsx$/.test(key)) delete require_.cache[key];
  }
  restore();
  (globalThis as { __cleanupDom?: () => void }).__cleanupDom?.();
  delete (globalThis as { __cleanupDom?: () => void }).__cleanupDom;
});

describe('TagCloudView', () => {
  it('says there is nothing to draw, and draws no chart, while the folder has no tags', () => {
    const view = mount(makeData({ entries: [] }));
    assert.ok(view.getByTestId('tagcloud-view'));
    assert.ok(view.getByText('tagCloudEmpty'));
    assert.ok(view.queryByTestId('mock-chart') === null, 'no chart is drawn');
  });

  it('draws the words of the folder as a word cloud and counts them', () => {
    const view = mount(makeData());
    const chart = view.getByTestId('mock-chart');
    assert.equal(chart.getAttribute('data-series'), 'wordCloud');
    assert.equal(chart.getAttribute('data-words'), 'design,draft');
    assert.ok(view.getByText('tagCloudSummary:2'));
  });

  it('filters by the tag of the word clicked, and draws that word white once it is the filter', () => {
    const data = makeData();
    const view = mount(data);
    act(() => {
      latestChart().onEvents?.click({ data: { rawTag: 'design' } });
    });
    assert.deepEqual(data.clicked, ['design']);
    view.rerender(<TagCloudView data={{ ...data, activeTag: 'design' }} />);
    const color = (latestChart().option as LooseOption).series[0].textStyle?.color;
    assert.ok(color);
    assert.equal(color({ data: { rawTag: 'design' } }), '#ffffff');
    assert.notEqual(color({ data: { rawTag: 'draft' } }), '#ffffff');
  });

  it('opens the image actions on a right-click of the view, and a copy says so', async () => {
    const view = mount(makeData());
    fireEvent.contextMenu(view.getByTestId('tagcloud-view'), { clientX: 12, clientY: 24 });
    assert.ok(view.getByRole('menu'));
    assert.ok(view.queryByRole('menuitem', { name: 'tagCloudCopyTag' }) === null);
    await act(async () => {
      fireEvent.click(view.getByRole('menuitem', { name: 'tagCloudCopy' }));
    });
    assert.ok(view.getByText('tagCloudCopied'));
    await waitFor(() => assert.ok(view.queryByRole('menu') === null, 'the menu has left'));
  });

  it('offers the actions of a word on a right-click of it, and copies its tag', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => copied.push(text) },
    });
    try {
      const view = mount(makeData());
      act(() => {
        latestChart().onEvents?.contextmenu({
          data: { rawTag: 'design' },
          event: {
            event: {
              clientX: 40,
              clientY: 50,
              preventDefault: () => undefined,
              stopPropagation: () => undefined,
            },
          },
        });
      });
      await act(async () => {
        fireEvent.click(view.getByRole('menuitem', { name: 'tagCloudCopyTag' }));
      });
      assert.deepEqual(copied, ['design']);
      await waitFor(() => assert.ok(view.queryByRole('menu') === null, 'the menu has left'));
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    }
  });

  it('narrows the cloud to the words looked for, and says when none match', () => {
    const view = mount(makeData());
    const search = view.getByLabelText('tagCloudSearch');
    fireEvent.change(search, { target: { value: 'xyz' } });
    assert.ok(view.getByText('tagCloudNoMatch'));
    assert.ok(view.queryByTestId('mock-chart') === null, 'no chart is drawn');
    fireEvent.change(search, { target: { value: 'DRA' } });
    assert.equal(view.getByTestId('mock-chart').getAttribute('data-words'), 'draft');
  });

  it('draws the matrix of tags that share a file in the matrix view', () => {
    const view = mount(makeData());
    showMatrix(view);
    assert.equal(view.getByTestId('mock-chart').getAttribute('data-series'), 'heatmap');
    assert.ok(view.getByText('tagCloudMatrixSummary:2'));
  });

  it('says there is nothing to draw in the matrix view too, while the folder has no tags', () => {
    const view = mount(makeData({ entries: [] }));
    showMatrix(view);
    assert.ok(view.getByText('tagCloudEmpty'));
    assert.ok(view.queryByTestId('mock-chart') === null, 'no chart is drawn');
  });

  it('remembers the view shown for the location', () => {
    const view = mount(makeData());
    showMatrix(view);
    view.unmount();
    const stored = JSON.parse(localStorage.getItem('whale.tagCloud.loc-1') ?? 'null');
    assert.equal(stored?.view, 'matrix');
  });

  it('holds the chart back, and shows that the folder is being read, while it is', () => {
    state.loading = true;
    const view = mount(makeData());
    assert.ok(view.getByRole('progressbar'));
    assert.ok(view.queryByTestId('mock-chart') === null, 'no chart is drawn');
  });

  it('shows why an image action failed', () => {
    state.error = 'the image could not be written';
    const view = mount(makeData());
    assert.ok(view.getByText('the image could not be written'));
  });

  it('keeps the image actions from a read-only location', () => {
    const view = mount(makeData({ readOnly: true }));
    for (const icon of ['SaveIcon', 'ContentCopyIcon', 'DriveFileMoveIcon']) {
      const button = view.container.querySelector(`[data-testid="${icon}"]`)?.closest('button');
      assert.ok(button instanceof HTMLButtonElement, `${icon} is on a button`);
      assert.equal(button.disabled, true, `${icon} is out of reach`);
    }
  });
});
