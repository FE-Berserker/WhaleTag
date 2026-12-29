import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';

let dispose: () => void;
let rtl: typeof import('@testing-library/react');
let cells: typeof import('./VirtualFileViewport');

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  cells = await import('./VirtualFileViewport');
});
afterEach(() => rtl.cleanup());
after(() => dispose());

describe('virtual file selection', () => {
  it('keeps the selection controlled and sends a single gesture even inside a clickable card', () => {
    const calls: unknown[] = [];
    const card = (index: number, selected: boolean) => (
      <cells.VirtualFileViewport onClick={() => calls.push('bubbled')}>
        <cells.FileSelectionBox
          selected={selected}
          label={'Select file ' + index}
          index={index}
          onSelectRow={(row, mods) => calls.push([row, mods])}
        />
      </cells.VirtualFileViewport>
    );
    const view = rtl.render(card(4, false));
    const box = view.getByRole('checkbox', { name: 'Select file 4' }) as HTMLInputElement;
    rtl.fireEvent.click(box, { shiftKey: true });
    assert.equal(box.checked, false);
    view.rerender(card(8, true));
    const next = view.getByRole('checkbox', { name: 'Select file 8' }) as HTMLInputElement;
    assert.equal(next.checked, true);
    rtl.fireEvent.click(next, { ctrlKey: true });
    rtl.fireEvent.click(next, { metaKey: true });
    assert.deepEqual(calls, [
      [4, { shift: true, toggle: false }],
      [8, { shift: false, toggle: true }],
      [8, { shift: false, toggle: true }],
    ]);
  });
});
