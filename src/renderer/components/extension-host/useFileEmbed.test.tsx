/**
 * `useFileEmbed` on its own: where each dropped item goes (original bytes for
 * images, the folder-thumbnail and file-thumbnail pipelines), the generic-icon
 * fallback, and the request-id correlation — a duplicate id is refused, an
 * expired id is never answered, and cleared ids are accepted again. The hook
 * owns no React state, so its handler is awaited directly, without `act`.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { HostMessage } from '../../../shared/extension-types';
import { createModuleInjector } from '../../test-support/module-cache';

type TestingLibrary = typeof import('@testing-library/react');
type FileEmbedModule = typeof import('./useFileEmbed');
type FileEmbedMessage = Extract<HostMessage, { type: 'fileEmbed' }>;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
const BINARY_BASE64 = 'AAECf4D+/w==';
const THUMBNAIL = 'data:image/webp;base64,dGh1bWJuYWls';
const FOLDER_THUMBNAIL = 'data:image/jpeg;base64,Zm9sZGVy';

type Pipeline = (path: string) => Promise<string>;
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useFileEmbed: FileEmbedModule['useFileEmbed'];
let cleanupDom: (() => void) | undefined;
let originalImpl: Pipeline;
let thumbnailImpl: Pipeline;
let folderImpl: Pipeline;

/** A promise the test settles by hand, to hold a pipeline answer back. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, renderHook } = await import('@testing-library/react'));
  inject('-/services/ipc-api', {
    ipcApi: {
      readFileBase64: (filePath: string) => originalImpl(filePath),
      getThumbnail: (filePath: string) => thumbnailImpl(filePath),
      loadFolderThumbnail: (filePath: string) => folderImpl(filePath),
    },
  });
  ({ useFileEmbed } = await import('./useFileEmbed'));
});

beforeEach(() => {
  originalImpl = async () => BINARY_BASE64;
  thumbnailImpl = async () => THUMBNAIL;
  folderImpl = async () => FOLDER_THUMBNAIL;
});

afterEach(() => cleanup());
after(() => {
  cleanupDom?.();
  restore();
});

function mount() {
  const posted: HostMessage[] = [];
  const postToExtension = (message: HostMessage) => {
    posted.push(message);
  };
  const view = renderHook(() => useFileEmbed({ postToExtension }));
  return { view, posted };
}

type Mounted = ReturnType<typeof mount>;

function embed(mounted: Mounted, path: string, isDirectory = false, requestId?: string) {
  return mounted.view.result.current.handleRequestFileEmbed(path, isDirectory, requestId);
}

/** The replies so far, narrowed to what the hook posts. */
function replies(mounted: Mounted): FileEmbedMessage[] {
  return mounted.posted as FileEmbedMessage[];
}

