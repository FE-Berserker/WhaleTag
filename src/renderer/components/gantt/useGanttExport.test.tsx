/**
 * Co-located tests for the PNG-export slice extracted from `GanttView.tsx`
 * into `gantt/useGanttExport.ts` (docs/19 P3-28): the capture function hands
 * modern-screenshot the `exportRef` node with the theme background and
 * strips the data-URL prefix, the image-export actions are forwarded, and
 * the clipboard copy turns its three outcomes into the notice text. Both
 * dependencies are replaced at the module boundary — nothing is rasterized
 * and no clipboard is touched.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { RefObject } from 'react';
import type { TFunction } from 'i18next';

import type { ClipboardKind } from '-/hooks/useImageExport';
import { createModuleInjector } from '../../test-support/module-cache';

type ExportModule = typeof import('./useGanttExport');
type StylesModule = typeof import('@mui/material/styles');
type TestingLibrary = typeof import('@testing-library/react');
type ExportResult = ReturnType<ExportModule['useGanttExport']>;

let useGanttExport: ExportModule['useGanttExport'];
let ThemeProvider: StylesModule['ThemeProvider'];
let createTheme: StylesModule['createTheme'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

// The hook only needs a translator that echoes the key.
const t = ((key: string) => key) as unknown as TFunction;
const THEME_BACKGROUND = '#101010';
let theme: ReturnType<StylesModule['createTheme']>;

/** What the stubbed `useImageExport` received and returned. */
let capture: (() => Promise<string | null>) | null = null;
const prefixes: string[] = [];
let saveCalls = 0;
let saveAsCalls = 0;
let copyCalls = 0;
let copyOutcome: { kind: ClipboardKind } | { error: unknown } = {
  kind: 'image',
};
let stubState: { saving: boolean; error: string | null } = {
  saving: false,
  error: null,
};

/** What the stubbed `domToPng` was asked to rasterize. */
let pngCalls: { node: Element; options: unknown }[] = [];

interface Seen {
  current: ExportResult | null;
}

function ExportProbe({
  seen,
  exportRef,
}: {
  seen: Seen;
  exportRef: RefObject<HTMLDivElement | null>;
}) {
  seen.current = useGanttExport(exportRef, t);
  return null;
}

function mount(exportRef: RefObject<HTMLDivElement | null>) {
  const seen: Seen = { current: null };
  render(
    <ThemeProvider theme={theme}>
      <ExportProbe seen={seen} exportRef={exportRef} />
    </ThemeProvider>
  );
  const current = (): ExportResult => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

async function copy(current: () => ExportResult): Promise<void> {
  await act(async () => {
    await current().onCopyToClipboard();
  });
}

describe('useGanttExport', () => {
  it('passes the prefix and forwards the image-export actions', () => {
    const { current } = mount({ current: null });
    assert.deepEqual(prefixes, ['whale-gantt']);
    assert.equal(current().exporting, false);
    assert.equal(current().exportError, null);
    assert.equal(typeof current().handleSave, 'function');
    assert.equal(typeof current().handleSaveAs, 'function');
  });

  it('exposes the saving flag and the last failure of the underlying export', () => {
    stubState = { saving: true, error: 'disk full' };
    const { current } = mount({ current: null });
    assert.equal(current().exporting, true);
    assert.equal(current().exportError, 'disk full');
  });

  it('captures the exportRef node with the theme background', async () => {
    const node = document.createElement('div');
    const { current } = mount({ current: node });
    assert.ok(current());
    if (!capture) throw new Error('capture not registered');
    let base64 = '';
    await act(async () => {
      base64 = (await capture?.()) ?? '';
    });
    assert.equal(pngCalls.length, 1);
    assert.equal(pngCalls[0].node, node);
    assert.deepEqual(pngCalls[0].options, {
      backgroundColor: THEME_BACKGROUND,
    });
    assert.equal(base64, 'AAAA');
  });

  it('captures nothing while the export target is unmounted', async () => {
    mount({ current: null });
    if (!capture) throw new Error('capture not registered');
    let captured: string | null = 'sentinel';
    await act(async () => {
      captured = (await capture?.()) ?? null;
    });
    assert.equal(captured, null);
    assert.equal(pngCalls.length, 0);
  });

  it('records the image notice when the clipboard takes a real image', async () => {
    copyOutcome = { kind: 'image' };
    const { current } = mount({ current: null });
    await copy(current);
    assert.equal(current().exportNotice, 'ganttExportCopied');
    assert.equal(copyCalls, 1);
  });

  it('records the base64 notice when only text could be copied', async () => {
    copyOutcome = { kind: 'text' };
    const { current } = mount({ current: null });
    await copy(current);
    assert.equal(current().exportNotice, 'ganttExportCopiedAsBase64');
  });

  it('records the failure message when the clipboard copy throws', async () => {
    copyOutcome = { error: new Error('clipboard unavailable') };
    const first = mount({ current: null });
    await copy(first.current);
    assert.equal(first.current().exportNotice, 'clipboard unavailable');

    copyOutcome = { error: 'not an Error' };
    const second = mount({ current: null });
    await copy(second.current);
    assert.equal(second.current().exportNotice, 'not an Error');
  });

  it('clears the notice on request', async () => {
    copyOutcome = { kind: 'image' };
    const { current } = mount({ current: null });
    await copy(current);
    assert.notEqual(current().exportNotice, null);
    act(() => current().clearExportNotice());
    assert.equal(current().exportNotice, null);
  });

  it('runs the forwarded save and save-as actions once per call', async () => {
    const { current } = mount({ current: null });
    await current().handleSave();
    await current().handleSaveAs();
    assert.equal(saveCalls, 1);
    assert.equal(saveAsCalls, 1);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  ({ ThemeProvider, createTheme } = await import('@mui/material/styles'));
  theme = createTheme({
    palette: { background: { default: THEME_BACKGROUND } },
  });

  inject('-/hooks/useImageExport', {
    __esModule: true,
    base64FromDataUrl: (dataUrl: string) =>
      dataUrl.replace(/^data:image\/png;base64,/, ''),
    useImageExport: (options: {
      capture: () => Promise<string | null>;
      prefix: string;
    }) => {
      capture = options.capture;
      prefixes.push(options.prefix);
      return {
        saving: stubState.saving,
        error: stubState.error,
        handleSave: async () => {
          saveCalls += 1;
        },
        handleSaveAs: async () => {
          saveAsCalls += 1;
        },
        handleCopyToClipboard: async (): Promise<ClipboardKind> => {
          copyCalls += 1;
          if ('error' in copyOutcome) throw copyOutcome.error;
          return copyOutcome.kind;
        },
      };
    },
  });
  inject('modern-screenshot', {
    __esModule: true,
    domToPng: async (node: Element, options: unknown) => {
      pngCalls.push({ node, options });
      return 'data:image/png;base64,AAAA';
    },
  });
  useGanttExport = (require_('./useGanttExport') as ExportModule)
    .useGanttExport;
});
afterEach(() => {
  cleanup();
  pngCalls = [];
});
after(() => {
  restore();
  cleanupDom?.();
});
