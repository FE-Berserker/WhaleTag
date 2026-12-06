import path from 'path';
import { realpathSync } from 'fs';
import { realpath, stat } from 'fs/promises';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { request } from '../index-worker-host';
import {
  assertNotLocationRoot,
  assertWithinAllowedRoot,
  getRawAllowedRoots,
  isConfiguredRoot,
  onAllowedRootsChanged,
} from '../allowed-roots';
import { readSidecardsForPaths, updateFileTags, mutateSidecar } from '../sidecar';
import { readTagLibrary } from '../tag-library';
// IMPORTANT: do not import from '../fulltext' here. That module pulls in
// index-db.ts, whose production guard ("must be required from the index
// utilityProcess worker") crashes the PACKAGED app at startup when bundled
// into the main process. Extraction goes through request() below; only the
// size cap comes from this dependency-free module.
import { MAX_PDF_BYTES } from '../fulltext-limits';
import { readTextFile, listDirectory } from '../services/fs-read';
import {
  moveEntry,
  copyEntry,
  createDirectory,
  createTextFile,
  deletePath,
  zipEntries,
} from '../services/fs-write';
import { normalizeSmartTags } from '../../shared/smart-tags';
import { loadMcpConfig } from './mcp-config';
import { requestApproval } from './mcp-approval';
import { requestLocationAddition } from './mcp-location-requests';
import { createSmartTagCatalog } from './mcp-smart-tag-catalog';
import { flushKnownRootsWrites, rememberPickedRoot } from '../known-roots';
import { foldPath } from '../path-fold';

/**
 * Tool surface exposed to external AI clients over the local MCP server
 * (docs/21). Three groups, matching the workflows the server exists for:
 *
 *   discovery  — locations / search / list tags / browse (read-only, no approval)
 *   reading    — file text + sidecar metadata (read-only, no approval;
 *                this is the input side of "summarize my documents")
 *   organizing — tags & description (sidecar-only, auto-allowed: they never
 *                touch user files), adding locations and file operations
 *                move/copy/delete/zip/create (user approval, fail-closed).
 *
 * Every tool routes through the same main-process modules the renderer's IPC
 * uses — nothing re-implements FS logic here, so allowed-roots confinement,
 * sidecar co-movement, the recycle bin and the index worker all apply
 * verbatim.
 */

/** Raw (display-correct) roots as last pushed by the renderer. */
let rawRoots: string[] = [];

/**
 * MCP is stricter than the renderer-facing IPC: BOTH ends of a mutation must
 * sit inside configured locations (the renderer's own move/copy exempt the
 * destination for drag-and-drop UX; an external client gets no such leeway).
 */
function assertBothEndsInside(source: string, dest: string): void {
  assertWithinAllowedRoot(source);
  assertWithinAllowedRoot(dest);
}

/** Search indexes live at configured location roots, never in arbitrary subdirectories. */
function assertLocationRoot(rootPath: string): void {
  assertWithinAllowedRoot(rootPath);
  if (!isConfiguredRoot(rootPath)) {
    throw new Error('rootPath must be a configured location root returned by whale_roots');
  }
}

// A location root is a container, not an entry: `assertNotLocationRoot` (from
// ../allowed-roots, shared with the IPC entry points) refuses it, because an
// external client could otherwise tag/describe a root — the sidecar would land
// one directory ABOVE the boundary — or delete/move the whole workspace behind
// a single approval dialog.

/** whale_read_text decodes the whole file, so refuse absurd sizes up front. */
const MAX_TEXT_READ_BYTES = 16 * 1024 * 1024;

const PATH_PREFIX_DESCRIPTION =
  "Optional root-relative directory scope (for example 'Projects/2026'). " +
  "Includes that directory and its descendants, never similarly-prefixed siblings; " +
  "filtering happens before result limits. Matching is case-sensitive. " +
  "Empty searches the whole location.";

