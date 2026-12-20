import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const {
  replaceManifestPlaceholder,
  shouldCopyDrawioAsset,
  configureDrawioOfflineViewer,
  configureDrawioPreConfig,
} = require('./build-extensions.js') as {
  replaceManifestPlaceholder: (
    content: string,
    id: string,
    manifest: Record<string, unknown>
  ) => string;
  shouldCopyDrawioAsset: (relativePath: string) => boolean;
  configureDrawioOfflineViewer: (html: string) => string;
  configureDrawioPreConfig: (source: string) => string;
};

describe('extension manifest injection', () => {
  it('replaces the placeholder with the serialized manifest', () => {
    const manifest = { id: 'text-editor', fileTypes: ['txt'] };
    const result = replaceManifestPlaceholder(
      'before /* MANIFEST_INJECTED_BY_BUILD */ {} after',
      'text-editor',
      manifest
    );

    assert.equal(
      result,
      'before {"id":"text-editor","fileTypes":["txt"]} after'
    );
  });

  it('does not expand dollar replacement sequences in manifest values', () => {
    const manifest = {
      id: 'text-editor',
      description: 'literal $& $` $\' $1',
    };
    const result = replaceManifestPlaceholder(
      'before /* MANIFEST_INJECTED_BY_BUILD */ {} after',
      'text-editor',
      manifest
    );

    assert.equal(result, `before ${JSON.stringify(manifest)} after`);
  });

  it('fails closed when the placeholder is missing', () => {
    assert.throws(
      () =>
        replaceManifestPlaceholder('manifest: {}', 'text-editor', {
          id: 'text-editor',
        }),
      /Extension text-editor: manifest placeholder not found/
    );
  });
});

describe('drawio asset copy filter', () => {
  it('drops desktop dependencies, source maps and unused viewer bundles', () => {
    const excluded = [
      'META-INF',
      'META-INF/maven/plugin.xml',
      'electron.js',
      'electronFilesWorker.js',
      'node_modules',
      'node_modules/commander/index.js',
      'js/app.min.js.map',
      'js/viewer.min.js',
      'workbox-9fe249eb.js',
    ];

    for (const relativePath of excluded) {
      assert.equal(shouldCopyDrawioAsset(relativePath), false, relativePath);
    }
    assert.equal(
      shouldCopyDrawioAsset('node_modules\\commander\\index.js'),
      false
    );
  });

  it('keeps every asset on the editor runtime path', () => {
    const retained = [
      'index.html',
      'open.html',
      'js/app.min.js',
      'js/viewer-static.min.js',
      'js/diagramly/DesktopLibrary.js',
      'js/diagramly/ElectronApp.js',
      'math/jax/output/SVG/fonts/TeX/fontdata.js',
      'stencils/basic.xml',
      'templates/basic.xml',
      'service-worker.js',
      'workbox-f163abaa.js',
    ];

    for (const relativePath of retained) {
      assert.equal(shouldCopyDrawioAsset(relativePath), true, relativePath);
    }
  });

  it('pins HTML viewer and lightbox URLs to the packaged offline asset', () => {
    const html = '<html><head><script>window.APP = true;</script></head></html>';
    const configured = configureDrawioOfflineViewer(html);
    assert.ok(configured.includes("new URL('js/viewer-static.min.js', window.location.href).href"));
    assert.ok(configured.includes('window.VIEWER_URL = window.DRAWIO_VIEWER_URL'));
    assert.ok(configured.indexOf('window.DRAWIO_VIEWER_URL') < configured.indexOf('window.APP'));
    assert.equal(configureDrawioOfflineViewer(configured), configured);
  });

  it('overrides the vendor PreConfig resets with local viewer and lightbox URLs', () => {
    const baseAssignment =
      "window.DRAWIO_BASE_URL = new URL('.', window.location.href).href.replace(/\\/$/, '')";
    const lightboxAssignment =
      "window.DRAWIO_LIGHTBOX_URL = new URL('.', window.location.href).href.replace(/\\/$/, '')";
    const source = 'window.DRAWIO_BASE_URL = null;\nwindow.DRAWIO_VIEWER_URL = null;';
    const configured = configureDrawioPreConfig(source);
    assert.ok(configured.includes(baseAssignment));
    assert.ok(configured.includes("window.DRAWIO_VIEWER_URL = new URL('js/viewer-static.min.js', window.location.href).href"));
    assert.ok(configured.includes('window.VIEWER_URL = window.DRAWIO_VIEWER_URL'));
    assert.ok(configured.includes(lightboxAssignment));
    assert.equal(configureDrawioPreConfig(configured), configured);
    const reordered = configureDrawioPreConfig(
      'window.DRAWIO_VIEWER_URL = null;\nwindow.DRAWIO_BASE_URL = null;'
    );
    assert.ok(reordered.includes(baseAssignment));
    assert.ok(reordered.includes(lightboxAssignment));
    assert.throws(() => configureDrawioPreConfig('window.APP = true;'), /expected offline URL resets/);
  });
});

