#!/usr/bin/env node
/** Production window benchmark. Run after npm run build, on an idle Windows
 * desktop: node scripts/bench-electron.cjs [grid|list] [runs] [passes] [normal|fast|journey|browse] [baseline-dist].
 * Optional baseline-dist is a saved production dist (main/ and renderer/)
 * from the same checkout. Runs then alternate order with the current build.
 * The list-only journey mode runs a fixed scroll/reverse/return sequence
 * followed by external add/edit/rename/delete and toolbar refresh. Browse
 * mode measures single-row pauses in both directions on fresh photos.
 * Each launch gets a fresh app profile and thumbnail cache. The OS file
 * cache remains enabled. All files and application state are disposable. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('@playwright/test');
const sharp = require('sharp');

const root = path.resolve(__dirname, '..');
const current = path.join(root, 'release/app/dist');
const pad = (value) => String(value).padStart(5, '0');

async function fixture(dir) {
  fs.mkdirSync(dir);
  // Deterministic high-frequency texture and gradients. Multiple distinct
  // JPEGs avoid measuring the browser's reuse of one identical image.
  const width = 1600;
  const height = 1000;
  const rgb = Buffer.alloc(width * height * 3);
  let random = 42;
  for (let i = 0; i < rgb.length; i += 3) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const x = (i / 3) % width;
    const y = Math.floor(i / 3 / width);
    rgb[i] = (x >> 2) + (random >>> 27);
    rgb[i + 1] = (y >> 2) + (random >>> 26);
    rgb[i + 2] = (x ^ y) + (random >>> 27);
  }
  const images = [];
  for (let i = 0; i < 20; i++) {
    images.push(await sharp(rgb, { raw: { width, height, channels: 3 } })
      .modulate({ hue: i * 18 }).jpeg({ quality: 87 }).toBuffer());
  }
  for (let i = 0; i < 10000; i++) {
    const photo = i < 400;
    const name = photo ? 'photo-' + pad(i) + '.jpg' : 'text-' + pad(i) + '.txt';
    fs.writeFileSync(path.join(dir, name), photo ? images[i % images.length] : '');
  }
}

function profile(home, dir, view) {
  const env = {
    ...process.env, NODE_ENV: 'production', APPDATA: path.join(home, 'appdata'),
    LOCALAPPDATA: path.join(home, 'local'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const user = path.join(env.APPDATA, 'WhaleTag');
  const persist = path.join(user, 'persist');
  for (const p of [persist, env.LOCALAPPDATA, env.TEMP]) fs.mkdirSync(p, { recursive: true });
  const location = { id: 'bench', name: 'Bench', path: dir, type: 'local',
    isReadOnly: false, createdAt: '2026-01-01T00:00:00.000Z' };
  fs.writeFileSync(path.join(persist, 'persist_whale-root.json'), JSON.stringify({
    locations: JSON.stringify({ items: [location], activeId: location.id }),
    settings: JSON.stringify({ defaultViewMode: view, defaultEntrySize: 160 }),
    _persist: JSON.stringify({ version: 2, rehydrated: true }),
  }));
  return { env, user };
}

// Run in the actual Chromium document. Only count cards that intersect the
// scrollport. Overscan items can legitimately finish later.
async function firstScreen({ view, started, journey }) {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const now = () => Math.round(performance.timeOrigin + performance.now() - started);
  const selector = '[data-testid="view-' + view + '"] [role="' + view + '"]';
  const deadline = performance.now() + 30000;
  let first, firstThumb, thumbs, ready;
  while (performance.now() < deadline) {
    await frame();
    const scroller = document.querySelector(selector);
    if (!scroller || document.visibilityState !== 'visible') continue;
    const bounds = scroller.getBoundingClientRect();
    const cards = [...scroller.querySelectorAll('[title^="photo-"]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > bounds.top && r.top < bounds.bottom && r.width && r.height;
    });
    if (cards.length < 5) continue; // ignore the initial single-column grid measurement
    first ??= now();
    const depth = document.querySelector('input[aria-label="Depth"]');
    if (depth && !depth.disabled) ready ??= now();
    const loaded = cards.filter((el) => {
      const img = el.querySelector('img');
      return img?.complete && img.naturalWidth > 0;
    }).length;
    if (loaded) firstThumb ??= now();
    if (loaded === cards.length && !thumbs) {
      await frame();
      thumbs = now();
    }
    if (thumbs && (!journey || ready)) {
      const paint = performance.getEntriesByName('first-contentful-paint')[0];
      // Chromium can publish paint timing after the first decoded frame.
      // Keep the captured timings and wait for the entry within our deadline.
      if (!paint) continue;
      return {
        viewport: [innerWidth, innerHeight], count: cards.length,
        fcp: Math.round(performance.timeOrigin + paint.startTime - started),
        first, firstThumb, thumbs, ready, selector,
      };
    }
  }
  throw new Error('Visible thumbnails did not finish: ' + document.body.innerText.slice(0, 200));
}

// One fixed-distance, fixed-duration pass. Use frame timestamps rather than
// the number of wheel events delivered by the automation driver.
async function scrollPass({ selector, distance }) {
  const el = document.querySelector(selector);
  if (!el || el.scrollHeight - el.clientHeight < distance) throw new Error('Missing scroll range');
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const rowHeight = el.getAttribute('role') === 'list'
    ? el.querySelector('[title^="photo-"]').getBoundingClientRect().height
    : 0;
  const start = await frame();
  let previous = start;
  const gaps = [];
  while (previous - start < 3000) {
    if (document.hidden) throw new Error('Window must stay visible');
    const t = await frame();
    gaps.push(t - previous);
    previous = t;
    el.scrollTop = Math.min(distance, Math.round((t - start) * distance / 3000));
  }
  await frame();
  if (Math.abs(el.scrollTop - distance) > 1) throw new Error('Did not reach target');
  // A scroll offset alone can be correct while a recycled viewport is empty
  // or showing old data. Verify the actual first visible file before rewind.
  if (rowHeight) {
    const index = Math.floor(distance / rowHeight);
    const name = (index < 400 ? 'photo-' : 'text-') + String(index).padStart(5, '0') +
      (index < 400 ? '.jpg' : '.txt');
    const top = el.getBoundingClientRect().top;
    for (let tries = 0; ; tries++) {
      const row = el.querySelector('[title="' + name + '"]');
      const rect = row?.getBoundingClientRect();
      if (rect && rect.top <= top && rect.bottom > top &&
          row.querySelector('[data-file-index="' + index + '"]')) break;
      if (tries >= 30) throw new Error('Missing or stale target row ' + name);
      await frame();
    }
  }
  gaps.sort((a, b) => a - b);
  const result = {
    fps: +(1000 * gaps.length / (previous - start)).toFixed(1),
    p95: +gaps[Math.ceil(gaps.length * 0.95) - 1].toFixed(1),
    over50: gaps.filter((gap) => gap > 50).length,
    max: +gaps[gaps.length - 1].toFixed(1),
  };
  el.scrollTop = 0;
  return result;
}

async function sample(app) {
  return app.evaluate(({ app: instance }) => {
    const metrics = instance.getAppMetrics();
    const total = (items, key) =>
      Math.round(items.reduce((sum, item) => sum + item.memory[key], 0) / 1024);
    return {
      privateMiB: total(metrics, 'privateBytes'),
      rendererMiB: total(metrics.filter((item) => item.type === 'Tab'), 'privateBytes'),
      workingSetMiB: total(metrics, 'workingSetSize'),
    };
  });
}

async function taskTime(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const seconds = (name) => metrics.find((m) => m.name === name).value;
  return { task: seconds('TaskDuration'), style: seconds('RecalcStyleDuration') };
}

// Exercise each build's actual bridge, including snapshot decoding. Run
// after the scroll samples so these probes do not warm up the timed passes.
async function metadataPass(dir) {
  const opts = { limit: 10001, showHiddenFiles: false };
  let reference;
  const results = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const files = window.whale.directorySnapshot
      ? JSON.parse(await window.whale.directorySnapshot(dir, opts))
      : await window.whale.listDirectory(dir, opts);
    const listed = performance.now();
    const detail = await window.whale.readSidecarsDetailed(dir, files.map((e) => e.name));
    const complete = performance.now();
    if (files.length !== 10000 || detail.issues.length ||
        files.some((e, index) => !e.isFile || !e.modified ||
          e.name !== (index < 400 ? 'photo-' : 'text-') + String(index).padStart(5, '0') +
            (index < 400 ? '.jpg' : '.txt') ||
          (index < 400 ? e.size <= 0 : e.size !== 0))) {
      throw new Error('Missing, incomplete or misordered metadata');
    }
    reference = files;
    results.push({ listingMs: Math.round(listed - start), sidecarsMs: Math.round(complete - listed) });
  }
  if (!window.whale.directorySnapshot) return { metadata: results };

  // Measure the actual progressive bridge separately from the full reads.
  // Defer parsing and byte accounting until after the end timestamp.
  const messages = [];
  const start = performance.now();
  const final = await window.whale.directorySnapshot(dir, opts, (raw) => {
    messages.push({ raw, ms: Math.round(performance.now() - start) });
  });
  const elapsed = Math.round(performance.now() - start);
  const encoder = new TextEncoder();
  const bytes = [final, ...messages.map((m) => m.raw)]
    .reduce((sum, s) => sum + encoder.encode(s).length, 0);
  const result = JSON.parse(final);
  const header = messages.length ? JSON.parse(messages[0].raw) : null;
  const batches = [];
  if (Array.isArray(result)) {
    if (result.length !== reference.length || result.some((file, i) =>
      file.path !== reference[i].path || file.size !== reference[i].size ||
      file.modified !== reference[i].modified)) throw new Error('Inconsistent full snapshot');
  } else {
    let offset = header.head.length;
    if (offset !== 96 || header.names.length + offset !== reference.length ||
        header.head.some((file, i) => file.path !== reference[i].path ||
          file.size !== reference[i].size || file.modified !== reference[i].modified)) {
      throw new Error('Invalid streamed preview');
    }
    for (const { raw } of messages.slice(1)) {
      const batch = JSON.parse(raw);
      if (batch.offset !== offset || !batch.sizes.length ||
          batch.modified.length !== batch.sizes.length) throw new Error('Non-contiguous batch');
      batches.push(batch.sizes.length);
      for (let i = 0; i < batch.sizes.length; i++, offset++) {
        const file = reference[offset];
        if (file.path !== header.prefix + header.names[offset - header.head.length] ||
            file.size !== batch.sizes[i] || file.modified !== batch.modified[i]) {
          throw new Error('Wrong metadata at ' + offset);
        }
      }
    }
    if (offset !== result.complete || offset !== reference.length) throw new Error('Missing batch');
  }
  return { metadata: results, stream: { bytes, batches, first: messages[0]?.ms, elapsed } };
}

// Change one disposable image and measure an actual toolbar refresh, up to
// the frame after both its new size and its new date appeared on screen.
async function refreshFile(page, dir, selector) {
  const name = 'photo-00000.jpg';
  const target = path.join(dir, name);
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'teal' } })
    .jpeg().toBuffer();
  assert.ok(jpeg.length < 1024);
  fs.writeFileSync(target, jpeg);
  const modified = new Date('2001-02-03T12:00:00Z');
  fs.utimesSync(target, modified, modified);
  return await page.evaluate(async ({ selector, name, bytes }) => {
    const button = document.querySelector('button[aria-label="Refresh"]');
    const card = () => document.querySelector(selector + ' [title="' + name + '"]');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    if (!button || !card() || card().textContent.includes('2001')) throw new Error('Bad refresh precondition');
    const start = performance.now();
    button.click();
    while (performance.now() - start < 10000) {
      await frame();
      const value = card()?.textContent;
      if (value?.includes(bytes + ' B') && value.includes('2001')) {
        await frame();
        return Math.round(performance.now() - start);
      }
    }
    throw new Error('Refresh did not display the changed size and date');
  }, { selector, name, bytes: jpeg.length });
}

// Cross a screenful every few frames, then wait for the actual target
// images (including both partial rows) to decode, not just for scrollTop.
async function settleThumbnails({ selector, index, duration }) {
  const el = document.querySelector(selector);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const card = (i) => el.querySelector('[title="photo-' + String(i).padStart(5, '0') + '.jpg"]');
  const first = el.querySelector('[title^="photo-"]');
  const height = first.getBoundingClientRect().height;
  const count = Math.ceil(el.clientHeight / height);
  const from = el.scrollTop;
  const start = await frame();
  let progress = 0;
  do {
    progress = Math.min(1, ((await frame()) - start) / duration);
    el.scrollTop = Math.round(from + (index * height - from) * progress);
  } while (progress < 1);
  const stopped = performance.now();
  let firstLoaded;
  while (performance.now() - stopped < 15000) {
    await frame();
    if (document.hidden) throw new Error('Window must stay visible');
    const target = card(index);
    if (!target || Math.abs(target.getBoundingClientRect().top - el.getBoundingClientRect().top) > 1) continue;
    let loaded = 0;
    for (let i = index; i < index + count; i++) {
      const img = card(i)?.querySelector('img');
      if (img?.complete && img.naturalWidth > 0) loaded++;
    }
    if (loaded) firstLoaded ??= Math.round(performance.now() - stopped);
    if (loaded === count) {
      await frame();
      return { index, count, firstLoaded, filled: Math.round(performance.now() - stopped) };
    }
  }
  throw new Error('Incomplete thumbnails at row ' + index);
}

// No explicit refresh. Measure the user's wait including watcher debounce.
async function watchChanges(page, dir, selector) {
  const a = path.join(dir, '000-new.txt');
  const b = path.join(dir, '000-renamed.txt');
  const hidden = path.join(dir, 'text-09999.txt');
  // Make room for the new file without hitting the 10,000-item truncation path.
  const available = path.join(dir, '.whale', 'bench-spare');
  const changed = {};
  async function measure(key, mutate, present, absent, expected) {
    const started = Date.now();
    mutate();
    await page.waitForFunction(({ selector, present, absent, expected }) => {
      const item = (name) => document.querySelector(selector + ' [title="' + name + '"]');
      return !document.hidden && (!absent || !item(absent)) &&
        item(present) && (!expected || item(present).textContent.includes(expected));
    }, { selector, present, absent, expected }, { timeout: 20000 });
    changed[key] = Date.now() - started;
  }
  try {
    await measure('add', () => {
      fs.renameSync(hidden, available);
      fs.writeFileSync(a, 'hello');
    }, '000-new.txt', null, '5 B');
    await measure('edit', () => fs.writeFileSync(a, 'changed file'), '000-new.txt', null, '12 B');
    await measure('rename', () => fs.renameSync(a, b), '000-renamed.txt', '000-new.txt', '12 B');
    await measure('remove', () => {
      fs.unlinkSync(b);
      fs.renameSync(available, hidden);
    }, 'photo-00000.jpg', '000-renamed.txt', null);
    return changed;
  } finally {
    if (fs.existsSync(available)) fs.renameSync(available, hidden);
  }
}

// Move ten files to the top and back, verifying every changed name in
// the real list. Both bursts cross the small-save threshold, at a fixed count.
async function watchBurst(page, dir, selector) {
  const pairs = Array.from({ length: 10 }, (_, i) =>
    ['text-' + pad(9990 + i) + '.txt', '000-batch-' + i + '.txt']);
  const rename = (from, to) => fs.renameSync(path.join(dir, from), path.join(dir, to));
  async function measure(reverse) {
    const start = Date.now();
    for (const [a, b] of pairs) {
      if (reverse) rename(b, a);
      else rename(a, b);
    }
    await page.waitForFunction(({ selector, names, reverse }) => {
      const root = document.querySelector(selector);
      const has = (name) => !!root?.querySelector('[title="' + name + '"]');
      return !document.hidden && names.every((name) => has(name) !== reverse) &&
        (!reverse || has('photo-00000.jpg'));
    }, { selector, names: pairs.map((pair) => pair[1]), reverse }, { timeout: 20000 });
    return Date.now() - start;
  }
  try {
    return [await measure(false), await measure(true)];
  } finally {
    for (const [a, b] of pairs) {
      if (fs.existsSync(path.join(dir, b))) rename(b, a);
    }
  }
}

// One row per step. Measure when the entering row can actually show its
// decoded image. Use untouched ranges for each direction so returning to a
// cached file cannot count as a win for directional prefetch.
async function browsePhotos({ selector, from, direction }) {
  const el = document.querySelector(selector);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const card = (i) => el.querySelector('[title="photo-' + String(i).padStart(5, '0') + '.jpg"]');
  const height = card(from).getBoundingClientRect().height;
  const count = Math.ceil(el.clientHeight / height);
  const waits = [];
  let readyFrames = 0;
  for (let i = 1; i <= 20; i++) {
    const top = from + i * direction;
    const index = direction === 1 ? top + count - 1 : top;
    const start = await frame();
    el.scrollTop = top * height;
    let time = await frame();
    const firstFrame = time;
    while (true) {
      if (document.hidden) throw new Error('Window must stay visible');
      const img = card(index)?.querySelector('img');
      if (img?.complete && img.naturalWidth > 0) break;
      if (time - start > 5000) throw new Error('Missing photo ' + index);
      time = await frame();
    }
    if (time === firstFrame) readyFrames++;
    waits.push(Math.round(time - start));
    // Leave time for a short look at each row even on a warm hit.
    while (time - start < 150) time = await frame();
  }
  return { direction, readyFrames, waits };
}

async function run(home, dir, view, passes, distance, main, speed) {
  const journey = speed === 'journey' || speed === 'browse';
  const { env, user } = profile(home, dir, view);
  const target = path.join(dir, 'photo-00000.jpg');
  const original = fs.readFileSync(target);
  const stamp = fs.statSync(target);
  const started = Date.now();
  const app = await electron.launch({ executablePath: require('electron'), args: [main],
    cwd: root, env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForURL('file:**', { waitUntil: 'commit' });
    const screen = await page.evaluate(firstScreen, { view, started, journey });
    assert.equal(await app.evaluate(({ app: instance }) => instance.getPath('userData')), user);
    const { selector, ...timings } = screen;
    await page.waitForTimeout(500);
    if (speed === 'browse') {
      const down = await page.evaluate(browsePhotos, { selector, from: 0, direction: 1 });
      await page.evaluate(settleThumbnails, { selector, index: 250, duration: 250 });
      await page.waitForTimeout(300);
      const up = await page.evaluate(browsePhotos, { selector, from: 250, direction: -1 });
      assert.deepEqual(errors, []);
      return { ...timings, down, up };
    }
    if (journey) {
      const settle = [];
      for (const [index, duration] of [[270, 520], [110, 270], [0, 220]]) {
        settle.push(await page.evaluate(settleThumbnails, { selector, index, duration }));
      }
      await page.waitForTimeout(300);
      const generated = fs.readdirSync(path.join(dir, '.whale', 'thumbs'))
        .filter((name) => name.endsWith('.jpg')).length;
      const changes = await watchChanges(page, dir, selector);
      const burstMs = await watchBurst(page, dir, selector);
      await page.waitForTimeout(400);
      const refreshMs = await refreshFile(page, dir, selector);
      assert.deepEqual(errors, []);
      await page.waitForFunction((selector) => {
        const img = document.querySelector(selector + ' [title="photo-00000.jpg"] img');
        return img?.complete && img.naturalWidth > 0;
      }, selector, { timeout: 10000 });
      const updatedThumbnail = await page.locator(selector + ' [title="photo-00000.jpg"] img')
        .evaluate((img) => img.naturalWidth === 16);
      return { ...timings, settle, generated, changes, burstMs, refreshMs, updatedThumbnail };
    }
    const memory = [await sample(app)];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const scroll = [];
    for (let i = 0; i < passes; i++) {
      const start = await taskTime(cdp);
      const frameStats = await page.evaluate(scrollPass, { selector, distance });
      const end = await taskTime(cdp);
      const taskMs = Math.round((end.task - start.task) * 1000);
      const styleMs = Math.round((end.style - start.style) * 1000);
      scroll.push({ ...frameStats, taskMs, styleMs });
      await page.waitForTimeout(500);
      memory.push(await sample(app));
    }
    const { metadata, stream } = await page.evaluate(metadataPass, dir);
    const refreshMs = await refreshFile(page, dir, selector);
    assert.deepEqual(errors, []);
    return { ...timings, scroll, memory, metadata, stream, refreshMs };
  } finally {
    await app.close();
    // On Windows a just-started image decoder can still hold the source
    // open after the UI has published the new file size. Restore after exit.
    fs.writeFileSync(target, original);
    fs.utimesSync(target, stamp.atime, stamp.mtime);
  }
}

async function benchmark() {
  const [, , view = 'grid', rounds = '3', passes = '2', speed = 'normal', baseline] = process.argv;
  assert.equal(process.platform, 'win32', 'Fixture profile isolation requires Windows');
  assert.ok(['grid', 'list'].includes(view) && /^[1-9]$/.test(rounds) && /^[1-9]$/.test(passes));
  const journey = speed === 'journey' || speed === 'browse';
  assert.ok((journey && view === 'list') || ['normal', 'fast'].includes(speed));
  const distance = journey ? undefined : speed === 'fast' ? 60000 : 10000;
  const builds = [{ name: 'current', dist: current }];
  if (baseline) builds.unshift({ name: 'baseline', dist: path.resolve(baseline) });
  for (const { dist } of builds) {
    assert.ok(fs.existsSync(path.join(dist, 'main/main.js')), 'Missing build in ' + dist);
  }
  const tmp = fs.realpathSync.native(os.tmpdir());
  const home = fs.mkdtempSync(path.join(tmp, 'whale-window-'));
  const dir = path.join(home, 'files');
  try {
    await fixture(dir);
    for (let i = 0; i < Number(rounds); i++) {
      for (const { name, dist } of builds) {
        const thumbs = path.join(dir, '.whale', 'thumbs');
        if (fs.existsSync(thumbs)) {
          assert.equal(fs.realpathSync.native(thumbs), thumbs);
          fs.rmSync(thumbs, { recursive: true, maxRetries: 5 });
        }
        const main = path.join(dist, 'main/main.js');
        const result = await run(path.join(home, name + i), dir, view, Number(passes), distance, main, speed);
        console.log(JSON.stringify({ build: name, view, speed, distance, run: i + 1, ...result }));
      }
      builds.reverse();
    }
  } finally {
    assert.equal(path.dirname(fs.realpathSync.native(home)), tmp);
    assert.match(path.basename(home), /^whale-window-[a-zA-Z0-9]{6}$/);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

module.exports = { profile, sample };
if (require.main === module) {
  benchmark().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
