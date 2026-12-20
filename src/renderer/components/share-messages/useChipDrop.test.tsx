import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
import { DndProvider, useDrag } from 'react-dnd';

import type { ShareParticipant } from '../../../shared/share-messages';
import { DND_TYPE_TAG, type TagDragItem } from '-/services/dnd';
import { beginDrag, DrivenBackend, drivenBackend, type DragDropManager } from '-/services/dnd-testing';
import { useChipDrop } from './useChipDrop';

const participants: ShareParticipant[] = [
  { name: 'alice', role: 'owner' },
  { name: 'bob', role: 'member' },
  { name: 'carol', role: 'member' },
];

/** Something dragged over the field, as the sidebar's user chips are. */
function DraggedChip({ item }: { item: TagDragItem }) {
  const [, ref] = useDrag(() => ({ type: DND_TYPE_TAG, item }));
  return <span ref={ref}>chip</span>;
}

/** The field's corner that a chip is let go over. */
function DropZone({
  canWrite,
  onPick,
}: {
  canWrite: boolean;
  onPick: (name: string) => void;
}) {
  const [{ chipOver, chipName }, dropRef] = useChipDrop({
    canWriteMessages: canWrite,
    participants,
    pick: onPick,
  });
  return (
    <div ref={dropRef} data-testid="drop" data-over={String(chipOver)}>
      {chipName}
    </div>
  );
}

function renderZone(item: TagDragItem, canWrite = true) {
  const picks: string[] = [];
  const screen = render(
    <DndProvider backend={drivenBackend}>
      <DraggedChip item={item} />
      <DropZone canWrite={canWrite} onPick={(name) => picks.push(name)} />
    </DndProvider>
  );
  const zone = () => screen.getByTestId('drop');
  /** Drags the chip over the field. */
  const dragOver = () => {
    let drag: ReturnType<typeof beginDrag> | undefined;
    act(() => {
      drag = beginDrag(DrivenBackend.last?.manager as DragDropManager);
    });
    assert.ok(drag, 'the chip is a drag source');
    return drag;
  };
  return { zone, dragOver, picks };
}

let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useChipDrop', () => {
  it("takes a share user's chip and says whose it is while it is over the field", () => {
    const { zone, dragOver, picks } = renderZone({ tag: '@alice', mention: 'alice' });
    const drag = dragOver();
    assert.equal(drag.accepted(), true);
    assert.equal(zone().dataset.over, 'true');
    assert.equal(zone().textContent, 'alice');
    act(() => {
      drag.drop();
      drag.end();
    });
    assert.deepEqual(picks, ['alice']);
    assert.equal(zone().dataset.over, 'false');
    assert.equal(zone().textContent, '');
  });

  it('takes a plain tag, or a chip of somebody outside the share, for nothing', () => {
    const items: TagDragItem[] = [{ tag: 'urgent' }, { tag: '@dave', mention: 'dave' }];
    for (const item of items) {
      const { zone, dragOver, picks } = renderZone(item);
      const drag = dragOver();
      assert.equal(drag.accepted(), false);
      assert.equal(zone().dataset.over, 'false');
      assert.equal(zone().textContent, '', 'it is nobody\'s chip to name');
      act(() => {
        drag.drop();
        drag.end();
      });
      assert.deepEqual(picks, []);
      cleanup();
    }
  });

  it('takes no chip where this account may only read', () => {
    const { zone, dragOver, picks } = renderZone({ tag: '@alice', mention: 'alice' }, false);
    const drag = dragOver();
    assert.equal(drag.accepted(), false);
    assert.equal(zone().dataset.over, 'false');
    act(() => drag.end());
    assert.deepEqual(picks, []);
  });
});
