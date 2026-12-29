import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRef } from 'react';
import globalJsdom from 'global-jsdom';
import type { ListImperativeAPI } from 'react-window';
import type { FileCellData } from '../file-cell';

let rtl: typeof import('@testing-library/react');
let VirtualFileList: typeof import('./VirtualFileList').VirtualFileList;
let dispose: () => void;

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(private notify: (entries: unknown[]) => void) {}
      observe(target: Element) {
        this.notify([{ target, contentRect: { width: 800, height: 200 } }]);
      }
      unobserve() {}
    },
  });
  ({ VirtualFileList } = await import('./VirtualFileList'));
});
afterEach(() => rtl.cleanup());
after(async () => {
  // Flush the scroll events jsdom schedules after scrollTop changes.
  await new Promise((resolve) => setTimeout(resolve, 0));
  dispose();
});

describe('VirtualFileList', () => {
  it('recycles a bounded set of nodes in order and supports a jump to the last file', async () => {
    const listRef = createRef<ListImperativeAPI>();
    const { DndProvider } = await import('react-dnd');
    const { HTML5Backend } = await import('react-dnd-html5-backend');
    const { PeriodTagDialogProvider } = await import('../PeriodTagDialog');
    const { NO_FOCUS } = await import('../focus-store');
    const data = {
      entries: Array.from({ length: 1000 }, (_, i) => ({
        name: `item-${i}.txt`, path: `/root/item-${i}.txt`, isFile: true,
        isDirectory: false, size: i, modified: '', extension: 'txt',
      })),
      tagsByName: new Map(), descByName: new Map(), thumbCache: new Map(),
      t: (key: string) => key, isSelected: (file: { size: number }) => file.size === 50,
      focusStore: NO_FOCUS, hiddenColumns: ['size', 'modified'], columnWidths: { name: 200 },
    } as unknown as FileCellData;
    const show = (files: FileCellData) => (
      <DndProvider backend={HTML5Backend}>
        <PeriodTagDialogProvider>
          <VirtualFileList data={files} listRef={listRef} rowHeight={40} />
        </PeriodTagDialogProvider>
      </DndProvider>
    );
    const view = rtl.render(show(data));
    const list = view.getByRole('list');
    const jump = (index: number) => {
      list.scrollTop = index * 40;
      rtl.fireEvent.scroll(list);
      const nodes = Array.from(list.querySelectorAll<HTMLElement>('[title^="item-"]'));
      assert.ok(nodes.length >= 5 && nodes.length <= 12);
      const first = Number(nodes[0].querySelector('input')?.dataset.fileIndex);
      assert.equal(nodes[0].parentElement?.style.transform, `translateY(${first * 40}px)`);
      assert.ok(first <= index && first + nodes.length >= index + 5);
      nodes.forEach((node, i) => {
        assert.equal(node.title, `item-${first + i}.txt`);
        assert.equal(node.getAttribute('role'), 'listitem');
        assert.equal(node.getAttribute('aria-posinset'), String(first + i + 1));
        assert.equal(node.getAttribute('aria-setsize'), '1000');
      });
      return nodes;
    };
    const before = jump(50);
    const checkbox = view.getByTitle('item-50.txt').querySelector('input')!;
    assert.ok(checkbox.checked);
    checkbox.focus();
    assert.ok(document.activeElement === checkbox);
    const after = jump(600);
    assert.ok(document.activeElement === list, 'focus must not follow a recycled checkbox');
    assert.ok(!checkbox.checked);
    assert.ok(after.every((node) => before.includes(node)), 'reuse slots across a large jump');
    rtl.act(() => listRef.current?.scrollToRow({ index: 999, align: 'end' }));
    assert.ok(view.getByTitle('item-999.txt'));
    view.rerender(show({ ...data, entries: [] }));
    assert.equal(view.queryAllByRole('checkbox').length, 0);
  });
});
