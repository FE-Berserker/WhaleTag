import globalJsdom from 'global-jsdom';
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { DirEntry } from '../../../shared/ipc-types';
import type { ListCommands } from '../../hooks/useListCommands';
import type { FileListSelection } from './useFileListSelection';

const confirmed: string[][] = [];
const archives: string[][] = [];
let cleanupDom: () => void;

before(async () => {
  cleanupDom = globalJsdom();
  // ipc-api captures the bridge at import time. Never use a real file operation.
  Object.defineProperty(window, 'whale', { value: {
    confirmPermanentDelete: async (paths: string[]) => { confirmed.push(paths); return true; },
    openDirectoryDialog: async () => '/destination',
    zipEntries: async (paths: string[]) => { archives.push(paths); },
  } });
  await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } } });
});
after(() => cleanupDom());

it('excludes a selected document from gallery move, delete, confirmation, archive and invert', async () => {
  const { act, render } = await import('@testing-library/react');
  const { ConfirmDialogProvider } = await import('../ConfirmDialogProvider');
  const { useListCommands } = await import('../../hooks/useListCommands');
  const { useFileListSelection } = await import('./useFileListSelection');
  const { useVisibleEntries } = await import('./useVisibleEntries');
  const entries: DirEntry[] = ['01.png', '02.txt', '03.png'].map((name) => ({
    name, path: `/root/${name}`, isFile: true, isDirectory: false, size: 1,
    modified: '2026-01-01T00:00:00.000Z', extension: name.slice(3),
  }));
  const media = [entries[0].path, entries[2].path];
  const hidden = entries[1].path;
  const moved: string[] = [];
  const deleted: string[] = [];
  const noop = () => undefined;
  const done = async () => undefined;
  const factory = { create: done, available: false, canCreate: false };
  const tagsByName = new Map<string, string[]>();
  let selection!: FileListSelection;
  let commands!: ListCommands;
  let visible!: DirEntry[];
  function Probe() {
    const scope = useVisibleEntries({ entries, tagsByName, activeTag: null, gallery: true });
    visible = scope.visible;
    selection = useFileListSelection({
      visible, entryIndex: scope.entryIndex, currentDirectoryPath: '/root', ensureTrayVisible: noop,
    });
    commands = useListCommands({
      ...selection, currentDirectoryPath: '/root', deleteToTrash: false,
      moveEntry: async (path) => { moved.push(path); },
      deleteEntry: async (path) => { deleted.push(path); return 'permanent'; },
      refresh: done, refreshTree: noop, showNotice: noop, setPackageOpen: noop,
      setCreateKind: noop, setCreateWithTag: noop, createWithTag: null,
      createFolder: done, createFile: done, createTaggedEntry: done,
      newDrawio: factory, newExcalidraw: factory, save: done, saveMany: done,
      tagsByName, descByName: new Map(), normalize: (tags) => tags,
    });
    return null;
  }
  const view = render(<ConfirmDialogProvider><Probe /></ConfirmDialogProvider>);
  try {
    act(() => selection.setSelected(() => new Set([hidden])));
    await act(async () => commands.handleDeleteSelected());
    assert.deepEqual(confirmed, []);
    act(() => commands.handleInvertSelection(visible));
    assert.deepEqual([...selection.selectedPathsRef.current], [hidden, ...media]);
    await act(async () => commands.handleBulkMove());
    assert.deepEqual(moved, media);
    assert.deepEqual([...selection.selectedPathsRef.current], [hidden]);
    act(() => selection.selectAll());
    await act(async () => commands.handleDeleteSelected());
    assert.deepEqual(confirmed, [media]);
    assert.deepEqual(deleted, media);
    assert.deepEqual([...selection.selectedPathsRef.current], [hidden]);
    act(() => selection.selectAll());
    await act(async () => commands.handlePackageConfirm('review'));
    assert.deepEqual(archives, [media]);
  } finally {
    view.unmount();
  }
});
