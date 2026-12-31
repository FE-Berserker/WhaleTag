import path from 'path';
import fs from 'fs';
import type { Configuration } from 'webpack';
import TsconfigPathsPlugin from 'tsconfig-paths-webpack-plugin';
import { ROOT_PATH } from './webpack.paths';

export interface BaseOptions {
  /** Emit ESM (`module: 'esnext'`) from ts-loader so webpack sees dynamic
   *  `import()` as a split point and can code-split + tree-shake. Enable ONLY
   *  for the renderer (React.lazy views).
   *
   *  The MAIN process must NOT enable this: under ESM, webpack's node-plugin
   *  recognises the `createRequire` binding imported from `'module'` and stubs
   *  `createRequire(__filename)` to `undefined` (it can't resolve the path at
   *  build time), which crashes `fulltext.ts` / `thumbnail.ts` at load with
   *  `Cannot read properties of undefined (reading 'resolve')`. Under CommonJS
   *  the import is a plain `require('module')` and createRequire is left alone. */
  esnext?: boolean;
  /**
   * Namespace of the persistent (filesystem) build cache. Required on purpose:
   * every compilation that shares `node_modules/.cache/webpack` must get its
   * own name, otherwise two different configs overwrite each other's pack
   * entries ("Caching failed for pack" / modules built under the other
   * config's rules). The dev configs therefore override the name they inherit
   * from the prod config they merge on top of.
   */
  cacheName: string;
}

/**
 * Files whose contents change how a bundle is built. webpack hashes them and
 * throws the persistent cache away when any of them changes, so editing a
 * config (or a tsconfig that feeds ts-loader / tsconfig-paths) can never leave
 * modules built by the previous config in the cache. Listing the whole
 * `.erb/configs` directory instead of `__filename` alone is what makes this
 * safe for the configs that merge on top of another one.
 */
function cacheBuildDependencies(): string[] {
  const files = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(__dirname, f));
  for (const name of ['tsconfig.json', 'tsconfig.node.json', 'tsconfig.web.json']) {
    const p = path.resolve(ROOT_PATH, name);
    if (fs.existsSync(p)) files.push(p);
  }
  return files;
}

/**
 * Shared resolution + TS transpilation rules. Pass `{ esnext: true }` for the
 * renderer (enables code-splitting); omit it for the main process + extensions.
 * Path alias `-` is resolved from tsconfig.json (`-/*` -> src/renderer/*).
 *
 * The return type is spelled out as `Configuration` on purpose: without it
 * `webpack-merge` infers the second argument of `merge(createBase(), {...})`
 * from this literal's exact shape and rejects every standard option the base
 * happens not to set (`mode`, `resolve.fallback`, `devServer`, …).
 */
export function createBase(opts: BaseOptions): Configuration {
  return {
    // Persistent cache: a cold `npm run build` / first `watch` compile still
    // does all the work, but every later build reuses module resolution +
    // ts-loader transpilation instead of redoing them (the extensions' eight
    // compilers and the renderer's node_modules graph are where this pays
    // off). The default directory is `node_modules/.cache/webpack`, already
    // covered by `.gitignore`, and `npm ci` wipes it, so CI is always cold.
    // `npm run clean:cache` is the escape hatch if a build ever looks stale.
    cache: {
      type: 'filesystem',
      name: opts.cacheName,
      buildDependencies: { config: cacheBuildDependencies() },
    },
    resolve: {
      extensions: ['.js', '.jsx', '.json', '.ts', '.tsx'],
      plugins: [
        new TsconfigPathsPlugin({
          configFile: path.resolve(ROOT_PATH, 'tsconfig.json'),
        }),
      ],
      // Force every `import ... from 'echarts'` (no path) to resolve to the
      // lean ESM `echarts/core` instead of the full UMD distribution. echarts
      // marks its own `index.js` as side-effecting in its package.json
      // (`sideEffects: ['index.js', ...]`), so without this alias webpack
      // would refuse to tree-shake the giant bundle and we'd ship every
      // chart + every component + every renderer + every theme regardless
      // of what the call sites actually use.
      //
      // The `$` suffix is webpack's "exact match" — `import 'echarts/core'`
      // and `import 'echarts/charts'` keep their original targets, only the
      // bare `'echarts'` specifier is rewritten. This affects
      // `echarts-for-react` and `echarts-wordcloud` (both do `import * as
      // echarts from 'echarts'` as a defensive fallback) without disturbing
      // our explicit on-demand imports in `services/echarts-setup.ts`.
      alias: {
        echarts$: 'echarts/core',
      },
    },
    module: {
      rules: [
        {
          // ESM packages (e.g. @mui/material/internal/*.mjs) deep-import
          // siblings like `react-transition-group/TransitionGroupContext`
          // without an extension. Webpack applies `fullySpecified: true` to
          // `.mjs` by default, which breaks those imports. Relax it for all
          // JS/MJS so CommonJS-style deep imports resolve (MUI interop fix;
          // only meaningful under the renderer's ESM `module: 'esnext'`).
          test: /\.m?js$/,
          resolve: { fullySpecified: false },
        },
        {
          test: /\.tsx?$/,
          exclude: /node_modules/,
          use: {
            loader: 'ts-loader',
            options: {
              transpileOnly: true,
              ...(opts.esnext
                ? { compilerOptions: { module: 'esnext' } }
                : {}),
            },
          },
        },
        {
          test: /\.(png|jpg|jpeg|gif|svg)$/i,
          type: 'asset/resource',
        },
        {
          // Release notes are bundled from CHANGELOG.md as text at build time
          // (About › "What's new"), so the packaged app needs no extra file
          // on disk and the notes always match the build they ship with.
          test: /\.md$/,
          type: 'asset/source',
        },
      ],
    },
  };
}
