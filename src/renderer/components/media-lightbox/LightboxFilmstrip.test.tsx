/**
 * The lightbox's bottom filmstrip on its own (P2-4): one bounded window of
 * cells, window paging, cell selection, and the thumbnail-cache lookup.
 */
import { thumbKey } from '-/services/thumb-key';
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { RenderResult } from '@testing-library/react';
import type { DirEntry } from '../../../shared/ipc-types';

type TestingLibrary = typeof import('@testing-library/react');

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let LightboxFilmstrip: typeof import('./LightboxFilmstrip').default;
let cleanupDom: (() => void) | undefined;

function entry(i: number, extension = 'jpg'): DirEntry {
  return {
    name: `${i}.${extension}`,
    path: `/album/${i}.${extension}`,
    isDirectory: false,
    isFile: true,
    size: 3,
    modified: '2026-01-02T03:04:05.000Z',
    extension,
  };
}

function playlist(length: number): DirEntry[] {
  return Array.from({ length }, (_, i) => entry(i));
}

function strip(
  entries: DirEntry[],
  currentIndex: number,
  onSelect: (index: number) => void = () => undefined,
  thumbCache?: Map<string, string>
) {
  return (
    <I18nextProvider i18n={i18next}>
      <LightboxFilmstrip
        playlist={entries}
        currentIndex={currentIndex}
        onSelect={onSelect}
        thumbCache={thumbCache}
      />
    </I18nextProvider>
  );
}

/** Titles of the thumbnail cells, in strip order (the window buttons excluded). */
function cellTitles(view: RenderResult): (string | null)[] {
  return view
    .getAllByRole('button')
    .map((button) => button.getAttribute('title'))
    .filter((title) => title?.endsWith('.jpg'));
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: { previous: 'Previous', next: 'Next' },
      },
    },
    interpolation: { escapeValue: false },
  });
  // The strip scrolls the active cell into view; jsdom has no layout.
  (
    globalThis.HTMLElement as unknown as { prototype: { scrollIntoView: () => void } }
  ).prototype.scrollIntoView = () => undefined;
  LightboxFilmstrip = (await import('./LightboxFilmstrip')).default;
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('LightboxFilmstrip', () => {
  it('renders one bounded window of cells around the active item', () => {
    const view = render(strip(playlist(100), 50));
    const titles = cellTitles(view);
    assert.equal(titles.length, 41);
    assert.equal(titles[0], '30.jpg');
    assert.equal(titles[40], '70.jpg');
  });

  it('pages through the strip with the window buttons and stops at either end', () => {
    const view = render(strip(playlist(100), 50));
    const previous = view.getByTestId('filmstrip-previous-window') as HTMLButtonElement;
    const next = view.getByTestId('filmstrip-next-window') as HTMLButtonElement;
    assert.equal(previous.disabled, false);
    assert.equal(next.disabled, false);

    fireEvent.click(next);
    assert.equal(cellTitles(view)[0], '59.jpg', 'the last page is clamped to the end');
    assert.equal(cellTitles(view).length, 41);
    assert.equal(next.disabled, true);

    fireEvent.click(previous);
    assert.equal(cellTitles(view)[0], '18.jpg');
    assert.equal(previous.disabled, false);
  });

  it('disables both window buttons when the whole playlist fits', () => {
    const view = render(strip(playlist(4), 1));
    assert.equal(cellTitles(view).length, 4);
    assert.equal(
      (view.getByTestId('filmstrip-previous-window') as HTMLButtonElement).disabled,
      true
    );
    assert.equal(
      (view.getByTestId('filmstrip-next-window') as HTMLButtonElement).disabled,
      true
    );
  });

  it('reports the playlist index of a chosen cell and returns to the active item', () => {
    const chosen: number[] = [];
    const view = render(
      strip(playlist(100), 50, (i) => {
        chosen.push(i);
      })
    );
    fireEvent.click(view.getByTestId('filmstrip-next-window'));
    assert.equal(cellTitles(view)[0], '59.jpg');

    fireEvent.click(view.getByTitle('59.jpg'));
    assert.deepEqual(chosen, [59]);
    assert.equal(cellTitles(view)[0], '30.jpg', 'the manual page only browsed');
  });

  it('follows the active item when navigation moves it', () => {
    const view = render(strip(playlist(100), 50));
    assert.equal(cellTitles(view)[0], '30.jpg');
    view.rerender(strip(playlist(100), 99));
    assert.equal(cellTitles(view)[0], '59.jpg');
    assert.equal(cellTitles(view)[40], '99.jpg');
  });

  it('shows the parent thumbnail cache when it has one and a glyph otherwise', () => {
    const entries = [entry(0), entry(1), entry(2, 'mp4')];
    const thumbCache = new Map([
      [thumbKey(entries[1]), 'data:image/png;base64,AAA'],
    ]);
    const view = render(strip(entries, 0, undefined, thumbCache));

    const images = view.getAllByRole('img');
    assert.equal(images.length, 1, 'exactly the cached thumbnail is an image');
    assert.equal(images[0].getAttribute('src'), 'data:image/png;base64,AAA');
    assert.equal(images[0].getAttribute('alt'), '1.jpg');
    assert.ok(view.getByText('🖼'), 'an image without a thumbnail gets the picture glyph');
    assert.ok(view.getByText('▶'), 'a video gets the play glyph');
  });
});
