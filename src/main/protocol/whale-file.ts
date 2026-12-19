import { promises as fsp } from 'fs';
import { protocol } from 'electron';
import { decodeWhaleFileUrl } from '../../shared/whale-file-url';
import {
  assertLexicallyWithinAllowedRoot,
  assertWithinAllowedRoot,
} from '../allowed-roots';
import { mimeForPath } from '../extension-protocol';
import { whaleFileResponseHeaders } from '../whale-file-headers';
import { createFileRangeResponse } from '../protocol-range';

/**
 * Streaming file protocol for the media lightbox (B2 fix, docs/13 §10).
 *
 * URLs take the form `whale-file:///<encoded-absolute-path>` (note the empty
 * hostname — the path itself is the payload). The handler streams the file
 * with Range support so the browser can scrub and load metadata without
 * buffering the whole file — the only way to open multi-GB videos without
 * OOM'ing the renderer.
 *
 * Security: the resolved path must sit under one of the configured location
 * roots (same guard as write-side operations in allowed-roots.ts, including
 * symlink resolution). The Range math + Node→Web stream adaptation live in
 * `protocol-range.ts` (`createFileRangeResponse`).
 */
export async function handleWhaleFileRequest(request: Request): Promise<Response> {
  try {
    const filePath = decodeWhaleFileUrl(request.url);
    if (!filePath) {
      return new Response('Malformed whale-file URL', { status: 400 });
    }
    // Lexical allowed-roots gate FIRST, before any filesystem access: the
    // renderer CSP lets <img src="whale-file://…"> reach this handler with
    // any path, and `stat` on a UNC path makes the main process open an SMB
    // session (Windows auto-authenticates → credential-hash disclosure).
    // This stage only normalises the string — no syscall (docs/13).
    assertLexicallyWithinAllowedRoot(filePath);
    // Stat asynchronously BEFORE the realpath stage of the guard: for an
    // unreachable SMB share or a stuck device node, a synchronous
    // stat/realpath here would freeze the main thread (and with it every
    // window) for seconds per <img> request. The guard's own realpath then
    // runs on a path we just proved reachable.
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      return new Response('Not a regular file', { status: 404 });
    }
    // Confine to configured locations — refuse if no roots, refuse if the
    // target isn't under any root. Symlink resolution happens inside the
    // guard via `realpath`, so a symlink pointing outside also gets rejected.
    assertWithinAllowedRoot(filePath);
    const headers = whaleFileResponseHeaders(mimeForPath(filePath));
    return createFileRangeResponse(filePath, request, headers, stat.size);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Status code is the only signal the renderer gets before the stream
    // opens; pick 403 for "outside allowed roots" and 404 otherwise.
    const status = msg.startsWith('Refused') ? 403 : 404;
    return new Response(msg, { status });
  }
}

export function registerWhaleFileProtocol(): void {
  protocol.handle('whale-file', handleWhaleFileRequest);
}
