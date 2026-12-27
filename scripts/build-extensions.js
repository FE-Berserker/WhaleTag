#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC_EXTENSIONS = path.join(ROOT, 'src', 'extensions');
const DIST_EXTENSIONS = path.join(
  ROOT,
  'release',
  'app',
  'dist',
  'extensions'
);
const SHARED_API_SOURCE = path.join(SRC_EXTENSIONS, 'shared', 'extension-api.js');
const SHARED_API_DIRNAME = 'shared';
/** Each build compiles into a folder with this prefix next to the live one
 *  and is swapped in by `publishTree` once it is complete. It sits on the
 *  same volume as the target (every hop is a `rename`), is gitignored with
 *  the rest of `dist/`, and `resources/builder.json` keeps it out of the
 *  package in case a build is still running while one is made. */
const BUILD_TMP_PREFIX = '.extensions-build-';

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function validateManifest(manifest, id) {
  const required = ['id', 'name', 'type', 'color', 'fileTypes', 'entryPoint'];
  for (const key of required) {
    if (manifest[key] === undefined) {
      throw new Error(`Extension ${id}: missing ${key} in manifest.json`);
    }
  }
  if (manifest.id !== id) {
    throw new Error(
      `Extension ${id}: manifest id "${manifest.id}" does not match directory name`
    );
  }
  if (!['viewer', 'editor'].includes(manifest.type)) {
    throw new Error(`Extension ${id}: invalid type "${manifest.type}"`);
  }
  if (!Array.isArray(manifest.fileTypes) || manifest.fileTypes.length === 0) {
    throw new Error(`Extension ${id}: fileTypes must be a non-empty array`);
  }
}

function discoverExtensions() {
  if (!fs.existsSync(SRC_EXTENSIONS)) return [];

  return fs
    .readdirSync(SRC_EXTENSIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'shared')
    .map((d) => d.name)
    .sort()
    .map((id) => {
      const manifestPath = path.join(SRC_EXTENSIONS, id, 'manifest.json');
      if (!fs.existsSync(manifestPath)) return null;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      validateManifest(manifest, id);
      return { id, manifest };
    })
    .filter(Boolean);
}

function copyExtensionStaticFiles(id, dist) {
  const srcDir = path.join(SRC_EXTENSIONS, id);
  const destDir = path.join(dist, id);
  ensureDir(destDir);

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    if (entry.name === 'manifest.json') continue; // in registry
    if (/\.tsx?$/.test(entry.name)) continue; // bundled by webpack
    if (entry.isDirectory()) continue;

    const destPath = path.join(destDir, entry.name);
    fs.copyFileSync(srcPath, destPath);
  }
}

const MANIFEST_PLACEHOLDER = '/* MANIFEST_INJECTED_BY_BUILD */ {}';

// --- Content-Security-Policy ----------------------------------------------
// The built-in extension viewers share one CSP baseline (object-src / base-uri /
// frame-ancestors locked down, images whitelisted for the two internal
// protocols). Keeping the policy in one JSON file means a new viewer cannot
// ship with a silently divergent policy, and an audit reads one file instead of
// per-viewer inline meta tags. The source `<id>/index.html` keeps only the
// placeholder; the real policy is synthesized here at build time.
const CSP_POLICY_FILE = path.join(SRC_EXTENSIONS, 'shared', 'csp-policy.json');
/** Per-extension header policies for the `whale-extension://` protocol handler.
 *  A meta-delivered policy cannot enforce `frame-ancestors`, so the protocol
 *  serves `dist/extensions/csp-policy.generated.json` as a real response header
 *  (see src/main/extension-csp.ts). The file is generated from the very same
 *  policy JSON, so meta and header can never drift apart. */
const CSP_MANIFEST_FILENAME = 'csp-policy.generated.json';
/** Directives that must be present in every policy; losing one is a
 *  security regression, so the build fails instead of shipping it. */
const REQUIRED_CSP_DIRECTIVES = ['object-src', 'base-uri', 'frame-ancestors'];

/** Directives a `<meta http-equiv>` policy cannot enforce. Chromium logs
 *  `The Content Security Policy directive 'frame-ancestors' is ignored when
 *  delivered via a <meta> element.` on every load, so the meta tag carries the
 *  rest of the policy and this one is delivered only by the response header
 *  (`csp-policy.generated.json`, see src/main/extension-csp.ts). Keeping it in
 *  the meta too would just be console noise in the real-window smoke run. */
