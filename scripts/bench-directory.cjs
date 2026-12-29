#!/usr/bin/env node
/** Windows production comparison, with disposable roots and isolated profiles.
 * node scripts/bench-directory.cjs <baseline-dist> [pairs] [10000,50000,100000]
 * 10000 includes 119988 tag assignments. Larger cases exercise truncation.
 * Run on an idle desktop. Keep the visible window unobscured. */
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { _electron: electron } = require('@playwright/test');
const { profile, sample } = require('./bench-electron.cjs');

const root = path.resolve(__dirname, '..');
// Keep a predictable visible boundary and exercise nontrivial collation
// beyond it. Windows enumeration order differs from the UI for these names.
const prefixes = ['Photo', 'photo', 'Report', 'report', 'Video', 'video'];
function nameOf(i) {
  const prefix = i < 10000 ? 'entry' : prefixes[i % prefixes.length];
  return prefix + '-' + String(i).padStart(5, '0') + '.txt';
}
const tagCount = 12;
function tags(dir, replacement = false) {
  const files = {};
  for (let i = 1; i < 10000; i++) {
    const labels = Array.from({ length: tagCount }, (_, j) => 'Group' + j + '-' + (i % 8));
    if (i === 1 && replacement) labels[0] = 'Edited-1';
    files[nameOf(i)] = { tags: labels };
  }
  fs.writeFileSync(path.join(dir, '.whale', 'wsd.json'), JSON.stringify({ version: 1, files }));
}

// Wait for actual list contents, not the route or a skeleton. Navigation is
// started inside the renderer so timing excludes the automation round trip.
async function measure({ started, action, tagged, changed = false, tagsOnly = false }) {
  const list = '[data-testid="view-list"] [role="list"]';
  const get = (name) => document.querySelector(list + ' [title="' + name + '"]');
  const now = () => Math.round(performance.timeOrigin + performance.now() - started);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  if (action) {
    const back = document.querySelector('button[aria-label="Back"]');
    if (!back || back.disabled || !get('nested.txt')) throw new Error('Child not ready');
    started = performance.timeOrigin + performance.now();
    back.click();
  }
  let first, withTags, ready, wrongName = false, wrongTag = false, wrongSize = false;
  const expectedTag = changed || tagsOnly ? 'Edited-1' : 'Group0-1';
  while (now() < 30000) {
    await frame();
    const entry = get('entry-00001.txt');
    if (!entry || !get('entry-00006.txt') || !get('00-open') || document.hidden) continue;
    first ??= now();
    const value = entry.textContent;
    if (changed) {
      wrongName ||= !get('a-added.txt');
      wrongSize ||= value.includes('5 B') && !value.includes('15 B');
    }
    wrongTag ||= tagged && !value.includes(expectedTag);
    if (!tagged || value.includes(expectedTag)) withTags ??= now();
    const depth = document.querySelector('input[aria-label="Depth"]');
    if (depth && !depth.disabled && withTags !== undefined &&
        (!changed || (get('a-added.txt') && value.includes('20 B')))) {
      ready = now();
      return { first, withTags, ready, wrongName, wrongTag, wrongSize };
    }
  }
  throw new Error('No complete listing: ' + document.body.innerText.slice(0, 500));
}

