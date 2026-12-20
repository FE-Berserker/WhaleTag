/**
 * The lightbox's top bar on its own: the title, the image-only zoom controls
 * and their disabled states, and the close button.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import type { LightboxTopBarProps } from './LightboxTopBar';

type TestingLibrary = typeof import('@testing-library/react');

let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let LightboxTopBar: typeof import('./LightboxTopBar').default;
let cleanupDom: (() => void) | undefined;

/** Buttons in bar order: zoom out, zoom in, reset, close. */
const ZOOM_OUT = 0;
const ZOOM_IN = 1;
const RESET = 2;
const CLOSE = 3;

function mount(props: Partial<LightboxTopBarProps> = {}) {
  // Several cases mount twice to compare disabled states: drop the previous
  // tree first, or `getAllByRole` answers with ITS buttons.
  cleanup();
  const calls = { in: 0, out: 0, reset: 0, close: 0 };
  const view = render(
    <I18nextProvider i18n={i18next}>
      <LightboxTopBar
        name="a.jpg"
        position={2}
        total={5}
        isVideo={false}
        zoom={1}
        atFit
        onZoomIn={() => {
          calls.in += 1;
        }}
        onZoomOut={() => {
          calls.out += 1;
        }}
        onResetZoom={() => {
          calls.reset += 1;
        }}
        onClose={() => {
          calls.close += 1;
        }}
        {...props}
      />
    </I18nextProvider>
  );
  const buttons = view.getAllByRole('button') as HTMLButtonElement[];
  return { view, calls, buttons };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          close: 'Close',
          zoomIn: 'Zoom in',
          zoomOut: 'Zoom out',
          resetZoom: 'Reset zoom',
        },
      },
    },
    interpolation: { escapeValue: false },
  });
  LightboxTopBar = (await import('./LightboxTopBar')).default;
});

afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('LightboxTopBar', () => {
  it('names the item and its position in the playlist', () => {
    const { view } = mount();
    assert.ok(view.getByText('a.jpg (2 / 5)'), 'the title reads "name (position / total)"');
    assert.ok(view.getByText('100%'), 'the zoom readout starts at fit');
  });

  it('offers the zoom controls for an image and wires each one', () => {
    const { buttons, calls } = mount({ atFit: false });
    assert.equal(buttons.length, 4, 'zoom out, zoom in, reset, close');
    fireEvent.click(buttons[ZOOM_OUT]);
    fireEvent.click(buttons[ZOOM_IN]);
    fireEvent.click(buttons[RESET]);
    assert.deepEqual(calls, { in: 1, out: 1, reset: 1, close: 0 });
    fireEvent.click(buttons[CLOSE]);
    assert.equal(calls.close, 1);
  });

  it('hides the zoom controls for a video', () => {
    const { buttons, view } = mount({ isVideo: true });
    assert.equal(buttons.length, 1, 'only close remains');
    assert.ok(view.queryByText('100%') === null, 'no zoom readout');
  });

  it('disables zoom-out at the floor and zoom-in at the ceiling', () => {
    assert.equal(mount({ zoom: 0.5, atFit: false }).buttons[ZOOM_OUT].disabled, true);
    assert.equal(mount({ zoom: 0.8, atFit: false }).buttons[ZOOM_OUT].disabled, false);
    assert.equal(mount({ zoom: 8, atFit: false }).buttons[ZOOM_IN].disabled, true);
    assert.equal(mount({ zoom: 2, atFit: false }).buttons[ZOOM_IN].disabled, false);
  });

  it('enables reset only when the view is away from fit', () => {
    assert.equal(mount({ zoom: 1, atFit: true }).buttons[RESET].disabled, true);
    assert.equal(mount({ zoom: 1, atFit: false }).buttons[RESET].disabled, false);
    assert.equal(mount({ zoom: 2, atFit: false }).buttons[RESET].disabled, false);
  });

  it('rounds the zoom readout to whole percent', () => {
    mount({ zoom: 1.15, atFit: false });
    assert.ok(document.body.textContent?.includes('115%'));
  });
});
