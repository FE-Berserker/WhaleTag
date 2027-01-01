/**
 * `.whale/` metadata layout — Whale's equivalent of TagSpaces' `.ts/` folder,
 * but a fresh design (filenames, schema). Foundation for the tagging & indexing
 * slices; only the constants are consumed so far.
 *
 *   folder/
 *   ├── my-file.txt
 *   └── .whale/
 *       ├── wsm.json     # folder metadata (tags/color/description/perspective)
 *       ├── wsd.json     # aggregated per-file sidecar (whole dir's tags/desc/color)
 *       ├── wsi.json     # search index (relative-path entries)
 *       ├── wsft.jsonl   # fulltext index (one record per line)
 *       ├── wst.jpg      # folder thumbnail
 *       ├── wsb.jpg      # folder background
 *       ├── _migration-state.json  # one-shot migration flags (per location root)
 *       ├── wss.json     # folder share description (written by the sharing WhaleTag)
 *       └── thumbs/
 *           └── my-file.txt.jpg    # file thumbnail
 */

/** Metadata folder name. */
export const META_DIR = '.whale';

export const FOLDER_META_FILE = 'wsm.json';
export const FOLDER_SIDECAR_FILE = 'wsd.json';
export const FOLDER_INDEX_FILE = 'wsi.json';
export const FOLDER_FULLTEXT_FILE = 'wsft.jsonl';
export const FOLDER_THUMB_FILE = 'wst.jpg';
export const FOLDER_BACKGROUND_FILE = 'wsb.jpg';

/**
 * One-shot migration flags (currently `date-prefix-v1`), one file per
 * location root. Lives in `.whale/` next to the sidecars, so it MUST stay in
 * `sidecar.ts`'s `RESERVED_META_FILES`: otherwise the legacy-sidecar reader
 * treats it as a per-file sidecar, folds it into `wsd.json` and deletes the
 * file — which clears the flag and makes the migration re-run (and re-backup)
 * on every start.
 */
export const MIGRATION_STATE_FILE = '_migration-state.json';

/**
 * What a sharing WhaleTag leaves in the shared folder, so that another
 * WhaleTag opening that folder as a location recognises it as a share
 * (`src/main/win-share/board.ts`). Same rule as the migration flag: it lives
 * in `.whale/` and MUST stay in `sidecar.ts`'s `RESERVED_META_FILES`, or the
 * legacy-sidecar reader folds it into `wsd.json` and deletes the file the
 * first time the folder is opened — and the member-side share board with it.
 */
export const FOLDER_SHARE_FILE = 'wss.json';

/** Per-location vocabularies and user-authored semantic relationships. */
export const LOCATION_TAG_LIBRARY_FILE = 'wtaglib.json';
export const LOCATION_RELATIONS_FILE = 'wrel.json';

/** Subdirectory of `.whale/` holding per-file image thumbnails (`.jpg`). */
export const THUMBS_DIR = 'thumbs';

/** Subdirectory of `.whale/` holding recursive-listing caches (`d<depth>.json`),
 * one per (folder, depth). The recursive stat-walk (viewDepth > 1) is expensive
 * on big trees; this caches the flat `DirEntry[]` so repeat visits / depth
 * tweaks are instant. Invalidation: folder-mtime guard on read + fs-op hooks
 * (see src/main/recursive-cache.ts). */
export const INDEX_RECURSIVE_DIR = 'index-recursive';

/** Extensions Whale generates image thumbnails for (lowercase, no dot).
 * SVG is included so the host treats it as an image for drag / image-viewer
 * dispatch — but its thumbnail kind is `'svg'` (separate from the raster
 * pipeline), see `thumbKindOf` and `encodeSvgThumb` in `main/thumbnail.ts`. */
export const IMAGE_EXT = new Set([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'bmp',
  'avif',
  'tiff',
  'tif',
  'ico',
  'svg',
]);

/** Extensions Whale generates video (first-frame) thumbnails for. */
export const VIDEO_EXT = new Set([
  'mp4',
  'mov',
  'mkv',
  'webm',
  'm4v',
  'avi',
  '3gp',
  'ogv',
  'wmv',
  'flv',
]);

/** Extensions Whale generates PDF (first-page) thumbnails for. */
export const PDF_EXT = new Set(['pdf']);

/**
 * drawio (diagrams.net) diagram files. `.drawio` and `.dio` are identical XML
 * (drawio shortens the extension to save bytes); the editor extension
 * (`src/extensions/drawio-editor/`) handles both, and the thumbnail pipeline
 * treats them the same way (render the first `<diagram>` in the mxfile).
 */
export const DRAWIO_EXT = new Set(['drawio', 'dio']);

/**
 * HEIC / HEIF extensions (Apple's default photo format, HEVC/H.265-coded) the
 * `heic-viewer` extension can decode (via libheif-js wasm). Chromium cannot
 * render these natively and sharp's bundled libvips lacks libde265, so HEIC is
 * **intentionally NOT in `IMAGE_EXT`**: `IMAGE_EXT` drives both sharp
 * thumbnails and the MediaLightbox double-click route, neither of which can
 * handle HEIC. Keeping it separate routes double-clicks through
 * `selectExtension` → heic-viewer. Members must also live in `BINARY_EXT` so
 * the host pushes the bytes as base64.
 */
