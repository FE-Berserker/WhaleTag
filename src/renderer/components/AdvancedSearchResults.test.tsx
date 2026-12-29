import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';
import type { IndexEntry } from '../../shared/ipc-types';

let rtl: typeof import('@testing-library/react');
let Results: typeof import('./AdvancedSearchResults').default;
let dispose: () => void;

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  ({ default: Results } = await import('./AdvancedSearchResults'));
});
afterEach(() => rtl.cleanup());
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  dispose();
});

function matches(count: number): IndexEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `folder-${i + 1}/same.txt`, name: 'same.txt', isDir: false,
    size: i, mtime: 0, ext: 'txt', tags: [],
  }));
}

describe('AdvancedSearchResults', () => {
  it('keeps the current position on append and opens the correct same-named hit across pages', async () => {
    const entries = matches(315);
    const picked: string[] = [];
    const show = (count: number) => (
      <Results rootPath="/lib" entries={entries.slice(0, count)} onPick={(entry) => picked.push(entry.path)} />
    );
    const view = rtl.render(show(300));
    const list = view.getByRole('list');
    // jsdom doesn't lay out the scroll box. Drag to the end using its CSS sizes.
    const content = list.firstElementChild as HTMLElement;
    const offset = parseFloat(content.style.height) - parseFloat(list.style.height);
    list.scrollTop = offset;
    rtl.fireEvent.scroll(list);
    const last = await view.findByRole('button', { name: '/lib/folder-300/same.txt' });
    assert.equal(last.title, '/lib/folder-300/same.txt');
    assert.equal(last.querySelector('[data-testid="search-result-parent"]')?.textContent, 'folder-300');
    last.focus();
    view.rerender(show(315));
    assert.equal(list.scrollTop, offset);
    assert.ok(document.activeElement === last);
    rtl.fireEvent.keyDown(last, { key: 'ArrowDown' });
    const next = await view.findByRole('button', { name: '/lib/folder-301/same.txt' });
    assert.equal(next.title, '/lib/folder-301/same.txt');
    assert.equal(next.querySelector('[data-testid="search-result-parent"]')?.textContent, 'folder-301');
    assert.equal(next.parentElement?.style.height, '54px');
    assert.ok(document.activeElement === next);
    assert.equal(next.parentElement?.getAttribute('aria-posinset'), '301');
    assert.equal(next.parentElement?.getAttribute('aria-setsize'), '315');
    rtl.fireEvent.click(next);
    assert.deepEqual(picked, ['folder-301/same.txt']);
  });

  it('bounds the number of mounted rows and allows keyboard jumps to both ends', async () => {
    const view = rtl.render(<Results rootPath="/lib" entries={matches(10_000)} onPick={() => undefined} />);
    const first = view.getAllByRole('button')[0];
    assert.ok(view.getAllByRole('button').length < 20);
    rtl.fireEvent.keyDown(first, { key: 'End' });
    const last = await view.findByRole('button', { name: /folder-10000\// });
    assert.ok(document.activeElement === last);
    assert.ok(view.getAllByRole('button').length < 20);
    rtl.fireEvent.keyDown(last, { key: 'Home' });
    assert.ok(document.activeElement === await view.findByRole('button', { name: /folder-1\// }));
  });
});
