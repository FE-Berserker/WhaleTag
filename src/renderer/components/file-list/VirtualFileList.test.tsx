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

async function makeList() {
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
    t: (key: string, args?: { name: string }) => args?.name ?? key,
    isSelected: (file: { size: number }) => file.size === 50,
    focusStore: NO_FOCUS, hiddenColumns: ['size', 'modified'], columnWidths: { name: 200 },
  } as unknown as FileCellData;
  const show = (files: FileCellData, height = 40) => (
    <DndProvider backend={HTML5Backend}>
      <PeriodTagDialogProvider>
        <VirtualFileList data={files} listRef={listRef} rowHeight={height} />
      </PeriodTagDialogProvider>
    </DndProvider>
  );
  return { data, show, listRef };
}

describe('VirtualFileList', () => {
  it('recycles a bounded set of nodes in order and supports a jump to the last file', async () => {
    const { listRef, data, show } = await makeList();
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

  it('distinguishes recursive hits by parent and full path at every row height', async () => {
    const { data, show } = await makeList();
    const name = 'same[approved].txt';
    const entries = ['A/Work/', 'B/Work/', ''].map((folder) => ({
      ...data.entries[0], name, path: `/root/${folder}${name}`,
    }));
    const selected: number[] = [];
    const files = {
      ...data, entries, recursiveRoot: '/root',
      descByName: new Map([[entries[0].path, 'First project']]),
      onSelectRow: (index: number) => selected.push(index),
    };
    const view = rtl.render(show(files, 32));
    for (const height of [32, 56, 72]) {
      view.rerender(show(files, height));
      assert.equal(view.getAllByText('same.txt').length, 3);
      assert.deepEqual(view.getAllByTestId('file-row-source').map((s) => s.textContent),
        ['A/Work', 'B/Work', '.']);
      entries.forEach(({ path }, index) => {
        const row = view.getByRole('listitem', { name: path });
        assert.equal(row.title, index === 0 ? path + '\nFirst project' : path);
        assert.equal(row.style.height, `${height}px`);
        assert.ok(rtl.within(row).getByRole('checkbox', { name: path }));
      });
    }
    rtl.fireEvent.click(view.getByText('B/Work'));
    assert.deepEqual(selected, [1]);

    view.rerender(show({ ...files, recursiveRoot: undefined }, 56));
    assert.ok(view.queryByTestId('file-row-source') === null);
    assert.equal(view.getByTitle('First project').textContent, 'same.txt');
    assert.equal(view.getAllByRole('checkbox', { name }).length, 3);
  });

  it('updates the source and accessible path when a slot is recycled or the root changes', async () => {
    const { data, show } = await makeList();
    const entries = data.entries.map((file, i) => ({
      ...file, name: 'same.txt', path: `/root/archive/project-${i}/same.txt`,
    }));
    const files = { ...data, entries, recursiveRoot: '/root' };
    const view = rtl.render(show(files, 56));
    const list = view.getByRole('list');
    const jump = (index: number) => {
      list.scrollTop = index * 56;
      rtl.fireEvent.scroll(list);
      return Array.from(list.querySelectorAll<HTMLElement>('.file-row'));
    };
    const before = jump(50);
    const after = jump(600);
    assert.ok(after.every((node) => before.includes(node)));
    const target = view.getByRole('listitem', { name: entries[600].path });
    assert.equal(target.title, entries[600].path);
    assert.equal(rtl.within(target).getByTestId('file-row-source').textContent, 'archive/project-600');
    view.rerender(show({ ...files, recursiveRoot: '/root/archive' }, 56));
    assert.equal(rtl.within(target).getByTestId('file-row-source').textContent, 'project-600');
  });
});