/** A batch where every item failed must not be reported as a successful call. */
function batchResult<T extends { errors: { path: string; error: string }[] }>(
  data: T,
  total: number
): TextResult & { isError?: true } {
  const res = ok(data);
  if (data.errors.length > 0 && data.errors.length >= total) {
    return { ...res, isError: true };
  }
  return res;
}

function fail(tool: string, e: unknown): { content: { type: 'text'; text: string }[]; isError: true } {
  const message = e instanceof Error ? e.message : String(e);
  return {
    content: [{ type: 'text', text: `${tool} failed: ${message}` }],
    isError: true,
  };
}

type TextResult = { content: { type: 'text'; text: string }[] };
function ok(data: unknown): TextResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] };
}

function ensureWritable(): void {
  if (loadMcpConfig().readOnly) {
    throw new Error('server is in read-only mode (enable writes in WhaleTag settings)');
  }
}

function canonicalRootKey(raw: string): string {
  try {
    return foldPath(realpathSync(raw));
  } catch {
    return foldPath(path.resolve(raw));
  }
}

function existingLocationRoot(rootPath: string): string | undefined {
  const key = canonicalRootKey(rootPath);
  return rawRoots.find((root) => canonicalRootKey(root) === key);
}

/** Keep untrusted MCP names from spoofing approval-dialog text direction. */
function visibleApprovalText(raw: string): string {
  let visible = '';
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    const unsafe =
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    visible += unsafe ? '\uFFFD' : char;
  }
  return visible;
}

function locationDisplayName(raw: string): string {
  return visibleApprovalText(raw).trim().slice(0, 200) || 'Location';
}

