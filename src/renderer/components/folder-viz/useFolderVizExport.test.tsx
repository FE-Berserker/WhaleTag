/**
 * `useFolderVizExport`: the capture handed to `useImageExport` reads a 2× PNG
 * data URL off the ECharts instance, and copy-to-clipboard reports the image
 * kind / the base64 fallback / a failure through the notice text.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type ReactECharts from 'echarts-for-react';
import type { TFunction } from 'i18next';

import type { FolderVizExportInput } from './useFolderVizExport';

type TestingLibrary = typeof import('@testing-library/react');
type ExportModule = typeof import('./useFolderVizExport');
type ExportResult = ReturnType<ExportModule['useFolderVizExport']>;
type Capture = () => Promise<string | null>;

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let useFolderVizExport: ExportModule['useFolderVizExport'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const t = ((key: string) => key) as unknown as TFunction;
const PAPER = '#fafafa';

interface Seen {
  current: ExportResult | null;
}

// Plain object standing in for `RefObject<ReactECharts>`: the tests swap
// `current` between "no chart", "chart without instance" and a fake instance.
const chartRef: { current: ReactECharts | null } = { current: null };

function Probe({ seen }: { seen: Seen }) {
  const input: FolderVizExportInput = { chartRef, t, paperBackground: PAPER };
  seen.current = useFolderVizExport(input);
  return null;
}

/** knobs of the fake `useImageExport` */
const imageExport = {
  saving: false,
  error: null as string | null,
  copyResult: 'image' as 'image' | 'text',
  copyError: null as unknown,
  counts: { save: 0, saveAs: 0 } as Record<string, number>,
};
let exportOptions: { prefix: string; capture: Capture } | undefined;

function installFakeImageExport(): void {
  const id = require_.resolve('-/hooks/useImageExport');
  require_.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports: {
      useImageExport: (options: { prefix: string; capture: Capture }) => {
        exportOptions = options;
        return {
          saving: imageExport.saving,
          error: imageExport.error,
          handleSave: async () => {
            imageExport.counts.save += 1;
          },
          handleSaveAs: async () => {
            imageExport.counts.saveAs += 1;
          },
          handleCopyToClipboard: async () => {
            if (imageExport.copyError) throw imageExport.copyError;
            return imageExport.copyResult;
          },
        };
      },
      base64FromDataUrl: (url: string) => url.slice(url.indexOf(',') + 1),
    },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
}

function mount() {
  const seen = { current: null as ExportResult | null };
  const view = render(<Probe seen={seen} />);
  const current = (): ExportResult => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { view, current };
}

function fakeInstance(getDataURL: (opts: Record<string, unknown>) => string) {
  return { getEchartsInstance: () => ({ getDataURL }) } as unknown as ReactECharts;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  installFakeImageExport();
  const hookId = require_.resolve('./useFolderVizExport');
  delete require_.cache[hookId];
  ({ useFolderVizExport } = require_('./useFolderVizExport') as ExportModule);
});

afterEach(() => {
  cleanup();
  chartRef.current = null;
  imageExport.saving = false;
  imageExport.error = null;
  imageExport.copyResult = 'image';
  imageExport.copyError = null;
  imageExport.counts = { save: 0, saveAs: 0 };
});

after(() => cleanupDom?.());

describe('useFolderVizExport', () => {
  it('hands useImageExport the capture and the file-name prefix', () => {
    mount();
    assert.ok(exportOptions, 'useImageExport was called');
    assert.equal(exportOptions.prefix, 'folder-viz');
    assert.equal(typeof exportOptions.capture, 'function');
  });

  it('captures nothing without a mounted chart or instance', async () => {
    const { current } = mount();
    assert.equal(current().saving, false);
    chartRef.current = null;
    assert.equal(await exportOptions?.capture(), null);
    chartRef.current = { getEchartsInstance: () => null } as unknown as ReactECharts;
    assert.equal(await exportOptions?.capture(), null, 'no ECharts instance behind the ref');
  });

  it('captures a 2× PNG on the paper background and strips the data-URL prefix', async () => {
    mount();
    let recorded: Record<string, unknown> | undefined;
    chartRef.current = fakeInstance((opts) => {
      recorded = opts;
      return 'data:image/png;base64,QUJD';
    });
    assert.equal(await exportOptions?.capture(), 'QUJD');
    assert.deepEqual(recorded, { type: 'png', pixelRatio: 2, backgroundColor: PAPER });
  });

  it('reports a copied image', async () => {
    const { current } = mount();
    await act(async () => {
      await current().onCopyToClipboard();
    });
    assert.equal(current().notice, 'folderVizCopied');
  });

  it('reports the base64 fallback separately', async () => {
    imageExport.copyResult = 'text';
    const { current } = mount();
    await act(async () => {
      await current().onCopyToClipboard();
    });
    assert.equal(current().notice, 'folderVizCopiedAsBase64');
  });

  it('surfaces a failed copy through the notice', async () => {
    imageExport.copyError = new Error('clipboard busy');
    const { current } = mount();
    await act(async () => {
      await current().onCopyToClipboard();
    });
    assert.equal(current().notice, 'clipboard busy');
  });

  it('stringifies a non-Error copy failure', async () => {
    imageExport.copyError = 'just a string';
    const { current } = mount();
    await act(async () => {
      await current().onCopyToClipboard();
    });
    assert.equal(current().notice, 'just a string');
  });

  it('exposes the shared save flow and lets the owner clear the notice', async () => {
    imageExport.saving = true;
    imageExport.error = 'disk full';
    const { current } = mount();
    assert.equal(current().saving, true);
    assert.equal(current().exportError, 'disk full');
    await act(async () => {
      await current().handleSave();
      await current().handleSaveAs();
    });
    assert.deepEqual(imageExport.counts, { save: 1, saveAs: 1 });
    act(() => current().setNotice('x'));
    assert.equal(current().notice, 'x');
    act(() => current().setNotice(null));
    assert.equal(current().notice, null);
  });
});
