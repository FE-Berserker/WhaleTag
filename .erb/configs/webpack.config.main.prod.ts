import path from 'path';
import { merge } from 'webpack-merge';
import { createBase } from './webpack.config.base';
import { MAIN_DIST, SRC_PATH } from './webpack.paths';

/**
 * Production build for the Electron MAIN process (main.js + preload.js + the
 * two utilityProcess entries).
 *
 * This file is also the base for the dev build (`webpack.config.main.dev.ts`
 * merges on top of it), so everything that is not "production vs development"
 * lives here exactly once: entries, output, `node` and `externals`.
 */
export default merge(createBase({ cacheName: 'main-prod' }), {
  mode: 'production',
  // Minification is implied by `mode: 'production'`; it is deliberately not
  // spelled out as `optimization.minimize` because the dev build inherits
  // this object through webpack-merge and would then be minified as well.
  //
  // `hidden-source-map` keeps main.js exactly as small as before but emits
  // main.js.map beside it, so a production stack trace from a user can be
  // symbolicated against the real sources instead of "at t (main.js:1:482913)".
  // "hidden" means the bundle does NOT carry a `//# sourceMappingURL` comment,
  // and resources/builder.json excludes every `*.map` from the packaged app,
  // so nothing extra ships to users. The dev build overrides this with
  // `inline-source-map`.
  devtool: 'hidden-source-map',
  target: 'electron-main',
  entry: {
    main: path.resolve(SRC_PATH, 'main', 'main.ts'),
    preload: path.resolve(SRC_PATH, 'main', 'preload.ts'),
    'mcp-approval-preload': path.resolve(
      SRC_PATH,
      'main',
      'mcp',
      'mcp-approval-preload.ts'
    ),
    // P0-2: utilityProcess entry that owns <root>/.whale/index.db.
    // Externalized (better-sqlite3 / pdfjs-dist / sharp) just like main.js
    // so the worker can load native bindings from asar-unpacked.
    'index-worker': path.resolve(SRC_PATH, 'main', 'index-worker.ts'),
    // Dedicated Node worker thread for desktop snapshots and large trees.
    'directory-worker': path.resolve(SRC_PATH, 'main', 'directory-worker.ts'),
    // utilityProcess entry for the pure-JS CPU-heavy thumbnail renders
    // (pdf / ebook / font), off the main event loop (docs/06 §8). pdfjs-dist
    // / @napi-rs/canvas / sharp stay externalized just like index-worker.
    'thumb-worker': path.resolve(SRC_PATH, 'main', 'thumb-worker.ts'),
  },
  output: {
    path: MAIN_DIST,
    filename: '[name].js',
    library: { type: 'commonjs2' },
    // Drop entries from an earlier build (e.g. a removed worker) so they
    // cannot be packaged by accident. Same policy as the renderer.
    clean: true,
  },
  node: {
    __dirname: false,
    __filename: false,
  },
  externals: [
    {
      electron: 'commonjs electron',
      'pdfjs-dist': 'commonjs pdfjs-dist',
      sharp: 'commonjs sharp',
      'better-sqlite3': 'commonjs better-sqlite3',
      'ffmpeg-static': 'commonjs ffmpeg-static',
      '@napi-rs/canvas': 'commonjs @napi-rs/canvas',
      '@napi-rs/canvas-win32-x64-msvc': 'commonjs @napi-rs/canvas-win32-x64-msvc',
      // P2-7: lazy-loaded via createRequire in lazy-native.ts (getExifr /
      // getChardet / getIconv). Externalized so the runtime require resolves
      // them as separate modules (not inlined), matching sharp / canvas / pdfjs.
      exifr: 'commonjs exifr',
      jschardet: 'commonjs jschardet',
      'iconv-lite': 'commonjs iconv-lite',
    },
    // pdfjs-dist subpaths (e.g. pdfjs-dist/legacy/build/pdf.mjs) must also be
    // external. Object-form externals only match the bare name 'pdfjs-dist', so
    // subpath imports get bundled — and webpack then hard-codes the .mjs's
    // import.meta.url to the build machine's absolute path
    // (file:///C:/Whale/node_modules/pdfjs-dist/...). On any other machine that
    // path is gone, so pdfjs's createRequire(import.meta.url) can't resolve
    // @napi-rs/canvas, the DOMMatrix/ImageData polyfill silently fails, and the
    // main process crashes at startup: "ReferenceError: DOMMatrix is not defined".
    ({ request }, callback) => {
      if (request && /^pdfjs-dist(\/|$)/.test(request)) {
        return callback(null, `commonjs ${request}`);
      }
      callback();
    },
  ],
});