// --- Content-Security-Policy ----------------------------------------------
// The policy lives in src/extensions/shared/csp-policy.json and is synthesized
// into each built index.html. These tests pin the security-relevant parts: a
// future viewer that forgets its entry, or an entry that quietly widens
// script-src, must fail here instead of shipping.

const {
  loadCspPolicy,
  buildCspForExtension,
  buildMetaCspForExtension,
  buildCspManifest,
  injectMetaCsp,
  CSP_POLICY_FILE,
  CSP_MANIFEST_FILENAME,
  REQUIRED_CSP_DIRECTIVES,
  META_OMITTED_DIRECTIVES,
} = require('./build-extensions.js') as {
  loadCspPolicy: () => CspPolicy;
  buildCspForExtension: (policy: CspPolicy, id: string) => string;
  buildMetaCspForExtension: (policy: CspPolicy, id: string) => string;
  buildCspManifest: (policy: CspPolicy) => CspManifest;
  injectMetaCsp: (html: string, placeholder: string, metaCsp: string) => string;
  CSP_POLICY_FILE: string;
  CSP_MANIFEST_FILENAME: string;
  REQUIRED_CSP_DIRECTIVES: string[];
  META_OMITTED_DIRECTIVES: string[];
};

interface CspPolicy {
  placeholder: string;
  header: { appOriginPlaceholder: string; frameAncestors: string[] };
  baseline: Record<string, string[]>;
  extensions: Record<string, Record<string, string[]>>;
}

interface CspManifest {
  version: number;
  generatedAt: string;
  appOriginPlaceholder: string;
  baseline: Record<string, string[]>;
  extensions: Record<string, Record<string, string[]>>;
}

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const EXTENSIONS_SRC_DIR = path.join(REPO_ROOT, 'src', 'extensions');

function discoverExtensionIds(): string[] {
  return fs
    .readdirSync(EXTENSIONS_SRC_DIR, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(
          path.join(EXTENSIONS_SRC_DIR, entry.name, 'manifest.json')
        )
    )
    .map((entry) => entry.name)
    .sort();
}

function directiveTokens(csp: string, directive: string): string[] {
  for (const part of csp.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...tokens] = trimmed.split(/\s+/);
    if (name === directive) return tokens;
  }
  return [];
}

