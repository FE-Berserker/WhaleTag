/**
 * P3-19: the lightbox reads a file at most once at a time, whatever the
 * loader and the preloader ask for, and never keeps a read the window has
 * moved off of. `whale-file://` is stood in for by a fetch whose responses
 * land only when a test says so, so "still in flight" is a state a test can
 * hold the component in.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { DirEntry } from '../../shared/ipc-types';

let cleanupDom: (() => void) | undefined;
let MediaLightbox: typeof import('./MediaLightbox').default;
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];

/** Pending `whale-file://` fetches per file name, oldest first. */
const inFlight = new Map<string, Array<(response: Response) => void>>();
/** Every fetch in the order it started, by file name. */
const fetches: string[] = [];
const revoked: string[] = [];
let created = 0;

function image(name: string): DirEntry {
  return {
    name,
    path: `/album/${name}`,
    isDirectory: false,
    isFile: true,
    size: 3,
    modified: '2026-01-02T03:04:05.000Z',
    extension: 'jpg',
  };
}

function nameOf(url: string): string {
  return decodeURIComponent(String(url).split('/').pop() ?? '');
}

function count(name: string): number {
  return fetches.filter((f) => f === name).length;
}

/** Answer the oldest fetch of `name` with a tiny JPEG body. */
async function land(name: string): Promise<void> {
  const waiting = inFlight.get(name);
  assert.ok(waiting?.length, `no fetch in flight for ${name} (started: ${fetches.join(', ')})`);
  const resolve = waiting.shift()!;
  await act(async () => {
    resolve(
      new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }))
    );
  });
}

/** The URL handed out for the n-th landed blob (creation order). */
function blobUrl(n: number): string {
  return `blob:test/${n}`;
}

function currentSrc(): string | null {
  return document.querySelector('img')?.getAttribute('src') ?? null;
}

/** Wait until the visible image is `url`. */
async function showing(url: string): Promise<void> {
  await waitFor(() => assert.equal(currentSrc(), url));
}

function lightbox(entries: DirEntry[], initialIndex: number, open = true) {
  return (
    <I18nextProvider i18n={i18next}>
      <MediaLightbox open={open} entries={entries} initialIndex={initialIndex} onClose={() => undefined} />
    </I18nextProvider>
  );
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          loading: 'Loading',
          lightboxVideoLoadFailed: 'Could not open {{name}}.',
        },
      },
    },
    interpolation: { escapeValue: false },
  });

  // `ipcApi` captures `window.whale` once at module load, so the bridge has
  // to exist before the lightbox module is imported. jsdom has no object
  // URLs: hand out numbered ones so a test can tell blobs apart, and record
  // every revocation.
  (globalThis.URL as unknown as { createObjectURL: () => string }).createObjectURL = () =>
    blobUrl(++created);
  (globalThis.URL as unknown as { revokeObjectURL: (url: string) => void }).revokeObjectURL = (
    url: string
  ) => {
    revoked.push(url);
  };
  (globalThis as { fetch: unknown }).fetch = (url: string) =>
    new Promise<Response>((resolve) => {
      const name = nameOf(url);
      fetches.push(name);
      const waiting = inFlight.get(name) ?? [];
      waiting.push(resolve);
      inFlight.set(name, waiting);
    });
  (window as unknown as { whale: unknown }).whale = {
    onMediaChanged: () => () => undefined,
  };
  // The thumbnail strip scrolls the current item into view; jsdom has no layout.
  (globalThis.HTMLElement as unknown as { prototype: { scrollIntoView: () => void } }).prototype.scrollIntoView =
    () => undefined;

  MediaLightbox = (await import('./MediaLightbox')).default;
});