// Probe the production preload from the same window after UI timings.
// Switch hidden-file policy to force fresh enumeration. The fixture only
// hides .whale, so the visible set and stat budget stay identical.
async function probe({ dir, expectedTail }) {
  const api = window.whale;
  async function scan(showHiddenFiles) {
    let headMs, count, tailIndex = -1, checkedTail = false;
    const start = performance.now();
    const result = await api.directorySnapshot(dir, { limit: 10001, showHiddenFiles }, (message) => {
      if (headMs !== undefined) {
        const { offset, sizes, modified } = JSON.parse(message);
        const index = tailIndex - offset;
        if (index >= 0 && index < sizes.length) {
          if (sizes[index] !== expectedTail.size || modified[index] !== expectedTail.modified) {
            throw new Error('Stale attribute batch');
          }
          checkedTail = true;
        }
        return;
      }
      headMs = +(performance.now() - start).toFixed(1);
      const { head, names } = JSON.parse(message);
      if (head[0].name !== '00-open' || head[1].name !== 'a-added.txt') throw new Error('Old prefix');
      count = head.length + names.length;
      tailIndex = head.length + names.indexOf('entry-09998.txt');
    });
    if (!checkedTail || headMs === undefined || count !== JSON.parse(result).complete) throw new Error('Incomplete stream');
    return { headMs, count, completeMs: +(performance.now() - start).toFixed(1) };
  }
  const fresh = await scan(true);
  const repeat = await scan(true);
  const started = performance.now();
  const raw = await api.directorySnapshot(dir, { tree: true });
  const treeMs = +(performance.now() - started).toFixed(1);
  const tree = JSON.parse(raw);
  const treeCount = Array.isArray(tree) ? tree.length : tree.names.length;
  return { fresh, repeat, treeMs, treeCount, treeBytes: new TextEncoder().encode(raw).length };
}

