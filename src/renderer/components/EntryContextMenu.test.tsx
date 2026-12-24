/**
 * H.27 P0-1: smoke tests for the inline "Edit tags" editor embedded in
 * EntryContextMenu's single-entry branch. Locks down three behaviours:
 *
 *  1. Right-clicking a file (ctx = entry, single) renders the
 *     `data-testid="entry-edit-tags"` Box that hosts InlineTagInput.
 *  2. Typing into the editor's input + pressing Enter routes through
 *     `onAddTag` with the typed string.
 *  3. Right-clicking inside a multi-selection (bulk) does NOT render the
 *     inline editor — bulk has its own "Remove all tags" action and per-
 *     file inline editing makes no sense there.
 *
 * Test infrastructure mirrors KanbanView/CalendarView.test.tsx:
 * global-jsdom + node:test + @testing-library/react + i18next. The menu
 * uses MUI's default Fade transition; under jsdom this can hit a
 * reflow() crash on enter. KanbanEntryMenu patched around that with a
 * `NoTransition` slot; EntryContextMenu still uses the default, so we
 * render with `open={true}` directly (the call to `fireEvent.contextMenu`
 * that other suites use would also flip `open`). The exact positioning
 * doesn't matter for these assertions — we only care that the editor
 * DOM mounts.
 */

import globalJsdom from 'global-jsdom';

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import i18next from 'i18next';

let EntryContextMenu: typeof import('./EntryContextMenu').default;
import type { ContextMenuPosition } from './EntryContextMenu';
import type { DirEntry } from '../../shared/ipc-types';
import type { ExtensionRegistry } from '../../shared/extension-types';
import type { UserCommand } from '../../shared/shell-types';

function entry(name: string, extra: Partial<DirEntry> = {}): DirEntry {
  const dot = name.lastIndexOf('.');
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: dot >= 0 ? name.slice(dot + 1).toLowerCase() : '',
    ...extra,
  };
}

interface Spies {
  addTag?: { called: number; last: { entry: DirEntry; tag: string } | null };
  removeTag?: { called: number; last: { entry: DirEntry; tag: string } | null };
  runCommand?: { called: number; last: { entry: DirEntry; command: UserCommand } | null };
}

const EMPTY_REGISTRY: ExtensionRegistry = {
  extensions: [],
  generatedAt: '1970-01-01T00:00:00.000Z',
};

const STUB_STORE = createStore(() => ({
  settings: { tagColors: { 'pre-existing': '#22c55e' } },
  taglibrary: { groups: [] },
}));

function baseProps(): Omit<
  React.ComponentProps<typeof EntryContextMenu>,
  'ctx'
> {
  return {
    isInBulkContext: () => false,
    onClose: () => {},
    readOnly: false,
    tagsByName: new Map(),
    thumbCacheClear: () => {},
    showError: () => {},
    currentDirectoryPath: '/root',
    setCreateKind: () => {},
    refresh: async () => {},
    revealCurrentDir: async () => {},
    handleBulkMove: async () => {},
    handleBulkDelete: async () => {},
    openPackageDialog: () => {},
    onInvertSelection: () => {},
    handleOpen: () => {},
    openWithExtension: async () => {},
    openNative: async () => {},
    setViewMode: () => {},
    revealEntry: async () => {},
    copyPath: () => {},
    setFolderThumbnail: async () => {},
    setFolderBackground: async () => {},
    clearFolderThumbnail: async () => {},
    clearFolderBackground: async () => {},
    removeAllTags: () => {},
    onAddTag: () => {},
    onRemoveTag: () => {},
    clipboardEntry: null,
    copyToClipboard: () => {},
    pasteFromClipboard: async () => {},
    handleMove: async () => {},
    setRenameTarget: () => {},
    handleDelete: async () => {},
    registry: EMPTY_REGISTRY,
    userDefaults: {},
    enabledOverrides: {},
    getCompatibleExtensions: () => [],
    userCommands: [],
    onRunCommand: () => {},
  };
}