const META_OMITTED_DIRECTIVES = ['frame-ancestors'];

function assertCspTokenList(where, directive, tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    throw new Error(`CSP policy: ${where} directive "${directive}" must be a non-empty array`);
  }
  for (const token of tokens) {
    if (typeof token !== 'string' || token.trim() === '') {
      throw new Error(`CSP policy: ${where} directive "${directive}" has a non-string token`);
    }
  }
}

function loadCspPolicy() {
  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(CSP_POLICY_FILE, 'utf8'));
  } catch (error) {
    throw new Error(
      `CSP policy: cannot read ${CSP_POLICY_FILE}: ${error instanceof Error ? error.message : error}`,
      { cause: error }
    );
  }
  if (!policy || typeof policy !== 'object' || typeof policy.placeholder !== 'string') {
    throw new Error('CSP policy: missing the `placeholder` string');
  }
  if (!policy.baseline || typeof policy.baseline !== 'object') {
    throw new Error('CSP policy: missing the `baseline` object');
  }
  for (const [directive, tokens] of Object.entries(policy.baseline)) {
    assertCspTokenList('baseline', directive, tokens);
  }
  for (const directive of REQUIRED_CSP_DIRECTIVES) {
    if (!Array.isArray(policy.baseline[directive])) {
      throw new Error(
        `CSP policy: baseline is missing the required directive "${directive}"`
      );
    }
  }
  if (!policy.extensions || typeof policy.extensions !== 'object') {
    throw new Error('CSP policy: missing the `extensions` object');
  }
  for (const [id, extra] of Object.entries(policy.extensions)) {
    if (!extra || typeof extra !== 'object') {
      throw new Error(`CSP policy: extension "${id}" entry must be an object`);
    }
    for (const [directive, tokens] of Object.entries(extra)) {
      assertCspTokenList(id, directive, tokens);
    }
  }
  // Header counterpart. It must name the placeholder it replaces, otherwise the
  // protocol handler would emit a literal `__APP_ORIGIN__` source (ignored by
  // Chromium) and every extension iframe would be blocked.
  if (!policy.header || typeof policy.header !== 'object') {
    throw new Error('CSP policy: missing the `header` object');
  }
  const { appOriginPlaceholder, frameAncestors } = policy.header;
  if (
    typeof appOriginPlaceholder !== 'string' ||
    !/^__[A-Z0-9_]+__$/.test(appOriginPlaceholder)
  ) {
    throw new Error(
      'CSP policy: header.appOriginPlaceholder must look like "__APP_ORIGIN__"'
    );
  }
  assertCspTokenList('header', 'frame-ancestors', frameAncestors);
  if (!frameAncestors.includes(appOriginPlaceholder)) {
    throw new Error(
      'CSP policy: header.frameAncestors must contain header.appOriginPlaceholder'
    );
  }
  return policy;
}

/** Merge baseline + extension extras. Extras only ever append tokens, so a
 *  per-extension entry can never drop a baseline protection. */
function mergeCspDirectives(baseline, extra) {
  const merged = new Map();
  for (const [directive, tokens] of Object.entries(baseline)) {
    merged.set(directive, [...tokens]);
  }
  for (const [directive, tokens] of Object.entries(extra || {})) {
    merged.set(directive, [...(merged.get(directive) || []), ...tokens]);
  }
  return merged;
}

/** Serialize the policy for one extension into a `Content-Security-Policy`
 *  attribute value (stable directive order, duplicate tokens removed). */
function buildCspForExtension(policy, id) {
  const extra = policy.extensions[id];
  if (!extra) {
    throw new Error(`CSP policy: no entry for extension "${id}"`);
  }
  const directives = [];
  for (const [directive, tokens] of mergeCspDirectives(policy.baseline, extra)) {
    const deduped = [...new Set(tokens)];
    if (deduped.length === 0) continue;
    directives.push(`${directive} ${deduped.join(' ')}`);
  }
  return `${directives.join('; ')};`;
}

/** Meta-tag serializer: same policy minus `META_OMITTED_DIRECTIVES`. Used for
 *  the built `index.html`; the omitted directives are delivered by the protocol
 *  response header instead (`buildCspManifest`). */
