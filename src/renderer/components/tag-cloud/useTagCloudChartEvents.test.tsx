import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';
import type { TagCooccurrenceMatrix } from '../../domain/tagcloud';
import { useTagCloudChartEvents, type ContextMenuState } from './useTagCloudChartEvents';
import type { MatrixCellParam, TagCloudWordParam } from './model';

type TestingLibrary = typeof import('@testing-library/react');
let render: TestingLibrary['render'];
let act: TestingLibrary['act'];
let fireEvent: TestingLibrary['fireEvent'];
let createEvent: TestingLibrary['createEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, act, fireEvent, createEvent, cleanup } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

interface Seen {
  events: ReturnType<typeof useTagCloudChartEvents>;
  menu: ContextMenuState | null;
}

const matrixData: TagCooccurrenceMatrix = {
  tags: ['design', 'draft', 'rust'],
  matrix: [
    [3, 0, 0],
    [0, 2, 0],
    [0, 0, 1],
  ],
  totalFiles: 3,
};

function Probe({ seen, onClickTag }: { seen: { current: Seen | null }; onClickTag: (tag: string) => void }) {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const events = useTagCloudChartEvents({ onClickTag, matrixData, setCtxMenu: setMenu });
  seen.current = { events, menu };
  return <div data-testid="area" onContextMenu={events.handleContextMenu} />;
}

function mount() {
  const clicked: string[] = [];
  const seen: { current: Seen | null } = { current: null };
  const view = render(<Probe seen={seen} onClickTag={(tag) => clicked.push(tag)} />);
  const current = (): Seen => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { ...view, clicked, current };
}

/** The native pointer event ECharts hands its handlers, with spies for what the handler does to it. */
function pointer() {
  const calls = { prevented: false, stopped: false };
  return {
    calls,
    event: {
      clientX: 40,
      clientY: 50,
      preventDefault: () => {
        calls.prevented = true;
      },
      stopPropagation: () => {
        calls.stopped = true;
      },
    },
  };
}

describe('useTagCloudChartEvents', () => {
  it('filters by the tag of the word clicked, and by nothing when the click hit no word', () => {
    const { current, clicked } = mount();
    act(() => current().events.onEvents.click({ data: { rawTag: 'design' } } as TagCloudWordParam));
    act(() => current().events.onEvents.click({ name: 'nowhere' } as TagCloudWordParam));
    act(() => current().events.onEvents.click({ data: {} } as TagCloudWordParam));
    assert.deepEqual(clicked, ['design']);
    assert.equal(current().menu, null);
  });

  it('opens the context menu at the pointer, with the word it was opened on', () => {
    const { current, clicked } = mount();
    const { calls, event } = pointer();
    act(() => current().events.onEvents.contextmenu({ data: { rawTag: 'draft' }, event: { event } } as TagCloudWordParam));
    assert.deepEqual(current().menu, { x: 40, y: 50, tag: 'draft' });
    assert.equal(calls.prevented, true);
    assert.equal(calls.stopped, true);
    assert.deepEqual(clicked, []);
  });

  it('opens it without a tag when the right-click hit no word, and opens nothing without a pointer event', () => {
    const { current } = mount();
    const { calls, event } = pointer();
    act(() => current().events.onEvents.contextmenu({ event: { event } } as TagCloudWordParam));
    assert.equal(current().menu?.x, 40);
    assert.equal(current().menu?.y, 50);
    assert.equal(current().menu?.tag, undefined, 'there is no word');
    assert.equal(calls.prevented, true);

    act(() => current().events.onEvents.contextmenu({ data: { rawTag: 'design' } } as TagCloudWordParam));
    act(() => current().events.onMatrixEvents.contextmenu({ data: [0, 0, 1] } as MatrixCellParam));
    assert.equal(current().menu?.x, 40);
    assert.equal(current().menu?.y, 50);
    assert.equal(current().menu?.tag, undefined);
  });

  it('takes the tag of a matrix cell from its row', () => {
    const { current, clicked } = mount();
    act(() => current().events.onMatrixEvents.click({ data: [2, 0, 1] } as MatrixCellParam));
    act(() => current().events.onMatrixEvents.click({ data: ['x', 0, 1] } as unknown as MatrixCellParam));
    act(() => current().events.onMatrixEvents.click({ data: [9, 0, 1] } as MatrixCellParam));
    assert.deepEqual(clicked, ['rust']);

    const { event } = pointer();
    act(() => current().events.onMatrixEvents.contextmenu({ data: [1, 2, 0], event: { event } } as MatrixCellParam));
    assert.deepEqual(current().menu, { x: 40, y: 50, tag: 'draft' });
  });

  it('opens the menu without a tag for a right-click on the view itself', () => {
    const { current, getByTestId } = mount();
    const area = getByTestId('area');
    const event = createEvent.contextMenu(area, { clientX: 12, clientY: 24 });
    fireEvent(area, event);
    assert.deepEqual(current().menu, { x: 12, y: 24 });
    assert.equal(event.defaultPrevented, true);
  });
});
