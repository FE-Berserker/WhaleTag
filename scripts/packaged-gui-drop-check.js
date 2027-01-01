#!/usr/bin/env node

/**
 * Real-drop check: drags files in from OUTSIDE the page and follows each drop
 * through every layer — the DOM (toast text, colour, geometry), the main
 * process (how many `fs:importExternal` calls), the disk (what landed) and the
 * sidecar (which tag was stamped).
 *
 *   node scripts/packaged-gui-drop-check.js
 *   node scripts/packaged-gui-drop-check.js --explorer
 *
 * Runs against the current production build (`npm run build` first), in an
 * isolated profile with a disposable fixture location, exactly like
 * packaged-gui-regression.js. Artifacts go below artifacts/drop-check-*.
 *
 * Why this exists next to the unit tests and the GUI regression: a jsdom test
 * can only hand react-dnd a hand-made item, and the regression synthesises
 * events inside the page. Neither carries a real path through the preload, and
 * neither sees that a drop on a Kanban column sits inside FileList's outer
 * fallback target — which used to import the same files a second time
 * (docs/19 P3-38). Two drag sources:
 *
 *   default    Chromium's own drag pipeline, fed with real file paths through
 *              CDP `Input.dispatchDragEvent`. This is the path a drop takes
 *              below the OS layer: the page gets real `File` objects, the
 *              preload resolves them with webUtils, the main process copies.
 *
 *   --explorer Adds one true mouse drag out of Windows Explorer (OLE drag and
 *              drop), driven by packaged-gui-drop-explorer.ps1. It needs a
 *              desktop session that accepts injected input: the helper tests
 *              that first and exits 6 ("INPUT-BLOCKED") otherwise, which this
 *              script reports as SKIPPED, not as a failure.
 *
 * Environment overrides:
 *   WHALETAG_GUI_ARTIFACTS_DIR  parent for the unique output directory
 *
 * Windows only.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { _electron: electron } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '..');
const MAIN = path.join(ROOT, 'release', 'app', 'dist', 'main', 'main.js');
const EXPLORER_HELPER = path.join(__dirname, 'packaged-gui-drop-explorer.ps1');
const explorerDrag = process.argv.includes('--explorer');
const artifactsParent = path.resolve(
  process.env.WHALETAG_GUI_ARTIFACTS_DIR || path.join(ROOT, 'artifacts')
);

/** Exit codes of the Explorer helper that are not a failed drag. */
const HELPER_EXIT_INPUT_BLOCKED = 6;
const HELPER_EXIT_USER_ACTIVE = 7;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const report = {
  startedAt: new Date().toISOString(),
  mode: explorerDrag ? 'cdp+explorer' : 'cdp',
  checks: [],
  steps: [],
};
let outputDirectory;
let fixtureRoot;
let app;
let page;
let cdp;
let lockHolder;
let screenshotSequence = 0;

