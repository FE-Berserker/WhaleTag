import globalJsdom from 'global-jsdom';

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import path from 'node:path';

import type { WhaleLocation } from '../../../shared/ipc-types';

type Rtl = typeof import('@testing-library/react');
type Options = import('./useDirectoryTreeActions').DirectoryTreeActionsOptions;
type Calls = string[];

/** The tree stands in `C:\whale` (the separator of the host). */
const ROOT = ['C:', 'whale'].join(path.sep);
const p = (...parts: string[]) => [ROOT, ...parts].join(path.sep);
const PHOTOS = p('photos');
const PICTURES = p('pictures');

/** What the main process is asked, in order, and how it answers. */
let calls: Calls;
let zipFails: boolean;
let trashAvailable: boolean;
let permanentOk: boolean;
let renameFails: boolean;
let metadataSynced: boolean;
let createFails: boolean;
let deleteFails: boolean;
let confirmAnswer: boolean;

const ipcApi = {
  zipDirectory: async (dir: string) => {
    calls.push(`zip:${dir}`);
    if (zipFails) throw new Error('disk full');
  },
  trashAvailable: async (paths: string[]) => {
    calls.push(`trashAvailable:${paths.join(',')}`);
    return trashAvailable;
  },
  confirmPermanentDelete: async (paths: string[]) => {
    calls.push(`confirmPermanent:${paths.join(',')}`);
    return permanentOk;
  },
  parentDir: async (dir: string) => {
    calls.push(`parentDir:${dir}`);
    return path.dirname(dir);
  },
  rename: async (from: string, to: string) => {
    calls.push(`rename:${from}->${to}`);
    if (renameFails) throw new Error('name in use');
    return { metadataSynced };
  },
};

function stubClipboard(outcome: 'ok' | 'reject' | 'none') {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value:
      outcome === 'none'
        ? undefined
        : {
            writeText: (text: string) => {
              calls.push(`clipboard:${text}`);
              return outcome === 'ok'
                ? Promise.resolve()
                : Promise.reject(new Error('denied'));
            },
          },
  });
}

let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let i18next: typeof import('i18next').default;
let useDirectoryTreeActions: typeof import('./useDirectoryTreeActions').useDirectoryTreeActions;

function location(at = ROOT): WhaleLocation {
  return { path: at, isReadOnly: false } as unknown as WhaleLocation;
}

function options(overrides: Partial<Options> = {}): Options {
  const opts: Options = {
    t: i18next.t,
    currentLocation: location(),
    currentDirectoryPath: PHOTOS,
    navigateTo: (dir) => {
      calls.push(`navigate:${dir}`);
    },
    createFolder: async (name, parentDir) => {
      calls.push(`createFolder:${name}@${parentDir}`);
      if (createFails) throw new Error('not allowed');
    },
    createFile: async (name, content, parentDir) => {
      calls.push(`createFile:${name}(${content})@${parentDir}`);
    },
    deleteEntry: async (target, deleteOptions) => {
      calls.push(`delete:${target}:${deleteOptions?.permanent ? 'permanent' : 'trash'}`);
      if (deleteFails) throw new Error('in use');
    },
    deleteToTrash: true,
    refresh: async () => {
      calls.push('refresh');
    },
    reloadChildren: (dir) => {
      calls.push(`reload:${dir}`);
    },
    relocate: (from, to) => {
      calls.push(`relocate:${from}->${to}`);
    },
    confirm: async (req) => {
      calls.push(`confirm:${req.message}|${req.confirmLabel}|${req.danger}`);
      return confirmAnswer;
    },
    createKind: null,
    setCreateKind: (next) => {
      calls.push(`createKind:${next ? next.kind : 'null'}`);
    },
    renameTarget: null,
    setRenameTarget: (next) => {
      calls.push(`renameTarget:${next ?? 'null'}`);
    },
    closeEntryMenu: () => {
      calls.push('closeMenu');
    },
    ...overrides,
  };
  return opts;
}

before(async () => {
  cleanupDom = globalJsdom();
  rtl = await import('@testing-library/react');
  i18next = (await import('i18next')).default;
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          transferMetadataFailed: 'Check {{name}}',
          clipboardUnavailable: 'Clipboard unavailable',
          copyPathDone: 'Path copied',
          confirmDeleteTrash: 'Move {{name}} to the trash?',
          delete: 'Delete',
        },
      },
    },
  });
  // The hook talks to the main process through one imported object: put the
  // stub in its place before the hook module is loaded.
  const injector = (
    await import('../../test-support/module-cache')
  ).createModuleInjector(createRequire(__filename));
  injector.inject('-/services/ipc-api', { ipcApi });
  ({ useDirectoryTreeActions } = await import('./useDirectoryTreeActions'));
});

beforeEach(() => {
  calls = [];
  zipFails = false;
  trashAvailable = true;
  permanentOk = false;
  renameFails = false;
  metadataSynced = true;
  createFails = false;
  deleteFails = false;
  confirmAnswer = false;
  stubClipboard('ok');
});

afterEach(() => rtl.cleanup());
after(() => cleanupDom?.());

