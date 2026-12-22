import globalJsdom from 'global-jsdom';

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

type Rtl = typeof import('@testing-library/react');

let cleanupDom: (() => void) | undefined;
let cleanup: Rtl['cleanup'];
let render: Rtl['render'];
let FileTypeIcon: typeof import('./FileTypeIcon').default;

before(async () => {
  cleanupDom = globalJsdom();
  // Dynamic import after jsdom exists: react-dom probes the DOM at load time.
  const rtl = await import('@testing-library/react');
  ({ cleanup, render } = rtl);
  ({ default: FileTypeIcon } = await import('./FileTypeIcon'));
});

after(() => {
  cleanup?.();
  cleanupDom?.();
});

describe('FileTypeIcon brand image sizing', () => {
  for (const name of ['diagram.drawio', 'diagram.excalidraw']) {
    it(`renders ${name} in the default icon box when size is omitted`, () => {
      const view = render(<FileTypeIcon name={name} />);
      const img = view.container.querySelector('img');
      assert.ok(img !== null, 'brand category renders an <img>, not an SvgIcon');
      const style = window.getComputedStyle(img);
      assert.equal(style.width, '24px');
      assert.equal(style.height, '24px');
      cleanup();
    });
  }

  it('uses an explicit size for the brand logo', () => {
    const view = render(<FileTypeIcon name="diagram.drawio" size={40} />);
    const img = view.container.querySelector('img');
    assert.ok(img !== null);
    const style = window.getComputedStyle(img);
    assert.equal(style.width, '40px');
    assert.equal(style.height, '40px');
    cleanup();
  });
});