function buildMetaCspForExtension(policy, id) {
  const extra = policy.extensions[id];
  if (!extra) {
    throw new Error(`CSP policy: no entry for extension "${id}"`);
  }
  const directives = [];
  for (const [directive, tokens] of mergeCspDirectives(policy.baseline, extra)) {
    if (META_OMITTED_DIRECTIVES.includes(directive)) continue;
    const deduped = [...new Set(tokens)];
    if (deduped.length === 0) continue;
    directives.push(`${directive} ${deduped.join(' ')}`);
  }
  return `${directives.join('; ')};`;
}

/** Header counterpart of `buildCspForExtension`. Same directives, but
 *  `frame-ancestors` is replaced by the `header.frameAncestors` list so the app
 *  shell that embeds the iframe is allowed (meta-delivered frame-ancestors is
 *  dropped by Chromium, so this list can only live in the response header). */
function buildHeaderDirectiveMap(policy, extra) {
  const merged = mergeCspDirectives(policy.baseline, extra || {});
  merged.set('frame-ancestors', [...policy.header.frameAncestors]);
  return merged;
}

/** Turn a merged directive map into the plain JSON object the protocol handler
 *  reads: directive → de-duplicated token list. */
function directiveMapToObject(merged) {
  const out = {};
  for (const [directive, tokens] of merged) {
    const deduped = [...new Set(tokens)];
    if (deduped.length === 0) continue;
    out[directive] = deduped;
  }
  return out;
}

/** Build the artifact consumed by `src/main/extension-csp.ts`: every built-in
 *  extension's header policy, pre-merged (the main process never re-implements
 *  the merge rules), with the app-origin placeholder left for runtime
 *  substitution. */
function buildCspManifest(policy) {
  const extensions = {};
  for (const [id, extra] of Object.entries(policy.extensions)) {
    extensions[id] = directiveMapToObject(buildHeaderDirectiveMap(policy, extra));
  }
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    appOriginPlaceholder: policy.header.appOriginPlaceholder,
    baseline: directiveMapToObject(buildHeaderDirectiveMap(policy, {})),
    extensions,
  };
}

/** Write the generated header manifest next to the built extension folders.
 *  The whole tree is staged and published in one piece, so a failed build
 *  never leaves a stale manifest behind for the main process to trust. */
function writeCspManifest(policy, dist = DIST_EXTENSIONS) {
  const manifest = buildCspManifest(policy);
  fs.writeFileSync(
    path.join(dist, CSP_MANIFEST_FILENAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8'
  );
  return manifest;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Put a synthesized CSP into the `<meta http-equiv="Content-Security-Policy">`
 *  of a built index.html. Pure: takes the HTML, returns the rewritten HTML.
 *
 *  The whole `content` attribute is rewritten, not just the placeholder text.
 *  The result therefore does not depend on how webpack's HTML serializer chose
 *  to quote the built value. webpack 5.113 re-serializes the template and drops
 *  the quotes from any attribute whose value does not need them, which
 *  `content="__WHALE_CSP__"` does not; a policy pasted textually into that
 *  unquoted attribute then ends at its first space, and the browser enforces a
 *  bare `default-src` that blocks the extension's own bundle, styles and API
 *  ("The extension failed to load" in every packaged viewer).
 *
 *  Fails closed: the placeholder must be found exactly once as a `content`
 *  value, the policy must not contain a double quote, and the attribute must
 *  read back verbatim. */
function injectMetaCsp(html, placeholder, metaCsp) {
  if (metaCsp.includes('"')) {
    throw new Error(
      `CSP policy: the meta policy must not contain a double quote: ${metaCsp}`
    );
  }
  // `content`, optional whitespace around `=`, then the placeholder alone in
  // double quotes, single quotes or no quotes at all.
  const attribute = new RegExp(
    `\\bcontent\\s*=\\s*(["']?)${escapeRegExp(placeholder)}\\1`,
    'gi'
  );
  let replaced = 0;
  // The attribute is re-emitted in one canonical spelling, so the read-back
  // check below cannot be fooled by a differently written prefix.
  const result = html.replace(attribute, () => {
    replaced += 1;
    return `content="${metaCsp}"`;
  });
  if (replaced !== 1) {
    throw new Error(
      `CSP placeholder "${placeholder}" found ${replaced} times in index.html as a content ` +
        'attribute (the template must use content="__WHALE_CSP__" exactly once)'
    );
  }
  if (!result.includes(`content="${metaCsp}"`)) {
    throw new Error('CSP: the injected meta policy was not written back verbatim');
  }
  return result;
}

function injectCspIntoHtml(id, policy, dist) {
  const htmlPath = path.join(dist, id, 'index.html');
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`CSP: ${id}/index.html was not produced by webpack`);
  }
  const content = fs.readFileSync(htmlPath, 'utf8');
  const placeholder = policy.placeholder;
  let rewritten;
  try {
    rewritten = injectMetaCsp(
      content,
      placeholder,
      buildMetaCspForExtension(policy, id)
    );
  } catch (error) {
    throw new Error(
      `Extension ${id}: ${error instanceof Error ? error.message : error}`,
      { cause: error }
    );
  }
  fs.writeFileSync(htmlPath, rewritten, 'utf8');
}