describe('handleCopyPath', () => {
  it('closes the entry menu first, copies, and reports the success', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    rtl.act(() => result.current.handleCopyPath(PHOTOS));
    await rtl.act(async () => {});
    assert.deepEqual(calls, ['closeMenu', `clipboard:${PHOTOS}`]);
    assert.deepEqual(result.current.notice, { kind: 'success', msg: 'Path copied' });
  });

  it('reports a clipboard that refuses', async () => {
    stubClipboard('reject');
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    rtl.act(() => result.current.handleCopyPath(PHOTOS));
    await rtl.act(async () => {});
    assert.deepEqual(result.current.notice, {
      kind: 'error',
      msg: 'Clipboard unavailable',
    });
  });

  it('reports a missing clipboard without throwing', () => {
    stubClipboard('none');
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    rtl.act(() => result.current.handleCopyPath(PHOTOS));
    assert.deepEqual(calls, ['closeMenu']);
    assert.deepEqual(result.current.notice, {
      kind: 'error',
      msg: 'Clipboard unavailable',
    });
  });
});

describe('handlePackage', () => {
  it('zips the folder, reloads its parent in the tree and refreshes the list, in that order', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handlePackage(p('photos', '2024'));
    });
    assert.deepEqual(calls, [`zip:${p('photos', '2024')}`, `reload:${PHOTOS}`, 'refresh']);
    assert.equal(result.current.notice, null);
  });

  it('reports a failed zip and reloads nothing', async () => {
    zipFails = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handlePackage(PHOTOS);
    });
    assert.deepEqual(calls, [`zip:${PHOTOS}`]);
    assert.deepEqual(result.current.notice, { kind: 'error', msg: 'disk full' });
  });
});

describe('handleDelete', () => {
  it('refuses the location root, and works nowhere without a location', async () => {
    const atRoot = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: null }))
    );
    await rtl.act(async () => {
      await atRoot.result.current.handleDelete(ROOT);
    });
    assert.deepEqual(calls, []);

    const nowhere = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ currentLocation: null }))
    );
    await rtl.act(async () => {
      await nowhere.result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, []);
    assert.equal(nowhere.result.current.notice, null);
  });

  it('moves to the trash only after the in-app confirm', async () => {
    confirmAnswer = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, [
      `trashAvailable:${PHOTOS}`,
      'confirm:Move photos to the trash?|Delete|true',
      `parentDir:${PHOTOS}`,
      `navigate:${ROOT}`,
      `delete:${PHOTOS}:trash`,
      `reload:${ROOT}`,
    ]);
    assert.equal(result.current.notice, null);
  });

  it('stops when the confirm is declined', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, [
      `trashAvailable:${PHOTOS}`,
      'confirm:Move photos to the trash?|Delete|true',
    ]);
  });

  it('asks the main process to confirm a permanent delete when the trash is not used', async () => {
    permanentOk = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ deleteToTrash: false }))
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, [
      `confirmPermanent:${PHOTOS}`,
      `parentDir:${PHOTOS}`,
      `navigate:${ROOT}`,
      `delete:${PHOTOS}:permanent`,
      `reload:${ROOT}`,
    ]);
  });

  it('asks the same when the trash cannot take the folder', async () => {
    trashAvailable = false;
    permanentOk = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, [
      `trashAvailable:${PHOTOS}`,
      `confirmPermanent:${PHOTOS}`,
      `parentDir:${PHOTOS}`,
      `navigate:${ROOT}`,
      `delete:${PHOTOS}:permanent`,
      `reload:${ROOT}`,
    ]);
  });

  it('stops when the main process does not get the consent for a permanent delete', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ deleteToTrash: false }))
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(calls, [`confirmPermanent:${PHOTOS}`]);
  });

  it('moves the file list up before deleting the folder it stands in', async () => {
    confirmAnswer = true;
    const inside = p('photos', '2024');
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ currentDirectoryPath: p('photos', '2024', 'raw') }))
    );
    await rtl.act(async () => {
      await result.current.handleDelete(inside);
    });
    assert.deepEqual(calls, [
      `trashAvailable:${inside}`,
      'confirm:Move 2024 to the trash?|Delete|true',
      `parentDir:${inside}`,
      `navigate:${PHOTOS}`,
      `delete:${inside}:trash`,
      `reload:${PHOTOS}`,
    ]);
  });

  it('leaves the file list where it is for a folder elsewhere', async () => {
    confirmAnswer = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handleDelete(p('videos'));
    });
    assert.ok(!calls.some((call) => call.startsWith('navigate:')), 'no navigation');
  });

  it('reports a failed delete and does not reload', async () => {
    confirmAnswer = true;
    deleteFails = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options())
    );
    await rtl.act(async () => {
      await result.current.handleDelete(PHOTOS);
    });
    assert.deepEqual(result.current.notice, { kind: 'error', msg: 'in use' });
    assert.ok(!calls.some((call) => call.startsWith('reload:')), 'no reload');
  });
});

