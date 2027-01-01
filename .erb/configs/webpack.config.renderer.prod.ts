import path from 'path';
import { merge } from 'webpack-merge';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';
import { createBase } from './webpack.config.base';
import { RENDERER_DIST, RENDERER_SRC, ROOT_PATH } from './webpack.paths';
import { buildShellCsp } from '../../src/shared/shell-csp';

/**
 * Production build for the RENDERER process.
 * Output is loaded via file:// in the packaged app, so publicPath is relative ('./').
 */
export default merge(createBase({ esnext: true, cacheName: 'renderer-prod' }), {
  mode: 'production',
  devtool: false,
  target: 'web',
  entry: {
    main: path.resolve(RENDERER_SRC, 'index.tsx'),
  },
  output: {
    path: RENDERER_DIST,
    filename: '[name].[contenthash].js',
    publicPath: './',
    // Remove orphaned content-hashed chunks from previous builds so they don't
    // accumulate in the packaged app (webpack 5 defaults `clean` to false).
    clean: true,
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
        use: [MiniCssExtractPlugin.loader, 'css-loader'],
      },
    ],
  },
  plugins: [
    new MiniCssExtractPlugin({
      filename: '[name].[contenthash].css',
    }),
    new HtmlWebpackPlugin({
      template: path.resolve(RENDERER_SRC, 'index.html'),
      filename: 'index.html',
      chunks: ['main'],
      favicon: path.resolve(ROOT_PATH, 'resources', 'logo-32.png'),
      minify: {
        removeComments: true,
        collapseWhitespace: true,
      },
      // The meta policy is the intersection partner of the response header
      // main.ts sends (src/main/main.ts configureCsp); both come from the same
      // function so they cannot drift apart again.
      templateParameters: () => ({
        csp: buildShellCsp({ development: false }),
      }),
    }),
  ],
  optimization: {
    minimize: true,
    splitChunks: {
      chunks: 'all',
      // Reuse small modules (image export, perspective preferences, etc.)
      // across lazy views without splitting more files out of startup.
      cacheGroups: {
        repeatedAsync: {
          chunks: 'async',
          minChunks: 2,
          minSize: 5 * 1024,
          priority: -15,
          reuseExistingChunk: true,
        },
      },
    },
  },
});
