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
let systemClipboard: UseFileListClipboardOptions['systemClipboard'];
const systemErrors: Array<{ operation: string; error: unknown }> = [];
const systemImports: Array<{ destDir: string; copied: number }> = [];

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
    systemClipboard,
    onSystemClipboardError: (operation, error) => {
      systemErrors.push({ operation, error });
    },
    onSystemClipboardImported: (destDir, outcome) => {
      systemImports.push({ destDir, copied: outcome.result.copied });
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
  systemClipboard = undefined;
  systemErrors.length = 0;
  systemImports.length = 0;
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

  it('copies every entry in a multi-selection and de-duplicates equal basenames', async () => {
    const otherA = entry('a.txt', '/other');
    const { current } = mount();
    act(() => current().copyToClipboard(A, [A, otherA]));
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, [
      { source: A.path, name: 'a.txt', destination: '/elsewhere' },
      { source: otherA.path, name: 'a - copy.txt', destination: '/elsewhere' },
    ]);
    assert.equal(current().clipboardEntry, A);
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

  it('writes the real path to Windows while retaining the local copy', async () => {
    const written: string[][] = [];
    systemClipboard = {
      writeFiles: async (paths) => {
        written.push(paths);
      },
      hasFiles: async () => true,
      importFiles: async () => ({ kind: 'empty' }),
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    assert.equal(current().clipboardEntry, A);
    assert.equal(current().hasSystemClipboardFiles, true);
    assert.deepEqual(written, [[A.path]]);
    assert.deepEqual(writes, [], 'Copy itself still performs no filesystem IO');
  });

  it('keeps a failed Windows copy usable through the app-local fallback', async () => {
    const failure = new Error('clipboard busy');
    let imports = 0;
    systemClipboard = {
      writeFiles: async () => {
        throw failure;
      },
      hasFiles: async () => false,
      importFiles: async () => {
        imports += 1;
        return { kind: 'empty' };
      },
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.equal(imports, 1, 'an empty OS result falls back to the local copy');
    assert.deepEqual(writes, [
      { source: A.path, name: 'a.txt', destination: '/elsewhere' },
    ]);
    assert.deepEqual(systemErrors, [{ operation: 'copy', error: failure }]);
    assert.equal(current().clipboardEntry, A);
  });

  it('honors an external Windows copy made after an own write failed', async () => {
    systemClipboard = {
      writeFiles: async () => {
        throw new Error('clipboard busy');
      },
      hasFiles: async () => true,
      importFiles: async () => ({
        kind: 'imported',
        sourceCount: 1,
        result: { copied: 1, errors: [], importedPaths: ['external.txt'] },
      }),
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(systemImports, [{ destDir: '/elsewhere', copied: 1 }]);
    assert.deepEqual(writes, [], 'the stale app-local entry must not win');
  });

  it('serializes rapid Copy gestures in gesture order', async () => {
    const B = entry('b.txt');
    const written: string[][] = [];
    let releaseFirst: (() => void) | undefined;
    systemClipboard = {
      writeFiles: (paths) => {
        written.push(paths);
        if (written.length === 1) {
          return new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return Promise.resolve();
      },
      hasFiles: async () => true,
      importFiles: async () => ({ kind: 'empty' }),
    };
    const { current } = mount();
    act(() => current().copyToClipboard(A));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => current().copyToClipboard(B));
    await act(async () => {
      await Promise.resolve();
    });
    assert.deepEqual(written, [[A.path]], 'B waits for A to finish');
    await act(async () => {
      releaseFirst?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.deepEqual(written, [[A.path], [B.path]]);
    assert.equal(current().clipboardEntry, B);
  });

  it('imports an external Windows file list without routing paths through React', async () => {
    systemClipboard = {
      writeFiles: async () => undefined,
      hasFiles: async () => true,
      importFiles: async (destDir, preferInternal) => {
        assert.equal(destDir, '/elsewhere');
        assert.equal(preferInternal, false);
        return {
          kind: 'imported',
          sourceCount: 2,
          result: { copied: 2, errors: [], importedPaths: ['a', 'b'] },
        };
      },
    };
    const { current } = mount();
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(systemImports, [{ destDir: '/elsewhere', copied: 2 }]);
    assert.deepEqual(writes, []);
    assert.deepEqual(listCalls, []);
  });

  it('uses the internal naming path only when main recognizes its own write', async () => {
    destinationEntries = [A];
    systemClipboard = {
      writeFiles: async () => undefined,
      hasFiles: async () => true,
      importFiles: async (_destDir, preferInternal) => {
        assert.equal(preferInternal, true);
        return { kind: 'internal' };
      },
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    await act(async () => {
      await current().pasteFromClipboard('/root');
    });
    assert.deepEqual(writes, [
      { source: A.path, name: 'a - copy.txt', destination: '/root' },
    ]);
    assert.deepEqual(systemImports, []);
  });

  it('reports a system read failure and retains the local paste fallback', async () => {
    const failure = new Error('external source disappeared');
    systemClipboard = {
      writeFiles: async () => undefined,
      hasFiles: async () => true,
      importFiles: async () => {
        throw failure;
      },
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, [
      { source: A.path, name: 'a.txt', destination: '/elsewhere' },
    ]);
    assert.deepEqual(systemErrors, [{ operation: 'paste', error: failure }]);
  });

  it('probes for the menu but still re-reads the source list at paste time', async () => {
    let imports = 0;
    systemClipboard = {
      writeFiles: async () => undefined,
      hasFiles: async () => true,
      importFiles: async () => {
        imports += 1;
        return { kind: 'empty' };
      },
    };
    const { current } = mount();
    assert.equal(current().hasSystemClipboardFiles, false);
    await act(async () => {
      await current().refreshSystemClipboard();
    });
    assert.equal(current().hasSystemClipboardFiles, true);
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.equal(imports, 1);
    assert.deepEqual(writes, []);
  });

  it('does not fall back to a stale local entry after external paste is cancelled', async () => {
    systemClipboard = {
      writeFiles: async () => undefined,
      hasFiles: async () => true,
      importFiles: async () => ({ kind: 'cancelled' }),
    };
    const { current } = mount();
    await act(async () => {
      current().copyToClipboard(A);
      await Promise.resolve();
    });
    await act(async () => {
      await current().pasteFromClipboard('/elsewhere');
    });
    assert.deepEqual(writes, []);
    assert.deepEqual(systemImports, []);
  });
});