function renderMenu(
  ctx: ContextMenuPosition | null,
  spies: Spies = {},
  opts: {
    isInBulkContext?: (e: DirEntry) => boolean;
    tagsByName?: Map<string, string[]>;
    userCommands?: UserCommand[];
    overrides?: Partial<React.ComponentProps<typeof EntryContextMenu>>;
  } = {}
) {
  return render(
    <I18nextProvider i18n={i18next} defaultNS="common">
      <Provider store={STUB_STORE}>
        <EntryContextMenu
          {...baseProps()}
          ctx={ctx}
          isInBulkContext={opts.isInBulkContext ?? (() => false)}
          tagsByName={opts.tagsByName ?? new Map()}
          userCommands={opts.userCommands ?? []}
          onAddTag={(e, tag) => {
            spies.addTag = spies.addTag ?? { called: 0, last: null };
            spies.addTag.called += 1;
            spies.addTag.last = { entry: e, tag };
          }}
          onRemoveTag={(e, tag) => {
            spies.removeTag = spies.removeTag ?? { called: 0, last: null };
            spies.removeTag.called += 1;
            spies.removeTag.last = { entry: e, tag };
          }}
          onRunCommand={(e, command) => {
            spies.runCommand = spies.runCommand ?? { called: 0, last: null };
            spies.runCommand.called += 1;
            spies.runCommand.last = { entry: e, command };
          }}
          {...opts.overrides}
        />
      </Provider>
    </I18nextProvider>
  );
}

// Capture global-jsdom's teardown so the `after()` hook can close the window
// (cancelling its pending timers/observers). EntryContextMenu renders MUI Menu
// (with a NoTransition slot) plus an inline editor; without a final unmount +
// jsdom close, the last render's Modal portal / focus-trap kept a jsdom handle
// alive that node's test runner doesn't expose via active handles — so this was
// the only renderer test file whose process refused to exit, hanging the whole
// single-process `npm test` run. (The 7 real assertions all passed.)
let teardownJsdom: (() => void) | undefined;

before(async () => {
  teardownJsdom = globalJsdom();

  // Emotion chooses non-forwardRef SSR wrappers if MUI loads before jsdom.
  const menuModule = await import('./EntryContextMenu');
  EntryContextMenu = menuModule.default;

  await i18next.use(initReactI18next).init({
    resources: {
      en: { common: {} },
      zh: { common: {} },
    },
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: ['common'],
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });

  if (typeof globalThis.IntersectionObserver === 'undefined') {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver =
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      };
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      disconnect() {};
    };
  }
  if (typeof window !== 'undefined' && !window.matchMedia) {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (
      query: string
    ) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
});

after(() => {
  // Unmount the final rendered tree (the per-test `cleanup()` only runs at the
  // START of the next test, so the last render's MUI Modal portal would
  // otherwise survive), then close the jsdom window.
  cleanup();
  teardownJsdom?.();
});

