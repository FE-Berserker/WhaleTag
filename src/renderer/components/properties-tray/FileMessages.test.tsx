import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useEffect, type ComponentProps } from 'react';
import type { TFunction } from 'i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';

type Module = typeof import('./FileMessages');
type Props = ComponentProps<Module['FileMessages']>;
type TestingLibrary = typeof import('@testing-library/react');

const t = ((key: string) => key) as unknown as TFunction;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let FileMessages: Module['FileMessages'];
let render: TestingLibrary['render'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;
/** How often the (heavy) message panel was mounted. */
let mounts: number;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, cleanup } = await import('@testing-library/react'));
  /** Stands in for the (heavy) message panel and counts its mounts. */
  function ShareMessages({ location, file }: { location: WhaleLocation; file: string }) {
    useEffect(() => {
      mounts += 1;
    }, []);
    return <div data-testid="share-messages">{`${location.name}:${file}`}</div>;
  }
  injector.inject('-/components/ShareMessages', { __esModule: true, default: ShareMessages });
  FileMessages = require_('./FileMessages').FileMessages;
});
afterEach(() => cleanup());
after(() => {
  injector.restore();
  cleanupDom?.();
});

const media = {
  id: 'media',
  name: 'Media',
  path: 'C:\\Media',
  type: 'folder',
  isReadOnly: false,
  createdAt: '2026-12-01T00:00:00.000Z',
} as unknown as WhaleLocation;

function mount(file = 'a.txt') {
  const props: Props = { location: media, file, t };
  mounts = 0;
  return render(<FileMessages {...props} />);
}

describe('FileMessages', () => {
  it('shows the message panel of the selected file under its caption', () => {
    const view = mount();
    view.getByText('msgFileTitle');
    assert.equal(view.getByTestId('share-messages').textContent, 'Media:a.txt');
    assert.equal(mounts, 1);
  });

  it('mounts a fresh panel when the file changes, not when the location is refreshed', () => {
    const view = mount();
    const props: Props = { location: media, file: 'a.txt', t };
    view.rerender(<FileMessages {...props} location={{ ...media }} />);
    assert.equal(mounts, 1, 'a new location object alone keeps the panel');
    view.rerender(<FileMessages {...props} file="b.txt" />);
    assert.equal(mounts, 2, 'another file is another conversation');
    assert.equal(view.getByTestId('share-messages').textContent, 'Media:b.txt');
  });
});
