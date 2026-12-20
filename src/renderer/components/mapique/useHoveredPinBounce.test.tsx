/**
 * Co-located tests for the hover highlight extracted from `MapiqueView.tsx`
 * into `mapique/useHoveredPinBounce.ts` (docs/19 P3-30): the marker of the
 * hovered tray row gets the bounce class, the others lose it, and a path
 * with a double quote in it still matches its marker. The hook is loaded
 * after jsdom exists and with leaflet stubbed: `pin-icon` imports it, and
 * its UMD build needs `window` at load time.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { GeoEntry } from '../../domain/mapique';
import { createModuleInjector } from '../../test-support/module-cache';

type HookModule = typeof import('./useHoveredPinBounce');
type TestingLibrary = typeof import('@testing-library/react');

let useHoveredPinBounce: HookModule['useHoveredPinBounce'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

const BOUNCED = 'whale-pin-bounce';
const GEO: GeoEntry[] = [
  {
    entry: {
      name: 'a.jpg',
      path: '/root/a.jpg',
      isFile: true,
      isDirectory: false,
      size: 0,
      modified: '1970-01-01T00:00:00.000Z',
      extension: 'jpg',
    },
    lat: 31,
    lng: 121,
    source: 'tag',
  },
];

function marker(path: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('data-entry-path', path);
  document.body.appendChild(el);
  return el;
}

function Harness({ hoveredPath, knownGeo }: { hoveredPath: string | null; knownGeo: GeoEntry[] }) {
  useHoveredPinBounce(hoveredPath, knownGeo);
  return null;
}

describe('useHoveredPinBounce', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ cleanup, render } = await import('@testing-library/react'));
    inject('leaflet', { __esModule: true, default: { divIcon: () => ({}) } });
    useHoveredPinBounce = (require_('./useHoveredPinBounce') as HookModule).useHoveredPinBounce;
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });
  after(() => {
    restore();
    cleanupDom?.();
  });

  it('clears the bounce class from every marker while nothing is hovered', () => {
    const first = marker('/root/a.jpg');
    const second = marker('/root/b.jpg');
    first.classList.add(BOUNCED);
    second.classList.add(BOUNCED);
    render(<Harness hoveredPath={null} knownGeo={GEO} />);
    assert.equal(first.classList.contains(BOUNCED), false);
    assert.equal(second.classList.contains(BOUNCED), false);
  });

  it('bounces the marker of the hovered row and follows the hover', () => {
    const first = marker('/root/a.jpg');
    const second = marker('/root/b.jpg');
    const view = render(<Harness hoveredPath="/root/a.jpg" knownGeo={GEO} />);
    assert.equal(first.classList.contains(BOUNCED), true);
    view.rerender(<Harness hoveredPath="/root/b.jpg" knownGeo={GEO} />);
    assert.equal(first.classList.contains(BOUNCED), false);
    assert.equal(second.classList.contains(BOUNCED), true);
  });

  it('matches a path that contains a double quote', () => {
    const path = '/root/say "hi".jpg';
    const quoted = marker(path);
    render(<Harness hoveredPath={path} knownGeo={GEO} />);
    assert.equal(quoted.classList.contains(BOUNCED), true);
  });

  it('re-applies the class to a marker that was re-created', () => {
    const first = marker('/root/a.jpg');
    const view = render(<Harness hoveredPath="/root/a.jpg" knownGeo={GEO} />);
    assert.equal(first.classList.contains(BOUNCED), true);
    first.remove();
    const recreated = marker('/root/a.jpg');
    assert.equal(recreated.classList.contains(BOUNCED), false);
    view.rerender(<Harness hoveredPath="/root/a.jpg" knownGeo={[...GEO]} />);
    assert.equal(recreated.classList.contains(BOUNCED), true);
  });

  it('tolerates a hovered path without a marker', () => {
    const other = marker('/root/b.jpg');
    render(<Harness hoveredPath="/root/missing.jpg" knownGeo={GEO} />);
    assert.equal(other.classList.contains(BOUNCED), false);
  });
});
