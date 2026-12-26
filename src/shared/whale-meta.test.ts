import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BINARY_EXT,
  DRAWIO_EXT,
  META_DIR,
  isBinaryExtension,
  isDrawioFile,
  isListedEntryName,
  mergeSidecarPatch,
  type SidecarMeta,
} from './whale-meta';

/**
 * Regression guard for H.17 bug #1.
 *
 * Symptom: opening any `.drawio` / `.dio` file in Whale surfaced drawio's
 * "非绘图文件" / "Not a drawing file" panel with a raw DOMParser error:
 *   "error on line 1 at column 1: Start tag expected, '<' not found"
 *
 * Root cause: `BINARY_EXT` in `whale-meta.ts` mistakenly included
 * `DRAWIO_EXT`. The host (`ExtensionContextProvider.readFileContent`) saw
 * the drawio extension, walked `isBinaryExtension('drawio') === true`, read
 * the file as ArrayBuffer and pushed the bytes as base64 to the extension.
 * `useWhaleBridge` stored `file.content` (the base64 string) verbatim, and
 * `app.tsx` handed it straight to `bridge.loadXml(...)`. drawio's embed
 * tried to parse `PD94bWwgdmVy...` as XML and threw on the first character.
 *
 * Fix (this test + the corresponding edit in `whale-meta.ts`): keep drawio
 * OUT of `BINARY_EXT` so the host reads it as UTF-8 text via
 * `ipcApi.readTextFile`. Tests below lock the invariant so future refactors
 * (e.g. re-grouping EXT sets, adding helper builders) can't silently put
 * `DRAWIO_EXT` back into `BINARY_EXT`.
 */
describe('BINARY_EXT excludes text formats consumed as raw strings', () => {
  it('does not include drawio / dio (mxfile is UTF-8 XML)', () => {
    // H.17 bug #1: must remain out of BINARY_EXT for drawio to open at all.
    assert.equal(
      BINARY_EXT.has('drawio'),
      false,
      'drawio must NOT be in BINARY_EXT — host would push base64, loadXml fails'
    );
    assert.equal(
      BINARY_EXT.has('dio'),
      false,
      'dio must NOT be in BINARY_EXT — same path as drawio'
    );
  });

  it('isBinaryExtension returns false for drawio / dio', () => {
    // Belt-and-suspenders: even if someone introduces an alias or wrapper,
    // the public predicate must agree.
    assert.equal(isBinaryExtension('drawio'), false);
    assert.equal(isBinaryExtension('dio'), false);
    assert.equal(isBinaryExtension('DRAWIO'), false, 'case-insensitive');
    assert.equal(isBinaryExtension('DIO'), false, 'case-insensitive');
  });

  it('isDrawioFile still recognises drawio / dio', () => {
    // Sanity: removing from BINARY_EXT must not break the drawio dispatch.
    assert.equal(isDrawioFile('Diagram.drawio'), true);
    assert.equal(isDrawioFile('Diagram.dio'), true);
    assert.equal(DRAWIO_EXT.has('drawio'), true);
    assert.equal(DRAWIO_EXT.has('dio'), true);
  });

  it('does not include other text formats extensions consume raw', () => {
    // Same shape of bug as drawio: if any of these end up in BINARY_EXT the
    // matching extension will receive base64 and break in the same way.
    assert.equal(BINARY_EXT.has('excalidraw'), false, 'excalidraw JSON');
    assert.equal(BINARY_EXT.has('md'), false, 'markdown');
    assert.equal(BINARY_EXT.has('html'), false, 'html');
    assert.equal(BINARY_EXT.has('htm'), false, 'htm alias');
    assert.equal(BINARY_EXT.has('txt'), false, 'plain text');
    assert.equal(BINARY_EXT.has('json'), false, 'json');
    assert.equal(BINARY_EXT.has('xml'), false, 'xml');
    assert.equal(BINARY_EXT.has('csv'), false, 'csv');
  });

  it('still includes the genuinely-binary sets it always did', () => {
    // Negative coverage: removing DRAWIO_EXT shouldn't accidentally remove
    // anything else. If any of these flip to false the diff is too broad.
    const mustStayBinary = [
      'jpg', 'png', 'svg',           // IMAGE_EXT
      'mp4', 'mov',                  // VIDEO_EXT
      'pdf',                         // PDF_EXT
      'heic', 'heif',                // HEIC_EXT
      'ttf', 'woff2',                // FONT_EXT
    ];
    for (const ext of mustStayBinary) {
      assert.equal(
        BINARY_EXT.has(ext),
        true,
        `${ext} must remain in BINARY_EXT — binary content, base64 transport`
      );
    }
  });
});