describe('extension CSP policy', () => {
  const policy = loadCspPolicy();
  const ids = discoverExtensionIds();

  it('reads the shared policy file', () => {
    assert.ok(fs.existsSync(CSP_POLICY_FILE), CSP_POLICY_FILE);
    assert.ok(policy.placeholder.length > 0);
    assert.ok(ids.length >= 8, `expected the built-in viewers, got ${ids.join(', ')}`);
  });

  it('locks down object/base/frame sinks in the shared baseline', () => {
    for (const directive of REQUIRED_CSP_DIRECTIVES) {
      assert.deepEqual(policy.baseline[directive], ["'none'"], directive);
    }
    // No baseline policy may grant eval or inline script to every viewer.
    assert.equal(policy.baseline['script-src'].includes("'unsafe-eval'"), false);
    assert.equal(policy.baseline['script-src'].includes("'unsafe-inline'"), false);
  });

  it('keeps the header policy anchored on a substituted app origin', () => {
    const { appOriginPlaceholder, frameAncestors } = policy.header;
    assert.equal(appOriginPlaceholder, '__APP_ORIGIN__');
    assert.deepEqual(frameAncestors, ["'self'", appOriginPlaceholder]);
  });

  it('whitelists only the two internal protocols for images', () => {
    const imgSrc = policy.baseline['img-src'];
    assert.ok(imgSrc.includes('whale-extension://*'), 'missing whale-extension');
    assert.ok(imgSrc.includes('whale-file:'), 'missing whale-file');
    assert.equal(imgSrc.some((token) => token === 'http:' || token === 'https:'), false);
  });

  it('has an entry for every extension and no unknown entries', () => {
    for (const id of ids) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(policy.extensions, id),
        `no CSP entry for extension ${id}`
      );
    }
    for (const id of Object.keys(policy.extensions)) {
      assert.ok(ids.includes(id), `CSP entry for unknown extension ${id}`);
    }
  });

  it('synthesizes every policy with the baseline protections intact', () => {
    for (const id of ids) {
      const csp = buildCspForExtension(policy, id);
      for (const directive of REQUIRED_CSP_DIRECTIVES) {
        assert.deepEqual(directiveTokens(csp, directive), ["'none'"], `${id}:${directive}`);
      }
      assert.deepEqual(directiveTokens(csp, 'default-src'), ["'self'"], id);
      assert.ok(directiveTokens(csp, 'img-src').includes('whale-file:'), id);
      // Stable serialization: no duplicate tokens inside a directive.
      for (const part of csp.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const tokens = trimmed.split(/\s+/);
        assert.equal(new Set(tokens).size, tokens.length, `${id}: ${trimmed}`);
      }
    }
  });

  it('strips meta-ignored directives from the injected meta policy', () => {
    // `frame-ancestors` is ignored in meta-delivered policies; leaving it in
    // makes Chromium log an error on every extension load. The response header
    // (see the manifest describe below) is the only place it belongs.
    assert.deepEqual(META_OMITTED_DIRECTIVES, ['frame-ancestors']);
    const requiredMeta = REQUIRED_CSP_DIRECTIVES.filter(
      (directive) => !META_OMITTED_DIRECTIVES.includes(directive)
    );
    for (const id of ids) {
      const meta = buildMetaCspForExtension(policy, id);
      assert.equal(meta.includes('frame-ancestors'), false, `${id}:frame-ancestors`);
      for (const directive of requiredMeta) {
        assert.deepEqual(directiveTokens(meta, directive), ["'none'"], `${id}:${directive}`);
      }
      assert.deepEqual(directiveTokens(meta, 'default-src'), ["'self'"], id);
      assert.ok(directiveTokens(meta, 'img-src').includes('whale-file:'), id);
      // Nothing else got dropped along the way.
      for (const directive of Object.keys(policy.baseline)) {
        if (META_OMITTED_DIRECTIVES.includes(directive)) continue;
        assert.ok(directiveTokens(meta, directive).length > 0, `${id}:${directive}`);
      }
    }
  });

  it('keeps eval / remote privileges on the extensions that need them', () => {
    for (const id of ids) {
      const csp = buildCspForExtension(policy, id);
      const scriptTokens = directiveTokens(csp, 'script-src');
      const imgTokens = directiveTokens(csp, 'img-src');
      const allowsEval = scriptTokens.includes("'unsafe-eval'");
      const allowsWasmEval = scriptTokens.includes("'wasm-unsafe-eval'");
      // draw.io ships a legacy Monaco-ish bundle; heic decodes wasm.
      assert.equal(allowsEval, id === 'drawio-editor' || id === 'heic-viewer', `${id}:unsafe-eval`);
      assert.equal(allowsWasmEval, id === 'heic-viewer', `${id}:wasm-unsafe-eval`);
      // html-viewer renders remote <img>; everything else stays local.
      const allowsRemoteImages = imgTokens.includes('https:') && imgTokens.includes('http:');
      assert.equal(allowsRemoteImages, id === 'html-viewer', `${id}:remote-images`);
    }
  });

  it('keeps every source template on the placeholder instead of a hardcoded policy', () => {
    for (const id of ids) {
      const htmlPath = path.join(EXTENSIONS_SRC_DIR, id, 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');
      assert.ok(
        html.includes(`content="${policy.placeholder}"`),
        `${id}/index.html must use content="${policy.placeholder}"`
      );
      for (const directive of [
        'default-src',
        'script-src',
        'object-src',
        'frame-ancestors',
      ]) {
        assert.equal(
          html.includes(directive),
          false,
          `${id}/index.html still hardcodes ${directive}`
        );
      }
    }
  });
});