function replaceManifestPlaceholder(content, id, manifest) {
  if (!content.includes(MANIFEST_PLACEHOLDER)) {
    throw new Error(`Extension ${id}: manifest placeholder not found`);
  }
  return content.replace(MANIFEST_PLACEHOLDER, () => JSON.stringify(manifest));
}

function injectManifestIntoApi(id, manifest, dist) {
  const apiPath = path.join(dist, id, 'extension-api.js');
  if (!fs.existsSync(apiPath)) return;

  const content = fs.readFileSync(apiPath, 'utf8');
  fs.writeFileSync(
    apiPath,
    replaceManifestPlaceholder(content, id, manifest),
    'utf8'
  );
}

function fixHtmlAssetPaths(id, dist) {
  const htmlPath = path.join(dist, id, 'index.html');
  if (!fs.existsSync(htmlPath)) return;

  let content = fs.readFileSync(htmlPath, 'utf8');
  // Webpack injected paths like `text-editor/bundle.js` or `../text-editor/bundle.js`;
  // the assets actually live next to the HTML, so normalize to `./bundle.js` etc.
  const bundlePattern = new RegExp(`(src=["'])(?:\\.\\./)?${id}/bundle\\.js(["'])`, 'g');
  const cssPattern = new RegExp(`(href=["'])(?:\\.\\./)?${id}/styles\\.css(["'])`, 'g');
  content = content.replace(bundlePattern, '$1./bundle.js$2');
  content = content.replace(cssPattern, '$1./styles.css$2');
  fs.writeFileSync(htmlPath, content, 'utf8');
}

/**
 * Keep the drawio webapp runtime, not the unused drawio-desktop distribution.
 * These exclusions are based on the loaded index.html/app.min.js references:
 * open.html stays because OPEN_FORM/OpenDialog still references it.
 * The copied index pins both lazy viewer URLs to viewer-static.min.js below;
 * viewer.min.js is the separate standalone viewer. The active service worker imports
 * workbox-f163abaa; workbox-9fe249eb is an orphaned older bundle.
 */
function shouldCopyDrawioAsset(relativePath) {
  const rel = relativePath.replace(/\\/g, '/');
  if (rel === 'META-INF' || rel.startsWith('META-INF/')) return false;
  if (rel === 'electron.js' || rel === 'electronFilesWorker.js') return false;
  if (rel === 'node_modules' || rel.startsWith('node_modules/')) return false;
  if (rel.endsWith('.map')) return false;
  if (rel === 'js/viewer.min.js' || rel === 'workbox-9fe249eb.js') return false;
  return true;
}

const DRAWIO_OFFLINE_VIEWER_MARKER = '<!-- whale-offline-viewer -->';

/** Pin both lazy viewer paths of the drawio HTML shell page to the packaged asset instead of the CDN. */
function configureDrawioOfflineViewer(html) {
  if (html.includes(DRAWIO_OFFLINE_VIEWER_MARKER)) return html;
  if (!html.includes('<head>')) {
    throw new Error('drawio-editor: <head> not found in drawio-assets/index.html');
  }
  const config = `${DRAWIO_OFFLINE_VIEWER_MARKER}\n<script>\n` +
    "window.DRAWIO_VIEWER_URL = new URL('js/viewer-static.min.js', window.location.href).href;\n" +
    'window.VIEWER_URL = window.DRAWIO_VIEWER_URL;\n' +
    '</script>';
  return html.replace('<head>', () => `<head>\n${config}`);
}

const DRAWIO_OFFLINE_PRECONFIG_MARKER = '/* whale-offline-preconfig */';

