import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DndProvider } from 'react-dnd';

import { beginDrag, DrivenBackend, drivenBackend } from '-/services/dnd-testing';
import { ShareUserChip } from './ShareUserChips';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
});

afterEach(() => cleanup());

after(() => {
  cleanupDom?.();
  DrivenBackend.last = null;
});

describe('ShareUserChip', () => {
  it('names the account with @, and drags it as its tag and its mention', async () => {
    const screen = render(
      <DndProvider backend={drivenBackend}>
        <ShareUserChip name="whale_lisi" hint="a hint" />
      </DndProvider>
    );
    const chip = await screen.findByTestId('share-user-chip');
    assert.equal(chip.textContent, '@whale_lisi');

    const drag = beginDrag(DrivenBackend.last?.manager as ConstructorParameters<
      typeof DrivenBackend
    >[0]);
    assert.ok(drag, 'the chip is a drag source');
    assert.deepEqual(drag.item(), { tag: '@whale_lisi', mention: 'whale_lisi' });
    drag.end();
  });
});