// The protocol handler cannot use the meta policy for `frame-ancestors`
// (Chromium drops that directive from meta-delivered policies), so the build
// also emits `dist/extensions/csp-policy.generated.json` and main.ts serves it
// as a response header. These tests pin the generated contract: it must carry
// the same baseline protections, must allow the app shell to frame the
// document, and must leave runtime substitution to the main process.
describe('extension CSP header manifest', () => {
  const policy = loadCspPolicy();
  const ids = discoverExtensionIds();
  const manifest = buildCspManifest(policy);

  it('is generated from the same policy file', () => {
    assert.equal(manifest.version, 1);
    assert.equal(manifest.appOriginPlaceholder, policy.header.appOriginPlaceholder);
    assert.equal(typeof manifest.generatedAt, 'string');
  });

  it('covers every extension and nothing else', () => {
    assert.deepEqual(Object.keys(manifest.extensions).sort(), ids.slice().sort());
  });

  it('allows the app shell to frame the document', () => {
    const expected = ["'self'", policy.header.appOriginPlaceholder];
    assert.deepEqual(manifest.baseline['frame-ancestors'], expected);
    for (const [id, directives] of Object.entries(manifest.extensions)) {
      assert.deepEqual(directives['frame-ancestors'], expected, id);
    }
    // The meta tag must NOT carry it: Chromium logs a console error for every
    // meta-delivered frame-ancestors (the real-window smoke asserts no console
    // errors), and the header is the only channel that enforces it anyway.
    assert.equal(
      buildMetaCspForExtension(policy, 'json-viewer').includes('frame-ancestors'),
      false
    );
  });

  it('keeps the baseline protections in every header policy', () => {
    for (const [id, directives] of Object.entries(manifest.extensions)) {
      for (const directive of REQUIRED_CSP_DIRECTIVES) {
        // `frame-ancestors` is the one directive the header intentionally
        // changes: the app shell must be allowed to frame the document.
        if (directive === 'frame-ancestors') continue;
        assert.deepEqual(directives[directive], ["'none'"], `${id}:${directive}`);
      }
      assert.deepEqual(
        directives['frame-ancestors'],
        ["'self'", policy.header.appOriginPlaceholder],
        `${id}:frame-ancestors`
      );
      assert.deepEqual(directives['default-src'], ["'self'"], id);
      assert.ok(directives['img-src'].includes('whale-file:'), id);
      for (const [directive, tokens] of Object.entries(directives)) {
        assert.equal(new Set(tokens).size, tokens.length, `${id}:${directive}`);
      }
    }
  });

  it('keeps eval privileges on the extensions that need them, and nowhere else', () => {
    for (const id of ids) {
      const scriptTokens = manifest.extensions[id]['script-src'];
      assert.equal(
        scriptTokens.includes("'unsafe-eval'"),
        id === 'drawio-editor' || id === 'heic-viewer',
        `${id}:unsafe-eval`
      );
      assert.equal(
        scriptTokens.includes("'unsafe-inline'"),
        id === 'drawio-editor',
        `${id}:unsafe-inline`
      );
    }
  });

  it('leaves the runtime placeholder for the main process instead of a literal origin', () => {
    const serialized = JSON.stringify(manifest);
    assert.equal(serialized.includes(policy.placeholder), false);
    assert.equal(serialized.includes('"file:"'), false);
    assert.equal(serialized.includes('http://localhost'), false);
  });

  it('uses the artifact name the main process reads and validates its shape', () => {
    assert.equal(CSP_MANIFEST_FILENAME, 'csp-policy.generated.json');
    const mainModule = require('../src/main/extension-csp') as {
      CSP_MANIFEST_FILENAME: string;
      parseCspManifest: (raw: unknown) => unknown;
    };
    assert.equal(CSP_MANIFEST_FILENAME, mainModule.CSP_MANIFEST_FILENAME);
    assert.ok(
      mainModule.parseCspManifest(manifest),
      'the main process validator must accept the generated manifest'
    );
  });
});

