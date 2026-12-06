import path from 'path';
import { promises as fsp } from 'fs';
import { pathToFileURL } from 'url';
import { createRequire } from 'module';
import { renderFontToPng } from './font-thumb';
import { getCanvas } from './lazy-native';
import { encodeImageThumb, THUMB_SIZE } from './thumb-encode';
import { withPdfjsNodeRuntime } from './pdfjs-runtime';

/**
 * The pure-JS CPU-heavy thumbnail renders (pdf / font), moved out of
 * `thumbnail.ts` so they can run inside the `whale-thumb` utilityProcess
 * (`thumb-worker.ts`) instead of on the main event loop. Each returns the
 * final JPEG thumbnail buffer; sizing/quality policy lives in
 * `thumb-encode.ts`.
 *
 * This module must stay free of `process.parentPort` / electron imports so
 * it can be loaded directly by tests and by the host's in-process fallback
 * (`thumb-worker-host.ts`, ELECTRON_RUN_AS_NODE) as well as by the worker.
 */

const nodeRequire = createRequire(__filename);
const pdfWorkerPath = nodeRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
// pdfjs loads cmap / font data via fs.readFile, so these must be plain
// filesystem paths with a trailing "/" (forward slash; pdfjs validates it and
// Windows fs accepts forward separators), NOT file:// URLs — a file:// URL
// would ENOENT and silently blank standard fonts / CJK glyphs.
const pdfRootDir = path.join(path.dirname(pdfWorkerPath), '..', '..');
const pdfStandardFontDataUrl = path.join(pdfRootDir, 'standard_fonts') + '/';
// Predefined CMaps for decoding non-embedded CID-keyed CJK fonts.
const pdfCMapUrl = path.join(pdfRootDir, 'cmaps') + '/';
// The JBIG2 / JPEG 2000 / CCITT-fax image decoders are WebAssembly modules in
// pdfjs (the ICC profile parser too). Without `wasmUrl` they never initialise:
// pdfjs logs "Unable to decode image", drops the picture and still resolves the
// render, so a scanned PDF came out as an all-white thumbnail. Same plain-path
// rule as above.
const pdfWasmUrl = path.join(pdfRootDir, 'wasm') + '/';

type PdfjsLib = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let _pdfjs: PdfjsLib | undefined;
/** Lazy-load pdfjs on first PDF thumbnail (not at process startup). The pdfjs
 *  module (~1MB+) and worker setup are deferred via nodeRequire (createRequire),
 *  which webpack leaves as a runtime require — bundling the .mjs would
 *  hard-code its import.meta.url and crash the process at load. */
function getPdfjs(): PdfjsLib {
  if (_pdfjs) return _pdfjs;
  const lib = withPdfjsNodeRuntime(
    () => nodeRequire('pdfjs-dist/legacy/build/pdf.mjs') as PdfjsLib
  );
  lib.GlobalWorkerOptions.workerSrc = pathToFileURL(pdfWorkerPath).href;
  _pdfjs = lib;
  return lib;
}

/**
 * Renders page 1 of `srcPath` via pdfjs-dist into a `@napi-rs/canvas`, then
 * encodes it as a JPEG thumbnail. Throws when the PDF is missing, encrypted,
 * or cannot render page 1 within the timeout.
 */
export async function renderPdfThumb(srcPath: string): Promise<Buffer> {
  const data = new Uint8Array(await fsp.readFile(srcPath));

  const loadingTask = getPdfjs().getDocument({
    data,
    useSystemFonts: true,
    cMapUrl: pdfCMapUrl,
    cMapPacked: true,
    standardFontDataUrl: pdfStandardFontDataUrl,
    wasmUrl: pdfWasmUrl,
  });


  try {
    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    try {
      // Choose a viewport scale so the larger edge becomes a high-res source
      // for downscaling (quality is better than rendering at thumb size).
      const viewport = page.getViewport({ scale: 1 });
      const scale = THUMB_SIZE / Math.max(viewport.width, viewport.height);
      const scaled = page.getViewport({ scale: Math.max(scale, 1) });
      const canvas = getCanvas().createCanvas(scaled.width, scaled.height);
      const ctx = canvas.getContext('2d');
      await page.render({
        canvas: null,
        // pdfjs types its context against the browser canvas; the
        // `@napi-rs/canvas` context offers the same drawing surface.
        canvasContext: ctx as unknown as Parameters<typeof page.render>[0]['canvasContext'],
        viewport: scaled,
      }).promise;
      const pngBuf = await canvas.encode('png');
      return encodeImageThumb(pngBuf);
    } finally {
      page.cleanup?.();
    }
  } finally {
    loadingTask.destroy?.().catch(() => undefined);
  }
}

/**
 * Renders a font preview via `font-thumb.ts` to a PNG buffer, then resizes/
 * encodes it as a JPEG thumbnail. Throws when the font file cannot be
 * registered or rendered (corrupt/unsupported format).
 */
export async function renderFontThumb(srcPath: string): Promise<Buffer> {
  return encodeImageThumb(await renderFontToPng(srcPath));
}