/** PreConfig runs after index.html and resets the viewer globals to null. */
function configureDrawioPreConfig(source) {
  if (source.includes(DRAWIO_OFFLINE_PRECONFIG_MARKER)) return source;
  const baseNeedle = 'window.DRAWIO_BASE_URL = null;';
  const viewerNeedle = 'window.DRAWIO_VIEWER_URL = null;';
  if (!source.includes(baseNeedle) || !source.includes(viewerNeedle)) {
    throw new Error('drawio-editor: expected offline URL resets not found in js/PreConfig.js');
  }
  return source
    .replace(
      baseNeedle,
      () => `${DRAWIO_OFFLINE_PRECONFIG_MARKER}\n` +
        "window.DRAWIO_BASE_URL = new URL('.', window.location.href).href.replace(/\\/$/, '');"
    )
    .replace(
      viewerNeedle,
      () => "window.DRAWIO_VIEWER_URL = new URL('js/viewer-static.min.js', window.location.href).href;\n" +
        'window.VIEWER_URL = window.DRAWIO_VIEWER_URL;\n' +
        "window.DRAWIO_LIGHTBOX_URL = new URL('.', window.location.href).href.replace(/\\/$/, '');"
    );
}

/**
 * Copies runtime assets pulled from node_modules. Excalidraw registers every
 * font in dist/prod/fonts as a FontFace under window.EXCALIDRAW_ASSET_PATH and
 * loads the unicode-range subsets its canvas text needs through url() — the
 * handwritten (incl. Chinese Xiaolai) fonts render from these bundled copies
 * (verified in the packaged build, 2026-11-25). Only fetch() is unavailable on
 * the extension scheme, which affects the font inlining of SVG export alone.
 */
function copyExtensionRuntimeAssets(id, dist) {
  if (id === 'excalidraw-editor') {
    const destDir = path.join(dist, id);
    if (!fs.existsSync(destDir)) return;
    const fontsSrc = path.join(
      ROOT,
      'node_modules',
      '@excalidraw',
      'excalidraw',
      'dist',
      'prod',
      'fonts'
    );
    if (fs.existsSync(fontsSrc)) {
      fs.cpSync(fontsSrc, path.join(destDir, 'fonts'), { recursive: true });
    } else {
      console.warn(`excalidraw-editor: fonts not found at ${fontsSrc}`);
    }
    return;
  }

  if (id === 'drawio-editor') {
    const destDir = path.join(dist, id);
    if (!fs.existsSync(destDir)) return;
    const drawioSrc = path.join(ROOT, 'node_modules', 'drawio-offline');
    if (!fs.existsSync(drawioSrc)) {
      console.warn(
        `drawio-editor: drawio-offline not found at ${drawioSrc}. ` +
          'Run "npm install drawio-offline --save-dev" to enable the Draw.io editor.'
      );
      return;
    }
    const assetsDest = path.join(destDir, 'drawio-assets');
    console.log('drawio-editor: copying draw.io assets (this may take a moment)...');
    fs.cpSync(drawioSrc, assetsDest, {
      recursive: true,
      filter: (srcPath) => {
        const rel = path.relative(drawioSrc, srcPath);
        // NOTE: do NOT skip math/jax/ — drawio's App.main() blocks on
        // loading math/jax/output/SVG/fonts/TeX/fontdata.js before posting
        // its `init` message. Skipping the subtree produces a 404 that
        // prevents the bridge from ever seeing `init`. The earlier EPERM
        // errors were a Windows file-locking flake, not a permanent issue.
        return shouldCopyDrawioAsset(rel);
      },
    });
    const drawioIndex = path.join(assetsDest, 'index.html');
    fs.writeFileSync(
      drawioIndex,
      configureDrawioOfflineViewer(fs.readFileSync(drawioIndex, 'utf8')),
      'utf8'
    );
    const preConfigPath = path.join(assetsDest, 'js', 'PreConfig.js');
    fs.writeFileSync(
      preConfigPath,
      configureDrawioPreConfig(fs.readFileSync(preConfigPath, 'utf8')),
      'utf8'
    );
    return;
  }

  if (id === 'heic-viewer') {
    // libheif-js (HEIC/HEIF → RGBA) is an emscripten module. fetch on
    // whale-extension:// is unreliable, so the extension requests the wasm
    // bytes via the host IPC bridge and feeds them to emscripten as
    // `wasmBinary` (see src/extensions/heic-viewer/index.ts getLibheif).
    // Copy the wasm next to the bundle; it must NOT be bundled.
    const destDir = path.join(dist, id);
    if (!fs.existsSync(destDir)) return;
    const wasmSrc = path.join(
      ROOT,
      'node_modules',
      'libheif-js',
      'libheif-wasm',
      'libheif.wasm'
    );
    if (fs.existsSync(wasmSrc)) {
      fs.copyFileSync(wasmSrc, path.join(destDir, 'libheif.wasm'));
    } else {
      console.warn(`heic-viewer: libheif wasm not found at ${wasmSrc}`);
    }
    return;
  }
}