function check(name, ok, details) {
  report.checks.push({ name, ok: Boolean(ok), details });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`);
  return Boolean(ok);
}

function saveReport() {
  fs.writeFileSync(
    path.join(outputDirectory, 'result.json'),
    JSON.stringify(report, null, 2)
  );
}

async function shot(label) {
  screenshotSequence += 1;
  const file = path.join(
    outputDirectory,
    `${String(screenshotSequence).padStart(2, '0')}-${label}.png`
  );
  try {
    // A window that is minimized or covered the whole time renders no frame
    // and the capture would wait forever; the checks must still get their
    // turn.
    await page.screenshot({ path: file, animations: 'disabled', timeout: 5000 });
    return file;
  } catch {
    return null;
  }
}

// Everything the page side reads, in one place so each scenario stays short.
// A function, because only functions serialise to their own source.
function createProbes() {
  return {
  /** The app-level toast: text, colour, geometry and what it covers. */
  toast() {
    const alert = document.querySelector('.MuiSnackbar-root [role="alert"]');
    if (!alert) return null;
    const r = alert.getBoundingClientRect();
    const regions = [
      ...document.querySelectorAll(
        '[data-testid^="kanban-column-"], [data-testid="gantt-chart-content"], [data-testid="gantt-triage"], [data-testid="view-list"]'
      ),
    ].map((el) => {
      const c = el.getBoundingClientRect();
      const ix = Math.max(0, Math.min(r.right, c.right) - Math.max(r.left, c.left));
      const iy = Math.max(0, Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top));
      return {
        region: el.getAttribute('data-testid'),
        coveredPct:
          Math.round(((ix * iy) / Math.max(1, c.width * c.height)) * 1000) / 10,
      };
    });
    return {
      text: alert.textContent,
      background: getComputedStyle(alert).backgroundColor,
      height: Math.round(r.height),
      viewport: { width: innerWidth, height: innerHeight },
      rect: {
        left: Math.round(r.left),
        top: Math.round(r.top),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      },
      covered: regions.filter((entry) => entry.coveredPct > 0),
    };
  },
  /**
   * Is a leaf with one of the given texts on screen, and which of its
   * ancestors is the box that was made opaque (the import overlay)?
   */
  overlayTexts: ['Drop to copy into this folder'],
  overlay() {
    let leaf = null;
    for (const wanted of this.overlayTexts) {
      leaf = [...document.querySelectorAll('*')].find(
        (el) => el.children.length === 0 && el.textContent.trim() === wanted
      );
      if (leaf) break;
    }
    let box = leaf;
    while (
      box &&
      box.parentElement &&
      box.parentElement.childElementCount === 1 &&
      box.parentElement.textContent.trim() === (leaf ? leaf.textContent.trim() : '')
    ) {
      box = box.parentElement;
    }
    const rect = box ? box.getBoundingClientRect() : null;
    return {
      visible: Boolean(leaf),
      pointerEvents: box ? getComputedStyle(box).pointerEvents : null,
      background: box ? getComputedStyle(box).backgroundColor : null,
      rect: rect
        ? {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null,
    };
  },
  /** Hover state of one Kanban column (outline, background, overlay). */
  column(testId) {
    const column = document.querySelector(`[data-testid="${testId}"]`);
    const style = column ? getComputedStyle(column) : null;
    return {
      outline: style
        ? `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`
        : null,
      background: style ? style.backgroundColor : null,
      overlay: this.overlay(),
    };
  },
  centre(testId, fx = 0.5, fy = 0.5) {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width * fx),
      y: Math.round(r.top + r.height * fy),
      insideViewport:
        r.left >= 0 &&
        r.top >= 0 &&
        r.right <= window.innerWidth &&
        r.bottom <= window.innerHeight,
    };
  },
  };
}

/**
 * `page.evaluate` cannot send functions that call each other, so the probe
 * table is installed on `window` once and every call is a lookup.
 */
async function initProbes() {
  await page.evaluate((source) => {
    window.__dropCheckProbes = new Function(`return (${source})()`)();
  }, createProbes.toString());
}

const read = (name, ...args) =>
  page.evaluate(
    ({ probeName, probeArgs }) => window.__dropCheckProbes[probeName](...probeArgs),
    { probeName: name, probeArgs: args }
  );

/** Severity from the filled Alert's colour (MUI keeps it in CSS variables). */
function severityOf(toast) {
  const match = /rgb\((\d+), (\d+), (\d+)\)/.exec(toast?.background ?? '');
  if (!match) return 'unknown';
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (g > r) return 'success';
  if (b > r) return 'info';
  return g / r > 0.33 ? 'warning' : 'error';
}

async function waitForToast(visible, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const toast = await read('toast');
    if (Boolean(toast) === visible) return toast;
    await delay(60);
  }
  return read('toast');
}

/** One drag through Chromium's pipeline: enter, move, optionally drop. */
async function cdpDrag(x, y, files, { drop = true, onHover } = {}) {
  const data = { items: [], files, dragOperationsMask: 1 };
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
  await cdp.send('Input.dispatchDragEvent', {
    type: 'dragOver',
    x: x + 6,
    y: y + 6,
    data,
  });
  await delay(350);
  if (onHover) await onHover();
  if (drop) {
    await cdp.send('Input.dispatchDragEvent', {
      type: 'drop',
      x: x + 6,
      y: y + 6,
      data,
    });
  } else {
    await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x, y, data });
  }
}

const imports = () => app.evaluate(() => globalThis.__dropCheckImports);

function onDisk() {
  const names = fs
    .readdirSync(fixtureRoot)
    .filter((name) => name !== '.whale');
  const wsdPath = path.join(fixtureRoot, '.whale', 'wsd.json');
  const files = fs.existsSync(wsdPath)
    ? JSON.parse(fs.readFileSync(wsdPath, 'utf8')).files
    : {};
  return names.map((name) => ({ name, tags: files[name]?.tags ?? [] }));
}

/** Wait until the toast is gone so the next scenario starts clean. */
async function settle() {
  await waitForToast(false, 10_000);
}

async function startLockHolder(file) {
  const quoted = file.replace(/'/g, "''");
  lockHolder = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-WindowStyle',
      'Hidden',
      '-NonInteractive',
      '-Command',
      `$f = [IO.File]::Open('${quoted}', 'Open', 'ReadWrite', 'None'); ` +
        "Write-Output 'LOCKED'; Start-Sleep -Seconds 600; $f.Close()",
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('lock holder did not report LOCKED')),
      15_000
    );
    lockHolder.stdout.on('data', (chunk) => {
      if (String(chunk).includes('LOCKED')) {
        clearTimeout(timer);
        resolve();
      }
    });
    lockHolder.on('exit', (code) =>
      reject(new Error(`lock holder exited early: ${code}`))
    );
  });
}

async function launch() {
  if (process.platform !== 'win32') {
    throw new Error('The drop check supports Windows only');
  }
  if (!fs.existsSync(MAIN)) {
    throw new Error(`Main entry point not found: ${MAIN}\nBuild it with: npm run build`);
  }
  fs.mkdirSync(artifactsParent, { recursive: true });
  outputDirectory = fs.mkdtempSync(
    path.join(artifactsParent, 'drop-check-')
  );
  report.outputDirectory = outputDirectory;
  const runtimeRoot = path.join(outputDirectory, 'runtime');
  fixtureRoot = path.join(outputDirectory, 'fixture');
  const sourceRoot = path.join(outputDirectory, 'drop-source');
  const env = {
    ...process.env,
    APPDATA: path.join(runtimeRoot, 'appdata'),
    LOCALAPPDATA: path.join(runtimeRoot, 'local-appdata'),
    TEMP: path.join(runtimeRoot, 'tmp'),
    TMP: path.join(runtimeRoot, 'tmp'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const directory of [
    runtimeRoot,
    fixtureRoot,
    sourceRoot,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.TEMP,
  ]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  fs.writeFileSync(path.join(fixtureRoot, 'plain.txt'), 'existing\n', 'utf8');
  const sources = {};
  for (const [name, text] of [
    ['alpha.txt', 'alpha — a plain text file\n'],
    ['beta.txt', 'beta — a plain text file\n'],
    ['gamma.txt', 'gamma — a plain text file\n'],
    ['locked.txt', 'locked — held open by another process\n'],
  ]) {
    sources[name] = path.join(sourceRoot, name);
    fs.writeFileSync(sources[name], text, 'utf8');
  }

  // Real source metadata exercises copy + workflow delta through the preload.
  fs.mkdirSync(path.join(sourceRoot, '.whale'));
  fs.writeFileSync(path.join(sourceRoot, '.whale', 'wsd.json'), JSON.stringify({
    version: 1,
    files: { 'alpha.txt': { tags: ['client', 'not-started'], description: 'Keep this note' } },
  }));
  await startLockHolder(sources['locked.txt']);

  app = await electron.launch({
    executablePath: require('electron'),
    args: [MAIN],
    cwd: ROOT,
    env,
    timeout: 30_000,
  });
  page = await app.firstWindow();
  // Kept for the report when the app dies in the middle of a run.
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream.on('data', (chunk) => {
      report.appOutput = ((report.appOutput ?? '') + String(chunk)).slice(-4000);
    });
  }
  page.setDefaultTimeout(15_000);
  cdp = await page.context().newCDPSession(page);

  const welcome = page.getByRole('dialog', {
    name: 'Welcome to WhaleTag',
    exact: true,
  });
  await welcome.waitFor({ state: 'visible', timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });
  // Native dialogs are outside Playwright: bridge only this disposable main
  // process, then use the real Add Location dialog.
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, fs.realpathSync(fixtureRoot));
  await welcome.getByTestId('first-run-add-location').click();
  const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
  await dialog.getByRole('textbox', { name: 'Location name', exact: true }).fill('Drop check');
  await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Folder path', exact: true }).waitFor({
    state: 'visible',
  });
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByTitle('plain.txt', { exact: true }).waitFor({
    state: 'visible',
    timeout: 30_000,
  });
  // Count the import IPC on the main-process side. The contextBridge object
  // cannot be wrapped from the page, so the invoke handler map is.
  await app.evaluate(({ ipcMain }) => {
    globalThis.__dropCheckImports = [];
    const handlers = ipcMain._invokeHandlers;
    const original = handlers.get('fs:importExternal');
    handlers.set('fs:importExternal', (event, paths, dest) => {
      globalThis.__dropCheckImports.push({ paths, dest });
      return original(event, paths, dest);
    });
  });
  await initProbes();
  report.viewport = await page.evaluate(() => ({
    dpr: devicePixelRatio,
    width: innerWidth,
    height: innerHeight,
    lang: document.documentElement.lang,
  }));
  return sources;
}

async function openBoard() {
  await page.getByRole('button', { name: 'Task view', exact: true }).first().click();
  await page.getByTestId('task-view').waitFor({ state: 'visible' });
  await page.getByTestId('task-toggle-kanban').click();
  await page.getByTestId('kanban-view').waitFor({ state: 'visible' });
  await delay(800);
}

/** A. Hover a column without dropping: it highlights and shows no overlay. */
async function scenarioHover(sources) {
  const target = await read('centre', 'kanban-column-in-progress');
  await cdpDrag(target.x, target.y, [sources['alpha.txt'], sources['locked.txt']], {
    drop: false,
    onHover: async () => {
      const state = await read('column', 'kanban-column-in-progress');
      const screenshot = await shot('A-hover-column');
      report.steps.push({ step: 'A hover a column', state, screenshot });
      check(
        'A hover over a column: the column is outlined in the primary colour',
        /solid 2px rgb\(10, 123, 174\)/.test(state.outline ?? ''),
        state.outline
      );
      check(
        'A hover over a column: no import overlay',
        state.overlay.visible === false,
        state.overlay.rect
      );
    },
  });
  await delay(300);
}

/** B. Two files, one locked, onto a column: one import, one warning toast. */
async function scenarioColumnPartial(sources) {
  const before = (await imports()).length;
  const target = await read('centre', 'kanban-column-in-progress');
  await cdpDrag(target.x, target.y, [sources['alpha.txt'], sources['locked.txt']]);
  const toast = (await waitForToast(true, 6000)) ?? (await read('toast'));
  const screenshot = await shot('B-column-partial-toast');
  await settle();
  const calls = (await imports()).slice(before);
  const disk = onDisk();
  report.steps.push({ step: 'B column, partial drop', toast, calls, disk, screenshot });
  check('B column drop: a toast appeared', Boolean(toast), toast);
  check(
    'B column drop: a warning toast that names the file and the cause',
    severityOf(toast) === 'warning' && /locked\.txt/.test(toast?.text ?? ''),
    { text: toast?.text, background: toast?.background }
  );
  check(
    'B column drop: the toast names the cause, not errno and paths',
    !/EBUSY|copyfile|'C:/.test(toast?.text ?? ''),
    toast?.text
  );
  check('B column drop: exactly ONE import call', calls.length === 1, calls);
  const alphas = disk.filter((file) => file.name.startsWith('alpha'));
  check(
    'B column drop: alpha.txt landed once, preserving client and replacing only the workflow stage',
    alphas.length === 1 && alphas[0].tags.join() === 'client,in-progress',
    disk
  );
  const copiedMeta = JSON.parse(fs.readFileSync(path.join(fixtureRoot, '.whale', 'wsd.json'), 'utf8')).files['alpha.txt'];
  check('B column drop: the original note survived', copiedMeta?.description === 'Keep this note', copiedMeta);
  check(
    'B column drop: locked.txt is not on disk',
    !disk.some((file) => file.name.startsWith('locked')),
    disk.map((file) => file.name)
  );
  if (toast) {
    const covers = toast.covered.filter((entry) =>
      entry.region.startsWith('kanban-column')
    );
    check(
      'B column drop: the toast covers under 8% of every column',
      covers.every((entry) => entry.coveredPct < 8),
      covers
    );
    check(
      'B column drop: the toast fits on one or two lines',
      toast.height <= 76,
      { height: toast.height, text: toast.text }
    );
    check(
      'B column drop: the toast is inside the viewport',
      toast.rect.left >= 0 &&
        toast.rect.right <= toast.viewport.width &&
        toast.rect.bottom <= toast.viewport.height,
      toast.rect
    );
  }
}

/** C. Only the locked file: an error toast, nothing on disk. */
async function scenarioColumnFailed(sources) {
  const before = (await imports()).length;
  const diskBefore = onDisk().length;
  const target = await read('centre', 'kanban-column-completed', 0.5, 0.7);
  await cdpDrag(target.x, target.y, [sources['locked.txt']]);
  const toast = (await waitForToast(true, 6000)) ?? (await read('toast'));
  const screenshot = await shot('C-column-failed-toast');
  await settle();
  const calls = (await imports()).slice(before);
  const disk = onDisk();
  report.steps.push({ step: 'C column, failed drop', toast, calls, disk, screenshot });
  check(
    'C all-failed drop: an error toast that names the file and the cause',
    severityOf(toast) === 'error' && /locked\.txt/.test(toast?.text ?? ''),
    { text: toast?.text, background: toast?.background }
  );
  check(
    'C all-failed drop: exactly ONE import call',
    calls.length === 1,
    calls
  );
  check(
    'C all-failed drop: nothing new on disk',
    disk.length === diskBefore,
    disk.map((file) => file.name)
  );
}

/** D. The Gantt tray ("no schedule"): imports without a tag. */
async function scenarioGantt(sources) {
  const before = (await imports()).length;
  await page.getByTestId('task-toggle-gantt').click();
  await page.getByTestId('gantt-view').waitFor({ state: 'visible' });
  await delay(1200);
  // With no dated entry the timeline shows its empty state, so the tray is
  // this view's drop target.
  const target = await read('centre', 'gantt-triage');
  await cdpDrag(target.x, target.y, [sources['beta.txt'], sources['locked.txt']], {
    onHover: async () => {
      await shot('D-gantt-hover');
    },
  });
  const toast = (await waitForToast(true, 6000)) ?? (await read('toast'));
  const screenshot = await shot('D-gantt-partial-toast');
  await settle();
  const calls = (await imports()).slice(before);
  const disk = onDisk();
  report.steps.push({ step: 'D gantt tray, partial drop', toast, calls, disk, screenshot });
  check(
    'D gantt drop: a toast that names the file',
    Boolean(toast) && /locked\.txt/.test(toast.text ?? ''),
    { text: toast?.text, severity: severityOf(toast) }
  );
  check('D gantt drop: exactly ONE import call', calls.length === 1, calls);
  const betas = disk.filter((file) => file.name.startsWith('beta'));
  check(
    'D gantt drop: beta.txt landed once with NO tag (triage = no schedule)',
    betas.length === 1 && betas[0].tags.length === 0,
    disk
  );
}

/** E. List view: the empty-area overlay, then a clean import. */
async function scenarioList(sources) {
  const before = (await imports()).length;
  await page.getByRole('button', { name: 'List view', exact: true }).first().click();
  await page.getByTestId('view-list').waitFor({ state: 'visible' });
  await delay(600);
  const { width, height } = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const x = Math.round(width * 0.6);
  const y = Math.round(height * 0.8);
  await cdpDrag(x, y, [sources['gamma.txt']], {
    drop: false,
    onHover: async () => {
      const state = await read('overlay');
      const screenshot = await shot('E-list-hover-overlay');
      report.steps.push({ step: 'E list hover', state, screenshot });
      check('E list hover on empty space: the import overlay shows', state.visible, state);
    },
  });
  await delay(300);
  await cdpDrag(x, y, [sources['gamma.txt']]);
  const toast = (await waitForToast(true, 6000)) ?? (await read('toast'));
  const screenshot = await shot('E-list-imported-toast');
  await settle();
  const calls = (await imports()).slice(before);
  const disk = onDisk();
  report.steps.push({ step: 'E list drop', toast, calls, disk, screenshot });
  check(
    'E list drop: a success toast',
    severityOf(toast) === 'success' && /Copied 1 item here/.test(toast?.text ?? ''),
    { text: toast?.text, background: toast?.background }
  );
  check('E list drop: exactly ONE import call', calls.length === 1, calls);
  const gammas = disk.filter((file) => file.name.startsWith('gamma'));
  check(
    'E list drop: gamma.txt landed once with no tag',
    gammas.length === 1 && gammas[0].tags.length === 0,
    disk
  );
}

/**
 * F. One true mouse drag out of Windows Explorer. The app window is made
 * small enough to leave room for an Explorer window beside it; the helper
 * does the driving and reports what it did.
 */
async function scenarioExplorer() {
  await openBoard();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(1500, 900);
    win.setPosition(700, 0);
    // Above every ordinary window of the desktop, so that the point the
    // helper aims at really is the app's when the file is let go.
    win.setAlwaysOnTop(true, 'screen-saver');
    win.show();
    win.moveTop();
  });
  await delay(1200);
  // The first column that is wholly inside the window is the drop target.
  const COLUMNS = [
    { testId: 'kanban-column-in-progress', tag: 'in-progress' },
    { testId: 'kanban-column-planned', tag: 'planned' },
    { testId: 'kanban-column-not-started', tag: 'not-started' },
  ];
  let column;
  let target;
  for (const candidate of COLUMNS) {
    const centre = await read('centre', candidate.testId);
    if (centre?.insideViewport) {
      column = candidate;
      target = centre;
      break;
    }
  }
  check(
    'F explorer drag: a whole column is inside the window to drop on',
    Boolean(target),
    await read('centre', COLUMNS[0].testId)
  );
  if (!target) return;
  const geometry = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return { content: win.getContentBounds() };
  });
  const dpr = report.viewport.dpr;
  const physical = {
    x: Math.round((geometry.content.x + target.x) * dpr),
    y: Math.round((geometry.content.y + target.y) * dpr),
  };
  if (!target.insideViewport) {
    check(
    'F explorer drag: the target column is inside the window',
    false,
    { column: column.testId, target, geometry }
    );
    return;
  }
  const explorerFolder = path.join(outputDirectory, 'explorer-source');
  fs.mkdirSync(explorerFolder, { recursive: true });
  fs.writeFileSync(path.join(explorerFolder, 'from-explorer.txt'), 'from Explorer\n', 'utf8');
  const pid = await app.evaluate(() => process.pid);
  const before = (await imports()).length;

  let shotNumber = 0;
  let shooting = true;
  const during = (async () => {
    while (shooting && !page.isClosed()) {
      shotNumber += 1;
      await page
        .screenshot({
          path: path.join(outputDirectory, `F-${String(shotNumber).padStart(2, '0')}-during.png`),
          animations: 'disabled',
          timeout: 2000,
        })
        .catch(() => undefined);
      await delay(200);
    }
  })();

  const helper = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      EXPLORER_HELPER,
      '-Folder',
      explorerFolder,
      '-File',
      'from-explorer.txt',
      '-TargetX',
      String(physical.x),
      '-TargetY',
      String(physical.y),
      '-OwnerPid',
      String(pid),
      '-Screenshot',
      path.join(outputDirectory, 'F-desktop-hover.png'),
    ],
    // windowsHide: without it the helper's console window can open right on
    // top of the target point and take the drop.
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  let stdout = '';
  let stderr = '';
  helper.stdout.on('data', (chunk) => (stdout += chunk));
  helper.stderr.on('data', (chunk) => (stderr += chunk));
  let code;
  try {
    code = await new Promise((resolve) => helper.on('exit', resolve));
  } finally {
    await app
      .evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false);
      })
      .catch(() => undefined);
  }
  shooting = false;
  await during;
  await delay(1200);
  const resultLine = stdout.split(/\r?\n/).find((line) => line.startsWith('DRAG '));
  const result = resultLine ? JSON.parse(resultLine.slice(5)) : null;
  report.steps.push({
    step: 'F explorer drag',
    column: column.testId,
    target,
    geometry,
    physical,
    helper: { code, result, stdout: stdout.trim(), stderr: stderr.trim() },
  });
  if (code === HELPER_EXIT_INPUT_BLOCKED || code === HELPER_EXIT_USER_ACTIVE) {
    report.skipped = report.skipped ?? [];
    report.skipped.push({
      step: 'F explorer drag',
      reason: result?.error ?? (code === HELPER_EXIT_USER_ACTIVE ? 'USER-ACTIVE' : 'INPUT-BLOCKED'),
    });
    console.log(`SKIP F explorer drag: ${result?.error ?? 'INPUT-BLOCKED / USER-ACTIVE'}`);
    return;
  }
  check(
    'F explorer drag: the helper performed the drag',
    code === 0 && result?.ok === true,
    result ?? { code, stderr: stderr.trim() }
  );
  if (code !== 0 || result?.ok !== true) return;
  const toast = await read('toast');
  const screenshot = await shot('F-explorer-after');
  await settle();
  const calls = (await imports()).slice(before);
  const disk = onDisk();
  report.steps.push({ step: 'F after the explorer drag', toast, calls, disk, screenshot });
  check('F explorer drag: exactly ONE import call', calls.length === 1, calls);
  const landed = disk.filter((file) => file.name.startsWith('from-explorer'));
  check(
    `F explorer drag: from-explorer.txt landed once with the column tag ${column.tag}`,
    landed.length === 1 && landed[0].tags.join() === column.tag,
    disk
  );
}

async function main() {
  const sources = await launch();
  await openBoard();
  await scenarioHover(sources);
  await scenarioColumnPartial(sources);
  await scenarioColumnFailed(sources);
  await scenarioGantt(sources);
  await scenarioList(sources);
  if (explorerDrag) await scenarioExplorer(sources);
}

main()
  .catch((error) => {
    report.fatal = String((error && error.stack) || error);
    console.log(`FATAL ${report.fatal}`);
    if (report.appOutput) console.log(`app output (tail):\n${report.appOutput}`);
  })
  .finally(async () => {
    if (lockHolder) lockHolder.kill();
    if (app) {
      try {
        await app.close();
      } catch {
        // Already gone.
      }
    }
    const failed = report.checks.filter((entry) => !entry.ok);
    report.summary = {
      checks: report.checks.length,
      failed: failed.length,
      skipped: (report.skipped ?? []).length,
    };
    if (outputDirectory) saveReport();
    console.log(
      `Drop check ${report.fatal || failed.length ? 'FAILED' : 'PASSED'}: ` +
        `${report.checks.length - failed.length}/${report.checks.length} checks passed` +
        (report.skipped?.length ? `, ${report.skipped.length} skipped` : '')
    );
    console.log(`Artifacts: ${outputDirectory}`);
    process.exit(report.fatal || failed.length ? 1 : 0);
  });
