import path from 'path';
import { merge } from 'webpack-merge';
// Types only: webpack-dev-server augments webpack's `Configuration` with the
// `devServer` key, and the augmentation is only visible to tsc once the
// module's declarations are part of the program. `satisfies` below uses it to
// check the block against webpack-dev-server's own options.
import type { Configuration as DevServerConfiguration } from 'webpack-dev-server';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import { createBase } from './webpack.config.base';
import { RENDERER_SRC, DEV_SERVER_PORT, ROOT_PATH } from './webpack.paths';
import { buildShellCsp } from '../../src/shared/shell-csp';

/**
 * Dev build for the RENDERER process.
 * Served by webpack-dev-server on http://localhost:<DEV_SERVER_PORT>;
 * main.ts loads that URL when NODE_ENV === 'development'.
 */
export default merge(createBase({ esnext: true, cacheName: 'renderer-dev' }), {
  mode: 'development',
  devtool: 'inline-source-map',
  target: 'web',
  // Mirror prod's `splitChunks: { chunks: 'all' }`. Without it, dev's default
  // (async-only) bundles a SECOND copy of React into each React.lazy view
  // chunk, and react-dom's dev runtime then throws "Expected static flag was
  // missing" when a lazy component's JSX (built with its own jsx-runtime
  // instance) is rendered by the entry's React. Deduping React into one shared
  // vendor chunk fixes it.
  optimization: {
    splitChunks: { chunks: 'all' },
  },
  entry: {
    main: path.resolve(RENDERER_SRC, 'index.tsx'),
  },
  output: {
    filename: '[name].js',
    publicPath: '/',
  },
  resolve: {
    fallback: {
      fs: false,
      path: false,
    },
  },
  module: {
    rules: [
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader'],
      },
    ],
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: path.resolve(RENDERER_SRC, 'index.html'),
      filename: 'index.html',
      chunks: ['main'],
      favicon: path.resolve(ROOT_PATH, 'resources', 'logo-32.png'),
      // Same function as the response header main.ts sends (configureCsp) and
      // as the production meta; dev only differs in HMR/eval/dev-server sources.
      templateParameters: () => ({
        csp: buildShellCsp({ development: true }),
      }),
    }),
  ],
  devServer: {
    port: DEV_SERVER_PORT,
    hot: true,
    compress: true,
    client: {
      overlay: {
        errors: true,
        warnings: false,
        // "ResizeObserver loop completed with undelivered notifications" is a
        // benign notice fired by MUI / react-window resize observers; the spec
        // says it's safe to ignore, but the dev overlay surfaces it as a fatal
        // runtime error. Suppress just this one; everything else still shows.
        runtimeErrors: (error?: Error) =>
          !/ResizeObserver loop/.test(error?.message ?? ''),
      },
    },
  } satisfies DevServerConfiguration,
});
