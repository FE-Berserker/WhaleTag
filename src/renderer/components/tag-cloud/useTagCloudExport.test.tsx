import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import type { Theme } from '@mui/material/styles';
import type ReactECharts from 'echarts-for-react';
import { createModuleInjector } from '../../test-support/module-cache';

type ExportModule = typeof import('./useTagCloudExport');
type TestingLibrary = typeof import('@testing-library/react');

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
let useTagCloudExport: ExportModule['useTagCloudExport'];
let render: TestingLibrary['render'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

const t = ((key: string) => key) as unknown as TFunction;
const theme = { palette: { background: { paper: '#paper' } } } as unknown as Theme;

/** What the injected useImageExport was given and asked to do. */
let capture: (() => Promise<string | null>) | null = null;
let prefixes: string[] = [];
let saveCalls = 0;
let copyCalls = 0;
let stubState = { saving: false, error: null as string | null };
let copyOutcome: 'image' | 'text' | Error = 'image';

interface ChartInstance {
  getDataURL: (options: Record<string, unknown>) => string;
}
let urlCalls: Record<string, unknown>[] = [];
const chartWith = (instance: ChartInstance | undefined) =>
  ({ current: { getEchartsInstance: () => instance } }) as unknown as RefObject<ReactECharts | null>;
/** A ref whose `current` is given as is. */
const rawRef = (current: unknown) => ({ current }) as unknown as RefObject<ReactECharts | null>;

interface Seen {
  hook: ReturnType<ExportModule['useTagCloudExport']>;
  notice: string | null;
}

function Probe({ seen, chartRef, locationId }: { seen: { current: Seen | null }; chartRef: RefObject<ReactECharts | null>; locationId: string | undefined }) {
  const [notice, setNotice] = useState<string | null>(null);
  const hook = useTagCloudExport({ chartRef, theme, locationId, setNotice, t });
  seen.current = { hook, notice };
  return null;
}

/** `null` for the location mounts the hook without one; an omitted argument is the location `loc-1`. */
function mount(chartRef: RefObject<ReactECharts | null> = chartWith(undefined), locationId: string | null = 'loc-1') {
  const seen: { current: Seen | null } = { current: null };
  render(<Probe seen={seen} chartRef={chartRef} locationId={locationId ?? undefined} />);
  const current = (): Seen => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

async function copy(current: () => Seen): Promise<void> {
  await act(async () => {
    await current().hook.onCopyToClipboard();
  });
}

before(async () => {
  cleanupDom = globalJsdom();
  inject('-/hooks/useImageExport', {
    base64FromDataUrl: (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1),
    useImageExport: ({
      capture: given,
      prefix,
    }: {
      capture: () => Promise<string | null>;
      prefix: string;
    }) => {
      capture = given;
      prefixes.push(prefix);
      return {
        saving: stubState.saving,
        error: stubState.error,
        handleSave: async () => {
          saveCalls += 1;
        },
        handleSaveAs: async () => {
          saveCalls += 1;
        },
        handleCopyToClipboard: async () => {
          copyCalls += 1;
          if (copyOutcome instanceof Error) throw copyOutcome;
          return copyOutcome;
        },
      };
    },
  });
  ({ render, act, cleanup } = await import('@testing-library/react'));
  useTagCloudExport = require_('./useTagCloudExport').useTagCloudExport;
});
afterEach(() => {
  cleanup();
  prefixes = [];
  urlCalls = [];
  saveCalls = 0;
  copyCalls = 0;
  stubState = { saving: false, error: null };
  copyOutcome = 'image';
});
after(() => {
  delete require_.cache[require_.resolve('./useTagCloudExport')];
  restore();
  cleanupDom?.();
});

describe('useTagCloudExport', () => {
  it('scopes the file names to the location and forwards the image-export actions', () => {
    const { current } = mount(chartWith(undefined), 'loc-1');
    assert.deepEqual(prefixes, ['tag-cloud-loc-1']);
    assert.equal(current().hook.saving, false);
    assert.equal(current().hook.error, null);
    assert.equal(typeof current().hook.handleSave, 'function');
    assert.equal(typeof current().hook.handleSaveAs, 'function');

    mount(chartWith(undefined), null);
    assert.equal(prefixes[1], 'tag-cloud-default');
  });

  it('shows the saving flag and the last failure of the underlying export', () => {
    stubState = { saving: true, error: 'disk full' };
    const { current } = mount();
    assert.equal(current().hook.saving, true);
    assert.equal(current().hook.error, 'disk full');
  });

  it('hands the chart’s PNG to the exporter without its data-URL prefix, at twice the pixels on the theme’s paper', async () => {
    mount(
      chartWith({
        getDataURL: (options) => {
          urlCalls.push(options);
          return 'data:image/png;base64,AAAA';
        },
      })
    );
    if (!capture) throw new Error('capture not registered');
    let base64 = '';
    await act(async () => {
      base64 = (await capture?.()) ?? '';
    });
    assert.equal(base64, 'AAAA');
    assert.deepEqual(urlCalls, [{ type: 'png', pixelRatio: 2, backgroundColor: '#paper' }]);
  });

  it('captures nothing while the chart has no instance', async () => {
    mount(rawRef({ getEchartsInstance: () => undefined }));
    if (!capture) throw new Error('capture not registered');
    let captured: string | null = 'sentinel';
    await act(async () => {
      captured = (await capture?.()) ?? null;
    });
    assert.equal(captured, null);

    mount(rawRef(null));
    let withoutChart: string | null = 'sentinel';
    await act(async () => {
      withoutChart = (await capture?.()) ?? null;
    });
    assert.equal(withoutChart, null);
  });

  it('records the image notice when the clipboard takes a real image', async () => {
    copyOutcome = 'image';
    const { current } = mount();
    await copy(current);
    assert.equal(current().notice, 'tagCloudCopied');
    assert.equal(copyCalls, 1);
  });

  it('records the base64 notice when only text could be copied', async () => {
    copyOutcome = 'text';
    const { current } = mount();
    await copy(current);
    assert.equal(current().notice, 'tagCloudCopiedAsBase64');
  });

  it('records the failure message when the clipboard copy throws', async () => {
    copyOutcome = new Error('clipboard unavailable');
    const first = mount();
    await copy(first.current);
    assert.equal(first.current().notice, 'clipboard unavailable');
  });

  it('runs the forwarded save and save-as actions once per call', async () => {
    const { current } = mount();
    await act(async () => {
      await current().hook.handleSave();
      await current().hook.handleSaveAs();
    });
    assert.equal(saveCalls, 2);
  });
});