/**
 * Builds the complete extension tree into `dist` — a staging folder, never
 * the live one (see `main`). Returns the number of extensions.
 *
 * `dev` compiles for development: unminified bundles with source maps, the
 * same sources and post-processing, so what runs in `npm run dev` is still
 * what `npm run build` ships.
 */
function buildInto(dist, { dev = false } = {}) {
  const sharedApi = path.join(dist, SHARED_API_DIRNAME, 'extension-api.js');
  ensureDir(path.dirname(sharedApi));
  fs.copyFileSync(SHARED_API_SOURCE, sharedApi);

  const extensions = discoverExtensions();
  if (extensions.length === 0) {
    console.log('No extensions found in', SRC_EXTENSIONS);
    fs.writeFileSync(
      path.join(dist, 'registry.json'),
      JSON.stringify({ extensions: [], generatedAt: new Date().toISOString() }, null, 2)
    );
    return 0;
  }

  // Fail before webpack if a viewer lacks a policy entry: the alternative is a
  // shipped HTML file with an unresolved `__WHALE_CSP__` attribute (CSP would
  // then be dropped entirely by Chromium, silently un-protecting the iframe).
  const cspPolicy = loadCspPolicy();
  const missingCsp = extensions
    .map((entry) => entry.id)
    .filter((id) => !Object.prototype.hasOwnProperty.call(cspPolicy.extensions, id));
  if (missingCsp.length > 0) {
    throw new Error(
      `CSP policy: missing entries for ${missingCsp.join(', ')} in ${CSP_POLICY_FILE}`
    );
  }

  for (const { id } of extensions) {
    copyExtensionStaticFiles(id, dist);
    // Copy the shared api into each extension folder so relative ./extension-api.js works.
    fs.copyFileSync(sharedApi, path.join(dist, id, 'extension-api.js'));
  }

  // Run webpack for bundled TypeScript entries.
  const webpackConfig = path.join(ROOT, '.erb', 'configs', 'webpack.config.extensions.ts');
  const mode = dev ? 'development' : 'production';
  try {
    execSync(
      // The config path is quoted: a checkout under a directory with spaces
      // ("C:\My Projects\WhaleTag") would otherwise split into two arguments.
      // The staging folder travels in the environment for the same reason.
      `npx cross-env TS_NODE_TRANSPILE_ONLY=true webpack --config "${webpackConfig}"`,
      {
        cwd: ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          NODE_ENV: mode,
          WHALE_EXTENSIONS_MODE: mode,
          WHALE_EXTENSIONS_OUT: dist,
        },
      }
    );
  } catch {
    // Throw (instead of process.exit) so the --watch loop can report the
    // failure and keep watching for the next edit; the caller below exits 1.
    throw new Error('Webpack build for extensions failed');
  }

  // After webpack, inject manifest into each extension's extension-api.js,
  // synthesize the shared CSP into the built HTML, and fix HtmlWebpackPlugin's
  // asset paths (it mis-computes relative paths when output.filename includes
  // the entry name as a directory segment).
  // Emit the per-extension header policies next to the built folders: the
  // whale-extension:// protocol handler serves them as a real CSP header
  // (frame-ancestors only has an effect when it is not meta-delivered).
  writeCspManifest(cspPolicy, dist);

  for (const { id, manifest } of extensions) {
    injectManifestIntoApi(id, manifest, dist);
    injectCspIntoHtml(id, cspPolicy, dist);
    fixHtmlAssetPaths(id, dist);
    copyExtensionRuntimeAssets(id, dist);
  }

  const registry = {
    extensions: extensions.map((e) => e.manifest),
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dist, 'registry.json'),
    JSON.stringify(registry, null, 2)
  );
  return extensions.length;
}