beforeEach(() => {
  inFlight.clear();
  fetches.length = 0;
  revoked.length = 0;
  created = 0;
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('MediaLightbox reads each image once', () => {
  it('a cache miss reads the current image once, plus each image neighbour once', async () => {
    const entries = [image('a.jpg'), image('b.jpg'), image('c.jpg'), image('d.jpg')];
    const view = render(lightbox(entries, 1));
    assert.deepEqual(
      [...fetches].sort(),
      ['a.jpg', 'b.jpg', 'c.jpg'],
      'the window is index ± 1 and the current slot is not read twice'
    );

    await land('b.jpg');
    await showing(blobUrl(1));

    // Both neighbours land and are cached (no revocation).
    await land('a.jpg');
    await land('c.jpg');
    assert.deepEqual(revoked, []);

    // Walking into a cached neighbour reads nothing and shows it at once.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await showing(blobUrl(3));
    assert.equal(count('c.jpg'), 1, 'the cached neighbour is reused, not re-read');
    // The window is now b, c, d: the missing slot is read, exactly once.
    assert.equal(count('d.jpg'), 1);
    view.unmount();
  });

  it('navigating into a preload that is still in flight keeps that read instead of starting another', async () => {
    const view = render(lightbox([image('a.jpg'), image('b.jpg'), image('c.jpg')], 0));
    assert.equal(count('b.jpg'), 1, 'b is preloaded as the next neighbour');

    await land('a.jpg');
    await showing(blobUrl(1));

    // → while b's preload has not landed: the loader joins that read.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    assert.equal(
      document.body.textContent?.includes('(2 / 3)'),
      true,
      'the counter moved on even though the image is not there yet'
    );
    assert.equal(currentSrc(), null, 'the previous image is gone while b is still loading');
    assert.equal(count('b.jpg'), 1, 'still the one preload in flight');

    await land('b.jpg');
    await showing(blobUrl(2));
    assert.equal(count('b.jpg'), 1, 'and it stayed one read');
    view.unmount();
  });

  it('a preload that lands after the window moved off its path is revoked, never cached', async () => {
    const view = render(
      lightbox([image('a.jpg'), image('b.jpg'), image('c.jpg'), image('d.jpg')], 0)
    );
    assert.deepEqual([...fetches].sort(), ['a.jpg', 'b.jpg']);
    await land('a.jpg');
    await showing(blobUrl(1));

    // Three steps forward before b lands: the window is c, d (b was
    // preloaded as "next" back when a was current).
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await waitFor(() => assert.ok(document.body.textContent?.includes('(4 / 4)')));

    await land('b.jpg');
    assert.ok(
      revoked.includes(blobUrl(2)),
      `b's late blob is revoked (revoked: ${revoked.join(', ')})`
    );
    assert.equal(currentSrc(), null, 'and it does not surface as the image');
    assert.equal(count('b.jpg'), 1);

    // c and d were read for the new window.
    assert.equal(count('c.jpg'), 1);
    assert.equal(count('d.jpg'), 1);
    view.unmount();
  });

  it('closing mid-read drops the in-flight result; reopening reads afresh', async () => {
    const entries = [image('a.jpg'), image('b.jpg')];
    const view = render(lightbox(entries, 0));
    await land('a.jpg');
    await showing(blobUrl(1));
    assert.equal(count('b.jpg'), 1);

    view.rerender(lightbox(entries, 0, false));
    assert.ok(revoked.includes(blobUrl(1)), 'closing revokes the shown image');

    // b's preload lands after the close: it must not be stored for the
    // next open (the blob is revoked instead).
    await land('b.jpg');
    assert.ok(revoked.includes(blobUrl(2)), 'the blob that landed after close is revoked');

    view.rerender(lightbox(entries, 0));
    assert.equal(count('a.jpg'), 2, 'a reopen reads the current image afresh');
    assert.equal(count('b.jpg'), 2, 'and its neighbour, not the dropped one');
    view.unmount();
  });

  it('a failed read shows the error and caches nothing', async () => {
    const view = render(lightbox([image('a.jpg')], 0));
    const [resolve] = inFlight.get('a.jpg')!;
    await act(async () => {
      resolve(new Response('gone', { status: 404 }));
    });
    await waitFor(() => assert.ok(document.body.textContent?.includes('Could not read file (HTTP 404): a.jpg')));
    assert.equal(currentSrc(), null);
    view.unmount();
  });
});