export const HEIC_EXT = new Set(['heic', 'heif']);

/**
 * Font extensions Whale can render thumbnails for. Chromium's FontFace API
 * loads these directly from bytes (TrueType / OpenType / WOFF / WOFF2).
 * `.eot` is excluded — it's a legacy IE format Chromium can't parse. Members
 * also live in `BINARY_EXT` so any extension receiving a font gets base64.
 */
export const FONT_EXT = new Set(['ttf', 'otf', 'woff', 'woff2']);

/** Returns the lowercase extension of `name` (no dot); '' if none. */
function extOf(name: string): string {
  return name.includes('.')
    ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    : '';
}

/** True if `name`'s extension is a thumbnailable still-image format. */
export function isImageFile(name: string): boolean {
  return IMAGE_EXT.has(extOf(name));
}

/** True if `name`'s extension is a thumbnailable video format. */
export function isVideoFile(name: string): boolean {
  return VIDEO_EXT.has(extOf(name));
}

/** True if `name`'s extension is a drawio (diagrams.net) file. */
export function isDrawioFile(name: string): boolean {
  return DRAWIO_EXT.has(extOf(name));
}

/** The kind of thumbnail Whale can produce for `name`, or null if none. */
export type ThumbKind = 'image' | 'svg' | 'video' | 'pdf' | 'font';
export function thumbKindOf(name: string): ThumbKind | null {
  const ext = extOf(name);
  // SVG gets a dedicated kind — it's vector input that sharp's librsvg renders
  // via `encodeSvgThumb` (with density oversample + silent fallback on malformed
  // input), separate from the raster path. We check it BEFORE IMAGE_EXT so the
  // dedicated pipeline wins. `svg` stays in IMAGE_EXT so `isImageFile('x.svg')`
  // keeps returning true (image-viewer drag detection, image-viewer dispatch).
  if (ext === 'svg') return 'svg';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (PDF_EXT.has(ext)) return 'pdf';
  if (FONT_EXT.has(ext)) return 'font';
  // Note: .excalidraw and .drawio / .dio used to have a thumbnail renderer, but
  // the resulting previews were too faint at small sizes. They now render as
  // branded app icons via FileTypeIcon.
  return null;
}

/** True if Whale can generate a thumbnail for `name` (any supported kind). */
export function isThumbnailable(name: string): boolean {
  return thumbKindOf(name) !== null;
}

/**
 * Lowercase extensions that should be read as binary (base64) for extensions.
 *
 * Intentionally EXCLUDES text formats extensions consume as raw strings:
 *  - `drawio` / `dio` — mxfile is UTF-8 XML (H.17 bug #1: including these made
 *    the host push the file as base64, drawio-editor then handed the base64
 *    string straight to `bridge.loadXml`, drawio's `parseDiagramNode` choked
 *    on a string that didn't start with `<` → "Start tag expected, '<' not
 *    found" / "非绘图文件"). drawio files are read as text by the main-process
 *    thumbnail pipeline (`fs.readFile(srcPath, 'utf8')`) anyway, so the
 *    extension host doesn't need to be involved.
 *  - `excalidraw` / `md` / `html` / `txt` / `json` / `csv` / etc. — same
 *    reason: extensions handle these as raw UTF-8 strings.
 *
 * Regression guard: `whale-meta.test.ts` asserts `drawio` and `dio` are NOT
 * in this set. If you add a text-format extension, decide whether it consumes
 * raw strings (don't add here) or binary bytes (add here) before extending.
 */
export const BINARY_EXT = new Set([
  ...IMAGE_EXT,
  ...VIDEO_EXT,
  ...PDF_EXT,
  // ...DRAWIO_EXT,  // intentionally excluded — see block comment above
  ...HEIC_EXT,
  ...FONT_EXT,
]);

/** True if `ext` (lowercase, no dot) is a binary format that extensions receive as base64. */
export function isBinaryExtension(ext: string): boolean {
  return BINARY_EXT.has(ext.toLowerCase());
}

/** True if `name` starts with a dot and should be treated as hidden. */
export function isHiddenName(name: string): boolean {
  return name.startsWith('.');
}

/**
 * Whether an entry named `name` is shown in the file list and the directory
 * tree under the "show hidden files" setting.
 *
 * `.whale` is Whale's own metadata folder (tags, descriptions, thumbnails,
 * search index), not user content: it is never listed, even with hidden
 * files shown, because renaming or deleting it from a list would discard the
 * location's tags. One predicate for the flat list, the recursive views and
 * the tree so they cannot disagree about a folder's contents (docs/10 §17).
 */
export function isListedEntryName(name: string, showHiddenFiles: boolean): boolean {
  return name !== META_DIR && (showHiddenFiles || !isHiddenName(name));
}

/** `wsd.json` schema version — bump if the on-disk shape changes. */
export const SIDECAR_VERSION = 1;