// The built index.html is produced in two steps: webpack re-serializes the
// template with the placeholder as the attribute value, then the build script
// swaps the placeholder for the policy. The swap must own the quoting: in an
// unquoted attribute the policy would end at its first space, leaving a bare
// `default-src` that blocks the viewer's own bundle (every packaged extension
// showed "The extension failed to load" on 2026-12-06, after webpack 5.105 →
// 5.113 started dropping the quotes).
describe('extension CSP meta injection', () => {
  const policy = loadCspPolicy();
  const ids = discoverExtensionIds();
  const { placeholder } = policy;

  it('writes a quoted attribute whatever quoting webpack left on the placeholder', () => {
    // The head of the file webpack 5.113 emitted for 0.7.0.
    const unquoted =
      '<!doctype html><html lang=en><head><meta charset=UTF-8>' +
      `<meta http-equiv=Content-Security-Policy content=${placeholder}>` +
      '<title>Text Editor</title></head><body></body></html>';
    assert.equal(
      injectMetaCsp(
        unquoted,
        placeholder,
        "default-src 'self'; script-src 'self';"
      ),
      '<!doctype html><html lang=en><head><meta charset=UTF-8>' +
        `<meta http-equiv=Content-Security-Policy content="default-src 'self'; script-src 'self';">` +
        '<title>Text Editor</title></head><body></body></html>'
    );

    // The source template, in case a future webpack keeps its quotes.
    const template = `<meta\n      http-equiv="Content-Security-Policy"\n      content="${placeholder}"\n    />`;
    assert.equal(
      injectMetaCsp(template, placeholder, "default-src 'self';"),
      `<meta\n      http-equiv="Content-Security-Policy"\n      content="default-src 'self';"\n    />`
    );

    // Attribute name case and whitespace around `=` do not matter either:
    // the attribute is re-emitted in one canonical spelling.
    assert.equal(
      injectMetaCsp(
        `<META CONTENT = '${placeholder}'>`,
        placeholder,
        "default-src 'self';"
      ),
      `<META content="default-src 'self';">`
    );
  });

  it('yields a policy the HTML tokenizer reads back whole, for every viewer', () => {
    for (const id of ids) {
      const meta = buildMetaCspForExtension(policy, id);
      const html = injectMetaCsp(
        `<meta http-equiv=Content-Security-Policy content=${placeholder}><script src=./bundle.js>`,
        placeholder,
        meta
      );
      // A quoted value runs to the closing quote, so this is what the
      // browser sees (an unquoted one would have stopped at "default-src").
      const readBack = /content="([^"]*)"/.exec(html);
      assert.ok(readBack, `${id}: no quoted content attribute`);
      assert.equal(readBack[1], meta, id);
      assert.ok(meta.startsWith("default-src 'self';"), `${id}: ${meta}`);
      // Exactly one content attribute, nothing left unquoted.
      assert.equal(html.match(/\bcontent\s*=/gi)?.length, 1, id);
      assert.equal(html.includes(placeholder), false, id);
      assert.ok(html.endsWith('<script src=./bundle.js>'), `${id}: trailing HTML kept`);
    }
  });

  it('fails closed when the placeholder is missing or ambiguous', () => {
    assert.throws(
      () =>
        injectMetaCsp(
          '<meta content="default-src \'none\'">',
          placeholder,
          "default-src 'self';"
        ),
      /found 0 times in index.html as a content attribute/
    );
    // An occurrence outside an attribute does not count as injected.
    assert.throws(
      () => injectMetaCsp(`<!-- ${placeholder} -->`, placeholder, "default-src 'self';"),
      /found 0 times/
    );
    assert.throws(
      () =>
        injectMetaCsp(
          `<meta content=${placeholder}><meta content=${placeholder}>`,
          placeholder,
          "default-src 'self';"
        ),
      /found 2 times/
    );
  });

  it('refuses a policy it could not quote safely', () => {
    assert.throws(
      () => injectMetaCsp(`<meta content=${placeholder}>`, placeholder, 'default-src "self"'),
      /must not contain a double quote/
    );
  });
});

