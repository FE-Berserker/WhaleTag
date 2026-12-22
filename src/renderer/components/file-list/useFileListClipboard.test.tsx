import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  useFileListClipboard,
  nextPasteName,
  type UseFileListClipboardOptions,
} from './useFileListClipboard';

type TestingLibrary = typeof import('@testing-library/react');
type Clipboard = ReturnType<typeof useFileListClipboard>;
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

function entry(name: string, parent = '/root'): DirEntry {
  return {
    name,
    path: `${parent}/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: name.includes('.') ? name.split('.').pop() ?? '' : '',
  };
}

function folder(name: string, parent = '/root'): DirEntry {
  return { ...entry(name, parent), isFile: false, isDirectory: true, extension: '' };
}

const A = entry('a.txt');
const writes: Array<{ source: string; name: string; destination: string }> = [];
const listCalls: string[] = [];
const notices: string[] = [];
let destinationEntries: DirEntry[] = [];
let ioError: Error | null = null;
let firstListBarrier: Promise<void> | null = null;

function Probe({ seen }: { seen: { current: Clipboard | null } }) {
  const options: UseFileListClipboardOptions = {
    io: {
      copyEntry: async (source, name, destination = '/root') => {
        writes.push({ source, name, destination });
        if (ioError) throw ioError;
        // Mirror the real filesystem so a queued second paste sees the first
        // paste's new entry when it asks for a fresh directory snapshot.
        destinationEntries = [...destinationEntries, entry(name, destination)];
      },
    },
    copySuffix: '- copy',
    showNotice: (message) => notices.push(message),
    listDirectory: async (path) => {
      listCalls.push(path);
      if (listCalls.length === 1 && firstListBarrier) await firstListBarrier;
      return destinationEntries;
    },
  };
  seen.current = useFileListClipboard(options);
  return null;
}

function mount() {
  const seen = { current: null as Clipboard | null };
  render(<Probe seen={seen} />);
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});

afterEach(() => {
  cleanup();
  writes.length = 0;
  listCalls.length = 0;
  notices.length = 0;
  destinationEntries = [];
  ioError = null;
  firstListBarrier = null;
});

after(() => cleanupDom?.());

describe('useFileListClipboard', () => {
  it('Copy only records the entry; Paste without a copied entry does no IO', async () => {
    const { current } = mount();
    assert.equal(current().clipboardEntry, null);
    await act(async () => {
      await current().pasteFromClipboard('/root');
    });
    assert.deepEqual(writes, []);
    assert.deepEqual(listCalls, []);

    act(() => current().copyToClipboard(A));
    assert.equal(current().clipboardEntry, A);
    assert.deepEqual(writes, []);
    assert.deepEqual(listCalls, []);
  });

  it('pastes into the same directory with a non-overwriting copy name', async () => {
    destinationEntries = [A];
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      await current().pasteFromClipboard('/root');
    });
    assert.deepEqual(listCalls, ['/root']);
    assert.deepEqual(writes, [
      { source: A.path, name: 'a - copy.txt', destination: '/root' },
    ]);
  });

  it('keeps the original name when pasting into another directory without a clash', async () => {
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, [
      { source: A.path, name: 'a.txt', destination: '/elsewhere' },
    ]);
  });

  it('increments the copy name when the destination already has both names', async () => {
    destinationEntries = [A, entry('a - copy.txt')];
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, [
      { source: A.path, name: 'a - copy (1).txt', destination: '/elsewhere' },
    ]);
    assert.equal(current().clipboardEntry, A, 'clipboard survives repeated paste');
  });

  it('treats dots in folder names as name characters, not file extensions', async () => {
    const source = folder('Project.v1');
    destinationEntries = [source, folder('Project.v1 - copy')];
    const { current } = mount();
    act(() => current().copyToClipboard(source));
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, [
      {
        source: source.path,
        name: 'Project.v1 - copy (1)',
        destination: '/elsewhere',
      },
    ]);
  });

  it('folds name case on case-insensitive filesystems', () => {
    assert.equal(
      nextPasteName(
        'a.txt',
        [entry('A.TXT'), entry('A - COPY.TXT')],
        '- copy',
        false,
        false,
        true
      ),
      'a - copy (1).txt'
    );
  });

  it('serializes rapid repeated pastes so each receives a fresh free name', async () => {
    destinationEntries = [A];
    let releaseFirstList!: () => void;
    firstListBarrier = new Promise<void>((resolve) => {
      releaseFirstList = resolve;
    });
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      const first = current().pasteFromClipboard('/root');
      const second = current().pasteFromClipboard('/root');
      await Promise.resolve();
      assert.deepEqual(listCalls, ['/root'], 'second paste waits for the first');
      releaseFirstList();
      await Promise.all([first, second]);
    });
    assert.deepEqual(
      writes.map((write) => write.name),
      ['a - copy.txt', 'a - copy (1).txt']
    );
  });

  it('surfaces paste failures and keeps the copied entry for a retry', async () => {
    ioError = new Error('disk full');
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(notices, ['disk full']);
    assert.equal(current().clipboardEntry, A);
  });
});
