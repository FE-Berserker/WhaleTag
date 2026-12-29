import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';
import type { DirEntry, IndexEntry } from '../../../shared/ipc-types';

let rtl: typeof import('@testing-library/react');
let Results: typeof import('./CollectionResults').default;
let dispose: () => void;

before(async () => {
  dispose = globalJsdom();
  // Keep real thumbnail components mounted without requesting IPC in jsdom.
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true, value: class { observe() {} unobserve() {} disconnect() {} },
  });
  rtl = await import('@testing-library/react');
  ({ default: Results } = await import('./CollectionResults'));
});
afterEach(() => rtl.cleanup());
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  dispose();
});

function hit(path: string, isDir = false): IndexEntry {
  const name = path.split('/').pop()!;
  return {
    path, name, isDir, size: 2048, mtime: Date.UTC(2026, 4, 1),
    ext: isDir ? '' : name.split('.').pop()!, tags: [],
  };
}

const files = [
  hit('note.txt'), hit('A/same.jpg'), hit('B/movie.mp4'), hit('dir.png', true), hit('C/d/same.jpg'),
];

describe('CollectionResults', () => {
  it('distinguishes same-named files and locates the exact native file or folder', () => {
    const picked: DirEntry[] = [];
    const view = rtl.render(
      <Results rootPath={'C:\\lib'} entries={files} viewMode="list" onLocate={(entry) => picked.push(entry)} />
    );
    assert.deepEqual(view.getAllByTestId('collection-source').map((el) => el.textContent),
      ['.', 'A', 'B', '.', 'C/d']);
    const locate = view.getByTestId('collection-locate') as HTMLButtonElement;
    assert.ok(locate.disabled);
    const file = view.getByRole('option', { name: 'C:\\lib\\C\\d\\same.jpg' });
    assert.equal(file.title, 'C:\\lib\\C\\d\\same.jpg');
    assert.match(file.textContent!, /2\.0 KB/);
    assert.match(file.textContent!, /2026/);
    rtl.fireEvent.click(file);
    assert.ok(!locate.disabled);
    rtl.fireEvent.click(locate);
    rtl.fireEvent.doubleClick(view.getByRole('option', { name: 'C:\\lib\\dir.png' }));
    assert.deepEqual(picked.map((entry) => [entry.path, entry.isDirectory]), [
      ['C:\\lib\\C\\d\\same.jpg', false], ['C:\\lib\\dir.png', true],
    ]);
    assert.equal(picked[0].modified, new Date(files[4].mtime).toISOString());
  });

  it('retains names and sources when a narrow list drops its size and date columns', () => {
    const prototype = window.HTMLDivElement.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'clientWidth');
    Object.defineProperty(prototype, 'clientWidth', { configurable: true, value: 300 });
    try {
      const view = rtl.render(
        <Results rootPath="/lib" entries={files} viewMode="list" onLocate={() => undefined} />
      );
      const file = view.getByRole('option', { name: '/lib/C/d/same.jpg' });
      assert.equal(file.textContent, 'same.jpgC/d');
    } finally {
      if (original) Object.defineProperty(prototype, 'clientWidth', original);
      else Reflect.deleteProperty(prototype, 'clientWidth');
    }
  });

  it('remaps the path cursor and counts only visible media on Ctrl/Shift selection', () => {
    const picked: string[] = [];
    const show = (mode: 'list' | 'gallery') => (
      <Results rootPath="/lib" entries={files} viewMode={mode} onLocate={(entry) => picked.push(entry.path)} />
    );
    const view = rtl.render(show('list'));
    const option = (path: string) => view.getByRole('option', { name: '/lib/' + path });
    const count = () => view.getByTestId('collection-selection').textContent!;
    rtl.fireEvent.click(option('note.txt'));
    rtl.fireEvent.click(option('A/same.jpg'), { ctrlKey: true });
    assert.match(count(), /2 selected/);
    assert.ok(view.getByTestId('collection-locate').hasAttribute('disabled'));
    view.rerender(show('gallery'));
    const gallery = view.getByTestId('collection-gallery');
    assert.equal(gallery.dataset.count, '3');
    assert.deepEqual(view.getAllByTestId('collection-source').map((el) => el.textContent), ['A', 'B', 'C/d']);
    assert.match(count(), /1 selected.*1 hidden/);
    assert.equal(gallery.getAttribute('aria-activedescendant'), option('A/same.jpg').id);
    rtl.fireEvent.keyDown(gallery, { key: 'Enter' });
    assert.deepEqual(picked, ['/lib/A/same.jpg']);
    rtl.fireEvent.click(option('C/d/same.jpg'), { shiftKey: true });
    assert.match(count(), /3 selected.*1 hidden/);
    rtl.fireEvent.keyDown(gallery, { key: ' ' });
    assert.match(count(), /2 selected.*1 hidden/);
    view.rerender(show('list'));
    assert.equal(option('note.txt').getAttribute('aria-selected'), 'true');
    assert.equal(option('dir.png').getAttribute('aria-selected'), 'false');
    assert.equal(option('B/movie.mp4').getAttribute('aria-selected'), 'true');
    assert.match(count(), /3 selected$/);
  });

  it('scopes Ctrl+A to loaded media and the owning dialog, preserving text and nested dialogs', () => {
    let escaped = 0;
    const show = (entries: IndexEntry[]) => (
      <div onKeyDown={() => { escaped++; }}>
        <div role="dialog">
          <button>Toolbar</button>
          <input />
          <div role="dialog"><button>Nested</button></div>
          <Results rootPath="/lib" entries={entries} viewMode="gallery" onLocate={() => undefined} />
        </div>
      </div>
    );
    const view = rtl.render(show(files));
    const select = (el: HTMLElement) => rtl.fireEvent.keyDown(el, { key: 'a', ctrlKey: true });
    const box = view.getByRole('checkbox') as HTMLInputElement;
    select(view.getByRole('textbox'));
    select(view.getByText('Nested'));
    assert.ok(!box.checked);
    assert.equal(escaped, 2);
    select(view.getByText('Toolbar'));
    select(view.getByRole('listbox'));
    assert.equal(escaped, 2);
    assert.ok(box.checked);
    assert.equal(view.getByTestId('collection-selection').textContent, '3 selected');
    view.rerender(show([...files, hit('new.jpg')]));
    assert.ok(!box.checked);
    assert.equal(box.dataset.indeterminate, 'true');
    assert.equal(view.getByRole('option', { name: '/lib/new.jpg' }).getAttribute('aria-selected'), 'false');
    rtl.fireEvent.click(box);
    assert.equal(view.getByTestId('collection-selection').textContent, '4 selected');
    rtl.fireEvent.click(box);
    assert.equal(view.getByTestId('collection-selection').textContent, '0 selected');
  });

  it('never redirects Enter from a hidden document to unrelated media, even when a page arrives', () => {
    const entries = [files[0], files[3]];
    const show = (mode: 'list' | 'gallery', page = entries) => (
      <Results rootPath="/lib" entries={page} viewMode={mode} onLocate={() => assert.fail('unexpected locate')} />
    );
    const view = rtl.render(show('list'));
    rtl.fireEvent.click(view.getAllByRole('option')[0]);
    view.rerender(show('gallery'));
    const gallery = view.getByTestId('collection-gallery');
    assert.equal(gallery.dataset.count, '0');
    assert.match(gallery.textContent!, /No photos or videos/);
    assert.ok(view.queryByRole('option') === null);
    assert.ok(view.getByRole('checkbox').hasAttribute('disabled'));
    assert.ok(view.getByTestId('collection-locate').hasAttribute('disabled'));
    rtl.fireEvent.keyDown(gallery, { key: 'Enter' });
    const appended = [...entries, files[1], files[2], files[4]];
    view.rerender(show('gallery', appended));
    assert.equal(gallery.dataset.count, '3');
    assert.ok(view.getByTestId('collection-locate').hasAttribute('disabled'));
    rtl.fireEvent.keyDown(gallery, { key: 'Enter' });
    view.rerender(show('list', appended));
    assert.equal(view.getByTestId('collection-selection').textContent, '1 selected');
  });

  it('virtualizes 10k hits and navigates across an appended page without losing focus', async () => {
    const entries = Array.from({ length: 10_000 }, (_, i) => hit(`dir-${i + 1}/same.txt`));
    const picked: string[] = [];
    const show = (page: IndexEntry[]) => (
      <Results rootPath="/lib" entries={page} viewMode="list" onLocate={(entry) => picked.push(entry.path)} />
    );
    const view = rtl.render(show(entries.slice(0, 300)));
    const list = view.getByTestId('collection-list');
    list.focus();
    const press = (key: string) => rtl.fireEvent.keyDown(list, { key });
    press('End');
    const last = await view.findByRole('option', { name: '/lib/dir-300/same.txt' });
    assert.equal(list.getAttribute('aria-activedescendant'), last.id);
    const offset = list.scrollTop;
    view.rerender(show(entries));
    assert.equal(list.scrollTop, offset);
    assert.equal(list.dataset.count, '10000');
    assert.ok(document.activeElement === list);
    press('ArrowDown');
    press('Enter');
    press('End');
    const end = await view.findByRole('option', { name: '/lib/dir-10000/same.txt' });
    assert.equal(end.getAttribute('aria-selected'), 'true');
    assert.ok(view.getAllByRole('option').length < 25);
    press('Enter');
    press('Home');
    press('Enter');
    assert.deepEqual(picked, ['/lib/dir-301/same.txt', '/lib/dir-10000/same.txt', '/lib/dir-1/same.txt']);
  });

  it('keeps a distant same-named result in view across list and gallery layouts', async () => {
    const entries = Array.from({ length: 600 }, (_, i) => hit(`dir-${i}/same.${i % 2 ? 'jpg' : 'txt'}`));
    const show = (mode: 'list' | 'gallery') => (
      <Results rootPath="/lib" entries={entries} viewMode={mode} onLocate={() => undefined} />
    );
    const view = rtl.render(show('list'));
    const list = view.getByRole('listbox');
    rtl.fireEvent.keyDown(list, { key: 'End' });
    for (const mode of ['gallery', 'list'] as const) {
      view.rerender(show(mode));
      const last = await view.findByRole('option', { name: '/lib/dir-599/same.jpg' });
      assert.equal(last.getAttribute('aria-selected'), 'true');
      assert.equal(last.getAttribute('aria-posinset'), mode === 'gallery' ? '300' : '600');
      assert.equal(list.getAttribute('aria-activedescendant'), last.id);
      assert.ok(view.getAllByRole('option').length < 25);
    }
  });
});