/** Storage backend for a location. More types (s3, webdav) added in Phase 5. */
export type LocationType = 'local';

/** Per-file metadata carried in the directory's `wsd.json` (keyed by basename).
 *
 * Note: there is intentionally no `lat` / `lng` field here. A file's location is
 * stored as a `geo:lat,lng` tag inside the `tags` array — single source of
 * truth, plays nicely with the tag library, file tray, and tag-based filters
 * without a parallel cache. Old sidecars (pre-2026-06-30) that still carry
 * `lat`/`lng` fields are migrated on read by `TagMetaContextProvider`.
 */
export interface SidecarMeta {
  tags?: string[];
  color?: string;
  description?: string;
  created?: string;
  modified?: string;
}

const SIDECAR_STRING_KEYS = ['color', 'description', 'created', 'modified'] as const;

/**
 * Apply a sidecar PATCH to an entry. A write names only the fields it changes:
 * a field the patch does not carry keeps its stored value, `''` / `[]` clears
 * it, and `undefined` counts as "not sent".
 *
 * Replacing the whole entry used to make every writer responsible for echoing
 * every other field, and the one that did not — the properties tray saving
 * `{ description }` — silently dropped the file's tags. Main (`writeSidecars`,
 * what lands in `wsd.json`) and the renderer (its in-memory mirror) share this
 * so both agree on what a write means.
 *
 * Returns the merged entry, `{}` once the patch leaves nothing.
 */
export function mergeSidecarPatch(
  stored: SidecarMeta | undefined,
  patch: SidecarMeta
): SidecarMeta {
  // A spread, not a picked copy: an older entry may still carry fields this
  // type does not name (legacy `lat` / `lng`, migrated on read).
  const merged: SidecarMeta = { ...stored };
  if (patch.tags !== undefined) {
    if (patch.tags.length === 0) delete merged.tags;
    else merged.tags = patch.tags;
  }
  for (const key of SIDECAR_STRING_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === '') delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

/**
 * Aggregated sidecar store (`.whale/wsd.json`): every tagged/described file in
 * the directory, keyed by basename, in one JSON file (instead of one file per
 * file). Files with no tags/color/description are absent (sparse), so a mostly-
 * untagged directory produces a tiny — or no — sidecar. See plan §6.6.
 */
export interface AggregatedSidecar {
  version: number;
  files: Record<string, SidecarMeta>;
  /** Local filesystem evidence for entries explicitly tagged by this version.
   * Kept out of SidecarMeta so IPC patches cannot supply object identities. */
  identities?: Record<string, string>;
  /** One hashed basename → latest collection or retry commit digest. A tag clear
   * may leave a digest even when its sparse files entry is gone. */
  collectionCommits?: Record<string, string>;
}

/**
 * File-area layout: a flat list (rows), a thumbnail grid (cards), a media
 * gallery, a task board (Kanban + Matrix sub-switch), a calendar, a map, a
 * directory visualization, a tag cloud, a tag↔file knowledge graph, or the
 * workbench (the share board of a location that takes part in folder sharing,
 * docs/22 §6.2). The workbench is offered for such a location only.
 */
export type ViewMode =
  | 'list'
  | 'grid'
  | 'gallery'
  | 'task'
  | 'calendar'
  | 'mapique'
  | 'folderviz'
  | 'tagcloud'
  | 'mindmap' // legacy (H.19 rename — migrate to 'knowledge-graph' at read time)
  | 'knowledge-graph'
  | 'workbench';

/**
 * One-time forward migration for renamed ViewMode literals. Anything written
 * to `.whale/wsm.json` under the old `'mindmap'` literal is translated to the
 * new `'knowledge-graph'` value on read so users on older Whale versions
 * don't see their saved perspective vanish after upgrading. Unknown values
 * (corruption, future modes we don't recognize yet) pass through as
 * `undefined` so the caller can fall back to the global default rather than
 * render against a phantom mode.
 *
 * H.29: `'kanban'` and `'matrix'` were absorbed into the `'task'` perspective
 * (which exposes them as a sub-switch). We accept the old literals so
 * previously-saved folders still open in their intended layout — kanban →
 * task, matrix → task — instead of silently falling back to the global
 * default.
 */
export function migrateViewMode(value: string | undefined | null): ViewMode | undefined {
  if (!value) return undefined;
  if (value === 'mindmap') return 'knowledge-graph';
  if (value === 'kanban' || value === 'matrix') return 'task';
  // Trust the value if it's a known current literal; otherwise drop it.
  const known: ReadonlySet<ViewMode> = new Set([
    'list', 'grid', 'gallery', 'task', 'calendar',
    'mapique', 'folderviz', 'tagcloud', 'knowledge-graph', 'workbench',
  ]);
  return known.has(value as ViewMode) ? (value as ViewMode) : undefined;
}

/** Per-folder metadata (`.whale/wsm.json`). */
export interface FolderMeta {
  tags?: string[];
  color?: string;
  description?: string;
  /** Preferred view for this folder; absent → fall back to the global default. */
  perspective?: ViewMode;
  /** Grid cell edge length in px (grid view only); absent → global default. */
  entrySize?: number;
}