// The build compiles into a staging folder and swaps it in with two renames,
// so a running `npm run dev` never reads a half-built tree. These run the
// publish step on scratch folders with real `rename` calls; webpack is not
// involved.
const os = require('node:os') as typeof import('node:os');
const {
  publishTree,
  discardFailedBuild,
  renameWithRetry,
  sweepStaleBuildDirs,
  parseBuildFlags,
  BUILD_TMP_PREFIX,
} = require('./build-extensions.js') as {
  publishTree: (
    dirs: { staging: string; live: string; old: string },
    io?: {
      rename?: (src: string, dest: string) => void;
      exists?: (target: string) => boolean;
    }
  ) => void;
  discardFailedBuild: (build: { root: string; old: string }) => boolean;
  renameWithRetry: <T>(
    src: string,
    dest: string,
    options?: {
      attempts?: number;
      delayMs?: number;
      rename?: (from: string, to: string) => T;
      sleep?: (ms: number) => void;
    }
  ) => T;
  sweepStaleBuildDirs: (
    parent: string,
    options?: {
      prefix?: string;
      isAlive?: (pid: number) => boolean;
      keepRescue?: boolean;
    }
  ) => string[];
  parseBuildFlags: (
    argv: readonly string[]
  ) => { watch: boolean; dev: boolean; skipInitial: boolean };
  BUILD_TMP_PREFIX: string;
};

function writeTree(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

function readText(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('extension build publish', () => {
  function scratch(): { live: string; staging: string; old: string } {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-ext-publish-'));
    return {
      live: path.join(parent, 'extensions'),
      staging: path.join(parent, 'staging'),
      old: path.join(parent, 'old'),
    };
  }

  it('replaces the live tree with the staged one in one piece', () => {
    const dirs = scratch();
    writeTree(dirs.live, { 'registry.json': 'old registry', 'text-editor/bundle.js': 'old' });
    writeTree(dirs.staging, {
      'registry.json': 'new registry',
      'text-editor/bundle.js': 'new',
      'text-editor/index.html': '<html></html>',
    });

    publishTree(dirs);

    assert.equal(readText(path.join(dirs.live, 'registry.json')), 'new registry');
    assert.equal(readText(path.join(dirs.live, 'text-editor/bundle.js')), 'new');
    assert.equal(readText(path.join(dirs.live, 'text-editor/index.html')), '<html></html>');
    // The staged folder became the live one; the previous tree waits at `old`
    // until the build script removes it.
    assert.equal(fs.existsSync(dirs.staging), false);
    assert.equal(readText(path.join(dirs.old, 'registry.json')), 'old registry');
  });

  it('publishes straight into an output folder that does not exist yet', () => {
    const dirs = scratch();
    writeTree(dirs.staging, { 'registry.json': 'first build' });

    publishTree(dirs);

    assert.equal(readText(path.join(dirs.live, 'registry.json')), 'first build');
    assert.equal(fs.existsSync(dirs.old), false);
  });

  it('puts the previous tree back when the staged one cannot be moved in', () => {
    const dirs = scratch();
    writeTree(dirs.live, { 'registry.json': 'previous' });
    writeTree(dirs.staging, { 'registry.json': 'next' });
    const refused = new Error('folder in use');
    let hops = 0;

    assert.throws(
      () =>
        publishTree(dirs, {
          rename: (src, dest) => {
            hops += 1;
            // The live folder moves aside; the staged one is refused once.
            if (dest === dirs.live && hops === 2) throw refused;
            fs.renameSync(src, dest);
          },
        }),
      (thrown: unknown) => thrown === refused
    );

    // live → old, staging → live (refused), old → live.
    assert.equal(hops, 3);
    assert.equal(readText(path.join(dirs.live, 'registry.json')), 'previous');
    assert.equal(readText(path.join(dirs.staging, 'registry.json')), 'next');
    assert.equal(fs.existsSync(dirs.old), false);
  });

  it('leaves the live tree untouched when it cannot be moved aside', () => {
    const dirs = scratch();
    writeTree(dirs.live, { 'registry.json': 'previous' });
    writeTree(dirs.staging, { 'registry.json': 'next' });
    const busy = new Error('folder in use');

    assert.throws(
      () =>
        publishTree(dirs, {
          rename: () => {
            throw busy;
          },
        }),
      (thrown: unknown) => thrown === busy
    );

    assert.equal(readText(path.join(dirs.live, 'registry.json')), 'previous');
    assert.equal(readText(path.join(dirs.staging, 'registry.json')), 'next');
  });

  it('keeps the only copy of the previous tree when even the rollback is refused', () => {
    const dirs = scratch();
    writeTree(dirs.live, { 'registry.json': 'previous' });
    writeTree(dirs.staging, { 'registry.json': 'next' });
    const refused = new Error('folder in use');
    const errors: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.join(' '));
    };

    try {
      assert.throws(
        () =>
          publishTree(dirs, {
            rename: (src, dest) => {
              // The live folder moves aside; moving in and back are both refused.
              if (dest === dirs.live) throw refused;
              fs.renameSync(src, dest);
            },
          }),
        (thrown: unknown) => thrown === refused
      );
    } finally {
      console.error = error;
    }

    assert.equal(fs.existsSync(dirs.live), false);
    assert.equal(readText(path.join(dirs.old, 'registry.json')), 'previous');
    assert.equal(readText(path.join(dirs.staging, 'registry.json')), 'next');
    // One report, and it names both folders: nothing tells the user otherwise.
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes(dirs.old));
    assert.ok(errors[0].includes(dirs.live));
  });

  it('reports both trees when another build takes the live folder while this one waits', () => {
    const dirs = scratch();
    const other = path.join(path.dirname(dirs.live), 'other-build');
    writeTree(dirs.live, { 'registry.json': 'previous' });
    writeTree(dirs.staging, { 'registry.json': 'next' });
    writeTree(other, { 'registry.json': 'other' });
    const refused = new Error('folder in use');
    const errors: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.join(' '));
    };
    let hops = 0;

    try {
      assert.throws(
        () =>
          publishTree(dirs, {
            rename: (src, dest) => {
              hops += 1;
              if (hops === 2) {
                // Between the two hops another build publishes into the live folder.
                fs.renameSync(other, dirs.live);
                throw refused;
              }
              if (hops === 3) throw new Error('destination taken');
              fs.renameSync(src, dest);
            },
          }),
        (thrown: unknown) => thrown === refused
      );
    } finally {
      console.error = error;
    }

    // What is live is complete, so nothing is missing; the previous tree is
    // parked, and the report says why it was not put back.
    assert.equal(readText(path.join(dirs.live, 'registry.json')), 'other');
    assert.equal(readText(path.join(dirs.old, 'registry.json')), 'previous');
    assert.equal(readText(path.join(dirs.staging, 'registry.json')), 'next');
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('taken by another tree'));
    assert.ok(errors[0].includes(dirs.old));
  });

  it('drops a failed build, unless the previous tree is still parked in its folder', () => {
    const rolledBack = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-ext-discard-a-'));
    const parked = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-ext-discard-b-'));
    writeTree(rolledBack, { 'staging/registry.json': 'next' });
    writeTree(parked, { 'staging/registry.json': 'next', 'old/registry.json': 'previous' });

    try {
      // The rollback worked (or the live folder was never moved): nothing to keep.
      assert.equal(discardFailedBuild({ root: rolledBack, old: path.join(rolledBack, 'old') }), true);
      assert.equal(fs.existsSync(rolledBack), false);
      // The rollback failed: `old` is the only copy of the previous build.
      assert.equal(discardFailedBuild({ root: parked, old: path.join(parked, 'old') }), false);
      assert.equal(readText(path.join(parked, 'old', 'registry.json')), 'previous');
      assert.equal(readText(path.join(parked, 'staging', 'registry.json')), 'next');
    } finally {
      fs.rmSync(rolledBack, { recursive: true, force: true });
      fs.rmSync(parked, { recursive: true, force: true });
    }
  });
});