/**
 * The one predicate behind "which names does a folder listing show".
 *
 * The flat file list, the recursive views and the folder tree all go through
 * it (docs/10 §17), so `.whale` — the folder holding every tag, description,
 * thumbnail and index of a location — cannot be listed, renamed or deleted
 * from inside the app, whatever "show hidden files" is set to.
 */
describe('isListedEntryName', () => {
  it('never lists the .whale sidecar folder, whatever the hidden-files setting', () => {
    assert.equal(isListedEntryName(META_DIR, false), false);
    assert.equal(isListedEntryName(META_DIR, true), false, 'shown hidden files do not reveal it');
  });

  it('lists dot-entries only with hidden files shown', () => {
    assert.equal(isListedEntryName('.gitignore', false), false);
    assert.equal(isListedEntryName('.gitignore', true), true);
  });

  it('lists ordinary names under either setting and matches .whale exactly', () => {
    assert.equal(isListedEntryName('a.txt', false), true);
    assert.equal(isListedEntryName('a.txt', true), true);
    assert.equal(isListedEntryName('.whale-like.txt', true), true, 'only the exact name is special');
  });
});

/**
 * A sidecar write is a patch. Under the whole-entry replace it used to be,
 * every writer had to echo every other field; the properties tray sent
 * `{ description }` alone and the file's tags were gone from `wsd.json` on the
 * next blur.
 */
describe('mergeSidecarPatch', () => {
  const stored = {
    tags: ['idea', 'wip'],
    color: '#ff0000',
    description: 'first',
    created: '2026-01-01',
  };

  it('a description-only patch keeps the tags and every other field', () => {
    assert.deepEqual(mergeSidecarPatch(stored, { description: 'edited' }), {
      ...stored,
      description: 'edited',
    });
  });

  it('a tags-only patch replaces the tag list and keeps the rest', () => {
    assert.deepEqual(mergeSidecarPatch(stored, { tags: ['done'] }), {
      ...stored,
      tags: ['done'],
    });
  });

  it('an empty string or array clears its field; undefined means "not sent"', () => {
    assert.deepEqual(mergeSidecarPatch(stored, { color: '', tags: [] }), {
      description: 'first',
      created: '2026-01-01',
    });
    assert.deepEqual(mergeSidecarPatch(stored, { description: undefined }), stored);
  });

  it('leaves nothing once the patch clears the last field', () => {
    assert.deepEqual(mergeSidecarPatch({ tags: ['a'] }, { tags: [] }), {});
    assert.deepEqual(mergeSidecarPatch(undefined, { description: '' }), {});
  });

  it('applies to an entry that does not exist yet, and keeps fields the type does not name', () => {
    assert.deepEqual(mergeSidecarPatch(undefined, { tags: ['new'] }), { tags: ['new'] });
    // An older entry may still carry lat / lng until a read migrates them.
    const legacy = { lat: 1, lng: 2 } as unknown as SidecarMeta;
    assert.deepEqual(mergeSidecarPatch(legacy, { tags: ['x'] }), { lat: 1, lng: 2, tags: ['x'] });
  });

  it('never mutates the stored entry', () => {
    const before = { ...stored };
    mergeSidecarPatch(stored, { tags: [], description: '' });
    assert.deepEqual(stored, before);
  });
});