// --- Stage, then publish ---------------------------------------------------

/** Synchronous pause between rename retries: the build has no event-loop work
 *  to do while it waits. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows refuses to move a folder while anything holds a handle inside it
 *  (the running app reading a chunk, a virus scanner, the search indexer).
 *  Those handles are short-lived, so the move is retried instead of failing. */
function isTransientRenameError(error) {
  return ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error?.code);
}

/**
 * `rename`, retried while Windows reports a refusal that clears by itself. One
 * that does not is thrown at once, and so is the last one once the attempts
 * are used up. `rename` and `sleep` are inputs for the tests.
 */
function renameWithRetry(
  src,
  dest,
  { attempts = 20, delayMs = 50, rename = fs.renameSync, sleep = sleepSync } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return rename(src, dest);
    } catch (error) {
      if (attempt >= attempts || !isTransientRenameError(error)) throw error;
      sleep(delayMs);
    }
  }
}

/** Whether the process `pid` exists. Signal 0 only probes. */
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process is there, it just belongs to another user.
    return error.code === 'EPERM';
  }
}

function removeBuildDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch (error) {
    console.warn(
      `[extensions] could not remove ${dir} (${error.message}); the next build sweeps it`
    );
  }
}

/** Removes the build folders of builds that died between staging and cleanup
 *  (Ctrl+C mid-build, a crash in webpack): those of processes that are gone,
 *  and this process's own from earlier builds. A folder that belongs to a
 *  build still running in another process is left alone, and so is one that
 *  still parks a tree in `old/`: `publishTree` could not roll back, and until
 *  a build has published again that tree is the only previous build there is
 *  (`keepRescue: false` is for after such a publish). A PID that Windows has
 *  handed to a new process keeps its dead build's folder until that process
 *  exits; that only costs disk space. Returns what went. */
function sweepStaleBuildDirs(
  parent,
  { prefix = BUILD_TMP_PREFIX, isAlive = isProcessAlive, keepRescue = true } = {}
) {
  const removed = [];
  if (!fs.existsSync(parent)) return removed;
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const dir = path.join(parent, entry.name);
    if (keepRescue && fs.existsSync(path.join(dir, 'old'))) continue;
    const owner = /^(\d+)-/.exec(entry.name.slice(prefix.length));
    if (!owner) continue;
    const pid = Number(owner[1]);
    if (pid !== process.pid && isAlive(pid)) continue;
    removeBuildDir(dir);
    removed.push(entry.name);
  }
  return removed;
}

/** A fresh folder for one build: `staging` receives the complete output and
 *  `old` takes the previous output for the instant of the swap. */
function createBuildDir() {
  const parent = path.dirname(DIST_EXTENSIONS);
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, `${BUILD_TMP_PREFIX}${process.pid}-`));
  return { root, staging: path.join(root, 'staging'), old: path.join(root, 'old') };
}

/**
 * Makes `staging` the tree at `live` without ever exposing a half-built one.
 * The live folder moves aside, the staged one takes its place: a running app
 * reads either the previous complete build or the new one, and the path is
 * missing only between those two renames — a moment, or for as long as the
 * second one is retried (a second at most). If the second hop fails, the
 * previous tree is put straight back. Should that fail as well, `old` is the
 * only copy of the previous build: it is left there and reported, and
 * `discardFailedBuild` keeps the folder.
 */
function publishTree(
  { staging, live, old },
  { rename = renameWithRetry, exists = fs.existsSync } = {}
) {
  const hadLive = exists(live);
  if (hadLive) rename(live, old);
  try {
    rename(staging, live);
  } catch (error) {
    if (hadLive) {
      try {
        rename(old, live);
      } catch (rollbackError) {
        const state = exists(live)
          ? `${live} was taken by another tree`
          : `nothing is at ${live}`;
        console.error(
          `[extensions] could not put the previous build back from ${old} (${state}); ` +
            'it is still there, and so is the build folder: ' +
            (rollbackError instanceof Error ? rollbackError.message : rollbackError)
        );
      }
    }
    throw error;
  }
}

/**
 * Cleans up after a build that failed. Nothing is left behind, with one
 * exception: when the swap could not be rolled back, the previous build
 * exists only as `old` of that build, so the folder stays where it is.
 * Returns whether the folder was removed.
 */
