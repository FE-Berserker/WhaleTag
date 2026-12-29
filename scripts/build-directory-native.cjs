// Optional Node-API accelerator. Reuse Electron headers installed by the
// existing better-sqlite3 rebuild. Never fetch a compiler or headers here.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const target = path.join(root, 'release/app/dist/main/directory_attributes.node');

function cleanStage(tmp, stage) {
  if (path.dirname(fs.realpathSync.native(stage)) !== tmp ||
      !/^whale-directory-build-[a-zA-Z0-9]{6}$/.test(path.basename(stage))) {
    console.warn('Unexpected build directory, skipping cleanup:', stage);
    return;
  }
  fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}

function build() {
  if (process.platform !== 'win32') return;
  const version = require('electron/package.json').version;
  const headers = path.join(os.homedir(), '.electron-gyp', version);
  if (!fs.existsSync(path.join(headers, 'include/node/node_api.h'))) {
    throw new Error('No local Electron headers');
  }
  const tmp = fs.realpathSync.native(os.tmpdir());
  const stage = fs.mkdtempSync(path.join(tmp, 'whale-directory-build-'));
  try {
    for (const file of ['binding.gyp', 'directory_attributes.cc']) {
      fs.copyFileSync(path.join(root, 'src/main/native/directory', file), path.join(stage, file));
    }
    const child = spawnSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'),
      'rebuild', '--nodedir=' + headers, '--target=' + version, '--arch=' + process.arch],
    { cwd: stage, stdio: 'inherit', windowsHide: true, timeout: 120000 });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error('node-gyp failed');
    fs.copyFileSync(path.join(stage, 'build/Release/directory_attributes.node'), target);
    console.log('Built Windows directory attributes');
  } finally {
    cleanStage(tmp, stage);
  }
}
try {
  build();
} catch (err) {
  console.warn('Using portable directory stat reader:', err.message);
}