/** Decode the SVG behind a generic-icon data URL. Its bytes are UTF-8. */
function iconSvg(dataUrl: string): string {
  assert.ok(dataUrl.startsWith('data:image/svg+xml;base64,'), dataUrl);
  const binary = atob(dataUrl.slice('data:image/svg+xml;base64,'.length));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

describe('useFileEmbed routing', () => {
  it('embeds the original bytes of an image, with the MIME type from its name', async () => {
    const originalCalls: string[] = [];
    originalImpl = async (filePath) => {
      originalCalls.push(filePath);
      return BINARY_BASE64;
    };
    const mounted = mount();

    await embed(mounted, '/root/pixel.png', false, 'req-1');

    assert.deepEqual(originalCalls, ['/root/pixel.png']);
    assert.deepEqual(replies(mounted), [
      {
        type: 'fileEmbed',
        path: '/root/pixel.png',
        name: 'pixel.png',
        thumbnailDataUrl: `data:image/png;base64,${BINARY_BASE64}`,
        requestId: 'req-1',
      },
    ]);
  });

  it('sends folders through the folder thumbnails and other files through the file thumbnails', async () => {
    const folderCalls: string[] = [];
    const thumbnailCalls: string[] = [];
    folderImpl = async (filePath) => {
      folderCalls.push(filePath);
      return FOLDER_THUMBNAIL;
    };
    thumbnailImpl = async (filePath) => {
      thumbnailCalls.push(filePath);
      return THUMBNAIL;
    };
    const mounted = mount();

    await embed(mounted, '/root/docs', true);
    await embed(mounted, '/root/notes.txt');

    assert.deepEqual(folderCalls, ['/root/docs']);
    assert.deepEqual(thumbnailCalls, ['/root/notes.txt']);
    assert.deepEqual(
      replies(mounted).map((reply) => [
        reply.path,
        reply.name,
        reply.thumbnailDataUrl,
      ]),
      [
        ['/root/docs', 'docs', FOLDER_THUMBNAIL],
        ['/root/notes.txt', 'notes.txt', THUMBNAIL],
      ]
    );
    // A request without an id (legacy extension) is answered without one.
    assert.ok(
      !('requestId' in replies(mounted)[0]),
      'a request without an id is answered without one'
    );
  });

  it('falls back to the generic extension icon when a pipeline fails', async (context) => {
    const warnings = context.mock.method(console, 'warn', () => undefined);
    thumbnailImpl = async () => {
      throw new Error('thumbnail pipeline down');
    };
    originalImpl = async () => {
      throw new Error('read denied');
    };
    const mounted = mount();

    await embed(mounted, '/root/notes.txt');
    await embed(mounted, '/root/pixel.png');

    assert.equal(replies(mounted).length, 2, 'a failed pipeline still gets a reply');
    assert.match(iconSvg(replies(mounted)[0].thumbnailDataUrl), />TXT</);
    assert.match(iconSvg(replies(mounted)[1].thumbnailDataUrl), />PNG</);
    assert.equal(warnings.mock.callCount(), 2);
  });

  it('answers with the generic icon for a name whose extension is not Latin-1', async () => {
    // `btoa` throws on a string like this. The error was swallowed further up,
    // so dropping such a file into an editor produced nothing at all.
    thumbnailImpl = async () => {
      throw new Error('no thumbnail for this one');
    };
    const mounted = mount();

    await embed(mounted, '/root/资料.备份');
    await embed(mounted, '/root/notes.测试');

    assert.equal(replies(mounted).length, 2, 'each drop still gets its reply');
    assert.match(iconSvg(replies(mounted)[0].thumbnailDataUrl), />备份</);
    assert.match(iconSvg(replies(mounted)[1].thumbnailDataUrl), />测试</);
  });
});

describe('useFileEmbed request correlation', () => {
  it('refuses an id that is still pending, so one drop gets one reply', async (context) => {
    const warnings = context.mock.method(console, 'warn', () => undefined);
    const first = deferred<string>();
    thumbnailImpl = (filePath) =>
      filePath === '/root/a.txt' ? first.promise : Promise.resolve(THUMBNAIL);
    const mounted = mount();

    const inFlight = embed(mounted, '/root/a.txt', false, 'dup');
    await embed(mounted, '/root/b.txt', false, 'dup');
    assert.deepEqual(mounted.posted, [], 'the duplicate is dropped, not queued');

    first.resolve(THUMBNAIL);
    await inFlight;

    assert.deepEqual(
      replies(mounted).map((reply) => reply.path),
      ['/root/a.txt']
    );
    assert.equal(warnings.mock.callCount(), 1);
  });

  it('answers nothing when the id expired while the thumbnail was being built', async (context) => {
    const warnings = context.mock.method(console, 'warn', () => undefined);
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const slow = deferred<string>();
    thumbnailImpl = () => slow.promise;
    const mounted = mount();
    const pendingIds = () => mounted.view.result.current.embedRequestsRef.current;

    const inFlight = embed(mounted, '/root/slow.txt', false, 'late');
    context.mock.timers.tick(59_999);
    assert.equal(pendingIds()?.has('late'), true, 'still pending a second before the deadline');
    context.mock.timers.tick(1);
    assert.equal(pendingIds()?.has('late'), false, 'expired at 60 s');
    // The rest of this test needs real timers again (React's own scheduling).
    context.mock.timers.reset();

    slow.resolve(THUMBNAIL);
    await inFlight;

    assert.deepEqual(mounted.posted, [], 'an expired id gets no uncorrelatable reply');
    assert.equal(warnings.mock.callCount(), 1);
  });

  it('accepts an id again once the registry was cleared, as the host does on unmount', async () => {
    const stuck = deferred<string>();
    thumbnailImpl = (filePath) =>
      filePath === '/root/a.txt' ? stuck.promise : Promise.resolve(THUMBNAIL);
    const mounted = mount();
    const registry = mounted.view.result.current.embedRequestsRef.current;
    assert.ok(registry, 'the registry exists from the first render on');

    const abandoned = embed(mounted, '/root/a.txt', false, 'again');
    registry.clear();
    await embed(mounted, '/root/b.txt', false, 'again');

    assert.deepEqual(
      replies(mounted).map((reply) => reply.path),
      ['/root/b.txt']
    );

    // The abandoned request finishes later: its id was dropped by the clear
    // (and has since been used and settled by the reply above), so it stays
    // unanswered instead of claiming the newer drop's id.
    stuck.resolve(THUMBNAIL);
    await abandoned;
    assert.deepEqual(
      replies(mounted).map((reply) => reply.path),
      ['/root/b.txt']
    );
  });
});