describe('handleRenameConfirm', () => {
  it('closes the prompt first and does nothing for the location root, or for the same name', async () => {
    const atRoot = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: ROOT }))
    );
    await rtl.act(async () => {
      await atRoot.result.current.handleRenameConfirm('whale');
    });
    assert.deepEqual(calls, ['renameTarget:null']);

    calls = [];
    const sameName = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: PHOTOS }))
    );
    await rtl.act(async () => {
      await sameName.result.current.handleRenameConfirm('photos');
    });
    assert.deepEqual(calls, ['renameTarget:null']);
  });

  it('renames in the folder\u2019s own parent, follows it with the file list, moves the expansion state and reloads', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(
        options({ renameTarget: PHOTOS, currentDirectoryPath: p('photos', '2024', 'raw') })
      )
    );
    await rtl.act(async () => {
      await result.current.handleRenameConfirm('pictures');
    });
    assert.deepEqual(calls, [
      'renameTarget:null',
      `parentDir:${PHOTOS}`,
      `rename:${PHOTOS}->${PICTURES}`,
      `navigate:${p('pictures', '2024', 'raw')}`,
      `relocate:${PHOTOS}->${PICTURES}`,
      `reload:${ROOT}`,
    ]);
    assert.equal(result.current.notice, null);
  });

  it('follows the rename with the list when it stands in the folder itself', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: PHOTOS }))
    );
    await rtl.act(async () => {
      await result.current.handleRenameConfirm('pictures');
    });
    assert.deepEqual(calls, [
      'renameTarget:null',
      `parentDir:${PHOTOS}`,
      `rename:${PHOTOS}->${PICTURES}`,
      `navigate:${PICTURES}`,
      `relocate:${PHOTOS}->${PICTURES}`,
      `reload:${ROOT}`,
    ]);
  });

  it('leaves the file list where it is when the renamed folder is elsewhere', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: p('videos') }))
    );
    await rtl.act(async () => {
      await result.current.handleRenameConfirm('films');
    });
    assert.ok(!calls.some((call) => call.startsWith('navigate:')), 'no navigation');
    assert.deepEqual(calls, [
      'renameTarget:null',
      `parentDir:${p('videos')}`,
      `rename:${p('videos')}->${p('films')}`,
      `relocate:${p('videos')}->${p('films')}`,
      `reload:${ROOT}`,
    ]);
  });

  it('reports a metadata warning but follows the renamed folder and reloads', async (t) => {
    const { subscribeAppNotices } = await import('-/services/app-notice');
    const warnings: string[] = [];
    t.after(subscribeAppNotices((notice) => warnings.push(notice.severity + ' ' + notice.message)));
    metadataSynced = false;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: PHOTOS }))
    );
    await rtl.act(async () => {
      await result.current.handleRenameConfirm('pictures');
    });
    assert.deepEqual(warnings, ['warning Check pictures']);
    assert.ok(calls.includes('navigate:' + PICTURES));
    assert.ok(calls.includes('reload:' + ROOT));
  });

  it('reports a failed rename and reloads nothing', async () => {
    renameFails = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(options({ renameTarget: PHOTOS }))
    );
    await rtl.act(async () => {
      await result.current.handleRenameConfirm('pictures');
    });
    assert.deepEqual(result.current.notice, { kind: 'error', msg: 'name in use' });
    assert.ok(!calls.some((call) => call.startsWith('reload:')), 'no reload');
  });
});

describe('handleCreate', () => {
  it('closes the prompt first, then creates a folder inside the asked-for parent', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(
        options({ createKind: { kind: 'folder', parent: PHOTOS } })
      )
    );
    await rtl.act(async () => {
      await result.current.handleCreate('2026');
    });
    assert.deepEqual(calls, ['createKind:null', `createFolder:2026@${PHOTOS}`]);
    assert.equal(result.current.notice, null);
  });

  it('creates a file the same way, without content', async () => {
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(
        options({ createKind: { kind: 'file', parent: PHOTOS } })
      )
    );
    await rtl.act(async () => {
      await result.current.handleCreate('notes.md');
    });
    assert.deepEqual(calls, ['createKind:null', `createFile:notes.md()@${PHOTOS}`]);
  });

  it('does nothing without a request, or without a name', async () => {
    const noRequest = rtl.renderHook(() => useDirectoryTreeActions(options()));
    await rtl.act(async () => {
      await noRequest.result.current.handleCreate('2026');
    });
    assert.deepEqual(calls, ['createKind:null']);

    calls = [];
    const noName = rtl.renderHook(() =>
      useDirectoryTreeActions(
        options({ createKind: { kind: 'folder', parent: PHOTOS } })
      )
    );
    await rtl.act(async () => {
      await noName.result.current.handleCreate('');
    });
    assert.deepEqual(calls, ['createKind:null']);
  });

  it('reports a failed create', async () => {
    createFails = true;
    const { result } = rtl.renderHook(() =>
      useDirectoryTreeActions(
        options({ createKind: { kind: 'folder', parent: PHOTOS } })
      )
    );
    await rtl.act(async () => {
      await result.current.handleCreate('2026');
    });
    assert.deepEqual(result.current.notice, { kind: 'error', msg: 'not allowed' });
  });
});