describe('extension build rename retry', () => {
  const refused = (code: string): Error & { code: string } =>
    Object.assign(new Error(code), { code });

  it('retries a refusal that clears by itself, and gives up with the last error', () => {
    const calls: string[] = [];
    const sleeps: number[] = [];
    let attempts = 0;

    // Refused twice, through the third time.
    const moved = renameWithRetry('a', 'b', {
      rename: (src, dest) => {
        calls.push(`${src}>${dest}`);
        attempts += 1;
        if (attempts === 1) throw refused('EPERM');
        if (attempts === 2) throw refused('EBUSY');
        return 'moved';
      },
      sleep: (ms) => sleeps.push(ms),
    });
    assert.equal(moved, 'moved');
    assert.deepEqual(calls, ['a>b', 'a>b', 'a>b']);
    assert.deepEqual(sleeps, [50, 50]);

    // Out of attempts: each one is tried, and the last error is the one thrown.
    calls.length = 0;
    sleeps.length = 0;
    attempts = 0;
    const last = refused('EACCES');
    assert.throws(
      () =>
        renameWithRetry('a', 'b', {
          attempts: 3,
          delayMs: 5,
          rename: () => {
            calls.push('try');
            attempts += 1;
            throw attempts < 3 ? refused('EPERM') : last;
          },
          sleep: (ms) => sleeps.push(ms),
        }),
      (thrown: unknown) => thrown === last
    );
    assert.deepEqual(calls, ['try', 'try', 'try']);
    assert.deepEqual(sleeps, [5, 5]);
  });

  it('does not wait for a refusal that will not clear by itself', () => {
    const missing = refused('ENOENT');
    let calls = 0;

    assert.throws(
      () =>
        renameWithRetry('a', 'b', {
          rename: () => {
            calls += 1;
            throw missing;
          },
          sleep: () => assert.fail('a permanent error is not waited out'),
        }),
      (thrown: unknown) => thrown === missing
    );
    assert.equal(calls, 1);
  });
});

