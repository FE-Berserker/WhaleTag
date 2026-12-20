/**
 * Co-located tests for the dialog state + confirm handlers extracted from
 * `FileList.tsx` into `file-list/useFileListDialogs.ts` (P2 FileList split):
 * the rename / copy / create-with-tag / package targets, the H.23 P1-4 inline
 * rename, and the rule that a failed write is surfaced, never thrown.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  useFileListDialogs,
  type FileListDialogs,
} from './useFileListDialogs';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: '',
  };
}

const A = entry('a.txt');
const B = entry('b.txt');

const writes: Array<['rename' | 'copy', string, string]> = [];
const notices: Array<[string, string | undefined]> = [];
let ioError: Error | null = null;

function Probe({ seen }: { seen: { current: FileListDialogs | null } }) {
  seen.current = useFileListDialogs({
    io: {
      renameEntry: async (path, newName) => {
        writes.push(['rename', path, newName]);
        if (ioError) throw ioError;
      },
      copyEntry: async (path, newName) => {
        writes.push(['copy', path, newName]);
        if (ioError) throw ioError;
      },
    },
    showNotice: (text, severity) => notices.push([text, severity]),
  });
  return null;
}

function mount() {
  const seen = { current: null as FileListDialogs | null };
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
  notices.length = 0;
  ioError = null;
});
after(() => cleanupDom?.());

describe('useFileListDialogs', () => {
  it('starts with every dialog closed', () => {
    const { current } = mount();
    const dialogs = current();
    assert.equal(dialogs.renameTarget, null);
    assert.equal(dialogs.copyTarget, null);
    assert.equal(dialogs.packageOpen, false);
    assert.equal(dialogs.createKind, null);
    assert.equal(dialogs.createWithTag, null);
    assert.equal(dialogs.inlineRenameEntry, null);
  });

  it('renames the dialog target and closes the dialog before the write', async () => {
    const { current } = mount();
    act(() => current().setRenameTarget(A));
    assert.equal(current().renameTarget, A);
    await act(async () => {
      await current().handleRenameConfirm('renamed.txt');
    });
    assert.deepEqual(writes, [['rename', A.path, 'renamed.txt']]);
    assert.equal(current().renameTarget, null);
    assert.deepEqual(notices, []);
  });

  it('writes nothing when no rename target is set', async () => {
    const { current } = mount();
    await act(async () => {
      await current().handleRenameConfirm('x.txt');
    });
    assert.deepEqual(writes, []);
  });

  it('surfaces a failed rename and still closes the dialog', async () => {
    ioError = new Error('disk full');
    const { current } = mount();
    act(() => current().setRenameTarget(A));
    await act(async () => {
      await current().handleRenameConfirm('renamed.txt');
    });
    assert.deepEqual(notices, [['disk full', undefined]]);
    assert.equal(current().renameTarget, null);
  });

  it('copies the dialog target', async () => {
    const { current } = mount();
    act(() => current().setCopyTarget(B));
    await act(async () => {
      await current().handleCopyConfirm('copy of b.txt');
    });
    assert.deepEqual(writes, [['copy', B.path, 'copy of b.txt']]);
    assert.equal(current().copyTarget, null);
  });

  it('surfaces a failed copy', async () => {
    ioError = new Error('read-only');
    const { current } = mount();
    act(() => current().setCopyTarget(B));
    await act(async () => {
      await current().handleCopyConfirm('copy of b.txt');
    });
    assert.deepEqual(notices, [['read-only', undefined]]);
  });

  it('enters and leaves inline-rename mode without writing', () => {
    const { current } = mount();
    act(() => current().startInlineRename(A));
    assert.equal(current().inlineRenameEntry, A);
    act(() => current().cancelInlineRename());
    assert.equal(current().inlineRenameEntry, null);
    assert.deepEqual(writes, []);
  });

  it('commits an inline rename, skipping an empty or unchanged name', async () => {
    const { current } = mount();
    act(() => current().startInlineRename(A));
    await act(async () => {
      await current().commitInlineRename(A, A.name);
    });
    assert.equal(current().inlineRenameEntry, null);
    await act(async () => {
      await current().commitInlineRename(A, '');
    });
    assert.deepEqual(writes, []);

    act(() => current().startInlineRename(A));
    await act(async () => {
      await current().commitInlineRename(A, 'new.txt');
    });
    assert.deepEqual(writes, [['rename', A.path, 'new.txt']]);
    assert.equal(current().inlineRenameEntry, null);
    assert.deepEqual(notices, []);
  });

  it('surfaces a failed inline rename', async () => {
    ioError = new Error('name in use');
    const { current } = mount();
    act(() => current().startInlineRename(B));
    await act(async () => {
      await current().commitInlineRename(B, 'taken.txt');
    });
    assert.deepEqual(notices, [['name in use', undefined]]);
    assert.equal(current().inlineRenameEntry, null);
  });

  it('passes the plain dialog setters through', () => {
    const { current } = mount();
    act(() => current().setPackageOpen(true));
    act(() => current().setCreateKind('file'));
    act(() => current().setCreateWithTag({ kind: 'folder', tag: 'red' }));
    assert.equal(current().packageOpen, true);
    assert.equal(current().createKind, 'file');
    assert.deepEqual(current().createWithTag, { kind: 'folder', tag: 'red' });
  });
});
