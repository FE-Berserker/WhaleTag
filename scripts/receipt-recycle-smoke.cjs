#!/usr/bin/env node
'use strict';

// Manual Windows acceptance only. Never run from npm test or against an existing profile.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');

const usage = [
  'Usage: node scripts/receipt-recycle-smoke.cjs --confirm-real-bin',
  'Requires Windows, a fixed NTFS temp drive, an interactive desktop and npm run build.',
  'Creates a fresh temporary WhaleTag profile and two small synthetic receipt files.',
  'Recycles one fixture through the app, restores only that item via Windows, then',
  'restarts WhaleTag and restores the isolated file. Retains the profile for inspection.',
  'No paths, existing files or executable overrides are accepted.',
].join('\n');

const project = path.resolve(__dirname, '..');
const entry = path.join(project, 'release/app/dist/main/main.js');
const index = path.join(project, 'release/app/dist/renderer/index.html');
const nonce = () => randomBytes(16).toString('hex');

function directory(dir) {
  const stat = fs.lstatSync(dir, { bigint: true });
  assert.ok(stat.isDirectory() && stat.ino && fs.realpathSync.native(dir) === dir, 'Unexpected directory');
  return [stat.dev, stat.ino];
}

function snapshot(file, bytes) {
  const stat = fs.lstatSync(file, { bigint: true });
  assert.ok(stat.isFile() && stat.ino && stat.nlink === 1n && stat.size === BigInt(bytes),
    'Expected a single ordinary receipt of the original size');
  const { dev, ino, mtimeNs, size } = stat;
  return { dev, ino, mtimeNs, size, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

function powershell(script) {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
    Buffer.from("$ErrorActionPreference = 'Stop'\n" + script, 'utf16le').toString('base64')];
}

// Keep the same COM item while Node checks its actual file ID and contents.
// FolderItems.Filter misses recycled items on some Windows versions. Ignore
// every other name immediately and never print or pass through unrelated data.
const undelete = String.raw`
$spec = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:WHALE_TEST_RECEIPT)) | ConvertFrom-Json
$bin = (New-Object -ComObject Shell.Application).NameSpace(10)
$target = $null
foreach ($item in $bin.Items()) {
  if ($item.Name -cne $spec.name) { continue }
  if ($item.ExtendedProperty('System.Recycle.DeletedFrom') -ine $spec.folder) { continue }
  if ($null -ne $target -or [long]$item.Size -ne $spec.size) { exit 2 }
  $target = $item
}
if ($null -eq $target) { exit 3 }
$physical = [string]$target.Path
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$root = [IO.Path]::GetPathRoot($spec.folder)
if ([IO.Path]::GetDirectoryName($physical) -ine ($root + '$Recycle.Bin\' + $sid) -or
    [IO.Path]::GetFileName($physical) -notmatch '^\$R[a-z0-9_-]+\.tmp$') { exit 4 }
[Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($physical)))
[Console]::Out.Flush()
if ([Console]::In.ReadLine() -cne $spec.approval) { exit 5 }
# Windows PowerShell may not find Get-FileHash in an isolated profile.
$sha = [Security.Cryptography.SHA256]::Create()
try {
  $file = [IO.File]::OpenRead($physical)
  try {
    if ($file.Length -ne $spec.size) { exit 6 }
    $digest = [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-', '')
  } finally { $file.Dispose() }
} finally { $sha.Dispose() }
if ($target.Path -cne $physical -or $target.Name -cne $spec.name -or
    $target.ExtendedProperty('System.Recycle.DeletedFrom') -ine $spec.folder -or
    [long]$target.Size -ne $spec.size -or
    $digest -ine $spec.sha256 -or
    [IO.Directory]::GetFileSystemEntries($spec.folder).Length -ne 0) { exit 6 }
$target.InvokeVerb('undelete')
$restored = [IO.Path]::Combine($spec.folder, $spec.name)
for ($i = 0; $i -lt 150; $i++) {
  if ([IO.File]::Exists($restored)) { exit 0 }
  Start-Sleep -Milliseconds 100
}
exit 7
`;

async function restoreFromBin(shell, fixture) {
  const { folder, name, size, original, env, verifyEmpty } = fixture;
  const spec = { folder, name, size, approval: nonce(), sha256: original.sha256 };
  const child = spawn(shell, powershell(undelete), {
    env: { ...env, WHALE_TEST_RECEIPT: Buffer.from(JSON.stringify(spec)).toString('base64') },
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 45_000,
  });
  await new Promise((resolve, reject) => {
    let approved = false;
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.once('close', (code) => {
      if (code === 0 && approved) resolve();
      else reject(new Error('Windows single-item restore failed, status ' + code));
    });
    createInterface({ input: child.stdout }).on('line', (encoded) => {
      try {
        assert.ok(!approved);
        const physical = Buffer.from(encoded, 'base64').toString('utf8');
        assert.deepEqual(snapshot(physical, size), original, 'Recycled file changed');
        verifyEmpty();
        approved = true;
        child.stdin.end(spec.approval + '\n');
      } catch (error) {
        child.stdin.end();
        reject(error);
      }
    });
  });
}

async function withApp(env, profile, run) {
  const { _electron: electron } = require('@playwright/test');
  const app = await electron.launch({
    executablePath: path.join(project, 'node_modules/electron/dist/electron.exe'),
    args: [entry], cwd: project, env, timeout: 30_000,
  });
  try {
    const actual = await app.evaluate(({ app }) => ({
      profile: app.getPath('userData'), locked: app.hasSingleInstanceLock(),
    }));
    assert.ok(actual.locked && actual.profile === profile, 'Unexpected app profile or missing lock');
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForURL(pathToFileURL(index).href, { timeout: 20_000 });
    await page.waitForFunction(() => typeof window.whale?.listCollectionReceiptTemps === 'function' &&
      typeof window.whale?.manageCollectionReceiptTemp === 'function');
    await run(page);
  } finally {
    await app.close();
  }
}

async function main() {
  assert.equal(process.platform, 'win32', 'Windows only');
  assert.ok(fs.existsSync(index) && fs.existsSync(entry) &&
    fs.statSync(entry).mtimeMs >= fs.statSync(path.join(project, 'src/main/collection-receipt-review.ts')).mtimeMs,
  'Build the current production app with npm run build first');
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const temp = fs.realpathSync.native(os.tmpdir());
  assert.match(temp, /^[A-Za-z]:\\/);
  const drive = temp.slice(0, 2);
  execFileSync(shell, powershell(
    '$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID=\'' + drive + '\'"' +
    '\nif (!$([Environment]::UserInteractive) -or $disk.DriveType -ne 3 -or $disk.FileSystem -ne "NTFS") { exit 1 }'
  ), { windowsHide: true, timeout: 20_000, stdio: 'ignore' });

  const root = fs.mkdtempSync(path.join(temp, 'whr-'));
  console.log('Isolated test directory', root);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(APPDATA|LOCALAPPDATA|TEMP|TMP|NODE_ENV|NODE_OPTIONS|ELECTRON_.*|WHALETAG_.*)$/i.test(key)));
  Object.assign(env, {
    APPDATA: path.join(root, 'a'), LOCALAPPDATA: path.join(root, 'l'),
    TEMP: path.join(root, 't'), TMP: path.join(root, 't'), NODE_ENV: 'production',
  });
  const profile = path.join(env.APPDATA, 'WhaleTag');
  const persist = path.join(profile, 'persist');
  for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.TEMP, profile, persist]) fs.mkdirSync(dir);
  const baseId = directory(persist);
  const name = '.whale-' + nonce() + '.tmp';
  const source = path.join(persist, name);
  const operationId = nonce();
  const formal = path.join(persist, 'collection-' + operationId + '.json');
  assert.ok(path.join(persist, '.whale-receipt-' + nonce() + '-' + nonce(), name).length < 248,
    'The isolated path would be too long for Windows Shell');
  const bytes = Buffer.from(JSON.stringify({
    version: 1, collectionId: 'smoke', locationId: 'local', rootPath: root, operationId,
    saved: 1, add: ['smoke'], remove: [], failures: [], indexErrors: [], uncertain: [],
  }));
  const size = bytes.length;
  for (const file of [source, formal]) fs.writeFileSync(file, bytes, { flag: 'wx' });
  const original = snapshot(source, size);
  const published = snapshot(formal, size);
  assert.notEqual(original.ino, published.ino);
  assert.equal(original.sha256, published.sha256);
  console.log('Synthetic receipt', name, size, 'bytes');

  function verifyProfile() {
    assert.deepEqual(directory(persist), baseId);
    assert.deepEqual(snapshot(formal, size), published, 'Published receipt changed');
  }

  async function act(page, action) {
    verifyProfile();
    const rows = await page.evaluate(() => window.whale.listCollectionReceiptTemps());
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.ok(row.name === name && row.operationId === operationId && row.size === size &&
      row.isolated === (action !== 'isolate') && row.state === 'verified' &&
      row.token && row.actions.includes(action), 'Refusing unexpected item or action ' + action);
    await page.evaluate(([token, op]) => window.whale.manageCollectionReceiptTemp(token, op), [row.token, action]);
    verifyProfile();
  }

  let folder;
  let folderId;
  const verifyEmpty = () => {
    verifyProfile();
    assert.deepEqual(directory(folder), folderId);
    assert.deepEqual(fs.readdirSync(folder), []);
    assert.ok(!fs.existsSync(source));
  };
  await withApp(env, profile, async (page) => {
    assert.deepEqual(snapshot(source, size), original);
    await act(page, 'isolate');
    const dirs = fs.readdirSync(persist).filter((d) => /^\.whale-receipt-[a-f0-9]{32}-[a-f0-9]{32}$/.test(d));
    assert.equal(dirs.length, 1);
    folder = path.join(persist, dirs[0]);
    folderId = directory(folder);
    assert.deepEqual(fs.readdirSync(folder), [name]);
    assert.ok(!fs.existsSync(source));
    assert.deepEqual(snapshot(path.join(folder, name), size), original);
    await act(page, 'trash');
    verifyEmpty();
  });
  verifyEmpty();
  console.log('Recycled via WhaleTag, original isolation directory retained');
  await restoreFromBin(shell, { env, folder, name, size, original, verifyEmpty });
  verifyProfile();
  assert.deepEqual(directory(folder), folderId);
  assert.deepEqual(snapshot(path.join(folder, name), size), original);
  console.log('Restored via Windows, identity and digest verified');
  await withApp(env, profile, async (page) => {
    assert.deepEqual(directory(folder), folderId);
    assert.ok(!fs.existsSync(source));
    assert.deepEqual(snapshot(path.join(folder, name), size), original);
    await act(page, 'restore');
  });
  verifyProfile();
  assert.ok(!fs.existsSync(folder));
  assert.deepEqual(snapshot(source, size), original);
  assert.deepEqual(fs.readFileSync(source), bytes);
  console.log('PASS: app restore after restart, bytes, modification time and both identities preserved');
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== 1 || args[0] !== '--confirm-real-bin') {
  console.error(usage);
  process.exitCode = 2;
} else {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