// Adding a location spans main, Redux persistence and the allowed-roots push.
// Serialize the whole operation so two clients cannot both pass the duplicate
// check and add the same path before the first renderer acknowledgement.
let locationAdditionQueue: Promise<void> = Promise.resolve();
function serializeLocationAddition<T>(operation: () => Promise<T>): Promise<T> {
  const run = locationAdditionQueue.then(operation, operation);
  locationAdditionQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * Mutating file ops gate: read-only check first, then the user approval
 * dialog. Resolves true only when the user explicitly allowed it.
 *
 * The read-only state is re-checked AFTER the (up to 60 s) wait: turning
 * read-only on while a dialog is pending must stop the write, not be
 * overridden by an approval the user gave before the policy change.
 */
async function approve(tool: string, summary: string, details: string[]): Promise<void> {
  ensureWritable();
  // The summary and details quote tool arguments, which come from the
  // (untrusted) MCP client. Strip control and bidi-override characters here,
  // once for every tool, so nothing a client sends can reorder, hide or
  // truncate what the approval dialog shows the user.
  const shown = {
    summary: visibleApprovalText(summary),
    details: details.map(visibleApprovalText),
  };
  const allowed = await requestApproval({ tool, ...shown });
  if (!allowed) {
    throw new Error('the user denied this operation');
  }
  ensureWritable();
}

/** Approval-dialog details: FULL paths (basenames hide too much from the
 *  user), capped with an explicit count of what is not shown. */
function shortList(items: string[], max = 20): string[] {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return rest > 0 ? [...shown, `… and ${rest} more not shown`] : shown;
}

/** Register every tool on a (per-session) McpServer instance. */
export function registerMcpTools(server: McpServer): void {
  // ---- discovery ----------------------------------------------------------

  server.registerTool(
    'whale_roots',
    {
      title: 'Configured locations',
      description:
        'List the location roots WhaleTag has open, with their search-index status. ' +
        'File tools require a rootPath from this list. Call this first, or use ' +
        'whale_add_location to add an existing directory as a new location.',
    },
    async () => {
      try {
        const roots = await Promise.all(
          rawRoots.map(async (rootPath) => {
            try {
              const status = await request('index:status', { rootPath });
              let fulltext = false;
              try {
                fulltext = await request('fulltext:has', { rootPath });
              } catch {
                fulltext = false;
              }
              return { rootPath, ...status, fulltextIndexed: fulltext };
            } catch (e) {
              // Surface the failure: an index worker that is down must not look
              // like a location that happens to contain zero files.
              return {
                rootPath,
                count: 0,
                ready: false,
                exists: false,
                fulltextIndexed: false,
                error: e instanceof Error ? e.message : String(e),
              };
            }
          })
        );
        return ok({ roots, readOnly: loadMcpConfig().readOnly });
      } catch (e) {
        return fail('whale_roots', e);
      }
    }
  );

  server.registerTool(
    'whale_add_location',
    {
      title: 'Add location',
      description:
        'Add an existing directory to WhaleTag as a location, without restarting the app. ' +
        'Expands the files MCP can read and requires explicit user approval in the app window. ' +
        'After the acknowledgement, file/tag tools can use it and its configuration is persisted. ' +
        'Search indexes are separate: check whale_roots before searching.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .describe('Absolute path of an existing directory to add'),
        name: z
          .string()
          .max(200)
          .optional()
          .describe('Display name; blank or omitted uses the directory name'),
        readOnly: z
          .boolean()
          .default(false)
          .describe('Protect this location from all MCP/renderer writes'),
      },
    },
    async ({ path: requestedPath, name, readOnly }) =>
      serializeLocationAddition(async () => {
        try {
          ensureWritable();
          if (!path.isAbsolute(requestedPath)) {
            throw new Error('path must be absolute');
          }
          const rootPath = await realpath(requestedPath);
          const info = await stat(rootPath);
          if (!info.isDirectory()) {
            throw new Error('path is not a directory');
          }

          const existing = existingLocationRoot(rootPath);
          if (existing) {
            return ok({
              added: false,
              alreadyConfigured: true,
              rootPath: existing,
              message: 'Location already configured; its name and access mode are unchanged.',
            });
          }

          const displayName = locationDisplayName(
            name?.trim() || path.basename(rootPath) || rootPath
          );
          await approve(
            'whale_add_location',
            'Add a new WhaleTag location with the path and access shown below?',
            [
              `Name: ${displayName}`,
              `Path: ${visibleApprovalText(rootPath)}`,
              `Access: ${readOnly ? 'read-only' : 'read and write'}`,
              'This expands the directories external MCP clients can read.',
            ]
          );

          // The user may have added the same directory through the UI while the
          // approval dialog was open. Treat that as idempotent success.
          const addedWhileWaiting = existingLocationRoot(rootPath);
          if (addedWhileWaiting) {
            return ok({
              added: false,
              alreadyConfigured: true,
              rootPath: addedWhileWaiting,
              message: 'Location already configured; its name and access mode are unchanged.',
            });
          }

          // fs-roots accepts renderer pushes only for user-picked/approved roots.
          // Record the explicit approval before the renderer sends its new list.
          rememberPickedRoot(rootPath);
          await flushKnownRootsWrites();
          await requestLocationAddition({
            path: rootPath,
            name: displayName,
            readOnly,
          });
          return ok({
            added: true,
            rootPath,
            name: displayName,
            readOnly,
            persisted: true,
            indexing: {
              triggered: false,
              hint:
                'This tool does not build search indexes. Check whale_roots. For ' +
                'file/tag search, open the location in WhaleTag and click Build index ' +
                'in the search bar (activation alone does not build it); call ' +
                'whale_build_fulltext before content search.',
            },
          });
        } catch (e) {
          return fail('whale_add_location', e);
        }
      })
  );

  server.registerTool(
    'whale_search',
    {
      title: 'Search files',
      description:
        'FTS trigram search over file names, paths and tags within a location. ' +
        'Requires the file/tag index: check ready in whale_roots, open the location ' +
        'in WhaleTag and click Build index in the search bar (activation alone does ' +
        'not build it). Best for "find files like X". ' +
        'Use whale_advanced_search for tag/size/date filters.',
      inputSchema: {
        rootPath: z.string().describe('Location root from whale_roots'),
        q: z.string().min(1).describe('Search text (matches name/path/tags)'),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        limit: z.number().int().min(1).max(50).default(25).describe('Max results (server caps at 50)'),
      },
    },
    async ({ rootPath, q, pathPrefix, limit }) => {
      try {
        assertLocationRoot(rootPath);
        const hits = await request('index:query', { rootPath, q, pathPrefix });
        return ok({ count: hits.length, results: hits.slice(0, limit) });
      } catch (e) {
        return fail('whale_search', e);
      }
    }
  );

  server.registerTool(
    'whale_advanced_search',
    {
      title: 'Advanced search',
      description:
        'Structured file search: all filters AND together. Requires the file/tag ' +
        'index (check ready in whale_roots). Tag names match the location vocabulary ' +
        '(see whale_list_tags). Sizes in bytes, times in epoch ms.',
      inputSchema: {
        rootPath: z.string(),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        text: z.string().default(''),
        tags: z.array(z.string()).default([]),
        tagMatch: z.enum(['all', 'any']).default('all'),
        excludeTags: z.array(z.string()).default([]),
        type: z.enum(['any', 'files', 'folders']).default('any'),
        extensions: z.array(z.string()).default([]),
        sizeMinBytes: z.number().int().nullable().default(null),
        sizeMaxBytes: z.number().int().nullable().default(null),
        modifiedAfter: z.number().int().nullable().default(null),
        modifiedBefore: z.number().int().nullable().default(null),
        limit: z.number().int().min(1).max(300).default(50),
      },
    },
    async ({ rootPath, pathPrefix, limit, ...query }) => {
      try {
        assertLocationRoot(rootPath);
        const hits = await request('index:advanced', {
          rootPath,
          pathPrefix,
          q: {
            text: query.text ?? '',
            tags: query.tags ?? [],
            tagMatch: query.tagMatch ?? 'all',
            excludeTags: query.excludeTags ?? [],
            type: query.type ?? 'any',
            extensions: query.extensions ?? [],
            sizeMinBytes: query.sizeMinBytes ?? null,
            sizeMaxBytes: query.sizeMaxBytes ?? null,
            modifiedAfter: query.modifiedAfter ?? null,
            modifiedBefore: query.modifiedBefore ?? null,
          },
        });
        return ok({ count: hits.length, results: hits.slice(0, limit) });
      } catch (e) {
        return fail('whale_advanced_search', e);
      }
    }
  );

  server.registerTool(
    'whale_fulltext_search',
    {
      title: 'Search file contents',
      description:
        'Full-text search over document CONTENTS (text, code, md, PDF…) with a match ' +
        'snippet per hit. Requires the location to be fulltext-indexed; if it is not, ' +
        'call whale_build_fulltext first.',
      inputSchema: {
        rootPath: z.string(),
        q: z.string().min(1),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        limit: z.number().int().min(1).max(100).default(25),
      },
    },
    async ({ rootPath, q, pathPrefix, limit }) => {
      try {
        assertLocationRoot(rootPath);
        const hits = await request('fulltext:search', { rootPath, q, pathPrefix });
        return ok({ count: hits.length, results: hits.slice(0, limit) });
      } catch (e) {
        return fail('whale_fulltext_search', e);
      }
    }
  );

  server.registerTool(
    'whale_build_fulltext',
    {
      title: 'Build full-text index',
      description:
        '(Re)build the content index for a location (incremental — only changed files ' +
        'are re-extracted). Needed once before whale_fulltext_search works. Can take a ' +
        'while on large locations.',
      inputSchema: { rootPath: z.string() },
    },
    async ({ rootPath }) => {
      try {
        // Writes the fulltext DB — a mutating tool, so read-only mode applies
        // (docs/21 §4: read-only refuses every mutating tool).
        ensureWritable();
        assertLocationRoot(rootPath);
        const res = await request('fulltext:build', { rootPath });
        return ok({ indexed: res.count });
      } catch (e) {
        return fail('whale_build_fulltext', e);
      }
    }
  );

  server.registerTool(
    'whale_list_tags',
    {
      title: 'List tags',
      description:
        'All tags present in the location index plus the tag library descriptions ' +
        '(the existing location vocabulary, not a complete built-in catalog). Use ' +
        'whale_smart_tag_catalog for canonical smart-tag semantics before tagging.',
      inputSchema: { rootPath: z.string() },
    },
    async ({ rootPath }) => {
      try {
        assertLocationRoot(rootPath);
        const [tags, library] = await Promise.all([
          request('index:tags', { rootPath }),
          readTagLibrary(rootPath),
        ]);
        return ok({ tags, descriptions: library });
      } catch (e) {
        return fail('whale_list_tags', e);
      }
    }
  );

  server.registerTool(
    'whale_list_directory',
    {
      title: 'List a directory',
      description: 'One level of a directory (folders first, alphabetical).',
      inputSchema: {
        path: z.string().describe('Absolute directory path'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(5000)
          .default(1000)
          .describe('Max entries to return (the directory may hold more)'),
      },
    },
    async ({ path: dirPath, limit }) => {
      try {
        assertWithinAllowedRoot(dirPath);
        const entries = await listDirectory(dirPath);
        // A flat directory with tens of thousands of files used to serialize
        // the whole listing into one JSON-RPC response (tens of MB) with no
        // cap, unlike whale_read_text's 16 MiB guard. Truncate and let the
        // client page by narrowing the path.
        const shown = entries.slice(0, limit);
        return ok({
          count: entries.length,
          truncated: shown.length < entries.length,
          entries: shown.map((e) => ({
            name: e.name,
            path: e.path,
            isDirectory: e.isDirectory,
            size: e.size,
            modified: e.modified,
            extension: e.extension,
          })),
        });
      } catch (e) {
        return fail('whale_list_directory', e);
      }
    }
  );

  // ---- reading ------------------------------------------------------------

  server.registerTool(
    'whale_read_text',
    {
      title: 'Read a text file',
      description:
        'Read a text file as UTF-8 (legacy encodings like GBK auto-detected). Returns ' +
        'a character window via offset/limit plus totalLength for paging. Refuses files ' +
        'above 16 MiB — use whale_extract_text (capped) for very large documents.',
      inputSchema: {
        path: z.string(),
        offset: z.number().int().min(0).default(0).describe('Character offset to start at'),
        limit: z.number().int().min(1).max(200000).default(20000).describe('Max characters to return'),
      },
    },
    async ({ path: filePath, offset, limit }) => {
      try {
        assertWithinAllowedRoot(filePath);
        // The whole file is decoded before slicing, so a multi-GB log would
        // OOM the main process even though the client asked for 20k chars.
        const info = await stat(filePath);
        if (!info.isFile()) {
          throw new Error(`Not a file: ${filePath}`);
        }
        if (info.size > MAX_TEXT_READ_BYTES) {
          throw new Error(
            `File is ${info.size} bytes; whale_read_text caps at ${MAX_TEXT_READ_BYTES}. ` +
              'Use whale_extract_text for a capped extract.'
          );
        }
        const text = await readTextFile(filePath);
        const totalLength = text.length;
        const slice = text.slice(offset, offset + limit);
        return ok({
          totalLength,
          offset,
          returned: slice.length,
          truncated: offset + slice.length < totalLength,
          text: slice,
        });
      } catch (e) {
        return fail('whale_read_text', e);
      }
    }
  );

  server.registerTool(
    'whale_extract_text',
    {
      title: 'Extract document text',
      description:
        'Extract plain text for summarization from a single document — supports PDF ' +
        '(via pdf.js), HTML (tags stripped) and text-like files (md, code, configs). ' +
        'Whitespace is collapsed and the result is capped. For plain text files with ' +
        'exact formatting / paging prefer whale_read_text.',
      inputSchema: { path: z.string() },
    },
    async ({ path: filePath }) => {
      try {
        assertWithinAllowedRoot(filePath);
        const info = await stat(filePath);
        const ext = path.extname(filePath).slice(1).toLowerCase();
        if (ext === 'pdf' && info.size > MAX_PDF_BYTES) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `whale_extract_text: PDF is ${info.size} bytes; the extraction cap is ${MAX_PDF_BYTES} (128 MiB). Use a PDF splitter for very large documents.`,
              },
            ],
            isError: true,
          };
        }
        // Extraction runs in the index utilityProcess: pdfjs work is
        // CPU-heavy (must stay off the main event loop) and importing
        // fulltext.ts directly would pull index-db.ts into the main bundle
        // (crashes the packaged app — see the import note at the top).
        const text = await request('fulltext:extract', {
          fullPath: filePath,
          ext,
          size: info.size,
        });
        if (text === null) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `whale_extract_text: no extractable text (${ext || 'no extension'}; office formats are not supported)`,
              },
            ],
            isError: true,
          };
        }
        return ok({ path: filePath, length: text.length, text });
      } catch (e) {
        return fail('whale_extract_text', e);
      }
    }
  );

  server.registerTool(
    'whale_smart_tag_catalog',
    {
      title: 'Smart tag catalog',
      description:
        'Return the canonical smart-tag vocabulary for Kanban workflow, urgency ' +
        'quadrants, ratings, dynamic dates, periods and WGS-84 map coordinates. ' +
        'Read this before semantic tagging; no location or existing index is required.',
      inputSchema: {},
    },
    async () => {
      try {
        return ok(createSmartTagCatalog());
      } catch (e) {
        return fail('whale_smart_tag_catalog', e);
      }
    }
  );

  server.registerTool(
    'whale_get_meta',
    {
      title: 'Read file metadata',
      description:
        "Batch-read WhaleTag sidecar metadata (tags, description, color) for up to 200 " +
        'files. Paths without metadata are omitted. Note: files can also carry tags ' +
        'embedded in their name (name[tag1 tag2].ext) — those appear in search results.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
      },
    },
    async ({ paths }) => {
      try {
        for (const p of paths) assertWithinAllowedRoot(p);
        const metas = await readSidecardsForPaths(paths);
        return ok({ metas });
      } catch (e) {
        return fail('whale_get_meta', e);
      }
    }
  );

  // ---- organizing: metadata (sidecar-only, auto-allowed) ------------------

  server.registerTool(
    'whale_apply_tags',
    {
      title: 'Add/remove tags',
      description:
        'Add and/or remove tags on files. Merge-safe against concurrent UI edits; ' +
        'existing tags/description are preserved. Stored in .whale/ sidecar metadata ' +
        '— user file names and contents are never modified. Within built-in ' +
        'workflow values, quadrant, rating, date or period families the newest ' +
        'value wins. Custom workflow stages are not automatically recognized: ' +
        'remove every previous stage explicitly in the same call. Use exact canonical ' +
        'stored values from whale_smart_tag_catalog (for example 5star, not star5); ' +
        'UI aliases are not resolved by this tool. Use whale_list_tags to discover ' +
        'custom values already present in the location.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(500),
        // 200 characters per tag matches what the tag editor accepts: an
        // unbounded string would be persisted into every file's sidecar.
        add: z.array(z.string().max(200)).max(50).default([]),
        remove: z.array(z.string().max(200)).max(50).default([]),
      },
    },
    async ({ paths, add, remove }) => {
      try {
        ensureWritable();
        const removeSet = new Set(remove ?? []);
        const results: unknown[] = [];
        const errors: { path: string; error: string }[] = [];
        for (const p of paths) {
          try {
            assertNotLocationRoot(p);
            assertWithinAllowedRoot(p);
            const res = await updateFileTags(p, (current) => {
              const kept = current.filter((t) => !removeSet.has(t));
              // Normalize smart tags (rating/workflow/quadrant/date) exactly
              // like the renderer's tag-edit paths — an external client must
              // not write shapes the UI would never produce.
              return normalizeSmartTags([...kept, ...(add ?? [])]);
            });
            results.push({ path: p, before: res.before, after: res.after });
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return batchResult({ updated: results.length, results, errors }, paths.length);
      } catch (e) {
        return fail('whale_apply_tags', e);
      }
    }
  );

  server.registerTool(
    'whale_write_description',
    {
      title: 'Write a description',
      description:
        "Write a file's description (sidecar metadata, visible and searchable in " +
        'WhaleTag). This is the recommended landing spot for summaries: it lives in ' +
        '.whale/ metadata and never touches the user file itself.',
      inputSchema: {
        path: z.string(),
        description: z.string().max(10000),
      },
    },
    async ({ path: filePath, description }) => {
      try {
        ensureWritable();
        assertNotLocationRoot(filePath);
        assertWithinAllowedRoot(filePath);
        // Locked read-modify-write so a concurrent tag edit to the same file
        // can't be clobbered by a stale snapshot (merge-over-wipe).
        await mutateSidecar(filePath, (current) => ({
          ...current,
          description,
        }));
        return ok({ path: filePath, descriptionLength: description.length });
      } catch (e) {
        return fail('whale_write_description', e);
      }
    }
  );

  // ---- organizing: file operations (approval-gated) -----------------------

  server.registerTool(
    'whale_move_files',
    {
      title: 'Move files',
      description:
        'Move files/folders into a destination folder. Never overwrites (a name clash ' +
        'fails that entry). Sidecar metadata and thumbnails move along automatically. ' +
        'Requires user approval in the WhaleTag window.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
        destDir: z.string().describe('Destination directory (must be inside a configured location)'),
      },
    },
    async ({ paths, destDir }) => {
      try {
        // Validate BEFORE asking the user — never spend a 60s approval
        // window on a request that can't run anyway.
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertBothEndsInside(p, path.join(destDir, path.basename(p)));
        }
        await approve(
          'whale_move_files',
          `Move ${paths.length} item${paths.length === 1 ? '' : 's'} to ${destDir}`,
          shortList(paths)
        );
        const errors: { path: string; error: string }[] = [];
        let moved = 0;
        for (const p of paths) {
          try {
            await moveEntry(p, path.join(destDir, path.basename(p)));
            moved += 1;
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return batchResult({ moved, errors }, paths.length);
      } catch (e) {
        return fail('whale_move_files', e);
      }
    }
  );

  server.registerTool(
    'whale_copy_files',
    {
      title: 'Copy files',
      description:
        'Copy files/folders into a destination folder (recursive). Never overwrites. ' +
        'Sidecar metadata and thumbnails are carried along. Requires user approval.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
        destDir: z.string(),
      },
    },
    async ({ paths, destDir }) => {
      try {
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertBothEndsInside(p, path.join(destDir, path.basename(p)));
        }
        await approve(
          'whale_copy_files',
          `Copy ${paths.length} item${paths.length === 1 ? '' : 's'} to ${destDir}`,
          shortList(paths)
        );
        const errors: { path: string; error: string }[] = [];
        let copied = 0;
        for (const p of paths) {
          try {
            await copyEntry(p, path.join(destDir, path.basename(p)));
            copied += 1;
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return batchResult({ copied, errors }, paths.length);
      } catch (e) {
        return fail('whale_copy_files', e);
      }
    }
  );

  server.registerTool(
    'whale_create_folder',
    {
      title: 'Create a folder',
      description: 'Create a folder (idempotent). Requires user approval.',
      inputSchema: { path: z.string() },
    },
    async ({ path: dirPath }) => {
      try {
        assertWithinAllowedRoot(dirPath);
        await approve('whale_create_folder', `Create folder ${dirPath}`, [dirPath]);
        await createDirectory(dirPath);
        return ok({ created: dirPath });
      } catch (e) {
        return fail('whale_create_folder', e);
      }
    }
  );

  server.registerTool(
    'whale_delete_files',
    {
      title: 'Delete files (recycle bin)',
      description:
        'Move files/folders to the OS recycle bin (recoverable). Sidecar metadata is ' +
        'cleaned up. Requires user approval. Permanent deletion is not offered.',
      inputSchema: { paths: z.array(z.string()).min(1).max(200) },
    },
    async ({ paths }) => {
      try {
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertWithinAllowedRoot(p);
        }
        await approve(
          'whale_delete_files',
          `Delete ${paths.length} item${paths.length === 1 ? '' : 's'} (to recycle bin)`,
          shortList(paths)
        );
        const errors: { path: string; error: string }[] = [];
        let deleted = 0;
        for (const p of paths) {
          try {
            await deletePath(p, true);
            deleted += 1;
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return batchResult({ deleted, errors }, paths.length);
      } catch (e) {
        return fail('whale_delete_files', e);
      }
    }
  );

  server.registerTool(
    'whale_zip_files',
    {
      title: 'Zip files',
      description:
        'Package files/folders into a zip archive (OS tool, no size limit). The archive ' +
        'path must not exist yet. Requires user approval.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(500),
        zipPath: z.string().describe('Absolute archive path to create (must not exist)'),
      },
    },
    async ({ paths, zipPath }) => {
      try {
        for (const p of paths) assertWithinAllowedRoot(p);
        assertWithinAllowedRoot(zipPath);
        await approve(
          'whale_zip_files',
          `Zip ${paths.length} item${paths.length === 1 ? '' : 's'} to ${zipPath}`,
          shortList(paths)
        );
        const archive = await zipEntries(paths, zipPath);
        return ok({ archive });
      } catch (e) {
        return fail('whale_zip_files', e);
      }
    }
  );

  server.registerTool(
    'whale_create_text_file',
    {
      title: 'Create a text file',
      description:
        'Create a UTF-8 text file (e.g. a Markdown report consolidating findings). ' +
        'Refuses to overwrite an existing file. Requires user approval.',
      inputSchema: {
        path: z.string(),
        content: z.string().max(1000000),
      },
    },
    async ({ path: filePath, content }) => {
      try {
        assertWithinAllowedRoot(filePath);
        // An approval is only informed when the user can see what gets
        // written: show the beginning of the content (whitespace collapsed,
        // the rest of approve() makes it safe to display).
        const head = content.slice(0, 200).replace(/\s+/g, ' ').trim();
        await approve(
          'whale_create_text_file',
          `Create file ${filePath} (${Buffer.byteLength(content, 'utf8')} bytes)`,
          head
            ? [filePath, `Starts with: ${head}${content.length > 200 ? '…' : ''}`]
            : [filePath, 'The file is empty']
        );
        await createTextFile(filePath, content);
        return ok({ created: filePath, bytes: Buffer.byteLength(content, 'utf8') });
      } catch (e) {
        return fail('whale_create_text_file', e);
      }
    }
  );
}

/** Keep rawRoots in sync with renderer pushes (called by mcp-server init). */
export function watchRawRoots(): () => void {
  // initMcpServer may run after the renderer's first push. Seed the snapshot
  // instead of leaving whale_roots empty until the next location change.
  rawRoots = getRawAllowedRoots();
  return onAllowedRootsChanged((roots) => {
    rawRoots = roots;
  });
}