async function enterChild(page, list) {
  await list.locator('[title="00-open"]').dblclick();
  await list.locator('[title="nested.txt"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('input[aria-label="Depth"]')?.disabled === false);
  await page.waitForTimeout(120);
}

async function run(home, dir, main, size) {
  const tagged = size === 10000;
  const { env, user } = profile(home, dir, 'list');
  const first = path.join(dir, nameOf(1));
  const extra = path.join(dir, 'a-added.txt');
  const tailFile = path.join(dir, nameOf(9998));
  const spare = path.join(dir, '.whale', 'spare');
  const last = path.join(dir, nameOf(size - 1));
  const started = Date.now();
  const app = await electron.launch({ executablePath: require('electron'), args: [main],
    cwd: root, env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForURL('file:**', { waitUntil: 'commit' });
    const cold = await page.evaluate(measure, { started, tagged });
    assert.equal(await app.evaluate(({ app: instance }) => instance.getPath('userData')), user);
    const list = page.locator('[data-testid="view-list"] [role="list"]');
    const warning = page.getByText(/This folder holds more than .*items/).first();
    assert.equal(await warning.isVisible(), size > 10000);
    await page.waitForTimeout(750);
    const warm = [];
    for (let i = 0; i < 2; i++) {
      await enterChild(page, list);
      warm.push(await page.evaluate(measure, { action: 'back', tagged }));
      await page.waitForTimeout(250);
    }
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const tail = list.locator('[title="entry-09999.txt"]');
    await tail.waitFor({ state: 'visible' });
    assert.equal(await tail.locator('input').getAttribute('data-file-index'), '9999');
    if (tagged) assert.match(await tail.innerText(), /Group0-7/);
    await list.evaluate((el) => { el.scrollTop = 0; });
    await list.locator('[title="00-open"]').waitFor({ state: 'visible' });
    const memory = await sample(app);
    await enterChild(page, list);
    let tagsOnly;
    if (tagged) {
      const sidecar = path.join(dir, '.whale', 'wsd.json');
      const previous = fs.statSync(sidecar);
      tags(dir, true);
      fs.utimesSync(sidecar, previous.atime, previous.mtime);
      assert.equal(fs.statSync(sidecar).size, previous.size);
      tagsOnly = await page.evaluate(measure, { action: 'back', tagged, tagsOnly: true });
      await enterChild(page, list);
      tags(dir);
    }
    // Modify membership, file attributes and tags while away. Preserve size
    // of the directory listing to expose caches that only compare counts.
    fs.renameSync(last, spare);
    fs.writeFileSync(extra, 'new', { flag: 'wx' });
    fs.writeFileSync(first, 'external replacement');
    fs.writeFileSync(tailFile, 'changed outside the first screen');
    fs.utimesSync(tailFile, 1700000000, 1700000000.1236);
    if (tagged) tags(dir, true);
    const changed = await page.evaluate(measure, { action: 'back', tagged, changed: true });
    await page.waitForTimeout(500);
    const info = fs.statSync(tailFile);
    const expectedTail = { size: info.size, modified: info.mtime.toISOString() };
    // Measure the main loop separately from renderer paint: the timer runs
    // in the real Electron main process, including a full tree request.
    await app.evaluate(() => {
      const sample = { last: performance.now(), max: 0 };
      globalThis.whaleTiming = sample;
      sample.tick = () => {
        const next = performance.now();
        sample.max = Math.max(sample.max, next - sample.last);
        sample.last = next;
      };
      sample.id = setInterval(sample.tick, 5);
    });
    const bridge = await page.evaluate(probe, { dir, expectedTail });
    bridge.mainGapMs = await app.evaluate(() => {
      const sample = globalThis.whaleTiming;
      sample.tick();
      clearInterval(sample.id);
      delete globalThis.whaleTiming;
      return +sample.max.toFixed(1);
    });
    assert.equal(bridge.treeCount, size);
    assert.equal(bridge.fresh.count, Math.min(size, 10001));
    assert.equal(bridge.repeat.count, bridge.fresh.count);
    assert.deepEqual(errors, []);
    for (const screen of [cold, ...warm, changed, ...(tagsOnly ? [tagsOnly] : [])]) {
      assert.ok(!screen.wrongTag && !screen.wrongName && !screen.wrongSize, JSON.stringify(screen));
    }
    return { cold, warm, tagsOnly, changed, bridge, memory, tagged, capped: size > 10000 };
  } finally {
    await app.close();
    if (fs.existsSync(spare)) {
      if (fs.existsSync(extra)) fs.unlinkSync(extra);
      fs.renameSync(spare, last);
      fs.writeFileSync(first, 'small');
      fs.writeFileSync(tailFile, '');
      if (tagged) tags(dir);
    }
  }
}

async function benchmark() {
  assert.equal(process.platform, 'win32', 'Requires Windows');
  const [, , baseline, pairs = '3', sizes = '10000,50000,100000'] = process.argv;
  assert.ok(baseline && /^[1-9]$/.test(pairs));
  const cases = sizes.split(',').map(Number);
  assert.ok(cases.every((n, i) => [10000, 50000, 100000].includes(n) && (!i || n > cases[i - 1])));
  const builds = [
    { name: 'baseline', dist: path.resolve(baseline) },
    { name: 'current', dist: path.join(root, 'release/app/dist') },
  ];
  for (const { dist } of builds) assert.ok(fs.existsSync(path.join(dist, 'main/main.js')));
  const tmp = fs.realpathSync.native(os.tmpdir());
  const home = fs.mkdtempSync(path.join(tmp, 'whale-visit-'));
  const dir = path.join(home, 'files');
  try {
    fs.mkdirSync(dir);
    fs.mkdirSync(path.join(dir, '.whale'));
    fs.mkdirSync(path.join(dir, '00-open'));
    fs.writeFileSync(path.join(dir, '00-open', 'nested.txt'), 'nested');
    let count = 1;
    for (const size of cases) {
      for (; count < size; count++) fs.writeFileSync(path.join(dir, nameOf(count)),
        count === 1 ? 'small' : '', { flag: 'wx' });
      if (size === 10000) tags(dir);
      for (let i = 1; i <= Number(pairs); i++) {
        for (const { name, dist } of builds) {
          const result = await run(path.join(home, name + size + '-' + i), dir,
            path.join(dist, 'main/main.js'), size);
          console.log(JSON.stringify({ build: name, size, run: i, ...result }));
        }
        builds.reverse();
      }
      if (size === 10000) fs.unlinkSync(path.join(dir, '.whale', 'wsd.json'));
    }
  } finally {
    assert.equal(path.dirname(fs.realpathSync.native(home)), tmp);
    assert.match(path.basename(home), /^whale-visit-[a-zA-Z0-9]{6}$/);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

benchmark().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