function discardFailedBuild({ root, old }) {
  if (fs.existsSync(old)) return false;
  removeBuildDir(root);
  return true;
}

function main({ dev = false } = {}) {
  const startedAt = Date.now();
  console.log(`Building Whale extensions${dev ? ' (development)' : ''}...`);

  const parent = path.dirname(DIST_EXTENSIONS);
  sweepStaleBuildDirs(parent);
  const build = createBuildDir();
  let built;
  try {
    built = buildInto(build.staging, { dev });
    publishTree({ staging: build.staging, live: DIST_EXTENSIONS, old: build.old });
  } catch (error) {
    // Normally the live tree is as it was, or back in place, and the staged
    // output is dropped: a failed build leaves exactly the previous build
    // behind. The one case that is neither — the swap could not be rolled
    // back — keeps its folder (`discardFailedBuild`).
    discardFailedBuild(build);
    throw error;
  }
  // From here on `old` is the tree that was live until a moment ago.
  removeBuildDir(build.root);
  // A complete tree is published, so no folder kept as a rescue copy has
  // anything left to rescue.
  sweepStaleBuildDirs(parent, { keepRescue: false });
  console.log(
    `Built ${built} extension(s) to ${DIST_EXTENSIONS} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );
}

function parseBuildFlags(argv) {
  const flags = {
    watch: argv.includes('--watch'),
    dev: argv.includes('--dev'),
    skipInitial: argv.includes('--skip-initial'),
  };
  if (flags.skipInitial && !flags.watch) {
    throw new Error('--skip-initial only makes sense together with --watch');
  }
  return flags;
}

/**
 * Rebuild on source changes (`npm run watch:extensions`, and inside
 * `npm run dev`). The script used to accept the flag and silently ignore it,
 * so devs watched a stale dist. Debounced because one save produces several
 * events. A rebuild that fails leaves the live tree as it is — the previous
 * build — and the loop keeps watching.
 */
function watchSources({ dev = false } = {}) {
  let timer = null;
  const rebuild = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        main({ dev });
      } catch (error) {
        // Keep the watcher alive: a transient syntax error is exactly what the
        // loop is for.
        console.error(
          '[extensions] rebuild failed:',
          error instanceof Error ? error.message : error
        );
      }
    }, 400);
    timer.unref?.();
  };

  try {
    fs.watch(SRC_EXTENSIONS, { recursive: true }, (_event, name) => {
      if (!name) return;
      const rel = String(name);
      if (rel.includes('node_modules')) return;
      console.log(`[extensions] change: ${rel}`);
      rebuild();
    });
  } catch (error) {
    // recursive watch is unsupported on some platforms (older Linux); a single
    // build already ran, so warn instead of pretending to watch.
    console.warn(
      '[extensions] --watch is not supported on this platform:',
      error instanceof Error ? error.message : error
    );
    return;
  }
  console.log(
    `[extensions] watching ${SRC_EXTENSIONS} for changes${dev ? ' (development build)' : ''}...`
  );
}

module.exports = {
  replaceManifestPlaceholder,
  injectMetaCsp,
  shouldCopyDrawioAsset,
  configureDrawioOfflineViewer,
  configureDrawioPreConfig,
  // Exported for build-extensions.test.ts: the synthesis is pure, so the
  // regression test can pin the baseline without running webpack.
  loadCspPolicy,
  buildCspForExtension,
  buildMetaCspForExtension,
  buildCspManifest,
  writeCspManifest,
  CSP_POLICY_FILE,
  CSP_MANIFEST_FILENAME,
  REQUIRED_CSP_DIRECTIVES,
  META_OMITTED_DIRECTIVES,
  // The publish step, exercised on scratch folders by build-extensions.test.ts.
  publishTree,
  discardFailedBuild,
  renameWithRetry,
  sweepStaleBuildDirs,
  parseBuildFlags,
  BUILD_TMP_PREFIX,
  DIST_EXTENSIONS,
};

if (require.main === module) {
  let flags;
  try {
    flags = parseBuildFlags(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  // `dev` builds the extensions right before starting this watcher and passes
  // `--skip-initial`, so the same build does not run twice at start-up. With
  // nothing published yet there is no build to skip: a watcher needs a tree.
  if (!flags.skipInitial || !fs.existsSync(DIST_EXTENSIONS)) {
    try {
      main({ dev: flags.dev });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  }
  if (flags.watch) watchSources({ dev: flags.dev });
}
