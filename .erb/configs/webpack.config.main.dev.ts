import { merge } from 'webpack-merge';
import production from './webpack.config.main.prod';

/**
 * Dev build for the Electron MAIN process: the production shape (same
 * entries, output, `node` and externals) in development mode with inline
 * source maps. `process.env.NODE_ENV` is replaced at build time so main.ts
 * can detect dev mode. `build:main:dev` and `watch:main` use this file.
 */
export default merge(production, {
  mode: 'development',
  devtool: 'inline-source-map',
  // A watch rebuild must never wipe the directory the running app loads from.
  output: { clean: false },
});