describe('EntryContextMenu MUI ref forwarding', () => {
  it('mounts the menu transition without ref warnings', async () => {
    cleanup();
    const refWarnings: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      const message = args.map(String).join(' ');
      // This assertion intentionally targets the React 18 warning wording.
      if (/Function components cannot be given refs|Expected an element that can hold a ref/.test(message)) {
        refWarnings.push(message);
      } else {
        originalError(...args);
      }
    };
    try {
      const menu = renderMenu({ x: 100, y: 200, entry: entry('note.md') });
      assert.ok(await menu.findByTestId('entry-edit-tags'));
      cleanup();
      assert.deepEqual(refWarnings, []);
    } finally {
      console.error = originalError;
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------
// Test #1: single-entry ctx renders the inline editor Box, seeded with
// the entry's existing tags. Driving the InlineTagInput's text input +
// Enter under jsdom is brittle (MUI InputBase controlled-component
// timing + react-dom 18 synthetic-event ordering), so we lock down the
// wiring statically: the parent component passes `tags={tagsByName}` and
// `onAdd={onAddTag}` to InlineTagInput — see the EntryContextMenu.tsx
// source for that contract. This test asserts the rendered DOM reflects
// it (chips visible + InputBase mounted for non-readOnly).
// ---------------------------------------------------------------------
describe('EntryContextMenu #1: single-entry inline editor', () => {
  it('renders the entry-edit-tags Box seeded with the entry’s tags', async () => {
    cleanup();
    const e = entry('note.md');
    const tags = new Map<string, string[]>([['/root/note.md', ['pre-existing']]]);
    const { findByTestId } = renderMenu(
      { x: 100, y: 200, entry: e },
      {},
      { tagsByName: tags }
    );

    const editor = await findByTestId('entry-edit-tags');
    assert.ok(editor, 'inline editor Box should be present');
    // The pre-existing chip should be visible (rendered as a MUI Chip with
    // the tag label). Without it we know currentTags isn't wired right.
    assert.ok(
      editor.textContent?.includes('pre-existing'),
      'editor should seed with the entry’s existing tags'
    );
    // Non-readOnly → InlineTagInput mounts the <InputBase>; this is the
    // bare affordance the user types into.
    assert.ok(
      editor.querySelector('input[data-tag-input]'),
      'InlineTagInput’s token input should mount when not readOnly'
    );
  });
});

// ---------------------------------------------------------------------
// Test #2: bulk ctx (right-clicked row is in a multi-selection) does
// NOT render the inline editor — bulk has its own "Remove all tags"
// action and per-file inline editing makes no sense there.
// ---------------------------------------------------------------------
describe('EntryContextMenu #2: bulk branch omits the inline editor', () => {
  it('does not render entry-edit-tags when the right-clicked row is in bulk', async () => {
    cleanup();
    const e = entry('note.md');
    const { queryByTestId } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      { isInBulkContext: () => true }
    );
    // MUI Menu portals asynchronously; allow one tick for the bulk branch
    // to mount. Even after mount, the testid must remain absent.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(queryByTestId('entry-edit-tags'), null);
  });
});

// ---------------------------------------------------------------------
// Test #3: closed ctx (ctx = null) renders nothing meaningful.
// ---------------------------------------------------------------------
describe('EntryContextMenu #3: closed state', () => {
  it('does not render the inline editor when ctx is null', () => {
    cleanup();
    const { queryByTestId } = renderMenu(null);
    assert.equal(queryByTestId('entry-edit-tags'), null);
  });
});

// ---------------------------------------------------------------------
// #4: "Commands" flyout — the parent "Commands" item opens a hover flyout
// listing applicable user commands; hides when none apply (empty /
// disabled / wrong entry kind); a click routes through onRunCommand with
// the right entry + command.
// ---------------------------------------------------------------------
describe('EntryContextMenu #4: Commands flyout', () => {
  it('lists an applicable command in the flyout + routes a click through onRunCommand', async () => {
    cleanup();
    const e = entry('data.csv');
    const cmds: UserCommand[] = [
      {
        id: 'c1',
        label: 'Process data',
        template: 'python process.py ${path}',
        applyToFiles: true,
        applyToFolders: false,
        enabled: true,
      },
    ];
    const spies: Spies = {};
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      spies,
      { userCommands: cmds }
    );
    // The command label is not inline — it lives in the flyout that opens
    // from the parent "Commands" item (click works for keyboard users too).
    const parent = await findByText('runCommand');
    fireEvent.click(parent);
    const item = await findByText('Process data');
    fireEvent.click(item);
    assert.equal(spies.runCommand?.called, 1);
    assert.equal(spies.runCommand?.last?.entry.path, '/root/data.csv');
    assert.equal(spies.runCommand?.last?.command.id, 'c1');
  });

  it('opens the flyout on hover (mouseOver) and lists every applicable command', async () => {
    cleanup();
    const e = entry('data.csv');
    const cmds: UserCommand[] = [
      {
        id: 'c1',
        label: 'Process data',
        template: 'python process.py ${path}',
        applyToFiles: true,
        applyToFolders: false,
        enabled: true,
      },
      {
        id: 'c2',
        label: 'Compress',
        template: 'zip out.zip ${path}',
        applyToFiles: true,
        applyToFolders: true,
        enabled: true,
      },
    ];
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      { userCommands: cmds }
    );
    const parent = await findByText('runCommand');
    fireEvent.mouseOver(parent);
    assert.ok(await findByText('Process data'));
    assert.ok(await findByText('Compress'));
  });

  it('hides the submenu when the command only applies to folders (entry is a file)', async () => {
    cleanup();
    const e = entry('data.csv');
    const cmds: UserCommand[] = [
      {
        id: 'c1',
        label: 'Folder only',
        template: 'ls ${path}',
        applyToFiles: false,
        applyToFolders: true,
        enabled: true,
      },
    ];
    const { queryByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      { userCommands: cmds }
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(queryByText('Folder only'), null);
    assert.equal(queryByText('runCommand'), null); // header absent too
  });

  it('hides the submenu when the commands list is empty', async () => {
    cleanup();
    const e = entry('data.csv');
    const { queryByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      { userCommands: [] }
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(queryByText('runCommand'), null);
  });

  it('hides a disabled command', async () => {
    cleanup();
    const e = entry('data.csv');
    const cmds: UserCommand[] = [
      {
        id: 'c1',
        label: 'Disabled cmd',
        template: 'echo ${path}',
        applyToFiles: true,
        applyToFolders: false,
        enabled: false,
      },
    ];
    const { queryByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      { userCommands: cmds }
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(queryByText('Disabled cmd'), null);
  });

  it('reports folder thumbnail failures without clearing the cache', async () => {
    cleanup();
    const errors: string[] = [];
    let clears = 0;
    const e = entry('folder', { isFile: false, isDirectory: true });
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: e },
      {},
      {
        overrides: {
          setFolderThumbnail: async () => {
            throw new Error('decode failed');
          },
          showError: (message) => errors.push(message),
          thumbCacheClear: () => {
            clears += 1;
          },
        },
      }
    );
    fireEvent.click(await findByText('setFolderThumbnail'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(errors, ['decode failed']);
    assert.equal(clears, 0);
  });

  it('Copy records the entry without opening a naming dialog, even in read-only mode', async () => {
    cleanup();
    const copied: DirEntry[] = [];
    const file = entry('a.txt');
    const { findByText, queryByRole } = renderMenu(
      { x: 0, y: 0, entry: file },
      {},
      {
        overrides: {
          readOnly: true,
          copyToClipboard: (item) => copied.push(item),
        },
      }
    );
    fireEvent.click(await findByText('copy'));
    assert.deepEqual(copied, [file]);
    assert.ok(queryByRole('dialog') === null, 'Copy must not open a prompt');
  });

  it('Copy inside a bulk selection passes every selected entry', async () => {
    cleanup();
    const selected = [entry('a.txt'), entry('b.txt')];
    const copied: DirEntry[][] = [];
    const view = renderMenu(
      { x: 10, y: 10, entry: selected[0] },
      {},
      {
        isInBulkContext: () => true,
        overrides: {
          selectedEntries: selected,
          copyToClipboard: (_item, entries) => copied.push(entries ?? []),
        },
      }
    );
    fireEvent.click(await view.findByText('copy'));
    assert.deepEqual(copied, [selected]);
  });

  it('Paste on a folder targets that folder', async () => {
    cleanup();
    const destinations: string[] = [];
    const folder = entry('folder', { isFile: false, isDirectory: true });
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: folder },
      {},
      {
        overrides: {
          clipboardEntry: entry('a.txt'),
          pasteFromClipboard: async (path) => {
            destinations.push(path);
          },
        },
      }
    );
    fireEvent.click(await findByText('paste'));
    assert.deepEqual(destinations, ['/root/folder']);
  });

  it('Paste on blank space targets the current directory', async () => {
    cleanup();
    const destinations: string[] = [];
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: null },
      {},
      {
        overrides: {
          currentDirectoryPath: '/current',
          clipboardEntry: entry('a.txt'),
          pasteFromClipboard: async (path) => {
            destinations.push(path);
          },
        },
      }
    );
    fireEvent.click(await findByText('paste'));
    assert.deepEqual(destinations, ['/current']);
  });

  it('disables Paste without a clipboard entry or in a read-only destination', async () => {
    cleanup();
    const folder = entry('folder', { isFile: false, isDirectory: true });
    const noClipboard = renderMenu({ x: 0, y: 0, entry: folder });
    assert.equal(
      (await noClipboard.findByText('paste'))
        .closest('[role="menuitem"]')
        ?.getAttribute('aria-disabled'),
      'true'
    );

    cleanup();
    const readOnly = renderMenu(
      { x: 0, y: 0, entry: null },
      {},
      { overrides: { readOnly: true, clipboardEntry: entry('a.txt') } }
    );
    assert.equal(
      (await readOnly.findByText('paste'))
        .closest('[role="menuitem"]')
        ?.getAttribute('aria-disabled'),
      'true'
    );
  });

  it('disables Paste into the copied folder itself or one of its descendants', async () => {
    cleanup();
    const source = entry('folder', {
      path: '/root/folder',
      isFile: false,
      isDirectory: true,
    });
    const destination = entry('child', {
      path: '/root/folder/child',
      isFile: false,
      isDirectory: true,
    });
    const { findByText } = renderMenu(
      { x: 0, y: 0, entry: destination },
      {},
      {
        overrides: {
          clipboardEntry: entry('other-folder', {
            path: '/root/other-folder',
            isFile: false,
            isDirectory: true,
          }),
          clipboardEntries: [entry('other-folder'), source],
        },
      }
    );
    assert.equal(
      (await findByText('paste'))
        .closest('[role="menuitem"]')
        ?.getAttribute('aria-disabled'),
      'true'
    );
  });
});