describe('stale build folder sweep', () => {
  it('removes the folders of finished builds and keeps those still building', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-ext-sweep-'));
    const dead = path.join(parent, `${BUILD_TMP_PREFIX}4194304-abc123`);
    const own = path.join(parent, `${BUILD_TMP_PREFIX}${process.pid}-own999`);
    const running = path.join(parent, `${BUILD_TMP_PREFIX}4194305-busy01`);
    const unrelated = path.join(parent, 'extensions');
    for (const dir of [dead, own, running, unrelated]) {
      writeTree(dir, { 'staging/registry.json': 'x' });
    }

    // Only 4194305 is "alive"; the real process table is never asked.
    const removed = sweepStaleBuildDirs(parent, { isAlive: (pid) => pid === 4194305 });

    assert.deepEqual(removed.sort(), [path.basename(dead), path.basename(own)].sort());
    assert.equal(fs.existsSync(dead), false);
    assert.equal(fs.existsSync(own), false);
    assert.equal(
      readText(path.join(running, 'staging/registry.json')),
      'x',
      'a build still running in another process keeps its folder'
    );
    assert.equal(readText(path.join(unrelated, 'staging/registry.json')), 'x');

    // A folder that still parks the previous tree in `old/` (a swap that could
    // not be rolled back) outlives dead builds: until one has published again,
    // that tree is the only previous build there is.
    const parked = path.join(parent, `${BUILD_TMP_PREFIX}4194306-parked1`);
    writeTree(parked, { 'staging/registry.json': 'x', 'old/registry.json': 'previous' });
    assert.deepEqual(sweepStaleBuildDirs(parent, { isAlive: (pid) => pid === 4194305 }), []);
    assert.equal(readText(path.join(parked, 'old', 'registry.json')), 'previous');
    // Published: nothing left to rescue. A build still running is still left alone.
    assert.deepEqual(
      sweepStaleBuildDirs(parent, { isAlive: (pid) => pid === 4194305, keepRescue: false }),
      [path.basename(parked)]
    );
    assert.equal(fs.existsSync(parked), false);
    assert.equal(readText(path.join(running, 'staging/registry.json')), 'x');
  });

  it('is a no-op for a folder that does not exist', () => {
    const missing = path.join(os.tmpdir(), `whale-ext-missing-${process.pid}`);
    assert.deepEqual(sweepStaleBuildDirs(missing), []);
  });

  it('keeps a build folder out of the package', () => {
    // `files` is ordered: a later exclusion wins over the earlier include, so
    // the exclusion has to follow `dist/**/*`, not merely exist.
    const builder = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'resources', 'builder.json'), 'utf8')
    ) as { files: string[] };
    const include = builder.files.indexOf('dist/**/*');
    const exclude = builder.files.indexOf(`!dist/${BUILD_TMP_PREFIX}*/**`);
    assert.ok(include >= 0, 'dist/**/* is what gets packaged');
    assert.ok(exclude > include, `!dist/${BUILD_TMP_PREFIX}*/** must follow the dist include`);
  });
});

describe('extension build flags', () => {
  it('reads --watch, --dev and --skip-initial', () => {
    assert.deepEqual(parseBuildFlags([]), { watch: false, dev: false, skipInitial: false });
    assert.deepEqual(parseBuildFlags(['--watch', '--dev', '--skip-initial']), {
      watch: true,
      dev: true,
      skipInitial: true,
    });
  });

  it('refuses --skip-initial without --watch', () => {
    assert.throws(
      () => parseBuildFlags(['--skip-initial']),
      /--skip-initial only makes sense together with --watch/
    );
  });
});
