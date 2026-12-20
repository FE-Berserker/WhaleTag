/**
 * Co-located tests for the save / copy slice extracted from `MapiqueView.tsx`
 * into `mapique/useMapExport.ts` (docs/19 P3-30): the capture function hands
 * the main process the on-screen rectangle of the map wrapper, the file name
 * follows the location, and the two clipboard actions turn their outcomes
 * into the notice text. The IPC bridge and `useImageExport` are replaced at
 * the module boundary — nothing is captured and no clipboard is touched.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { RefObject } from 'react';

import type { ClipboardKind } from '-/hooks/useImageExport';
import { createModuleInjector } from '../../test-support/module-cache';
import type { MapExport } from './useMapExport';

type ExportModule = typeof import('./useMapExport');
type ExportResult = MapExport;
type TestingLibrary = typeof import('@testing-library/react');
type Region = { x: number; y: number; width: number; height: number };

let useMapExport: ExportModule['useMapExport'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

/** Every notice the hook raised, in order (`message`, plus `undoable` when set). */
const notices: Array<unknown> = [];
let capture: (() => Promise<string | null>) | null = null;
const prefixes: string[] = [];
const regions: Region[] = [];
let saveCalls = 0;
let saveAsCalls = 0;
let copyCalls = 0;
let copyOutcome: { kind: ClipboardKind } | { error: unknown } = { kind: 'image' };
let stubState: { saving: boolean; error: string | null } = { saving: false, error: null };
const clipboardTexts: string[] = [];
let clipboardError: unknown = null;

interface Seen {
  current: ExportResult | null;
}

function ExportProbe({
  seen,
  mapWrapperRef,
  locationId,
}: {
  seen: Seen;
  mapWrapperRef: RefObject<HTMLDivElement>;
  locationId: string | null;
}) {
  seen.current = useMapExport({
    mapWrapperRef,
    currentLocation: locationId === null ? null : { id: locationId },
    setNotice: (notice) => {
      notices.push(notice);
    },
  });
  return null;
}

function mount(ref: RefObject<HTMLDivElement>, locationId: string | null = 'loc-1') {
  const seen: Seen = { current: null };
  render(<ExportProbe seen={seen} mapWrapperRef={ref} locationId={locationId} />);
  const current = (): ExportResult => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

/** A wrapper node reporting the given rectangle. */
function wrapper(x: number, y: number, width: number, height: number): RefObject<HTMLDivElement> {
  const node = document.createElement('div');
  node.getBoundingClientRect = () => ({ x, y, width, height }) as DOMRect;
  return { current: node };
}

async function copy(current: () => ExportResult): Promise<void> {
  await act(async () => {
    await current().onCopyToClipboard();
  });
}

async function copyCoordinates(current: () => ExportResult, lat: number, lng: number): Promise<void> {
  await act(async () => {
    await current().onCopyCoordinates(lat, lng);
  });
}

describe('useMapExport', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ act, cleanup, render } = await import('@testing-library/react'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (clipboardError) throw clipboardError;
          clipboardTexts.push(text);
        },
      },
    });
    inject('-/services/ipc-api', {
      __esModule: true,
      ipcApi: {
        captureRegion: async (region: Region) => {
          regions.push(region);
          return 'data:image/png;base64,AAAA';
        },
      },
    });
    inject('-/hooks/useImageExport', {
      __esModule: true,
      useImageExport: (options: { capture: () => Promise<string | null>; prefix: string }) => {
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
    useMapExport = (require_('./useMapExport') as ExportModule).useMapExport;
  });
  afterEach(() => {
    cleanup();
    regions.length = 0;
    clipboardTexts.length = 0;
    clipboardError = null;
    notices.length = 0;
    prefixes.length = 0;
    stubState = { saving: false, error: null };
    copyOutcome = { kind: 'image' };
  });
  after(() => {
    restore();
    cleanupDom?.();
  });

  it('names the export after the location and forwards the state of the underlying export', () => {
    stubState = { saving: true, error: 'disk full' };
    const { current } = mount({ current: null });
    assert.deepEqual(prefixes, ['mapique-loc-1']);
    assert.equal(current().saving, true);
    assert.equal(current().error, 'disk full');
  });

  it('falls back to a default file name outside a location', () => {
    mount({ current: null }, null);
    assert.deepEqual(prefixes, ['mapique-default']);
  });

  it('captures the on-screen rectangle of the map wrapper', async () => {
    mount(wrapper(10, 20, 300, 200));
    let captured: string | null = null;
    await act(async () => {
      captured = (await capture?.()) ?? null;
    });
    assert.deepEqual(regions, [{ x: 10, y: 20, width: 300, height: 200 }]);
    assert.equal(captured, 'data:image/png;base64,AAAA');
  });

  it('captures nothing while the map wrapper is unmounted', async () => {
    mount({ current: null });
    let captured: string | null = 'sentinel';
    await act(async () => {
      captured = (await capture?.()) ?? null;
    });
    assert.equal(captured, null);
    assert.deepEqual(regions, []);
  });

  it('records the image notice when the OS takes a real PNG', async () => {
    copyOutcome = { kind: 'image' };
    const { current } = mount({ current: null });
    await copy(current);
    assert.deepEqual(notices, [{ message: 'tagCloudCopied' }]);
    assert.equal(copyCalls, 1);
  });

  it('records the base64 notice when only text could be copied', async () => {
    copyOutcome = { kind: 'text' };
    const { current } = mount({ current: null });
    await copy(current);
    assert.deepEqual(notices, [{ message: 'tagCloudCopiedAsBase64' }]);
  });

  it('records the failure message when the copy throws', async () => {
    copyOutcome = { error: new Error('clipboard unavailable') };
    const { current } = mount({ current: null });
    await copy(current);
    copyOutcome = { error: 'not an Error' };
    await copy(current);
    assert.deepEqual(
      notices.map((notice) => (notice as { message: string }).message),
      ['clipboard unavailable', 'not an Error']
    );
  });

  it('copies coordinates with six decimals and says so', async () => {
    const { current } = mount({ current: null });
    await copyCoordinates(current, 31.2304162, 121.4737);
    assert.deepEqual(clipboardTexts, ['31.230416, 121.473700']);
    assert.deepEqual(notices, [{ message: 'mapiqueCopiedCoordinates' }]);
  });

  it('surfaces a refused clipboard instead of throwing', async () => {
    const { current } = mount({ current: null });
    clipboardError = new Error('denied');
    await copyCoordinates(current, 1, 2);
    clipboardError = 'not an Error';
    await copyCoordinates(current, 1, 2);
    assert.deepEqual(clipboardTexts, []);
    assert.deepEqual(
      notices.map((notice) => (notice as { message: string }).message),
      ['denied', 'not an Error']
    );
  });

  it('runs the forwarded save and save-as actions once per call', async () => {
    const { current } = mount({ current: null });
    await act(async () => {
      await current().handleSave();
      await current().handleSaveAs();
      await current().handleSaveAs();
    });
    assert.equal(saveCalls, 1);
    assert.equal(saveAsCalls, 2);
  });
});
