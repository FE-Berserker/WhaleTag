/**
 * Co-located tests for the open-entry dispatch + lightbox block extracted
 * from `FileList.tsx` into `file-list/useFileListOpenEntry.ts` (P2 FileList
 * split): folder → navigate, image → lightbox, anything else → the extension
 * registry with the OS default app as fallback; the `whale:open-lightbox`
 * window event; and the two stable playlists.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import type {
  ExtensionManifest,
  ExtensionRegistry,
} from '../../../shared/extension-types';
import {
  useFileListOpenEntry,
  type FileListOpenEntry,
} from './useFileListOpenEntry';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const PDF_VIEWER = {
  id: 'pdf-viewer',
  name: 'PDF',
  type: 'viewer',
  enabled: true,
  isDefault: true,
  fileTypes: ['pdf'],
} as unknown as ExtensionManifest;
const REGISTRY = { extensions: [PDF_VIEWER] } as unknown as ExtensionRegistry;

function entry(name: string, isDirectory = false): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: !isDirectory,
    isDirectory,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: isDirectory ? '' : (name.split('.')[1] ?? ''),
  };
}

const FOLDER = entry('docs', true);
const PHOTO = entry('photo.jpg');
const CLIP = entry('clip.mp4');
const DOC = entry('doc.pdf');
const NOTE = entry('note.txt');
const VISIBLE = [FOLDER, PHOTO, CLIP, DOC, NOTE];

const navigated: string[] = [];
const dispatches: Array<[DirEntry, ExtensionManifest]> = [];
const natives: string[] = [];
const notices: Array<[string, string | undefined]> = [];
let openError: Error | null = null;

interface ProbeOptions {
  registry?: ExtensionRegistry | null;
  enabledOverrides?: Record<string, boolean>;
}

interface ProbeProps extends ProbeOptions {
  seen: { current: FileListOpenEntry | null };
}

function Probe({
  registry = null,
  enabledOverrides = {},
  seen,
}: ProbeProps) {
  seen.current = useFileListOpenEntry({
    visible: VISIBLE,
    navigateTo: (dir) => navigated.push(dir),
    extension: {
      openWithExtension: async (opened, manifest) => {
        dispatches.push([opened, manifest]);
        if (openError) throw openError;
      },
      registry,
      userDefaults: {},
      enabledOverrides,
    },
    openNative: async (path) => {
      natives.push(path);
      if (openError) throw openError;
    },
    showNotice: (text, severity) => notices.push([text, severity]),
  });
  return null;
}

function mount(props: ProbeOptions = {}) {
  const seen = { current: null as FileListOpenEntry | null };
  render(<Probe {...props} seen={seen} />);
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
  navigated.length = 0;
  dispatches.length = 0;
  natives.length = 0;
  notices.length = 0;
  openError = null;
});
after(() => cleanupDom?.());

describe('useFileListOpenEntry', () => {
  it('navigates into a folder', () => {
    const { current } = mount();
    act(() => current().handleOpen(FOLDER));
    assert.deepEqual(navigated, [FOLDER.path]);
    assert.equal(current().lightboxEntry, null);
    assert.deepEqual(dispatches, []);
    assert.deepEqual(natives, []);
  });

  it('opens an image in the lightbox without consulting the registry', () => {
    const { current } = mount({ registry: REGISTRY });
    act(() => current().handleOpen(PHOTO));
    assert.equal(current().lightboxEntry, PHOTO);
    assert.deepEqual(current().lightboxFallbackPlaylist, [PHOTO]);
    assert.deepEqual(dispatches, []);
    assert.deepEqual(natives, []);
  });

  it('opens a file through the extension that claims its type', () => {
    const { current } = mount({ registry: REGISTRY });
    act(() => current().handleOpen(DOC));
    assert.deepEqual(dispatches, [[DOC, PDF_VIEWER]]);
    assert.deepEqual(natives, []);
    assert.equal(current().lightboxEntry, null);
  });

  it('falls back to the OS default app when no enabled extension claims the type', () => {
    mount().current().handleOpen(DOC);
    mount({ registry: REGISTRY }).current().handleOpen(NOTE);
    mount({ registry: REGISTRY, enabledOverrides: { 'pdf-viewer': false } }).current().handleOpen(DOC);
    assert.deepEqual(natives, [DOC.path, NOTE.path, DOC.path]);
    assert.deepEqual(dispatches, []);
  });

  it('surfaces a failed open instead of throwing', async () => {
    openError = new Error('no handler');
    const { current } = mount({ registry: REGISTRY });
    act(() => current().handleOpen(DOC));
    await act(async () => undefined);
    assert.deepEqual(notices, [['no handler', undefined]]);
  });

  it('builds the playlist from the media files of the visible list only', () => {
    const { current } = mount();
    assert.deepEqual(current().lightboxPlaylist, [PHOTO, CLIP]);
    assert.deepEqual(current().lightboxFallbackPlaylist, []);
    // Only images open in the lightbox from `handleOpen`; a video takes the
    // same road as every other file (extension, then the OS default app).
    act(() => current().handleOpen(CLIP));
    assert.equal(current().lightboxEntry, null);
    assert.deepEqual(natives, [CLIP.path]);
    act(() => current().handleOpen(PHOTO));
    assert.deepEqual(current().lightboxFallbackPlaylist, [PHOTO]);
  });

  it('opens the lightbox on the whale:open-lightbox window event, files only', () => {
    const { current } = mount();
    // jsdom's own event classes: Node's global `CustomEvent` is not a jsdom
    // `Event` and `window.dispatchEvent` rejects it.
    const openLightbox = (detail: DirEntry) =>
      new window.CustomEvent<DirEntry>('whale:open-lightbox', { detail });
    act(() => {
      window.dispatchEvent(openLightbox(CLIP));
    });
    assert.equal(current().lightboxEntry, CLIP);
    act(() => {
      window.dispatchEvent(openLightbox(FOLDER));
    });
    assert.equal(current().lightboxEntry, CLIP);
    act(() => current().setLightboxEntry(null));
    assert.equal(current().lightboxEntry, null);
  });
});
