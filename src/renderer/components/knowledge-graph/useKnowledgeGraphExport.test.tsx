import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type ReactECharts from 'echarts-for-react';
import type { Theme } from '@mui/material/styles';
import type { TFunction } from 'i18next';

type TestingLibrary = typeof import('@testing-library/react');
type ExportModule = typeof import('./useKnowledgeGraphExport');
type ExportResult = ReturnType<ExportModule['useKnowledgeGraphExport']>;
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let useKnowledgeGraphExport: ExportModule['useKnowledgeGraphExport'];
let cleanupDom: (() => void) | undefined;
const require_ = createRequire(__filename);
const t = ((key: string) => key) as unknown as TFunction;
const theme = { palette: { background: { paper: '#fff' } } } as Theme;
const chartRef: { current: ReactECharts | null } = { current: null };
let exportOptions: { capture: () => Promise<string | null> } | undefined;
const calls = { savePath: '', writePath: '', content: '', refresh: 0, notices: [] as string[], cancel: false, fail: false, refreshFails: false };

function fakeModule(id: string, exports: unknown) {
  require_.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}
function installFakes() {
  fakeModule(require_.resolve('-/hooks/useImageExport'), {
    useImageExport: (options: { capture: () => Promise<string | null> }) => {
      exportOptions = options;
      return { saving: false, error: null, clearError: () => undefined, handleSave: async () => undefined, handleSaveAs: async () => undefined, handleCopyToClipboard: async () => 'image' };
    },
    base64FromDataUrl: (url: string) => url.slice(url.indexOf(',') + 1),
  });
  fakeModule(require_.resolve('-/hooks/CurrentLocationContextProvider'), { useCurrentLocationContext: () => ({ currentDirectoryPath: 'C:\\root' }) });
  fakeModule(require_.resolve('-/hooks/DirectoryContentContextProvider'), { useDirectoryUI: () => ({ refresh: async () => { calls.refresh += 1; if (calls.refreshFails) throw new Error('list unreadable'); } }) });
  fakeModule(require_.resolve('-/services/ipc-api'), { ipcApi: {
    saveTextDialog: async (value: string) => { calls.savePath = value; return calls.cancel ? null : 'D:\\exports\\graph.json'; },
    writeTextFile: async (filePath: string, content: string) => { if (calls.fail) throw new Error('disk full'); calls.writePath = filePath; calls.content = content; },
  } });
}
function Probe({ seen }: { seen: { current: ExportResult | null } }) {
  seen.current = useKnowledgeGraphExport({ chartRef, theme, locationId: 'loc', setNotice: (value) => { if (typeof value === 'string') calls.notices.push(value); }, t, getJson: () => '{"version":1}\n' });
  return null;
}
function mount() {
  const seen = { current: null as ExportResult | null };
  render(<Probe seen={seen} />);
  return () => { if (!seen.current) throw new Error('hook not rendered'); return seen.current; };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  installFakes();
  const id = require_.resolve('./useKnowledgeGraphExport');
  delete require_.cache[id];
  ({ useKnowledgeGraphExport } = require_('./useKnowledgeGraphExport') as ExportModule);
});
afterEach(() => {
  cleanup(); chartRef.current = null;
  Object.assign(calls, { savePath: '', writePath: '', content: '', refresh: 0, notices: [], cancel: false, fail: false, refreshFails: false });
});
after(() => cleanupDom?.());

describe('useKnowledgeGraphExport', () => {
  it('keeps the existing 2x themed PNG capture', async () => {
    mount();
    let options: Record<string, unknown> | undefined;
    chartRef.current = { getEchartsInstance: () => ({ getDataURL: (value: Record<string, unknown>) => { options = value; return 'data:image/png;base64,QUJD'; } }) } as unknown as ReactECharts;
    assert.equal(await exportOptions?.capture(), 'QUJD');
    assert.deepEqual(options, { type: 'png', pixelRatio: 2, backgroundColor: '#fff' });
  });

  it('writes JSON only after a native picked destination and refreshes the directory', async () => {
    const current = mount();
    await act(async () => { await current().exportJson(); });
    assert.match(calls.savePath, /knowledge-graph-.*\.json$/);
    assert.equal(calls.writePath, 'D:\\exports\\graph.json');
    assert.equal(calls.content, '{"version":1}\n');
    assert.equal(calls.refresh, 1);
    assert.deepEqual(calls.notices, ['kgJsonExported']);
  });

  it('does not write on cancel and surfaces write errors', async () => {
    let current = mount();
    calls.cancel = true;
    await act(async () => { await current().exportJson(); });
    assert.equal(calls.writePath, '');
    assert.equal(calls.refresh, 0);
    cleanup();
    calls.cancel = false; calls.fail = true;
    current = mount();
    await act(async () => { await current().exportJson(); });
    assert.equal(calls.notices.at(-1), 'disk full');
  });

  it('reports the export as done even when the list refresh fails afterwards', async () => {
    const current = mount();
    calls.refreshFails = true;
    await act(async () => { await current().exportJson(); });
    assert.equal(calls.writePath, 'D:\\exports\\graph.json');
    assert.equal(calls.refresh, 1);
    assert.deepEqual(calls.notices, ['kgJsonExported']);
  });
});
