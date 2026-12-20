import path from 'path';
import fs from 'fs';
import { merge } from 'webpack-merge';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';
import { createBase } from './webpack.config.base';
import { EXTENSIONS_SRC, EXTENSIONS_DIST } from './webpack.paths';

interface ExtensionBuild {
  id: string;
  manifest: Record<string, unknown>;
  entryHtml: string;
  entryTs: string | null;
}

function discoverExtensions(): ExtensionBuild[] {
  if (!fs.existsSync(EXTENSIONS_SRC)) return [];

  const ids = fs
    .readdirSync(EXTENSIONS_SRC, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'shared')
    .map((d) => d.name)
    .sort();
  const extensions: ExtensionBuild[] = [];

  for (const id of ids) {
    const manifestPath = path.join(EXTENSIONS_SRC, id, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    const entryHtml = String(manifest.entryPoint ?? 'index.html');
    const entryName = entryHtml.replace(/\.html?$/i, '');
    const entryTs = path.join(EXTENSIONS_SRC, id, `${entryName}.ts`);
    extensions.push({
      id,
      manifest,
      entryHtml,
      entryTs: fs.existsSync(entryTs) ? entryTs : null,
    });
  }

  return extensions;
}

const extensions = discoverExtensions();
const manifests = Object.fromEntries(
  extensions.map(({ id, manifest }) => [id, manifest])
);

export { manifests };

// scripts/build-extensions.js compiles every extension into a staging folder
// and swaps it into place once complete, and compiles for development under
// `npm run dev`. Both are inputs of this config; with neither set, it writes
// straight into the live folder in production mode.
const outRoot = process.env.WHALE_EXTENSIONS_OUT
  ? path.resolve(process.env.WHALE_EXTENSIONS_OUT)
  : EXTENSIONS_DIST;
const development = process.env.WHALE_EXTENSIONS_MODE === 'development';

// A separate compiler per extension is intentional: with a multi-entry compiler
// [runtime] collapses to "_" in the chunk-loading runtime, while removing it
// would emit every extension's chunks at the output root. Per-extension output
// plus a relative chunkFilename keeps both the emitted files and their runtime
// URLs under <extId>/chunks. splitChunks therefore cannot share across extensions.
// Development and production keep separate caches: alternating `npm run dev`
// with `npm run build` must not throw the other one's work away.
export default extensions.map(({ id, entryHtml, entryTs }) =>
  merge(createBase({ cacheName: `${development ? 'ext-dev' : 'ext'}-${id}` }), {
    name: id,
    mode: development ? 'development' : 'production',
    // Never an `eval` devtool: an extension iframe's CSP carries no
    // 'unsafe-eval' (only drawio and heic do), and eval'd modules would be
    // blocked outright. Development gets sibling `.map` files instead, which
    // `whale-extension://` already serves (mimeForPath).
    devtool: development ? 'source-map' : false,
    target: 'web',
    entry: entryTs ? { [id]: entryTs } : {},
    output: {
      path: path.join(outRoot, id),
      filename: 'bundle.js',
      chunkFilename: 'chunks/[id].[contenthash].js',
      publicPath: '',
      clean: false, // Build script manages the output folder.
    },
    resolve: {
      // A development build is for debugging our own extension code, so
      // third-party packages keep resolving to the entry points a release
      // uses. webpack's own list is `webpack`, the mode and `browser`: in
      // development mode that adds the `development` condition, and
      // Excalidraw's exports map that to its `dist/dev` bundle — a different
      // build from the one that ships. This is webpack's production list with
      // the names it prepends per dependency (`module`, `import`) and the
      // always-matching `default` spelled out.
      ...(development
        ? { conditionNames: ['webpack', 'production', 'browser', 'module', 'import', 'default'] }
        : {}),
      fallback: {
        fs: false,
        path: false,
        os: false,
        crypto: false,
      },
    },
    module: {
      // Keep dynamic imports asynchronous so heavy editor-only dependencies do
      // not inflate the entry bundle. createBase() retains the extensions' safe
      // CommonJS TypeScript compilation.
      parser: {
        javascript: { dynamicImportMode: 'lazy' },
      },
      rules: [
        {
          // Excalidraw (and deps like roughjs) ship ESM that imports without file
          // extensions; webpack's strict ESM resolution rejects those unless we
          // relax fullySpecified for .js/.mjs.
          test: /\.m?js$/,
          resolve: { fullySpecified: false },
        },
        {
          test: /\.css$/,
          // url:false leaves CSS url(...) refs untouched so bundled package CSS
          // (e.g. Excalidraw's @font-face) resolves to files copied next to the
          // extension's styles.css at runtime, rather than needing a font loader.
          use: [
            MiniCssExtractPlugin.loader,
            { loader: 'css-loader', options: { url: false } },
          ],
        },
      ],
    },
    plugins: [
      new MiniCssExtractPlugin({
        filename: 'styles.css',
      }),
      new HtmlWebpackPlugin({
        template: path.join(EXTENSIONS_SRC, id, entryHtml),
        filename: entryHtml,
        chunks: entryTs ? [id] : [],
        inject: 'head',
        minify: false, // Keep CSP meta and extension-api script tag intact.
      }),
    ],
    optimization: {
      minimize: !development,
      // Deduplicate modules shared by this extension's async chunks only.
      splitChunks: { chunks: 'async' },
    },
  })
);
