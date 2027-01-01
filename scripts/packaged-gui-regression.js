#!/usr/bin/env node

/**
 * Repeatable GUI regression for the accessibility/layout fixes.
 *
 * Default (the same unpacked artifact as packaged-gui-smoke.js):
 *   node scripts/packaged-gui-regression.js [path/to/WhaleTag.exe]
 *
 * Quick run against the current production build without repackaging:
 *   WHALETAG_GUI_USE_CURRENT_BUILD=1 node scripts/packaged-gui-regression.js
 *
 * Full visual audit (all perspectives + all settings sections + HTML index):
 *   WHALETAG_GUI_VISUAL_AUDIT=1 WHALETAG_GUI_USE_CURRENT_BUILD=1 node scripts/packaged-gui-regression.js
 *
 * Optional overrides:
 *   WHALETAG_GUI_EXECUTABLE  Electron/WhaleTag executable path
 *   WHALETAG_GUI_MAIN        main.js argument (required when using electron.exe)
 *   WHALETAG_GUI_ARTIFACTS_DIR  parent for the unique output directory
 *   WHALETAG_GUI_VISUAL_AUDIT=1  capture every perspective/settings section
 *
 * Every run writes below artifacts/packaged-gui-regression-* (or visual-audit-*)
 * by default. The fixture, isolated Windows profile, report and screenshots
 * never share state with another run or with the developer's real profile.
 */

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { _electron: electron, expect } = require('@playwright/test');
const { writeVisualAuditReport } = require('./visual-audit-report.cjs');

const ROOT = path.resolve(__dirname, '..');
const MAIN = path.join(ROOT, 'release', 'app', 'dist', 'main', 'main.js');
const DEFAULT_EXECUTABLE = path.join(
  ROOT,
  'release',
  'build',
  'win-unpacked',
  'WhaleTag.exe'
);
const useCurrentBuild = process.env.WHALETAG_GUI_USE_CURRENT_BUILD === '1';
const visualAudit = process.env.WHALETAG_GUI_VISUAL_AUDIT === '1';
const executablePath = path.resolve(
  process.env.WHALETAG_GUI_EXECUTABLE ||
    (useCurrentBuild ? require('electron') : process.argv[2] || DEFAULT_EXECUTABLE)
);
const entryPoint = process.env.WHALETAG_GUI_MAIN
  ? path.resolve(process.env.WHALETAG_GUI_MAIN)
  : useCurrentBuild
    ? MAIN
    : null;
const artifactsParent = path.resolve(
  process.env.WHALETAG_GUI_ARTIFACTS_DIR || path.join(ROOT, 'artifacts')
);

// 1x1 transparent PNG (the same bytes packaged-gui-smoke.js uses). The gallery
// perspective only lists media entries, so the regression fixture needs real
// images before the view-cycle / arrow-navigation steps can assert anything.
const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function errorText(error) {
  return String((error && error.stack) || error);
}

function withTimeout(promise, milliseconds, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${milliseconds}ms`)),
        milliseconds
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function snapshot(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  assert.ok(stat.isFile(), 'Expected an ordinary fixture file');
  const { dev, ino, mtimeNs, size } = stat;
  return { dev, ino, mtimeNs, size, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

async function poll(read, milliseconds, label) {
  const deadline = Date.now() + milliseconds;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `${label} timed out after ${milliseconds}ms${lastError ? `: ${errorText(lastError)}` : ''}`
  );
}

// Pause only the test main process's receipt *publication*. Other writes,
// including both sidecars and the profile checkpoint, run unmodified.
async function holdCollectionReceipt(application, expected) {
  return application.evaluateHandle(({ app }, fixture) => {
    if (process.pid !== fixture.pid || app.getPath('userData') !== fixture.profile) {
      throw new Error('Refusing to intercept a different profile');
    }
    const files = process.getBuiltinModule('node:fs');
    const paths = process.getBuiltinModule('node:path');
    const persist = paths.join(fixture.profile, 'persist');
    const rename = files.promises.rename;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const state = {
      staged: null,
      restore() {
        files.promises.rename = rename;
        release();
      },
    };
    files.promises.rename = async function intercept(source, target) {
      if (typeof target === 'string' && typeof source === 'string' &&
          paths.dirname(target) === persist && paths.dirname(source) === persist &&
          /^collection-[0-9a-f]{32}\.json$/.test(paths.basename(target)) &&
          /^\.whale-collection-[0-9a-f]{32}-[1-9][0-9]{0,9}-[0-9a-f]{32}\.tmp$/.test(paths.basename(source))) {
        const staged = JSON.parse(files.readFileSync(source, 'utf8'));
        const profile = JSON.parse(files.readFileSync(paths.join(persist, 'persist_whale-root.json'), 'utf8'));
        const pending = JSON.parse(profile.savedsearches).collectionRecovery?.[0];
        if (staged.saved === 1 && staged.rootPath === fixture.root &&
            staged.operationId === pending?.operationId &&
            paths.basename(target) === 'collection-' + staged.operationId + '.json' &&
            paths.basename(source).startsWith('.whale-collection-' + staged.operationId + '-' + process.pid + '-') &&
            staged.indexErrors.some((row) => row.filePath === fixture.first) &&
            (fixture.second ? staged.uncertain.includes(fixture.second) : staged.uncertain.length === 0)) {
          state.staged = source;
          await gate;
        }
      }
      return rename.call(this, source, target);
    };
    return state;
  }, expected);
}

// Pause after the OS has actually created the second name, before the
// application's move can remove the first. Never synthesize the pair.
async function holdReceiptLink(application, expected) {
  return application.evaluateHandle(({ app }, fixture) => {
    if (process.pid !== fixture.pid || app.getPath('userData') !== fixture.profile) {
      throw new Error('Refusing to intercept a different profile');
    }
    const files = process.getBuiltinModule('node:fs').promises;
    const link = files.link;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const state = {
      target: null,
      restore() {
        files.link = link;
        release();
      },
    };
    files.link = async function intercept(source, target) {
      await link.call(this, source, target);
      if (source === fixture.source) {
        state.target = target;
        await gate;
      }
    };
    return state;
  }, expected);
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('Packaged GUI regression currently supports Windows artifacts only');
  }
  if (!fs.existsSync(executablePath)) {
    throw new Error(
      `GUI executable not found: ${executablePath}\n` +
        'Build the default artifact with: npm run package:win -- --dir\n' +
        'Or set WHALETAG_GUI_USE_CURRENT_BUILD=1 after: npm run build'
    );
  }
  if (entryPoint && !fs.existsSync(entryPoint)) {
    throw new Error(`GUI main entry point not found: ${entryPoint}\nBuild it with: npm run build`);
  }

  fs.mkdirSync(artifactsParent, { recursive: true });
  const outputDirectory = fs.mkdtempSync(
    path.join(artifactsParent, visualAudit ? 'visual-audit-' : 'packaged-gui-regression-')
  );
  const runtimeRoot = path.join(outputDirectory, 'runtime');
  const fixtureRoot = path.join(outputDirectory, 'fixture');
  const fixtureFile = path.join(fixtureRoot, 'plain.txt');
  const fixtureModified = new Date('2001-02-03T04:05:06.000Z');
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
    path.join(fixtureRoot, 'Nested folder'),
    env.APPDATA,
    env.LOCALAPPDATA,
    env.TEMP,
  ]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  fs.writeFileSync(fixtureFile, 'WhaleTag packaged GUI regression\n', 'utf8');
  // Sorts between alpha.png and beta.png in the list, never in the gallery.
  fs.writeFileSync(path.join(fixtureRoot, 'apricot.txt'), 'Hidden from gallery\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, 'Nested folder', 'nested.md'), '# Nested\n', 'utf8');
  // Three media fixtures: gallery navigation needs more than two tiles so a
  // single ArrowRight step can be told apart from a wrap-around.
  // Alpha is also the wheel hit target. A single pixel is unreliable on a
  // scaled desktop and would hide any visible difference in the screenshots.
  const wheelImage = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">' +
    '<path fill="#173351" d="M0 0H320V180H0Z"/><circle cx="224" cy="60" r="28" fill="#ffce68"/>' +
    '<path fill="#438fc4" d="M0 180L100 50L200 180Z"/><path fill="#43bfad" d="M85 180L214 90L320 180Z"/></svg>'
  )).png().toBuffer();
  const fixtureImages = ['alpha.png', 'beta.png', 'gamma.png'].map((name) => {
    const imagePath = path.join(fixtureRoot, name);
    fs.writeFileSync(imagePath, name === 'alpha.png' ? wheelImage : Buffer.from(PNG_1X1_BASE64, 'base64'));
    return imagePath;
  });
  // An old, fixed timestamp stays absolute even if the user-facing list date
  // preference is relative. This makes the Chinese date assertion deterministic.
  fs.utimesSync(fixtureFile, fixtureModified, fixtureModified);

  const report = {
    name: visualAudit ? 'visual-audit' : 'packaged-gui-regression',
    startedAt: new Date().toISOString(),
    launch: {
      executablePath,
      entryPoint,
      currentBuildOverride: useCurrentBuild,
      visualAudit,
    },
    outputDirectory,
    steps: [],
    screenshots: [],
    console: [],
    // Console output from extension iframes (whale-extension://…). It is kept
    // for diagnostics but audited separately from the host renderer: extension
    // pages are third-party content and Chromium reports some of their CSP
    // meta-tag limitations as errors on every load.
    extensionConsole: [],
    pageErrors: [],
    requestFailed: [],
    notFoundResponses: [],
    limitations: [
      'The native OS directory picker is bridged to the isolated fixture; native dialog chrome is not automated.',
      'Layout checks assert horizontal geometry, not pixel-by-pixel visual diffs.',
      'HTTP(S) images requested while Mapique is active receive deterministic local SVG tiles; public/custom tile availability is not tested.',
      'The minimal isolated fixture exercises real view containers and controls, but tag/task/geo/calendar views are mostly empty-state coverage, not a populated-data matrix.',
      'Windows is covered; macOS/Linux packages and non-English languages other than Simplified Chinese are not exercised.',
      'This is a cold, isolated profile; migration from an existing user profile is not exercised.',
    ],
  };
  const reportPath = path.join(outputDirectory, 'result.json');
  const visualReportPath = visualAudit ? path.join(outputDirectory, 'index.html') : null;
  const saveReport = () => {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  };
  const saveVisualReport = () => {
    if (visualAudit) writeVisualAuditReport(report, outputDirectory);
  };
  saveReport();
  saveVisualReport();

  let app;
  let page;
  let receiptSamples;
  let currentStep = 'setup';
  let screenshotSequence = 0;

  async function capture(name, metadata = {}) {
    // Wait for webfonts and two paint opportunities so lazy perspectives and
    // canvas-based visualizations are not captured halfway through their first
    // layout. This is deliberately best-effort: a crashed renderer must not
    // lose its FAIL screenshot just because the settling evaluate also failed.
    let settleError = null;
    try {
      await withTimeout(
        page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          });
        }),
        5_000,
        'fonts/paint settle'
      );
      // Playwright disables CSS animations, but the ECharts/wordcloud views
      // also have their own short JS-driven entrance transitions.
      await delay(400);
    } catch (error) {
      settleError = errorText(error);
    }
    screenshotSequence += 1;
    const safeName = name.replace(/[^a-z0-9_-]/gi, '-');
    const file = `${String(screenshotSequence).padStart(2, '0')}-${safeName}.png`;
    const state = await page.evaluate(() => ({
      viewport: { width: innerWidth, height: innerHeight },
      lang: document.documentElement.lang,
      bodyScroll: {
        width: document.body.scrollWidth,
        height: document.body.scrollHeight,
      },
      documentScroll: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
    }));
    await page.screenshot({
      path: path.join(outputDirectory, file),
      animations: 'disabled',
    });
    const diagnostics = {
      consoleFailures: report.console.filter(
        (message) => message.type === 'warning' || message.type === 'error'
      ).length,
      extensionConsoleFailures: report.extensionConsole.filter(
        (message) => message.type === 'warning' || message.type === 'error'
      ).length,
      pageErrors: report.pageErrors.length,
      requestFailed: report.requestFailed.length,
      notFoundResponses: report.notFoundResponses.length,
    };
    const snapshot = {
      name,
      file,
      step: currentStep,
      ...metadata,
      ...state,
      ...(settleError ? { settleError } : {}),
      diagnostics,
    };
    report.screenshots.push(snapshot);
    saveReport();
    saveVisualReport();
    return snapshot;
  }

  async function step(name, fn) {
    currentStep = name;
    const entry = { name, startedAt: new Date().toISOString() };
    report.steps.push(entry);
    saveReport();
    try {
      entry.data = await fn();
      entry.ok = true;
      entry.finishedAt = new Date().toISOString();
      saveReport();
      console.log(`PASS ${name}`);
      return entry.data;
    } catch (error) {
      entry.ok = false;
      entry.error = errorText(error);
      entry.finishedAt = new Date().toISOString();
      saveReport();
      if (page && !page.isClosed()) {
        try {
          await capture(`FAIL-${name}`);
        } catch (screenshotError) {
          entry.screenshotError = errorText(screenshotError);
          saveReport();
        }
      }
      throw new Error(`Step "${name}" failed:\n${errorText(error)}`, { cause: error });
    }
  }

  async function setContentSize(width, height) {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        const windows = BrowserWindow.getAllWindows();
        if (windows.length !== 1) {
          throw new Error(`Expected one BrowserWindow, found ${windows.length}`);
        }
        windows[0].setContentSize(size.width, size.height);
      },
      { width, height }
    );
    return poll(
      async () => {
        const actual = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        // Windows can drop one device pixel from the requested content width
        // when the unpackaged electron.exe hosts the current build
        // (1440 -> 1439). Treat ±1px width as the same layout bucket; height
        // must still be at least the requested value (720x480 -> 720x482).
        return Math.abs(actual.width - width) <= 1 && actual.height >= height
          ? actual
          : null;
      },
      5_000,
      `resize renderer to ${width}x${height}`
    );
  }

  async function openSettings() {
    const button = page.getByTestId('settings-button');
    assert.equal(await button.count(), 1, 'Expected exactly one Settings button');
    await button.click();
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await dialog.count(), 1, 'Expected exactly one Settings dialog');
    return dialog;
  }

  async function closeSettings(dialog) {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
  }

  /**
   * The view switcher folds six specialized perspectives into a "More" menu
   * below a 720px header width. The fold state comes from the header's own
   * ResizeObserver, so a window resize can leave it mid-transition for a frame
   * or two. Sample the state until two observations agree before clicking.
   */
  async function waitForStableViewSwitcher() {
    await poll(
      async () => {
        const sample = async () => ({
          overflow: await page.getByTestId('view-overflow').count(),
          list: await page
            .getByRole('button', { name: 'List view', exact: true })
            .count(),
        });
        const first = await sample();
        await delay(150);
        const second = await sample();
        return first.overflow === second.overflow && first.list === second.list
          ? true
          : null;
      },
      5_000,
      'file-list view switcher to settle'
    );
  }

  /**
   * Switch the file-list perspective through the real header control.
   *
   * At the smallest widths even the primary views move into the overflow
   * menu. Try inline first, then the menu, and retry once if the
   * header re-renders between resolving and clicking the control.
   */
  async function selectView(label) {
    await waitForStableViewSwitcher();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const inline = page.getByRole('button', { name: label, exact: true });
      if ((await inline.count()) > 0) {
        try {
          await inline.first().click({ timeout: 3_000 });
          return 'inline-toggle';
        } catch {
          // The header re-folded between count and click; retry below.
        }
      }
      const overflow = page.getByTestId('view-overflow');
      if ((await overflow.count()) > 0) {
        try {
          await overflow.first().click({ timeout: 3_000 });
          const item = page.getByRole('menuitem', { name: label, exact: true });
          await item.waitFor({ state: 'visible', timeout: 3_000 });
          await item.click({ timeout: 3_000 });
          return 'overflow-menu';
        } catch {
          // The menu was closed by a re-fold; retry below.
        }
      }
      await waitForStableViewSwitcher();
    }
    throw new Error(`Could not select the "${label}" view after 3 attempts`);
  }

  /** Wait for a perspective's root container and prove it is actually visible. */
  async function assertViewContainer(testId, label) {
    const container = page.getByTestId(testId);
    await poll(
      async () => ((await container.count()) > 0 ? true : null),
      10_000,
      `${label} container mounted`
    );
    await container.first().waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(
      await container.first().isVisible(),
      true,
      `${label} container must be visible`
    );
    return container.first();
  }

  // MUI Select does not inherit the adjacent Field typography as an accessible
  // name. Scope from that exact label to its Field instead of relying on the
  // combobox's position among unrelated selects.
  function settingsField(dialog, label) {
    return dialog.getByText(label, { exact: true }).locator('..').locator('..');
  }

  async function selectSettingsOption(dialog, fieldLabel, option) {
    const combobox = settingsField(dialog, fieldLabel).getByRole('combobox');
    await expect(combobox).toHaveCount(1);
    await combobox.click();
    const optionLocator = page.getByRole('option', { name: option, exact: true });
    await expect(optionLocator).toHaveCount(1);
    await optionLocator.click();
  }

  /**
   * The theme picker is a tile radio group, not an MUI Select: a dropdown of
   * eleven theme names gave no hint of what a theme looks like.
   */
  async function selectTheme(dialog, option) {
    const group = dialog.getByRole('radiogroup', { name: 'Theme', exact: true });
    await expect(group).toHaveCount(1);
    const tile = group.getByRole('radio', { name: option, exact: true });
    await expect(tile).toHaveCount(1);
    await tile.click();
    await expect(tile).toHaveAttribute('aria-checked', 'true');
  }

  async function assertFocus(locator, label) {
    assert.equal(
      await locator.evaluate((element) => element === document.activeElement),
      true,
      `${label} must retain focus`
    );
  }

  async function readHorizontalGeometry() {
    return page.evaluate(() => ({
      viewport: { width: innerWidth, height: innerHeight },
      bodyScrollWidth: document.body.scrollWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
    }));
  }

  async function assertNoHorizontalOverflow(label) {
    const geometry = await readHorizontalGeometry();
    assert.ok(
      geometry.bodyScrollWidth <= geometry.viewport.width,
      `${label}: body scrollWidth ${geometry.bodyScrollWidth} exceeds viewport ${geometry.viewport.width}`
    );
    assert.ok(
      geometry.documentScrollWidth <= geometry.viewport.width,
      `${label}: document scrollWidth ${geometry.documentScrollWidth} exceeds viewport ${geometry.viewport.width}`
    );
    return geometry;
  }

  async function assertDialogPaperFitsViewport(dialog, label) {
    // A fixed MUI Modal can leave body/document geometry unchanged even when
    // its Paper is clipped or scrolls horizontally. Assert the actual Paper.
    const paper = dialog.locator('.MuiDialog-paper');
    await expect(paper).toHaveCount(1);
    await expect(paper).toBeVisible();
    return poll(
      async () => {
        const geometry = await paper.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            viewport: { width: innerWidth, height: innerHeight },
            rect: {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            },
            client: { width: element.clientWidth, height: element.clientHeight },
            scroll: { width: element.scrollWidth, height: element.scrollHeight },
            overflow: { x: style.overflowX, y: style.overflowY },
          };
        });
        const { viewport, rect, client, scroll } = geometry;
        assert.ok(rect.width > 0 && rect.height > 0, `${label}: Dialog Paper must be non-empty`);
        assert.ok(
          rect.left >= -1 && rect.right <= viewport.width + 1,
          `${label}: Dialog Paper horizontal bounds ${rect.left}..${rect.right} exceed viewport ${viewport.width}`
        );
        assert.ok(
          rect.top >= -1 && rect.bottom <= viewport.height + 1,
          `${label}: Dialog Paper vertical bounds ${rect.top}..${rect.bottom} exceed viewport ${viewport.height}`
        );
        assert.ok(
          scroll.width <= client.width,
          `${label}: Dialog Paper scrollWidth ${scroll.width} exceeds clientWidth ${client.width}`
        );
        return geometry;
      },
      5_000,
      `${label} Dialog Paper geometry`
    );
  }

  async function launch() {
    app = await electron.launch({
      executablePath,
      args: entryPoint ? [entryPoint] : [],
      cwd: ROOT,
      env,
      timeout: 30_000,
    });
    page = await withTimeout(app.firstWindow(), 20_000, 'first renderer window');
    page.setDefaultTimeout(10_000);
    page.on('console', (message) => {
      const entry = {
        type: message.type(),
        text: message.text(),
        location: message.location(),
        // Milliseconds since the report started, so a failure in the final
        // console audit can be tied to the step that produced it.
        elapsedMs: Date.now() - Date.parse(report.startedAt),
      };
      // Extension iframes share this page's console. Keep their output out of
      // the host-renderer audit: Chromium flags e.g. `frame-ancestors` inside
      // a <meta> CSP as an error on every extension load, which is a property
      // of the extension HTML, not of the host app.
      const fromExtension = (entry.location?.url ?? '').startsWith('whale-extension://');
      (fromExtension ? report.extensionConsole : report.console).push(entry);
      saveReport();
    });
    page.on('pageerror', (error) => {
      report.pageErrors.push(errorText(error));
      saveReport();
    });
    page.on('requestfailed', (request) => {
      report.requestFailed.push({
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        errorText: request.failure()?.errorText || 'unknown request failure',
      });
      saveReport();
    });
    page.on('response', (response) => {
      if (response.status() === 404) {
        report.notFoundResponses.push({ url: response.url(), status: 404 });
        saveReport();
      }
    });

  }

  async function relaunch() {
    await launch();
    await page.waitForLoadState('domcontentloaded');
    await setContentSize(1440, 900);
    await page.getByTitle('alpha-other.png', { exact: true }).waitFor({ state: 'visible' });
  }

  async function testInstance() {
    const child = app.process();
    const main = await app.evaluate(({ app }) => ({
      pid: process.pid, parent: process.ppid, profile: app.getPath('userData'),
    }));
    assert.ok(child.pid === main.pid || child.pid === main.parent, 'Unexpected Electron launch process');
    assert.equal(fs.realpathSync.native(main.profile), fs.realpathSync.native(path.join(env.APPDATA, 'WhaleTag')));
    return main;
  }

  // On Windows Playwright can return its shell as app.process().
  // The verified main process terminates only itself.
  async function interruptInstance(main) {
    const exited = new Promise((resolve) => app.process().once('exit', resolve));
    await app.evaluate(({ app }, expected) => {
      if (process.pid !== expected.pid || app.getPath('userData') !== expected.profile) {
        throw new Error('Refusing to interrupt a different instance');
      }
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50);
    }, main);
    await withTimeout(exited, 15_000, 'interrupted Electron process exit');
    app = null;
  }

  try {
    await launch();
    await step('cold-start', async () => {
      await withTimeout(
        page.waitForLoadState('domcontentloaded'),
        20_000,
        'renderer DOM load'
      );
      const welcome = page.getByRole('dialog', {
        name: 'Welcome to WhaleTag',
        exact: true,
      });
      await welcome.waitFor({ state: 'visible', timeout: 30_000 });
      const url = page.url();
      assert.ok(url.startsWith('file:'), `Expected a production file renderer, got ${url}`);
      assert.ok(
        url.includes('app.asar') || url.includes('/release/app/dist/'),
        `Renderer URL is neither packaged nor the current production build: ${url}`
      );
      assert.equal(
        await page.locator('html').getAttribute('lang'),
        'en',
        'A cold isolated profile must start in English'
      );
      const viewport = await setContentSize(1440, 900);
      await capture('cold-start-en-1440x900');
      return { url, viewport };
    });

    await step('add-location', async () => {
      // Native dialogs are outside Playwright. Bridge only this disposable main
      // process, then use the real Add Location dialog and directory scan.
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, fs.realpathSync(fixtureRoot));

      // The first-run dialog and the underlying welcome panel share a title.
      await page.getByTestId('first-run-skip').click();
      await page.getByTestId('first-run-skip').waitFor({ state: 'hidden' });
      // The heading's direct parent is the WelcomePanel, distinguishing its
      // primary button from the Sidebar's identically named icon button.
      const welcomePanel = page
        .getByRole('heading', { name: 'Welcome to WhaleTag', exact: true })
        .locator('..');
      await welcomePanel
        .getByRole('button', { name: 'Add Location', exact: true })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await dialog.waitFor({ state: 'visible' });
      await dialog
        .getByRole('textbox', { name: 'Location name', exact: true })
        .fill('Packaged GUI regression');
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      const pathInput = dialog.getByRole('textbox', { name: 'Folder path', exact: true });
      await pathInput.waitFor({ state: 'visible' });
      const selectedPath = await poll(
        async () => (await pathInput.inputValue()) || null,
        5_000,
        'bridged fixture path'
      );
      assert.equal(selectedPath, fs.realpathSync(fixtureRoot));
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });

      const row = page.getByTitle('plain.txt', { exact: true });
      await row.waitFor({ state: 'visible', timeout: 30_000 });
      assert.equal(await row.count(), 1, 'Expected exactly one fixture row');
      const nested = page.getByTitle('Nested folder', { exact: true });
      await nested.waitFor({ state: 'visible' });
      assert.equal(await nested.count(), 1, 'Expected the nested fixture directory');
      return {
        fixtureRoot,
        rowCount: 1,
        nestedDirectory: true,
        mediaFixtures: fixtureImages.length,
      };
    });

    await step('six-icon-accessible-names', async () => {
      // The two drawing buttons render only after the extension manifest
      // registry has resolved (useNewExcalidraw/useNewDrawio `available`).
      // Under CPU contention that IPC round-trip can settle after the file
      // rows are already on screen, so wait for both instead of racing them.
      await poll(
        async () => {
          const excalidraw = await page
            .getByRole('button', { name: 'New Excalidraw drawing', exact: true })
            .count();
          const drawio = await page
            .getByRole('button', { name: 'New Draw.io diagram', exact: true })
            .count();
          return excalidraw === 1 && drawio === 1 ? true : null;
        },
        15_000,
        'sidebar drawing actions to appear'
      );
      const names = [
        'New Excalidraw drawing',
        'New Draw.io diagram',
        'Up one level',
        'Back',
        'Forward',
        'Recent locations',
      ];
      const observed = {};
      for (const name of names) {
        const button = page.getByRole('button', { name, exact: true });
        assert.equal(await button.count(), 1, `Expected exactly one "${name}" button`);
        await button.waitFor({ state: 'visible' });
        assert.equal(
          await button.getAttribute('aria-label'),
          name,
          `"${name}" must come from an explicit accessible label`
        );
        observed[name] = await button.ariaSnapshot();
      }
      return observed;
    });

    await step('settings-switches-no-static-enabled', async () => {
      const states = {};
      async function verifySwitches(dialog, labels) {
        assert.equal(
          await dialog.getByRole('switch').count(),
          labels.length,
          `Unexpected Switch count in the ${labels.join(', ')} section`
        );
        for (const label of labels) {
          const control = dialog.getByRole('switch', { name: label, exact: true });
          assert.equal(await control.count(), 1, `Expected exactly one "${label}" Switch`);
          await control.waitFor({ state: 'visible' });
          const initial = await control.isChecked();
          await control.click();
          assert.equal(await control.isChecked(), !initial, `${label} did not toggle`);
          await control.click();
          assert.equal(await control.isChecked(), initial, `${label} did not restore`);
          states[label] = { initial, restored: await control.isChecked() };
        }
        assert.equal(
          await dialog.getByText('Enabled', { exact: true }).count(),
          0,
          'A Switch must expose checked state instead of a static Enabled label'
        );
      }

      const dialog = await openSettings();
      await verifySwitches(dialog, [
        'Move deleted files to trash',
        'Show hidden files',
        'Smart collections',
        'Show lunar calendar',
      ]);
      await capture('settings-general-switches');
      await page.getByTestId('settings-nav-notifications').click();
      await verifySwitches(dialog, ['Task reminder']);
      await capture('settings-task-reminder-switch');
      await closeSettings(dialog);
      return states;
    });

    await step('shortcut-search-label-and-focus', async () => {
      const dialog = await openSettings();
      await page.getByTestId('settings-nav-keyboard').click();
      const search = dialog.getByRole('textbox', {
        name: 'Search shortcuts…',
        exact: true,
      });
      assert.equal(await search.count(), 1, 'Expected exactly one shortcut search');
      await search.click();
      await search.fill('save');
      await assertFocus(search, 'Shortcut search');
      assert.equal(await search.inputValue(), 'save');
      const focusRing = await search.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineOffset: style.outlineOffset,
        };
      });
      assert.deepEqual(focusRing, {
        outlineStyle: 'solid',
        outlineWidth: '2px',
        outlineOffset: '2px',
      });
      await capture('settings-shortcut-search-focus');
      await closeSettings(dialog);
      return { label: 'Search shortcuts…', value: 'save', focusRing };
    });

    await step('theme-frosted-mint-dark-light', async () => {
      const expectedThemes = [
        {
          option: 'Frosted Mint',
          background: 'rgb(240, 253, 250)',
          color: 'rgb(19, 78, 74)',
        },
        {
          option: 'Dark',
          background: 'rgb(15, 15, 16)',
          color: 'rgb(250, 250, 250)',
        },
        {
          option: 'Light',
          background: 'rgb(248, 250, 252)',
          color: 'rgb(15, 23, 42)',
        },
      ];
      const observed = [];
      for (const expected of expectedThemes) {
        const dialog = await openSettings();
        await selectTheme(dialog, expected.option);
        const theme = await poll(
          async () => {
            const value = await page.evaluate(() => ({
              background: getComputedStyle(document.body).backgroundColor,
              color: getComputedStyle(document.body).color,
              lang: document.documentElement.lang,
            }));
            return value.background === expected.background && value.color === expected.color
              ? value
              : null;
          },
          5_000,
          `${expected.option} body colors`
        );
        assert.equal(theme.lang, 'en');
        observed.push({ option: expected.option, ...theme });
        await capture(`theme-${expected.option.toLowerCase().replaceAll(' ', '-')}`);
        await closeSettings(dialog);
      }
      return observed;
    });

    await step('advanced-search-lazy-ever-opened', async () => {
      let button = page.getByRole('button', { name: 'Advanced search', exact: true });
      if ((await button.count()) === 0) {
        // Advanced search is available once the location index is ready. Fresh
        // fixtures may be idle (or have a stale empty index) until explicitly built.
        const buildIndex = page.getByRole('button', { name: 'Build Index', exact: true });
        const rebuildIndex = page.getByRole('button', { name: 'Rebuild Index', exact: true });
        const buildCount = await buildIndex.count();
        const rebuildCount = await rebuildIndex.count();
        assert.equal(
          buildCount + rebuildCount,
          1,
          'Expected Advanced search or exactly one index build action'
        );
        await (buildCount === 1 ? buildIndex : rebuildIndex).click();
        await poll(
          async () => ((await button.count()) === 1 ? button : null),
          30_000,
          'location index ready for Advanced search'
        );
      }
      button = page.getByRole('button', { name: 'Advanced search', exact: true });
      assert.equal(await button.count(), 1, 'Expected exactly one Advanced search button');
      await button.click();
      const dialog = page.getByRole('dialog', { name: 'Advanced search', exact: true });
      await dialog.waitFor({ state: 'visible', timeout: 20_000 });
      const input = dialog.getByRole('textbox', {
        name: 'File name contains',
        exact: true,
      });
      assert.equal(await input.count(), 1, 'Expected exactly one File name contains input');
      await input.fill('lazy-state');
      assert.equal(await input.inputValue(), 'lazy-state');
      await capture('advanced-search-first-open');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });

      // Reopen the same mounted lazy component: everOpened must preserve its
      // local state instead of remounting/resetting it or requesting it again.
      await button.click();
      await dialog.waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(
        await input.inputValue(),
        'lazy-state',
        'Advanced search input must survive Close and reopen'
      );
      await capture('advanced-search-reopen-state');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(report.pageErrors, [], 'Advanced search emitted a page error');
      assert.deepEqual(
        report.requestFailed,
        [],
        'Advanced search emitted a failed request (including file:// lazy chunks)'
      );
      assert.deepEqual(
        report.notFoundResponses,
        [],
        'Advanced search emitted an HTTP 404 response'
      );
      return { firstOpen: true, reopened: true, retainedValue: 'lazy-state' };
    });

    await step('simplified-chinese-lang-and-date', async () => {
      const dialog = await openSettings();
      await selectSettingsOption(dialog, 'Language', '简体中文');
      await poll(
        async () => (await page.locator('html').getAttribute('lang')) === 'zh',
        5_000,
        'Simplified Chinese html lang'
      );
      // The rebuilt dialog titles itself with a styled span (no heading role):
      // the title element is addressed by the id the dialog's label points at.
      await expect(dialog.locator('#settings-dialog-title')).toHaveText('设置');
      await capture('settings-simplified-chinese');
      await closeSettings(dialog);

      const expectedDate = await page.evaluate(
        (timestamp) => new Date(timestamp).toLocaleDateString('zh'),
        fixtureModified.toISOString()
      );
      const row = page.getByTitle('plain.txt', { exact: true });
      const date = row.getByText(expectedDate, { exact: true });
      assert.equal(await date.count(), 1, `Expected one Chinese-localized date: ${expectedDate}`);
      await date.waitFor({ state: 'visible' });
      assert.equal(
        await date.getAttribute('aria-label'),
        `修改时间：${expectedDate}`,
        'The modified-date accessible label must use Simplified Chinese too'
      );
      await capture('main-simplified-chinese-date');

      // Restore English so the following separator and layout checks exercise
      // the same accessible names as the earlier steps.
      const englishDialog = await openSettings();
      await selectSettingsOption(englishDialog, '语言', 'English');
      await poll(
        async () => (await page.locator('html').getAttribute('lang')) === 'en',
        5_000,
        'restore English html lang'
      );
      await closeSettings(englishDialog);
      return { lang: 'zh', date: expectedDate, ariaLabel: `修改时间：${expectedDate}` };
    });

    await step('properties-separator-consecutive-keyboard-resize', async () => {
      await setContentSize(1440, 900);
      const row = page.getByTitle('plain.txt', { exact: true });
      await row.click();
      let separator = page.getByRole('separator', {
        name: 'Resize File properties column',
        exact: true,
      });
      if ((await separator.count()) === 0) {
        const show = page.getByRole('button', { name: 'Show properties', exact: true });
        assert.equal(await show.count(), 1, 'Expected one Show properties button');
        await show.click();
        separator = page.getByRole('separator', {
          name: 'Resize File properties column',
          exact: true,
        });
      }
      assert.equal(await separator.count(), 1, 'Expected exactly one PropertiesTray separator');
      assert.equal(
        await separator.getAttribute('data-testid'),
        'properties-tray-resize-handle'
      );
      await separator.waitFor({ state: 'visible' });
      await separator.focus();
      await assertFocus(separator, 'PropertiesTray separator before resizing');
      const initial = Number(await separator.getAttribute('aria-valuenow'));
      assert.equal(initial, 300, 'Cold profile should use the 300px PropertiesTray default');

      const sequence = [
        { key: 'ArrowRight', expected: initial - 10 },
        { key: 'ArrowRight', expected: initial - 20 },
        { key: 'ArrowLeft', expected: initial - 10 },
        { key: 'ArrowLeft', expected: initial },
      ];
      const values = [initial];
      report.propertiesResize = { initial, events: [] };
      const readActiveElement = () =>
        page.evaluate(() => {
          const active = document.activeElement;
          return {
            tag: active && active.tagName,
            testid: active && active.getAttribute('data-testid'),
            role: active && active.getAttribute('role'),
            ariaLabel: active && active.getAttribute('aria-label'),
            separatorCount: document.querySelectorAll(
              '[data-testid="properties-tray-resize-handle"]'
            ).length,
          };
        });
      for (const { key, expected } of sequence) {
        // Deliberately use page.keyboard after one initial focus: locator.press
        // would refocus the handle and could hide a focus-loss regression.
        await page.keyboard.press(key);
        report.propertiesResize.events.push({
          key,
          expected,
          activeElement: await readActiveElement(),
        });
        saveReport();
        await poll(
          async () =>
            (await separator.getAttribute('aria-valuenow')) === String(expected)
              ? expected
              : null,
          3_000,
          `${key} PropertiesTray width ${expected}`
        );
        await assertFocus(separator, `PropertiesTray separator after ${key}`);
        values.push(expected);
      }
      await capture('properties-separator-keyboard-resize');
      return { keys: sequence.map((item) => item.key), values, focusRetained: true };
    });

    for (const [width, height] of [
      [1024, 640],
      [720, 480],
    ]) {
      await step(`no-horizontal-overflow-${width}x${height}`, async () => {
        const viewport = await setContentSize(width, height);
        const geometry = await assertNoHorizontalOverflow(`main ${width}x${height}`);
        await capture(`main-${width}x${height}`);
        let settingsGeometry = null;
        if (width === 720) {
          const dialog = await openSettings();
          const modalGeometry = await assertNoHorizontalOverflow('Settings 720x480 Modal');
          const dialogPaper = await assertDialogPaperFitsViewport(dialog, 'Settings 720x480');
          settingsGeometry = { ...modalGeometry, dialogPaper };
          await capture('settings-720x480');
          await closeSettings(dialog);
        }
        return { requested: { width, height }, viewport, geometry, settingsGeometry };
      });
    }

    // The five steps below intentionally run after the layout/resize matrix and
    // before the final console audit: each one owns its view mode, window size
    // and extension tabs, so earlier list-view/date/properties assertions keep
    // their original preconditions, and the error audit still runs last.
    await step('view-cycle', async () => {
      await setContentSize(1440, 900);
      const pageErrorsBefore = report.pageErrors.length;
      const visited = [];
      let mapTileRequests = 0;
      const record = (label, testId, control) => {
        visited.push({
          label,
          testId,
          control,
          pageErrors: report.pageErrors.length,
        });
        assert.equal(
          report.pageErrors.length,
          pageErrorsBefore,
          `${label} emitted a page error`
        );
      };
      const capturePerspective = async (label) => {
        if (!visualAudit) return;
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        await capture(`view-${slug}`, { category: 'Perspectives', subject: label });
      };
      const visit = async (label, testId, options = {}) => {
        const control = await selectView(label);
        await assertViewContainer(testId, label);
        if (options.beforeCapture) await options.beforeCapture();
        record(label, testId, control);
        if (options.screenshot !== false) await capturePerspective(label);
        return control;
      };

      await visit('List view', 'view-list');
      await visit('Grid view', 'view-grid');
      await visit('Gallery view', 'gallery-view');
      if (!visualAudit) await capture('view-cycle-gallery');
      await visit('Task view', 'task-view', { screenshot: false });

      // Board / Matrix / Gantt are Task sub-modes, not top-level perspectives.
      const taskSubViews = [
        ['task-toggle-kanban', 'kanban-view', 'Board'],
        ['task-toggle-matrix', 'matrix-view', 'Matrix'],
      ];
      for (const [toggleTestId, containerTestId, label] of taskSubViews) {
        const toggle = page.getByTestId(toggleTestId);
        await toggle.waitFor({ state: 'visible' });
        await toggle.click();
        await assertViewContainer(containerTestId, label);
        record(label, containerTestId, 'task-toggle');
        await capturePerspective(label);
      }

      await visit('Calendar view', 'calendar-view');
      assert.equal(
        await page.getByText('No entries', { exact: true }).count(),
        0,
        'Calendar day cells do not repeat the empty message'
      );
      const ganttToggleControl = await selectView('Task view');
      await assertViewContainer('task-view', 'Task view');
      await page.getByTestId('task-toggle-gantt').click();
      await assertViewContainer('gantt-view', 'Gantt');
      record('Gantt', 'gantt-view', ganttToggleControl);
      await capturePerspective('Gantt');

      // Public/custom map tiles make an otherwise isolated/offline regression
      // flaky. While Mapique is active, replace only HTTP(S) image requests
      // with a deterministic SVG; all other requests continue untouched. This
      // also covers a custom tileUrl without coupling the test to provider
      // hostnames. The real Leaflet renderer and controls remain under test.
      const mapNetworkRoute = /^https?:\/\//;
      const mapTileHandler = async (route) => {
        if (route.request().resourceType() !== 'image') {
          await route.continue();
          return;
        }
        mapTileRequests += 1;
        await route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          headers: { 'cache-control': 'no-store' },
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
            <rect width="256" height="256" fill="#e8e5df"/>
            <path d="M0 64H256M0 192H256M64 0V256M192 0V256" stroke="#fff" stroke-width="10"/>
            <path d="M0 128H256M128 0V256" stroke="#cbd6ce" stroke-width="3"/>
            <circle cx="128" cy="128" r="10" fill="#a8c7b4"/>
          </svg>`,
        });
      };
      await page.route(mapNetworkRoute, mapTileHandler);
      try {
        await visit('Map view', 'mapique-view', {
          beforeCapture: async () => {
            await poll(
              async () => {
                const tiles = page.locator('.leaflet-container img.leaflet-tile');
                if ((await tiles.count()) === 0) return null;
                const loaded = await tiles.evaluateAll((images) =>
                  images.every(
                    (image) =>
                      image.complete &&
                      image.naturalWidth > 0 &&
                      image.classList.contains('leaflet-tile-loaded')
                  )
                );
                return loaded ? true : null;
              },
              10_000,
              'deterministic Mapique tile rendering'
            );
          },
        });
      } finally {
        await page.unroute(mapNetworkRoute, mapTileHandler);
      }
      assert.ok(
        mapTileRequests > 0,
        'Mapique must request at least one intercepted HTTP(S) tile image'
      );

      await visit('Tag cloud', 'tagcloud-view');
      await visit('Folder visualization', 'folderviz-view');
      await visit('Knowledge graph', 'knowledge-graph-view');
      if (!visualAudit) await capture('view-cycle-knowledge-graph');
      // Leave the list perspective active so later steps keep their row-based
      // locators working.
      await visit('List view', 'view-list', { screenshot: false });

      assert.deepEqual(
        report.pageErrors.slice(pageErrorsBefore),
        [],
        'The perspective cycle must not emit page errors'
      );
      return { visited, finalView: 'list', pageErrors: 0, mapTileRequests };
    });

    if (visualAudit) {
      await step('visual-audit-settings-sections', async () => {
        await setContentSize(1440, 900);
        const dialog = await openSettings();
        const sectionIds = [
          'general',
          'view',
          'mapique',
          'keyboard',
          'notifications',
          'tags',
          'mcp',
          'share',
          'commands',
          'advanced',
          'about',
        ];
        const visited = [];
        for (const sectionId of sectionIds) {
          const tab = page.getByTestId(`settings-nav-${sectionId}`);
          await tab.click();
          await expect(tab).toHaveAttribute('aria-selected', 'true');
          await expect(page.locator('#settings-section-panel')).toBeVisible();
          const screenshot = await capture(`settings-section-${sectionId}`, {
            category: 'Settings sections',
            subject: sectionId,
          });
          visited.push({ sectionId, screenshot: screenshot.file });
        }
        await closeSettings(dialog);
        return { visited };
      });
    }

    await step('tab-focus-not-trapped', async () => {
      await selectView('List view');
      await assertViewContainer('view-list', 'List view');
      const list = page.getByTestId('file-list');
      await list.waitFor({ state: 'visible' });

      // Focus the element that owns the key handler. Using element.focus()
      // avoids the row-level focus effect racing the container focus that a
      // click would trigger.
      await list.evaluate((element) => element.focus());
      await poll(
        async () =>
          (await list.evaluate((element) => element === document.activeElement))
            ? true
            : null,
        5_000,
        'file-list container focus'
      );

      const readFocus = () =>
        page.evaluate(() => {
          const container = document.querySelector('[data-testid="file-list"]');
          const active = document.activeElement;
          return {
            isListContainer: active === container,
            tag: active ? active.tagName : null,
            testid: active ? active.getAttribute('data-testid') : null,
            role: active ? active.getAttribute('role') : null,
            ariaLabel: active ? active.getAttribute('aria-label') : null,
            insideListSubtree: Boolean(active && container && container.contains(active)),
          };
        });

      const before = await readFocus();
      assert.equal(before.isListContainer, true, 'The file-list container must start focused');
      await page.keyboard.press('Tab');
      const trail = [await readFocus()];
      assert.equal(
        trail[0].isListContainer,
        false,
        'Tab must move focus off the file-list container instead of being swallowed'
      );
      assert.equal(
        await page.getByTestId('view-list').isVisible(),
        true,
        'Tab must not switch the view mode (Tab is deliberately unbound)'
      );
      // Repeated Tab presses must never steer focus back into the container
      // either: the old binding swallowed Tab and cycled the perspective.
      for (let index = 0; index < 3; index += 1) {
        await page.keyboard.press('Tab');
        const state = await readFocus();
        trail.push(state);
        assert.equal(
          state.isListContainer,
          false,
          `Tab #${index + 2} must not return focus to the file-list container`
        );
        assert.equal(
          await page.getByTestId('view-list').isVisible(),
          true,
          `Tab #${index + 2} must not switch the view mode`
        );
      }
      await capture('tab-focus-left-file-list');
      return { before, trail, viewUnchanged: true };
    });

    await step('gallery-arrow-single-step', async () => {
      await selectView('Gallery view');
      const gallery = await assertViewContainer('gallery-view', 'Gallery view');
      const tiles = page.getByTestId('gallery-tile');
      await poll(
        async () => ((await tiles.count()) >= 3 ? await tiles.count() : null),
        10_000,
        'three gallery tiles'
      );

      const readTiles = () =>
        tiles.evaluateAll((nodes) =>
          nodes.map((node) => ({
            focused: node.getAttribute('data-focused') === 'true',
            selected: node.getAttribute('data-selected') === 'true',
          }))
        );

      await tiles.nth(0).click();
      await poll(
        async () => {
          const state = await readTiles();
          const selected = state.filter((tile) => tile.selected);
          return selected.length === 1 && state[0].selected ? true : null;
        },
        5_000,
        'single gallery selection after click'
      );
      const selectedBefore = await readTiles();
      const selectedIndex = selectedBefore.findIndex((tile) => tile.selected);
      const selectionSummary = page.getByText('1 selected', { exact: true });
      assert.ok(
        (await selectionSummary.count()) >= 1,
        'The header must report one selected entry'
      );

      // Give the gallery container focus so ArrowRight reaches its key handler
      // (the same handler that must keep focus navigation single-step).
      await gallery.evaluate((element) => element.focus());
      await poll(
        async () =>
          (await gallery.evaluate((element) => element === document.activeElement))
            ? true
            : null,
        5_000,
        'gallery container focus'
      );
      const before = await readTiles();
      assert.equal(
        before.filter((tile) => tile.focused).length,
        1,
        'Exactly one gallery tile must carry the focus caret'
      );
      const firstFocusedIndex = before.findIndex((tile) => tile.focused);

      await page.keyboard.press('ArrowRight');
      const afterRight = await poll(
        async () => {
          const state = await readTiles();
          return state.findIndex((tile) => tile.focused) === firstFocusedIndex + 1
            ? state
            : null;
        },
        5_000,
        'ArrowRight moves the gallery caret exactly one tile'
      );
      assert.equal(
        afterRight.filter((tile) => tile.selected).length,
        1,
        'ArrowRight must not extend the selection'
      );
      assert.equal(
        afterRight.findIndex((tile) => tile.selected),
        selectedIndex,
        'ArrowRight must not move the selected tile'
      );

      await page.keyboard.press('ArrowLeft');
      await poll(
        async () => {
          const state = await readTiles();
          return state.findIndex((tile) => tile.focused) === firstFocusedIndex
            ? state
            : null;
        },
        5_000,
        'ArrowLeft moves the gallery caret exactly one tile back'
      );
      const afterLeft = await readTiles();
      assert.equal(
        afterLeft.filter((tile) => tile.selected).length,
        1,
        'ArrowLeft must not extend the selection'
      );

      await capture('gallery-arrow-single-step');
      return {
        tileCount: before.length,
        selectedIndex,
        firstFocusedIndex,
        focusedAfterRight: firstFocusedIndex + 1,
        focusedAfterLeft: firstFocusedIndex,
        selectionCount: 1,
      };
    });

    await step('gallery-selection-scope', async () => {
      await selectView('List view');
      const list = await assertViewContainer('view-list', 'List view');
      const documentRow = list.getByTitle('apricot.txt', { exact: true });
      await documentRow.click();
      await selectView('Gallery view');
      const gallery = await assertViewContainer('gallery-view', 'Gallery view');
      const tiles = gallery.getByTestId('gallery-tile');
      const alpha = tiles.filter({ hasText: 'alpha.png' });
      const beta = tiles.filter({ hasText: 'beta.png' });
      await expect(page.getByText('1 hidden from this view', { exact: true })).toBeVisible();
      await expect(tiles.locator('input:checked')).toHaveCount(0);

      // Select-all is idempotent and never expands the batch to hidden paths.
      await gallery.focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+a');
      await expect(tiles.locator('input:checked')).toHaveCount(3);
      await expect(page.getByText('3 selected', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('1 hidden from this view', { exact: true })).toBeVisible();
      await beta.click();
      await alpha.click({ modifiers: ['Shift'] });
      await expect(tiles.locator('input:checked')).toHaveCount(2);
      await expect(page.getByText('2 selected', { exact: true }).first()).toBeVisible();
      const editor = page.getByPlaceholder('Add tag, press Enter', { exact: true });
      await editor.fill('gallery-batch');
      await editor.press('Enter');
      const tagged = await poll(() => {
        const file = path.join(fixtureRoot, '.whale', 'wsd.json');
        const { files } = JSON.parse(fs.readFileSync(file, 'utf8'));
        const names = Object.keys(files).filter((name) => files[name].tags?.includes('gallery-batch'));
        return names.length >= 2 ? names.sort() : null;
      }, 10_000, 'gallery batch written to wsd.json');
      assert.deepEqual(tagged, ['alpha.png', 'beta.png']);
      await capture('gallery-selection-scope');
      await selectView('List view');
      await expect(documentRow).toBeVisible();
      await expect(documentRow).not.toContainText('gallery-batch');
      await expect(documentRow.locator('input:checked')).toHaveCount(0);
      await expect(list.locator('.file-row input:checked')).toHaveCount(2);
      return { tagged, excluded: 'apricot.txt' };
    });

    await step('extension-open', async () => {
      await selectView('List view');
      await assertViewContainer('view-list', 'List view');
      const pageErrorsBefore = report.pageErrors.length;
      const row = page.getByTitle('plain.txt', { exact: true });
      await row.dblclick();

      const iframe = page.locator('iframe[title="Text Editor"]');
      await poll(
        async () => ((await iframe.count()) === 1 ? true : null),
        20_000,
        'Text Editor iframe mounted'
      );
      const content = page.frameLocator('iframe[title="Text Editor"]').locator('.cm-content');
      await content.waitFor({ state: 'visible', timeout: 20_000 });
      const text = await content.innerText();
      assert.match(
        text,
        /WhaleTag packaged GUI regression/,
        'The text editor iframe must render the fixture content'
      );

      const tab = page.locator('[role="tab"]').filter({ hasText: 'plain.txt' });
      assert.equal(await tab.count(), 1, 'Expected exactly one tab for plain.txt');
      await tab.waitFor({ state: 'visible' });
      assert.equal(await tab.getAttribute('title'), fixtureFile);
      const tabText = (await tab.innerText()).trim();
      assert.equal(
        tabText.includes('•'),
        false,
        'A freshly opened text editor must not be dirty'
      );
      await page.getByText('Text Editor', { exact: true }).first().waitFor({
        state: 'visible',
      });
      await capture('extension-open-text-editor');

      await tab.getByRole('button', { name: 'Close', exact: true }).click();
      await poll(
        async () => ((await iframe.count()) === 0 ? true : null),
        10_000,
        'extension iframe closed'
      );
      assert.equal(
        await page.locator('[role="tab"]').count(),
        0,
        'Closing the last extension tab must empty the tab strip'
      );
      assert.deepEqual(
        report.pageErrors.slice(pageErrorsBefore),
        [],
        'Opening and closing the extension must not emit page errors'
      );
      return { iframeTitle: 'Text Editor', contentMatched: true, tabsAfterClose: 0 };
    });

    await step('image-lightbox-open', async () => {
      await selectView('List view');
      await assertViewContainer('view-list', 'List view');
      const row = page.getByTitle('alpha.png', { exact: true });
      await row.dblclick();

      const dialog = page.locator('[role="dialog"]').filter({ hasText: 'alpha.png' });
      await poll(
        async () => ((await dialog.count()) === 1 ? true : null),
        15_000,
        'image lightbox dialog mounted'
      );
      const image = dialog.locator('img[alt="alpha.png"][draggable="false"]');
      const naturalWidth = await poll(
        async () => {
          const width = await image.evaluate((element) =>
            element.complete && element.naturalWidth > 0 ? element.naturalWidth : null
          );
          return width || null;
        },
        15_000,
        'lightbox image decoded'
      );
      const src = await image.getAttribute('src');
      assert.match(
        src ?? '',
        /^blob:file:\/\//,
        'The lightbox must render image bytes fetched through whale-file, not a data: URL'
      );
      const dialogText = await dialog.innerText();
      assert.equal(
        dialogText.includes('Failed to fetch'),
        false,
        'The lightbox must not display the whale-file fetch error'
      );
      await capture('image-lightbox-open');
      async function zoom(percent) {
        await expect(dialog.getByText(percent + '%', { exact: true })).toBeVisible();
        await poll(async () => {
          const bounds = await image.boundingBox();
          return bounds && Math.abs(bounds.width - naturalWidth * percent / 100) < 1;
        }, 5_000, 'lightbox image rendered at ' + percent + '%');
      }
      await zoom(100);
      await image.hover();
      await page.mouse.wheel(0, -120);
      await zoom(115);
      await capture('image-lightbox-wheel-zoom');
      await page.mouse.wheel(0, 120);
      await zoom(100);
      await page.mouse.wheel(0, -120);
      await zoom(115);
      await page.keyboard.press('Escape');
      await zoom(100);
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await poll(
        async () => ((await dialog.count()) === 0 ? true : null),
        10_000,
        'image lightbox closed'
      );
      return { imageSrcPrefix: src.slice(0, 20), naturalWidth, wheel: [115, 100, 115], escape: ['fit', 'close'] };
    });

    await step('rename-no-stale-tab', async () => {
      await selectView('List view');
      await assertViewContainer('view-list', 'List view');
      const row = page.getByTitle('plain.txt', { exact: true });
      await row.dblclick();
      const iframe = page.locator('iframe[title="Text Editor"]');
      await poll(
        async () => ((await iframe.count()) === 1 ? true : null),
        20_000,
        'Text Editor iframe mounted before rename'
      );
      const oldTab = page.locator('[role="tab"]').filter({ hasText: 'plain.txt' });
      await oldTab.waitFor({ state: 'visible' });
      const tabText = (await oldTab.innerText()).trim();
      assert.equal(
        tabText.includes('•'),
        false,
        'A freshly opened text editor must not be dirty before rename'
      );

      const renameButton = page.getByTestId('extension-rename');
      await renameButton.waitFor({ state: 'visible' });
      await renameButton.click();
      const dialog = page.getByRole('dialog', { name: 'Rename', exact: true });
      await dialog.waitFor({ state: 'visible' });
      const input = dialog.getByRole('textbox', { name: 'Name', exact: true });
      assert.equal(await input.inputValue(), 'plain.txt');
      await input.fill('renamed.txt');
      await dialog.getByRole('button', { name: 'OK', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });

      const renamedPath = path.join(fixtureRoot, 'renamed.txt');
      await poll(
        async () => (fs.existsSync(renamedPath) ? true : null),
        10_000,
        'renamed fixture on disk'
      );
      assert.equal(fs.existsSync(fixtureFile), false, 'The old path must be gone after rename');

      const tabs = page.locator('[role="tab"]');
      await poll(
        async () => {
          if ((await tabs.count()) !== 1) return null;
          return (await tabs.first().getAttribute('title')) === renamedPath ? true : null;
        },
        15_000,
        'single extension tab pointing at the renamed path'
      );
      assert.equal(await tabs.count(), 1, 'Rename must not leave a stale tab behind');
      assert.equal(await tabs.first().getAttribute('title'), renamedPath);

      // The extension workspace covers the file list while a tab is open, so
      // screenshot the tab state first and only check the refreshed row after
      // closing it.
      await page.locator('iframe[title="Text Editor"]').waitFor({
        state: 'visible',
        timeout: 20_000,
      });
      await capture('rename-no-stale-tab');

      await tabs.first().getByRole('button', { name: 'Close', exact: true }).click();
      await poll(
        async () => ((await page.locator('[role="tab"]').count()) === 0 ? true : null),
        10_000,
        'renamed tab closed'
      );
      await page.getByTitle('renamed.txt', { exact: true }).waitFor({
        state: 'visible',
        timeout: 10_000,
      });
      assert.equal(
        await page.getByTitle('plain.txt', { exact: true }).count(),
        0,
        'The file list must not keep a stale plain.txt row after rename'
      );
      return { oldPath: fixtureFile, newPath: renamedPath, tabCount: 1, staleTab: false };
    });

    await step('external-rename-ownership', async () => {
      const list = await assertViewContainer('view-list', 'List view');
      const source = 'apricot.txt';
      const dest = 'original-apricot.txt';
      const store = path.join(fixtureRoot, '.whale', 'wsd.json');
      const row = (name) => list.getByTitle(name, { exact: true });
      await list.getByTitle(source, { exact: true }).click();
      const editor = page.getByPlaceholder('Add tag, press Enter', { exact: true });
      await editor.fill('approved');
      await editor.press('Enter');
      await expect(row(source)).toContainText('approved');
      const before = fs.readFileSync(store);
      assert.deepEqual(JSON.parse(before).files[source].tags, ['approved']);
      const approvedPaths = () => page.evaluate(async (root) => {
        const entries = await window.whale.advancedIndex(root, {
          text: '', tags: ['approved'], tagMatch: 'all', excludeTags: [], type: 'any',
          extensions: [], sizeMinBytes: null, sizeMaxBytes: null, modifiedAfter: null, modifiedBefore: null,
        });
        return entries.map((entry) => entry.path);
      }, fixtureRoot);
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      assert.deepEqual(await approvedPaths(), [source]);
      fs.renameSync(path.join(fixtureRoot, source), path.join(fixtureRoot, dest));
      fs.writeFileSync(path.join(fixtureRoot, source), 'new file', { flag: 'wx' });
      const banner = page.getByTestId('sidecar-issues-warning');
      await expect(banner).toContainText('Tag ownership needs review', { timeout: 15_000 });
      await expect(banner).toContainText(dest);
      await expect(row(source)).toBeVisible();
      await expect(row(dest)).toBeVisible();
      await expect(row(source)).not.toContainText('approved');
      await expect(row(dest)).not.toContainText('approved');
      // Wait for the actual watcher-driven SQLite refresh, without forcing
      // another index build that could conceal stale approvals.
      await poll(async () => (await approvedPaths()).length === 0, 15_000, 'pending tags removed from search');
      const review = banner.getByRole('button', { name: 'Review ownership' });
      await review.click();
      const dialog = page.getByRole('dialog', { name: /Merge metadata into/ });
      await expect(dialog).toContainText('approved');
      await capture('ownership-confirmation');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      assert.ok(fs.readFileSync(store).equals(before));
      await review.click();
      await dialog.getByRole('button', { name: 'Back up and merge' }).click();
      await expect(banner).toBeHidden();
      await expect(row(dest)).toContainText('approved');
      await expect(row(source)).not.toContainText('approved');
      const { files } = JSON.parse(fs.readFileSync(store, 'utf8'));
      assert.equal(files[source], undefined);
      assert.deepEqual(files[dest].tags, ['approved']);
      assert.deepEqual(await approvedPaths(), [dest]);
      const backups = fs.readdirSync(path.dirname(store)).filter((name) => name.startsWith('wsd.json.ownership-'));
      assert.equal(backups.length, 1);
      assert.ok(fs.readFileSync(path.join(path.dirname(store), backups[0])).equals(before));
      assert.equal(fs.readFileSync(path.join(fixtureRoot, source), 'utf8'), 'new file');
      await capture('ownership-resolved');
      return { source, dest, backup: backups[0] };
    });

    await step('recursive-list-and-search-origins', async () => {
      await setContentSize(1366, 800);
      const name = '00-note.txt';
      const folders = ['Project A', 'Project B'];
      for (const folder of folders) {
        const dir = path.join(fixtureRoot, folder);
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, name), folder, { flag: 'wx' });
      }
      // Enough children to recycle the first row slots on an End/Home jump.
      for (let i = 1; i <= 120; i++) {
        const extra = `zz-sample-${String(i).padStart(3, '0')}.txt`;
        fs.writeFileSync(path.join(fixtureRoot, folders[1], extra), '', { flag: 'wx' });
      }
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      const absolute = (folder) => path.join(fixtureRoot, folder, name);
      const checkResults = async (scope) => {
        for (const folder of folders) {
          const hit = scope.getByRole('button', { name: absolute(folder), exact: true });
          await expect(hit).toHaveAttribute('title', absolute(folder));
          await expect(hit.getByTestId('search-result-parent')).toHaveText(folder);
          await expect(hit).toContainText(name);
        }
      };
      const quick = page.getByPlaceholder('Search', { exact: true });
      await quick.fill('00-note');
      await quick.press('Enter');
      await checkResults(page);
      await capture('search-same-name-origins');
      await quick.press('Escape');
      await quick.fill('');
      await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
      const advanced = page.getByRole('dialog', { name: 'Advanced search', exact: true });
      await advanced.getByRole('textbox', { name: 'File name contains', exact: true }).fill('00-note');
      await advanced.getByRole('button', { name: 'Search', exact: true }).click();
      await checkResults(advanced);
      await capture('advanced-search-same-name-origins');
      await advanced.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(advanced).toBeHidden();
      const depth = page.getByRole('slider', { name: 'Depth', exact: true });
      await expect(depth).toBeEnabled();
      await depth.press('ArrowRight');
      await expect(depth).toHaveValue('2');
      const list = page.getByTestId('view-list');
      const row = (folder) => list.getByTitle(absolute(folder), { exact: true });
      for (const folder of folders) {
        await expect(row(folder)).toHaveAttribute('aria-label', absolute(folder));
        await expect(row(folder).getByTestId('file-row-source')).toHaveText(folder);
        await expect(row(folder).locator('.file-basename')).toHaveText(name);
      }
      await row(folders[0]).click();
      await expect(row(folders[0]).locator('input')).toBeChecked();
      await expect(row(folders[1]).locator('input')).not.toBeChecked();
      return { name, folders };
    });

    await step('recursive-list-width-and-selection', async () => {
      const settings = await openSettings();
      await selectSettingsOption(settings, 'Language', '简体中文');
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh');
      await closeSettings(settings);
      const list = page.getByTestId('view-list');
      const row = (folder) => list.getByTitle(path.join(fixtureRoot, folder, '00-note.txt'), { exact: true });
      const summary = page.getByTestId('selection-summary');
      const metrics = [];
      for (const [width, height] of [[720, 480], [1024, 640], [1366, 800]]) {
        await setContentSize(width, height);
        const compact = page.getByTestId('show-compact-properties');
        await expect(compact).toHaveCount(width === 720 ? 1 : 0);
        await expect(summary).toContainText('已选择 1 项');
        await expect(summary).toBeInViewport({ ratio: 1 });
        // The checklist and tips occupy two rows on a fresh profile. The
        // fifth list row may be below the fold at 720x480. Scroll both
        // namesakes into view before checking that neither label is clipped.
        await row('Project B').scrollIntoViewIfNeeded();
        await expect(row('Project A').getByTestId('file-row-source')).toBeInViewport({ ratio: 1 });
        await expect(row('Project B').getByTestId('file-row-source')).toBeInViewport({ ratio: 1 });
        const geometry = await poll(async () => {
          return list.evaluate((viewport) => {
            const scroller = viewport.querySelector('[role="list"]');
            const header = document.querySelector('[data-testid="file-list-header"]');
            const labels = document.querySelector('[data-testid="list-column-labels"]');
            const count = document.querySelector('[data-testid="selection-summary"]');
            const rows = [...viewport.querySelectorAll('.file-row')];
            if (!scroller || !header || !count || !labels || !rows.length) return null;
            const rect = count.getBoundingClientRect();
            const bounds = header.getBoundingClientRect();
            if (rect.right > bounds.right + 1 || rect.left < bounds.left - 1 ||
                rect.bottom > bounds.bottom + 1 || rect.top < bounds.top - 1) return null;
            if ([header, labels, count, scroller, ...rows].some((el) => el.scrollWidth > el.clientWidth + 1)) return null;
            const name = rows[0].querySelector('.file-name').clientWidth;
            if (name < 160 || rows.some((el) => el.offsetHeight !== rows[0].offsetHeight)) return null;
            return { listWidth: scroller.clientWidth, contentWidth: scroller.scrollWidth,
              nameWidth: name, rowHeight: rows[0].offsetHeight, count: count.textContent };
          });
        }, 6000, `fit list columns, source and selection at ${width}`);
        metrics.push({ width, ...geometry });
        await capture(`recursive-source-${width}`);
        if (width === 720) {
          await compact.click();
          const tray = page.getByRole('dialog', { name: '文件属性', exact: true });
          await expect(tray).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(tray).toBeHidden();
          await expect(summary).toContainText('已选择 1 项');
        }
        await row('Project A').press('End');
        const last = list.getByTitle(path.join(fixtureRoot, 'Project B', 'zz-sample-120.txt'), { exact: true });
        await expect(last).toBeInViewport({ ratio: 0.95 });
        await expect(last.getByTestId('file-row-source')).toHaveText('Project B');
        await expect(last.locator('input')).toBeChecked();
        await last.press('Home');
        await expect(row('Project A')).toBeInViewport({ ratio: 0.95 });
        await expect(row('Project B').getByTestId('file-row-source')).toHaveText('Project B');
      }
      assert.equal(new Set(metrics.map((entry) => entry.rowHeight)).size, 1);
      const restore = await openSettings();
      await selectSettingsOption(restore, '语言', 'English');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await closeSettings(restore);
      await page.getByRole('slider', { name: 'Depth', exact: true }).press('Home');
      await expect(list.getByTestId('file-row-source')).toHaveCount(0);
      await expect(list.getByTitle('alpha.png', { exact: true })).toBeVisible();
      await setContentSize(1440, 900);
      return metrics;
    });

    await step('advanced-search-result-limit', async () => {
      const folder = path.join(fixtureRoot, 'search-fixture');
      fs.mkdirSync(folder);
      const dialog = page.getByRole('dialog', { name: 'Advanced search', exact: true });
      const input = dialog.getByRole('textbox', { name: 'File name contains', exact: true });
      const list = dialog.getByRole('list');
      const rows = list.getByRole('button');
      const more = dialog.getByRole('button', { name: 'Load more', exact: true });
      const summaries = {};
      let created = 0;
      for (const total of [299, 300, 301, 315]) {
        while (created < total) {
          const name = `review-${String(++created).padStart(3, '0')}.txt`;
          fs.writeFileSync(path.join(folder, name), '', { flag: 'wx' });
        }
        await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
        if (total === 299) {
          await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
        } else {
          await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
          await expect(rows).toHaveCount(0);
        }
        await input.fill('review-');
        await dialog.getByRole('button', { name: 'Search', exact: true }).click();
        await expect(list).toHaveAttribute('data-count', String(Math.min(total, 300)));
        await expect(rows.first()).toContainText('review-001.txt');
        assert.ok(await rows.count() < 20, 'Only nearby results should be mounted');
        const summary = total > 300
          ? 'Showing the first 300 results. More matches are available.'
          : `${total} results`;
        const status = dialog.getByRole('status');
        await expect(status).toHaveText(summary);
        await expect(status).toBeInViewport({ ratio: 1 });
        if (total > 300) {
          await expect(dialog.getByText('300 results', { exact: true })).toHaveCount(0);
          await expect(more).toBeInViewport({ ratio: 1 });
        } else {
          await expect(more).toHaveCount(0);
        }
        if (total === 300 || total === 315) await capture(`advanced-search-${total}`);
        summaries[total] = summary;
      }
      await input.fill('review-315.txt');
      await dialog.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText('review-315.txt');
      await expect(dialog.getByText('1 result', { exact: true })).toBeVisible();
      await expect(dialog.getByText(summaries[315], { exact: true })).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toBeHidden();
      return { summaries, narrowed: 'review-315.txt' };
    });

    await step('advanced-search-load-more', async () => {
      await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Advanced search', exact: true });
      const list = dialog.getByRole('list');
      const row = (id) => list.getByTitle(path.join(fixtureRoot, 'search-fixture', `review-${id}.txt`), { exact: true });
      const search = dialog.getByRole('button', { name: 'Search', exact: true });
      const more = dialog.getByRole('button', { name: 'Load more', exact: true });
      const status = dialog.getByRole('status');
      await dialog.getByRole('textbox', { name: 'File name contains', exact: true }).fill('review-');
      await search.click();
      await expect(list).toHaveAttribute('data-count', '300');
      await row('001').press('End');
      await expect(row('300')).toBeFocused();
      const offset = await list.evaluate((element) => element.scrollTop);
      assert.ok(offset > 0);
      await more.click();
      await expect(status).toHaveText('315 results');
      await expect(more).toHaveCount(0);
      assert.equal(await list.evaluate((element) => element.scrollTop), offset);
      await row('300').press('ArrowDown');
      await expect(row('301')).toBeFocused();
      await row('301').press('End');
      await expect(row('315')).toBeFocused();
      await capture('advanced-search-loaded-315');

      // Replace the last match with a new first one. The count stays the same.
      await search.click();
      await expect(more).toBeVisible();
      const folder = path.join(fixtureRoot, 'search-fixture');
      fs.renameSync(path.join(folder, 'review-315.txt'), path.join(folder, 'review-000.txt'));
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      await more.click();
      const changed = dialog.getByText('The index has changed. Refresh the results to continue.', { exact: true });
      await expect(changed).toBeVisible();
      await expect(list).toHaveCount(0);
      await expect(more).toHaveCount(0);
      await capture('advanced-search-index-changed');
      await dialog.getByRole('button', { name: 'Refresh results', exact: true }).click();
      await expect(row('000')).toBeVisible();
      await more.click();
      await expect(status).toHaveText('315 results');
      await row('000').press('End');
      await expect(row('314')).toBeFocused();
      await expect(row('315')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toBeHidden();
      if (visualAudit) {
        const settings = await openSettings();
        await selectSettingsOption(settings, 'Language', '简体中文');
        await expect(page.locator('html')).toHaveAttribute('lang', 'zh');
        await closeSettings(settings);
        await setContentSize(720, 480);
        await page.getByRole('button', { name: '高级搜索', exact: true }).click();
        const zh = page.getByRole('dialog', { name: '高级搜索', exact: true });
        await zh.getByRole('textbox', { name: '文件名包含', exact: true }).fill('review-');
        await zh.getByRole('button', { name: '搜索', exact: true }).click();
        const zhStatus = zh.getByRole('status');
        await expect(zhStatus).toHaveText('已显示前 300 条结果，还有更多匹配项。');
        await expect(zhStatus).toBeInViewport({ ratio: 1 });
        const load = zh.getByRole('button', { name: '继续加载', exact: true });
        await expect(load).toBeInViewport({ ratio: 1 });
        await capture('advanced-search-315-zh-small');
        await load.click();
        await expect(zhStatus).toHaveText('315 个结果');
        await expect(load).toHaveCount(0);
        await zh.getByRole('button', { name: '关闭', exact: true }).click();
        await expect(zh).toBeHidden();
      }
      return { loaded: 315, boundary: [300, 301], refreshed: ['review-000.txt', 'review-314.txt'] };
    });

    // Persist a definition, then restart the entire app with a different
    // active location and fresh hits. No renderer state or query cursor survives.
    const secondRoot = path.join(outputDirectory, 'second-location');
    const pinned = () => page.locator('[data-smart-collections]').getByRole('button').filter({ hasText: '待审图片' });
    const folderSettings = path.join(fixtureRoot, '.whale', 'wsm.json');
    let originalSettings;
    await step('smart-collection-pin', async () => {
      await setContentSize(1440, 900);
      if (visualAudit) {
        const settings = await openSettings();
        await selectSettingsOption(settings, '语言', 'English');
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await closeSettings(settings);
      }
      await selectView('Gallery view');
      await assertViewContainer('gallery-view', 'Gallery view');
      await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Advanced search', exact: true });
      await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
      await dialog.getByRole('textbox', { name: 'File name contains', exact: true }).fill('alpha');
      await dialog.getByRole('textbox', { name: 'Extensions', exact: true }).fill('.PNG');
      await dialog.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(dialog.getByRole('button', { name: fixtureImages[0], exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Pin smart collection', exact: true }).click();
      const prompt = page.getByRole('dialog', { name: 'Pin smart collection', exact: true });
      const name = prompt.getByRole('textbox', { name: 'Collection name', exact: true });
      await name.fill('待审图片');
      await name.press('Enter');
      await expect(prompt).toBeHidden();
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(pinned()).toHaveAttribute('title', fixtureRoot);
      originalSettings = fs.readFileSync(folderSettings, 'utf8');
      await capture('smart-collection-pinned');

      // Add a second matching file after saving. A cached result list would
      // miss it. A location-independent saved search would see the other root.
      fs.copyFileSync(fixtureImages[0], path.join(fixtureRoot, 'alpha-new.png'));
      fs.writeFileSync(path.join(fixtureRoot, 'alpha-ignore.txt'), 'excluded by extension');
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      fs.mkdirSync(secondRoot);
      fs.writeFileSync(path.join(secondRoot, 'draft.txt'), 'Saved draft');
      fs.copyFileSync(fixtureImages[0], path.join(secondRoot, 'alpha-other.png'));
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, secondRoot);
      await page.getByRole('button', { name: 'Add Location', exact: true }).click();
      const add = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await add.getByRole('textbox', { name: 'Location name', exact: true }).fill('Archive');
      await add.getByRole('button', { name: 'Browse', exact: true }).click();
      await expect(add.getByRole('textbox', { name: 'Folder path' })).toHaveValue(secondRoot);
      await add.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(add).toBeHidden();
      await page.locator('[data-loc-row]').getByText('Archive', { exact: true }).click();
      await expect(page.getByTitle('alpha-other.png', { exact: true })).toBeVisible();
      await page.evaluate((root) => window.whale.buildLocationIndex(root), secondRoot);
      const settings = await openSettings();
      await selectSettingsOption(settings, 'Language', '简体中文');
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh');
      await closeSettings(settings);
      return { root: fixtureRoot, view: 'gallery', text: 'alpha', extensions: ['png'] };
    });

    await step('smart-collection-restart', async () => {
      await withTimeout(app.close(), 15_000, 'close before collection restore');
      app = null;
      const persisted = JSON.parse(fs.readFileSync(
        path.join(env.APPDATA, 'WhaleTag', 'persist', 'persist_whale-root.json'), 'utf8'
      ));
      const { items, collections } = JSON.parse(persisted.savedsearches);
      assert.equal(items.length, 0);
      assert.equal(collections.length, 1);
      const [saved] = collections;
      assert.equal(saved.name, '待审图片');
      assert.equal(saved.rootPath, fixtureRoot);
      assert.notEqual(JSON.parse(persisted.locations).activeId, saved.locationId);
      assert.equal(saved.query.text, 'alpha');
      assert.deepEqual(saved.query.extensions, ['png']);
      assert.equal(saved.viewMode, 'gallery');
      assert.ok(saved.sort.key && saved.sort.dir);
      assert.deepEqual(Object.keys(saved).sort(),
        ['id', 'locationId', 'name', 'query', 'rootPath', 'sort', 'viewMode']);
      await launch();
      await page.waitForLoadState('domcontentloaded');
      await setContentSize(1440, 900);
      await expect(page.getByTitle('alpha-other.png', { exact: true })).toBeVisible();
      await expect(pinned()).toHaveAttribute('title', fixtureRoot);
      await capture('smart-collection-restored');
      await pinned().click();
      const browser = page.getByRole('dialog', { name: '待审图片', exact: true });
      await expect(browser.getByTestId('collection-gallery')).toHaveAttribute('data-count', '2');
      await expect(browser.getByRole('status')).toHaveText('2 个结果');
      for (const name of ['alpha.png', 'alpha-new.png']) {
        await expect(browser.getByRole('option', { name: path.join(fixtureRoot, name), exact: true })).toBeVisible();
      }
      await capture('smart-collection-gallery');
      await browser.getByRole('button', { name: '搜索条件', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
      await expect(dialog.getByTestId('smart-collection-preview')).toHaveAttribute('title', fixtureRoot);
      await expect(dialog.getByRole('textbox', { name: '文件名包含' })).toHaveValue('alpha');
      await expect(dialog.getByRole('textbox', { name: '扩展名' })).toHaveValue('png');
      await expect(dialog.getByRole('status')).toHaveText('2 个结果');
      await capture('smart-collection-preview');
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(dialog).toBeHidden();
      // The root is normally a gallery. Reveal must temporarily show a
      // selectable row without persisting that view in the folder settings.
      await browser.getByRole('option', { name: fixtureImages[0], exact: true }).dblclick();
      await expect(browser).toBeHidden();
      const focused = page.getByTestId('view-list').locator('.file-row[data-focused="true"]');
      await expect(focused).toHaveAttribute('title', 'alpha.png');
      await expect(focused.getByRole('checkbox')).toBeChecked();
      assert.equal(fs.readFileSync(folderSettings, 'utf8'), originalSettings);
      return { restored: saved.name, sort: saved.sort, matches: 2 };
    });

    await step('smart-collection-order-and-pages', async () => {
      const folder = path.join(fixtureRoot, 'batch');
      fs.mkdirSync(folder);
      const png = Buffer.from(PNG_1X1_BASE64, 'base64');
      for (let i = 0; i < 305; i++) {
        fs.writeFileSync(path.join(folder, 'alpha-' + String(i).padStart(3, '0') + '.png'), png);
      }
      // This file is beyond the first page by name, but first by descending size.
      const largest = path.join(folder, 'alpha-zz.png');
      // The lightbox fixture and its copy also match. Keep this file
      // strictly larger even if the PNG encoder changes the fixture size.
      fs.writeFileSync(largest, Buffer.concat([png, Buffer.alloc(wheelImage.length)]));
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      await pinned().click();
      const browser = page.getByRole('dialog', { name: '待审图片', exact: true });
      const gallery = browser.getByTestId('collection-gallery');
      const list = browser.getByTestId('collection-list');
      await expect(gallery).toHaveAttribute('data-count', '300');
      const first = gallery.getByRole('option').first();
      const file = await first.getAttribute('title');
      await first.click();
      await browser.getByRole('button', { name: '列表视图' }).click();
      await expect(list.getByRole('option', { name: file, exact: true })).toHaveAttribute('aria-selected', 'true');
      await browser.getByRole('combobox', { name: '全部结果排序' }).click();
      await page.getByRole('option', { name: '大小', exact: true }).click();
      await browser.getByRole('button', { name: '升序', exact: true }).click();
      const top = list.getByRole('option').first();
      await expect(top).toHaveAttribute('title', largest);
      await expect(top.getByTestId('collection-source')).toContainText('batch');
      const more = browser.getByRole('button', { name: '继续加载', exact: true });
      // An unchanged rescan can legitimately keep the cursor. Grow the
      // fixture's padding so the index must commit a change, preserving
      // the same 308 matches and their size order.
      fs.appendFileSync(largest, Buffer.alloc(1));
      await page.evaluate((root) => window.whale.buildLocationIndex(root), fixtureRoot);
      await more.click();
      const alert = browser.getByRole('alert');
      await expect(alert).toContainText('索引已变化');
      await expect(list).toHaveCount(0);
      await alert.getByRole('button', { name: '刷新结果', exact: true }).click();
      await expect(top).toHaveAttribute('title', largest);
      await top.click();
      await page.keyboard.press('Control+a');
      const selected = browser.getByTestId('collection-selection');
      await expect(selected).toHaveText('已选择 300 项');
      await setContentSize(760, 540);
      await capture('smart-collection-first-page');
      await more.click();
      await expect(list).toHaveAttribute('data-count', '308');
      await expect(selected).toHaveText('已选择 300 项');
      await browser.getByRole('button', { name: '画廊视图' }).click();
      await expect(gallery).toHaveAttribute('data-count', '308');
      await expect(first).toHaveAttribute('title', largest);
      await expect(selected).toHaveText('已选择 300 项');
      await capture('smart-collection-all-pages');
      await browser.getByRole('button', { name: '列表视图' }).click();
      await browser.getByRole('button', { name: '关闭', exact: true }).click();
      await setContentSize(1440, 900);
      assert.equal(fs.readFileSync(folderSettings, 'utf8'), originalSettings);
      return { matches: 308, selected: 300, largest };
    });

    await step('smart-collection-reveal-with-draft', async () => {
      await withTimeout(app.close(), 15_000, 'close after changing collection preferences');
      app = null;
      await launch();
      await page.waitForLoadState('domcontentloaded');
      await setContentSize(1440, 900);
      await page.locator('[data-loc-row]').getByText('Archive', { exact: true }).click();
      await page.getByTitle('draft.txt', { exact: true }).dblclick();
      const iframe = page.locator('iframe[title="Text Editor"]');
      const content = page.frameLocator('iframe[title="Text Editor"]').locator('.cm-content');
      await expect(content).toContainText('Saved draft');
      const originalFrame = await iframe.elementHandle();
      await content.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' unsaved edits');
      const tab = page.locator('[role="tab"]').filter({ hasText: 'draft.txt' });
      await expect(tab).toContainText('•');
      await pinned().click();
      const browser = page.getByRole('dialog', { name: '待审图片', exact: true });
      const list = browser.getByTestId('collection-list');
      await expect(list.getByRole('option').first()).toHaveAttribute('title', path.join(fixtureRoot, 'batch', 'alpha-zz.png'));
      await expect(browser.getByRole('combobox')).toHaveText('大小');
      await expect(browser.getByTestId('collection-direction')).toHaveAttribute('aria-label', '降序');
      await list.getByRole('option').first().click();
      await browser.getByTestId('collection-locate').click();
      await expect(browser).toBeHidden();
      await expect(iframe).toHaveCount(1);
      await expect(iframe).toBeHidden();
      await expect(tab).toHaveAttribute('aria-selected', 'false');
      const view = page.getByTestId('view-list');
      const focused = view.locator('.file-row[data-focused="true"]');
      await expect(focused).toHaveAttribute('title', 'alpha-zz.png');
      await expect(focused).toBeInViewport();
      await expect(focused.getByRole('checkbox')).toBeChecked();
      await expect(page.getByText('已选择 1 项', { exact: true })).toBeVisible();
      await capture('smart-collection-located');
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(content).toContainText('Saved draft unsaved edits');
      assert.ok(await originalFrame.evaluate((node) => node.isConnected));
      await capture('smart-collection-draft-restored');
      await tab.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByRole('button', { name: '不保存', exact: true }).click();
      await expect(iframe).toHaveCount(0);
      assert.equal(fs.readFileSync(path.join(secondRoot, 'draft.txt'), 'utf8'), 'Saved draft');
      return { restoredPreferences: true, draftPreserved: true, located: 'alpha-zz.png' };
    });

    await step('smart-collection-relink-delete', async () => {
      const confirm = page.getByRole('dialog', { name: '请确认', exact: true });
      const first = page.locator('[data-loc-row]').filter({ hasText: 'Packaged GUI regression' });
      await first.getByRole('button', { name: '移除', exact: true }).click();
      await confirm.getByRole('button', { name: '移除', exact: true }).click();
      await expect(first).toHaveCount(0);
      await pinned().click();
      const relink = page.getByRole('dialog', { name: '重新关联位置', exact: true });
      const save = relink.getByRole('button', { name: '重新关联位置', exact: true });
      await expect(relink.getByRole('alert')).toBeVisible();
      await expect(save).toBeDisabled();
      await capture('smart-collection-missing');
      await relink.getByRole('radio', { name: /Archive/ }).check();
      await save.click();
      await expect(relink).toBeHidden();
      await expect(pinned()).toHaveAttribute('title', secondRoot);
      await pinned().click();
      const dialog = page.getByRole('dialog', { name: '待审图片', exact: true });
      await expect(dialog.getByRole('option', { name: path.join(secondRoot, 'alpha-other.png') })).toBeVisible();
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByRole('button', { name: '待审图片 的更多操作', exact: true }).click();
      await page.getByRole('menuitem', { name: '删除集合', exact: true }).click();
      await confirm.getByRole('button', { name: '删除集合', exact: true }).click();
      await expect(pinned()).toHaveCount(0);
      assert.deepEqual(fs.readFileSync(fixtureImages[0]), fs.readFileSync(path.join(secondRoot, 'alpha-other.png')));
      assert.equal(fs.readFileSync(folderSettings, 'utf8'), originalSettings);
      return { relinked: true, removed: true, filePreserved: true };
    });

    await step('smart-collection-tag-and-retry', async () => {
      const a = path.join(secondRoot, 'A');
      const b = path.join(secondRoot, 'B');
      const first = path.join(a, 'same.png');
      const second = path.join(b, 'same.png');
      const hidden = path.join(a, 'notes.txt');
      const png = Buffer.from(PNG_1X1_BASE64, 'base64');
      fs.mkdirSync(a);
      fs.mkdirSync(b);
      fs.writeFileSync(first, png, { flag: 'wx' });
      fs.writeFileSync(second, png, { flag: 'wx' });
      fs.utimesSync(second, fixtureModified, fixtureModified);
      fs.writeFileSync(hidden, 'Excluded from the gallery', { flag: 'wx' });
      // This legacy sidecar carries no ownership evidence. Only the identity
      // saved by the index can distinguish two identical files at this path.
      const store = (dir) => path.join(dir, '.whale', 'wsd.json');
      fs.mkdirSync(path.dirname(store(b)), { recursive: true });
      fs.writeFileSync(store(b), JSON.stringify({
        version: 1, files: { 'same.png': { tags: ['待审', '保留'] } },
      }), { flag: 'wx' });
      const originalSidecar = fs.readFileSync(store(b));
      const original = fs.statSync(second, { bigint: true });
      const parked = path.join(outputDirectory, 'original.png');
      function replaceSecond() {
        fs.renameSync(second, parked);
        fs.writeFileSync(second, png, { flag: 'wx' });
        fs.utimesSync(second, fixtureModified, fixtureModified);
        const replacement = fs.statSync(second, { bigint: true });
        assert.notEqual(replacement.ino, original.ino);
        assert.equal(replacement.size, original.size);
        assert.equal(replacement.mtimeNs, original.mtimeNs);
        assert.deepEqual(fs.readFileSync(store(b)), originalSidecar);
      }
      function restoreSecond(phase) {
        assert.deepEqual(fs.readFileSync(store(b)), originalSidecar);
        fs.renameSync(second, path.join(outputDirectory, 'replacement-' + phase + '.png'));
        fs.renameSync(parked, second);
        assert.equal(fs.statSync(second, { bigint: true }).ino, original.ino);
      }
      const settings = [secondRoot, a, b].map((dir) => path.join(dir, '.whale', 'wsm.json'));
      const readSettings = () => settings.map((file) => fs.existsSync(file) ? fs.readFileSync(file) : null);
      const before = readSettings();
      const seed = await page.evaluate((paths) => window.whale.editTags(
        paths.map((filePath) => ({ filePath, add: ['待审', '保留'], remove: [] })), []
      ), [first, hidden]);
      assert.deepEqual(seed, [first, hidden].map(() => ({ tags: ['待审', '保留'] })));
      await page.evaluate((root) => window.whale.buildLocationIndex(root), secondRoot);
      const matches = (tag) => page.evaluate(async ({ root, tag }) => {
        const { entries } = await window.whale.advancedIndexPage(root, {
          text: '', tags: [tag], tagMatch: 'all', excludeTags: [], type: 'any',
          extensions: [], sizeMinBytes: null, sizeMaxBytes: null, modifiedAfter: null, modifiedBefore: null,
        });
        return entries;
      }, { root: secondRoot, tag });
      const indexed = async (tag) => (await matches(tag)).map((entry) => entry.path).sort();
      const indexedIdentity = async () => {
        const entry = (await matches('待审')).find((row) => row.path === 'B/same.png');
        assert.match(entry.identity, /^[a-f0-9]{64}$/);
        return entry.identity;
      };
      assert.deepEqual(await indexed('待审'), ['A/notes.txt', 'A/same.png', 'B/same.png']);
      const originalIdentity = await indexedIdentity();
      const tags = (file) =>
        JSON.parse(fs.readFileSync(store(path.dirname(file)), 'utf8')).files[path.basename(file)].tags;
      const profile = path.join(env.APPDATA, 'WhaleTag');
      const persist = path.join(profile, 'persist');
      const rootFile = path.join(persist, 'persist_whale-root.json');
      const persistedSearches = () => JSON.parse(JSON.parse(fs.readFileSync(rootFile, 'utf8')).savedsearches);
      await page.getByRole('button', { name: '高级搜索', exact: true }).click();
      const search = page.getByRole('dialog', { name: '高级搜索', exact: true });
      await search.getByRole('button', { name: '重置', exact: true }).click();
      const include = search.getByRole('combobox', { name: '包含标签', exact: true });
      await include.fill('待审');
      await include.press('Enter');
      await search.getByRole('button', { name: '搜索', exact: true }).click();
      await expect(search.getByRole('status')).toHaveText('3 个结果');
      await search.getByRole('button', { name: '固定为智能集合', exact: true }).click();
      const prompt = page.getByRole('dialog', { name: '固定为智能集合', exact: true });
      const name = prompt.getByRole('textbox', { name: '集合名称', exact: true });
      await name.fill('待审文件');
      await name.press('Enter');
      await expect(prompt).toBeHidden();
      await search.getByRole('button', { name: '关闭', exact: true }).click();
      async function openCollection() {
        await page.locator('[data-smart-collections]').getByRole('button').filter({ hasText: '待审文件' }).click();
        const browser = page.getByRole('dialog', { name: '待审文件', exact: true });
        return {
          browser,
          list: browser.getByTestId('collection-list'),
          gallery: browser.getByTestId('collection-gallery'),
          edit: browser.getByTestId('collection-edit-tags'),
          feedback: browser.getByTestId('collection-tag-feedback'),
        };
      }
      let { browser, list, gallery, edit, feedback } = await openCollection();
      async function enterTagChange() {
        for (const [field, tag] of [['collection-add-tags', '已审'], ['collection-remove-tags', '待审']]) {
          const input = page.getByTestId(field).getByRole('combobox');
          await input.fill(tag);
          await input.press('Enter');
        }
      }
      const busyReason = '其他进程正在更新此目录的标签，请稍后重试。';
      const replacedReason = '原文件已被替换或无法确认身份，本次未写入标签';
      async function inspectFailure(reason) {
        await browser.getByTestId('collection-tag-details').click({ timeout: 15_000 });
        const failure = page.getByTestId('collection-tag-failure');
        await expect(failure).toHaveCount(1);
        await expect(failure.getByTitle(second, { exact: true })).toBeVisible();
        await expect(failure).toContainText(reason);
        return failure;
      }
      async function closeDetails() {
        const details = page.getByRole('dialog', { name: '查看详情', exact: true });
        await details.getByRole('button', { name: '关闭', exact: true }).click();
        await expect(details).toBeHidden();
      }
      // Replace the selected file before the first IPC write. Its name,
      // contents, mtime, size and effective tags are unchanged.
      await expect(list).toHaveAttribute('data-count', '3');
      await list.getByRole('option', { name: second, exact: true }).click();
      await expect(edit).toBeEnabled({ timeout: 15_000 });
      await edit.click();
      await enterTagChange();
      replaceSecond();
      await page.getByTestId('collection-apply-tags').click();
      await expect(feedback).toContainText('已保存 0 项，失败 1 项', { timeout: 15_000 });
      await inspectFailure(replacedReason);
      await capture('smart-collection-replaced-before-write');
      await closeDetails();
      restoreSecond('initial');
      await browser.getByTestId('collection-tag-dismiss').click();
      await browser.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(browser).toBeHidden();
      await page.evaluate((root) => window.whale.buildLocationIndex(root), secondRoot);

      // Downgrade only the disposable index with the app fully closed. The
      // collection must refresh the hit set AND the snapshot used for writes.
      const knownHits = await matches('待审');
      await withTimeout(app.close(), 15_000, 'close before installing a legacy collection index');
      app = null;
      const { DatabaseSync } = require('node:sqlite');
      const indexFile = path.join(secondRoot, '.whale', 'index.db');
      assert.equal(fs.realpathSync.native(indexFile), path.join(fs.realpathSync.native(secondRoot), '.whale', 'index.db'));
      const db = new DatabaseSync(indexFile);
      try {
        db.exec('ALTER TABLE files DROP COLUMN identity');
        assert.equal(db.prepare("UPDATE files SET size=0, mtime=0, tags=? WHERE path='A/same.png'")
          .run('待审 旧快照').changes, 1);
        assert.equal(db.prepare("UPDATE files SET tags=? WHERE path='alpha-other.png'").run('待审').changes, 1);
      } finally {
        db.close();
      }
      await relaunch();
      // Verify the old snapshot survived startup without invoking search or
      // requesting a rebuild. Opening the pinned collection is the trigger.
      const legacy = new DatabaseSync(indexFile, { readOnly: true });
      try {
        assert.ok(!legacy.prepare('PRAGMA table_info(files)').all().some((column) => column.name === 'identity'));
        assert.equal(legacy.prepare('SELECT path FROM files WHERE tags LIKE ?').all('待审%').length, 4);
      } finally {
        legacy.close();
      }
      ({ browser, list, gallery, edit, feedback } = await openCollection());
      await expect(list).toHaveAttribute('data-count', '3', { timeout: 15_000 });
      await expect(feedback).toHaveCount(0);
      assert.deepEqual(await matches('待审'), knownHits);
      await capture('smart-collection-legacy-index-refreshed');

      async function previewGalleryChange() {
        await list.getByRole('option', { name: hidden, exact: true }).click();
        await browser.getByRole('button', { name: '画廊视图', exact: true }).click();
        await expect(gallery).toHaveAttribute('data-count', '2');
        await gallery.focus();
        await page.keyboard.press('Control+a');
        await expect(browser.getByTestId('collection-selection')).toContainText('已选择 2 项');
        await expect(browser.getByTestId('collection-selection')).toContainText('当前视图隐藏了 1 项');
        await expect(edit).toBeEnabled({ timeout: 15_000 });
        await edit.click();
        const preview = page.getByRole('dialog', { name: '批量打标', exact: true });
        await expect(preview.getByTitle(first, { exact: true })).toBeVisible();
        await expect(preview.getByTitle(second, { exact: true })).toBeVisible();
        await expect(preview.getByTitle(hidden, { exact: true })).toHaveCount(0);
        await enterTagChange();
        await expect(page.getByTestId('collection-apply-tags')).toBeEnabled();
      }
      const lock = path.join(b, '.whale', 'wsd.lock');
      async function withSecondLocked(run) {
        const token = path.join(lock, 'fixture-owner');
        fs.mkdirSync(lock);
        fs.mkdirSync(token);
        try {
          return await run();
        } finally {
          // Never recursively clean a lock, even inside the isolated fixture.
          fs.rmdirSync(token);
          fs.rmdirSync(lock);
        }
      }

      const sidecarSnapshot = (dir) => snapshot(store(dir));
      const nonce = () => randomBytes(16).toString('hex');
      const abandoned = [];
      const protectedTemps = new Map();
      function preserveTemp(name, contents) {
        const file = path.join(persist, name);
        fs.writeFileSync(file, contents, { flag: 'wx' });
        protectedTemps.set(file, snapshot(file));
        return file;
      }
      // These synthetic samples survive several app restarts. A real exited
      // PID can be reused mid-review, making the file correctly read-only.
      // Keep the real driver's PID for the live sample and the real writer
      // PID for the separate interrupted-write assertions below.
      function seedReceiptReview(receipt) {
        const exitedPid = 99999999;
        assert.throws(() => process.kill(exitedPid, 0), { code: 'ESRCH' });
        const dedicated = (id, pid = exitedPid) => '.whale-collection-' + id + '-' + pid + '-' + nonce() + '.tmp';
        const unbound = (operationId) => JSON.stringify({
          ...receipt, operationId,
          proofs: receipt.proofs.map((proof) => ({ ...proof, operationId })),
        });
        const other = nonce();
        const limit = 32 * 1024 * 1024;
        receiptSamples = {
          persist, originals: [first, second, store(a), store(b)],
          ordinary: preserveTemp('unrelated.tmp', 'keep'),
          generic: preserveTemp('.whale-' + nonce() + '.tmp', '{"unrelated":true}'),
          legacy: preserveTemp('.whale-' + nonce() + '.tmp', unbound(nonce())),
          live: preserveTemp(dedicated(receipt.operationId, process.pid), JSON.stringify(receipt)),
          invalid: preserveTemp(dedicated(nonce()), '{"unrelated":true}'),
          stale: preserveTemp(dedicated(other), unbound(other)),
          large: preserveTemp(dedicated(receipt.operationId), JSON.stringify({
            ...receipt, indexErrors: [{ ...receipt.indexErrors[0], error: 'x'.repeat(limit) }],
          })),
        };
        assert.ok(fs.statSync(receiptSamples.large).size > limit);
      }
      function verifyProtectedTemps() {
        for (const [file, before] of protectedTemps) {
          assert.deepEqual(snapshot(file), before, 'Cleanup changed ' + path.basename(file));
        }
      }

      // Stop after the sidecar is durable, either side of the receipt rename.
      // The held B lock keeps the batch open even when the receipt is visible.
      async function interruptBatch(holdRename, onlyFirst) {
        const main = await testInstance();
        const gate = holdRename && await holdCollectionReceipt(app, {
          ...main, root: secondRoot, first, second: onlyFirst ? null : second,
        });
        try {
          await page.getByTestId('collection-apply-tags').click();
          const { receiptPath, staged } = await poll(async () => {
            const pending = persistedSearches().collectionRecovery?.[0];
            if (!pending?.operationId) return null;
            assert.match(pending.operationId, /^[0-9a-f]{32}$/);
            assert.deepEqual([...pending.uncertain].sort(), onlyFirst ? [first] : [first, second]);
            assert.deepEqual(pending.failures, []);
            assert.deepEqual(pending.add, []);
            assert.deepEqual(pending.remove, []);
            const proofs = pending.uncertain.map((filePath) => ({
              filePath, operationId: pending.operationId,
              identity: knownHits.find((hit) => path.join(secondRoot, hit.path) === filePath).identity,
            }));
            assert.deepEqual(pending.proofs, proofs);
            const file = path.join(persist, 'collection-' + pending.operationId + '.json');
            const source = gate ? await gate.evaluate((state) => state.staged) : file;
            if (!source) return null;
            const receipt = JSON.parse(fs.readFileSync(source, 'utf8'));
            if (receipt.saved !== 1) return null;
            assert.equal(receipt.operationId, pending.operationId);
            assert.equal(receipt.collectionId, pending.collectionId);
            assert.equal(receipt.locationId, pending.locationId);
            assert.equal(receipt.rootPath, secondRoot);
            assert.deepEqual(receipt.indexErrors.map((item) => item.filePath), [first]);
            assert.deepEqual(receipt.uncertain, onlyFirst ? [] : [second]);
            assert.deepEqual(receipt.failures, []);
            assert.deepEqual(receipt.add, []);
            assert.deepEqual(receipt.remove, []);
            if (!onlyFirst) {
              const waiting = fs.readdirSync(path.dirname(lock)).some((name) =>
                name.startsWith('wsd.lock-') && fs.readdirSync(path.join(b, '.whale', name))
                  .some((owner) => owner.includes('.' + main.pid + '.')));
              if (!waiting) return null;
            }
            return { receiptPath: file, staged: gate ? source : null };
          }, 15_000, 'sidecar committed, receipt ' + (gate ? 'staged' : 'published'));
          assert.deepEqual(tags(first), ['保留', '已审']);
          assert.equal(Object.keys(JSON.parse(fs.readFileSync(store(a), 'utf8')).collectionCommits).length, 1);
          assert.deepEqual(fs.readFileSync(store(b)), originalSidecar);
          await interruptInstance(main);
          assert.equal(fs.existsSync(receiptPath), !holdRename, 'Unexpected receipt publication');
          if (staged) {
            assert.equal(fs.realpathSync.native(staged), path.join(fs.realpathSync.native(persist), path.basename(staged)));
            abandoned.push(staged);
            if (!onlyFirst) {
              // Simulate an upgrade with a second, old-format receipt from
              // this checkpoint, plus unrelated files and a live owner.
              const bytes = fs.readFileSync(staged);
              const receipt = JSON.parse(bytes);
              const legacy = path.join(persist, '.whale-' + nonce() + '.tmp');
              fs.writeFileSync(legacy, bytes, { flag: 'wx' });
              abandoned.push(legacy);
              seedReceiptReview(receipt);
            }
          }
          return receiptPath;
        } finally {
          if (gate && app) await gate.evaluate((state) => state.restore());
        }
      }

      async function exerciseInterruption(label, holdRename, onlyFirst = false) {
        const untouched = sidecarSnapshot(b);
        if (onlyFirst) {
          await list.getByRole('option', { name: first, exact: true }).click();
          await edit.click();
          await enterTagChange();
        } else {
          await previewGalleryChange();
        }
        const receiptPath = onlyFirst
          ? await interruptBatch(holdRename, true)
          : await withSecondLocked(() => interruptBatch(holdRename, false));
        const confirmed = sidecarSnapshot(a);

        // The first launch must reconcile the interrupted operation by
        // itself. Verify the persisted profile and actual search rows before
        // opening the collection or using any refresh action.
        async function verifyStartup() {
          await relaunch();
          await poll(() => {
            const records = persistedSearches().collectionRecovery ?? [];
            assert.equal(records.length, onlyFirst ? 0 : 1);
            if (!onlyFirst) {
              const [batch] = records;
              assert.equal(batch.saved, 1);
              assert.deepEqual(batch.indexErrors, []);
              assert.deepEqual(batch.uncertain, [second]);
              assert.deepEqual(batch.failures, []);
              assert.deepEqual(batch.add, []);
              assert.deepEqual(batch.remove, []);
              assert.deepEqual(batch.proofs, [{
                filePath: second, identity: originalIdentity,
                operationId: path.basename(receiptPath, '.json').slice('collection-'.length),
              }]);
            }
            return !fs.existsSync(receiptPath);
          }, 20_000, 'background collection reconciliation before opening the collection');
          await poll(() => abandoned.every((file) => !fs.existsSync(file)), 20_000, 'clean abandoned receipt temps');
          verifyProtectedTemps();
          assert.deepEqual(await indexed('待审'), ['A/notes.txt', 'B/same.png']);
          assert.deepEqual(await indexed('已审'), ['A/same.png']);
          assert.deepEqual(sidecarSnapshot(a), confirmed, 'Startup rewrote the committed file');
          assert.deepEqual(sidecarSnapshot(b), untouched, 'Startup replayed the unconfirmed file');
        }
        await verifyStartup();
        if (holdRename) {
          await withTimeout(app.close(), 15_000, 'close after background reconciliation');
          app = null;
          await verifyStartup();
        }

        ({ browser, list, gallery, edit, feedback } = await openCollection());
        if (onlyFirst) {
          await expect(list).toHaveAttribute('data-count', '2');
          await expect(feedback).toHaveCount(0);
        } else {
          await expect(gallery).toHaveAttribute('data-count', '1');
          await expect(gallery.getByRole('option', { name: second, exact: true })).toBeVisible();
          await expect(browser.getByTestId('collection-tag-restored')).toBeVisible();
          await expect(feedback).toContainText('已保存 1 项，失败 0 项');
          await expect(feedback).toContainText('1 项未确认是否保存');
          await expect(feedback).not.toContainText('索引未更新');
          const refresh = browser.getByTestId('collection-tag-refresh');
          await expect(refresh).toBeEnabled({ timeout: 15_000 });
          await expect(browser.getByTestId('collection-retry-failed')).toHaveCount(0);
          await expect(browser.getByTestId('collection-tag-dismiss')).toHaveCount(0);
          await capture(label + '-restored');
          await browser.getByTestId('collection-tag-details').click();
          const pending = page.getByTestId('collection-tag-pending');
          await expect(pending).toHaveCount(1);
          await expect(pending.getByTitle(second, { exact: true })).toBeVisible();
          await expect(pending).toContainText('未确认是否保存');
          await expect(page.getByTestId('collection-retry-one')).toHaveCount(0);
          await capture(label + '-details');
          await closeDetails();
          await refresh.click();
          await expect(refresh).toHaveCount(0, { timeout: 15_000 });
          await expect(gallery).toHaveAttribute('data-count', '1');
          await poll(() => !persistedSearches().collectionRecovery?.length,
            15_000, 'manual verification clears the unconfirmed file');
          await browser.getByRole('button', { name: '列表视图', exact: true }).click();
        }
        assert.deepEqual(sidecarSnapshot(a), confirmed, 'Verification rewrote a committed file');
        assert.deepEqual(sidecarSnapshot(b), untouched, 'Verification replayed an unconfirmed file');
        await capture(label + '-verified');

        // Reset just A for the next independent interruption or rejection.
        await browser.getByRole('button', { name: '关闭', exact: true }).click();
        await expect(browser).toBeHidden();
        const reset = await page.evaluate((filePath) => window.whale.editTags([
          { filePath, add: ['待审'], remove: ['已审'] },
        ], []), first);
        assert.deepEqual(reset, [{ tags: ['保留', '待审'] }]);
        await page.evaluate((root) => window.whale.buildLocationIndex(root), secondRoot);
        await openCollection();
        await expect(list).toHaveAttribute('data-count', '3');
        await expect(feedback).toHaveCount(0);
      }

      await exerciseInterruption('smart-collection-interrupted', false);
      await exerciseInterruption('smart-collection-before-receipt', true);
      await exerciseInterruption('smart-collection-single-before-receipt', true, true);
      await previewGalleryChange();
      await capture('smart-collection-tag-edit');
      // A foreign owner cannot be reaped. Exercise the real bounded wait and
      // per-directory failure path without changing either file or its tags.
      await withSecondLocked(async () => {
        await page.getByTestId('collection-apply-tags').click();
        await expect(browser.getByTestId('collection-retry-failed')).toBeEnabled({ timeout: 20_000 });
        await expect(feedback).toContainText('已保存 1 项，失败 1 项');
        await expect(gallery).toHaveAttribute('data-count', '1');
        await expect(gallery.getByRole('option', { name: second, exact: true })).toBeVisible();
        assert.deepEqual(tags(first), ['保留', '已审']);
        assert.deepEqual(tags(second), ['待审', '保留']);
        assert.deepEqual(tags(hidden), ['待审', '保留']);
        assert.deepEqual(await indexed('待审'), ['A/notes.txt', 'B/same.png']);
        await inspectFailure(busyReason);
        await capture('smart-collection-tag-partial');
      });
      const committed = fs.statSync(store(a), { bigint: true });
      await closeDetails();
      await browser.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(browser).toBeHidden();
      await withTimeout(app.close(), 15_000, 'close with a pending collection retry');
      app = null;
      const { collections, collectionRecovery } = persistedSearches();
      const saved = collections.find((collection) => collection.name === '待审文件');
      assert.equal(collectionRecovery.length, 1);
      const [recovery] = collectionRecovery;
      assert.equal(recovery.collectionId, saved.id);
      assert.equal(recovery.locationId, saved.locationId);
      assert.equal(recovery.rootPath, secondRoot);
      assert.equal(recovery.saved, 1);
      assert.deepEqual(recovery.add, ['已审']);
      assert.deepEqual(recovery.remove, ['待审']);
      assert.deepEqual(recovery.failures.map((failure) => failure.filePath), [second]);
      assert.equal(recovery.failures[0].identity, originalIdentity);
      assert.deepEqual(recovery.failures[0].tags, ['待审', '保留']);
      assert.deepEqual(recovery.indexErrors, []);
      assert.deepEqual(recovery.uncertain, []);

      // A newer index row at the old path must not replace the retry snapshot.
      replaceSecond();
      await relaunch();
      await page.evaluate((root) => window.whale.buildLocationIndex(root), secondRoot);
      assert.notEqual(await indexedIdentity(), originalIdentity, 'The replacement should have a new index identity');
      ({ browser, list, gallery, edit, feedback } = await openCollection());
      await expect(gallery).toHaveAttribute('data-count', '1');
      await expect(browser.getByTestId('collection-tag-restored')).toBeVisible();
      await expect(feedback).toContainText('已保存 1 项，失败 1 项');
      const intent = browser.getByTestId('collection-tag-intent');
      await expect(intent).toContainText('添加标签 · 已审');
      await expect(intent).toContainText('移除标签 · 待审');
      await expect(browser.getByTestId('collection-retry-failed')).toBeEnabled({ timeout: 15_000 });
      assert.deepEqual(fs.readFileSync(store(b)), originalSidecar);
      await capture('smart-collection-retry-restored');
      const restoredFailure = await inspectFailure(busyReason);
      await expect(restoredFailure.getByTitle(recovery.failures[0].error, { exact: true })).toBeVisible();
      await closeDetails();
      await browser.getByTestId('collection-retry-failed').click();
      await inspectFailure(replacedReason);
      await capture('smart-collection-replaced-before-retry');
      restoreSecond('retry');
      await page.getByTestId('collection-retry-one').click();
      await expect(gallery).toHaveAttribute('data-count', '0', { timeout: 15_000 });
      await expect(feedback).toContainText('已保存 2 项，失败 0 项');
      await expect(browser.getByTestId('collection-retry-failed')).toHaveCount(0);
      const after = fs.statSync(store(a), { bigint: true });
      assert.equal(after.ino, committed.ino, 'Retry replaced an already committed sidecar');
      assert.equal(after.mtimeNs, committed.mtimeNs, 'Retry modified an already committed sidecar');
      assert.deepEqual(tags(second), ['保留', '已审']);
      assert.deepEqual(tags(hidden), ['待审', '保留']);
      assert.deepEqual(await indexed('待审'), ['A/notes.txt']);
      assert.deepEqual(await indexed('已审'), ['A/same.png', 'B/same.png']);
      const restored = (await matches('已审')).find((entry) => entry.path === 'B/same.png');
      assert.equal(restored.identity, originalIdentity);
      await browser.getByRole('button', { name: '列表视图', exact: true }).click();
      await expect(list).toHaveAttribute('data-count', '1');
      await expect(list.getByRole('option', { name: hidden, exact: true })).toBeVisible();
      await capture('smart-collection-tag-retried');
      await browser.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(browser).toBeHidden();
      // Successful retries clear durable state without needing a dismissal.
      await withTimeout(app.close(), 15_000, 'close after a successful collection retry');
      app = null;
      assert.deepEqual(persistedSearches().collectionRecovery ?? [], []);

      // Install a pre-proof checkpoint in the closed fixture profile only.
      // Neither namesake still matches the collection. Even a sidecar with
      // matching tags cannot establish which operation wrote them.
      const reviewFiles = () => [first, second, store(a), store(b)].map(snapshot);
      const originals = reviewFiles();
      const old = {
        version: 1, collectionId: saved.id, locationId: saved.locationId, rootPath: secondRoot,
        saved: 0, add: [], remove: [], failures: [], indexErrors: [], uncertain: [first, second],
      };
      assert.equal(fs.realpathSync.native(rootFile),
        path.join(fs.realpathSync.native(env.APPDATA), 'WhaleTag', 'persist', 'persist_whale-root.json'));
      const root = JSON.parse(fs.readFileSync(rootFile, 'utf8'));
      root.savedsearches = JSON.stringify({ ...JSON.parse(root.savedsearches), collectionRecovery: [old] });
      const stagedRoot = rootFile + '.' + nonce() + '.tmp';
      fs.writeFileSync(stagedRoot, JSON.stringify(root), { flag: 'wx', flush: true });
      fs.renameSync(stagedRoot, rootFile);
      const expectedReview = (paths) => paths.length ? [{ ...old, uncertain: paths }] : [];
      for (const paths of [[first, second], [second]]) {
        await relaunch();
        ({ browser, list, feedback } = await openCollection());
        await expect(list).toHaveAttribute('data-count', '1');
        await expect(feedback).toContainText(paths.length + ' 项旧记录需要逐项核对');
        await expect(browser.getByTestId('collection-retry-failed')).toHaveCount(0);
        await expect(browser.getByTestId('collection-tag-dismiss')).toHaveCount(0);
        const refresh = browser.getByTestId('collection-tag-refresh');
        await refresh.click();
        await expect(refresh).toBeEnabled({ timeout: 15_000 });
        assert.deepEqual(persistedSearches().collectionRecovery, expectedReview(paths));
        await browser.getByTestId('collection-tag-details').click();
        const rows = page.getByTestId('collection-tag-pending');
        await expect(rows).toHaveCount(paths.length);
        await expect(page.getByTestId('collection-retry-one')).toHaveCount(0);
        const row = (file) => rows.filter({ has: page.getByTitle(file, { exact: true }) });
        const selected = row(paths[0]);
        await selected.getByTestId('collection-legacy-reread').click();
        for (const file of paths) {
          const tagsView = row(file).getByTestId('collection-legacy-tags');
          await expect(tagsView).toContainText('保留');
          await expect(tagsView).toContainText('已审');
        }
        await capture('smart-collection-legacy-review-' + paths.length);
        await selected.getByTestId('collection-legacy-confirm').click();
        const remaining = paths.slice(1);
        await poll(() => {
          assert.deepEqual(persistedSearches().collectionRecovery ?? [], expectedReview(remaining));
          return true;
        }, 15_000, 'persist only unreviewed legacy paths');
        if (remaining.length) {
          await expect(rows).toHaveCount(1);
          await expect(row(second)).toBeVisible();
          await closeDetails();
        } else {
          await expect(page.getByRole('dialog', { name: '查看详情', exact: true })).toBeHidden();
          await expect(browser.getByTestId('collection-tag-details')).toHaveCount(0);
          await capture('smart-collection-legacy-review-cleared');
        }
        await browser.getByRole('button', { name: '关闭', exact: true }).click();
        await withTimeout(app.close(), 15_000, 'close after reviewing a single legacy path');
        app = null;
        assert.deepEqual(persistedSearches().collectionRecovery ?? [], expectedReview(remaining));
        assert.deepEqual(reviewFiles(), originals, 'Manual verification changed a file or sidecar');
      }
      await relaunch();

      // Reopening the same binding must re-evaluate both the query and access.
      await page.locator('[data-loc-row]').filter({ hasText: 'Archive' }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '将此位置设为只读', exact: true }).click();
      ({ browser, list, edit, feedback } = await openCollection());
      await expect(list).toHaveAttribute('data-count', '1');
      await expect(feedback).toHaveCount(0);
      await list.getByRole('option', { name: hidden, exact: true }).click();
      await expect(browser.getByText('只读', { exact: true })).toBeVisible();
      await expect(edit).toHaveCount(0);
      await capture('smart-collection-tag-read-only');
      await browser.getByRole('button', { name: '关闭', exact: true }).click();
      verifyProtectedTemps();
      assert.deepEqual(reviewFiles(), originals);
      assert.deepEqual(readSettings(), before);
      assert.deepEqual(fs.readFileSync(first), png);
      assert.deepEqual(fs.readFileSync(second), png);
      assert.equal(fs.readFileSync(hidden, 'utf8'), 'Excluded from the gallery');
      return {
        selected: 2, failed: 1, retried: 1, remaining: ['A/notes.txt'], readOnly: true,
        rejectedReplacements: 2, restoredFailures: 1, pendingAfterRetry: 0,
        legacyIndexRefreshed: true,
        legacyReviewed: 2, receiptTempsCleaned: abandoned.length, protectedTemps: protectedTemps.size,
        interrupted: {
          afterReceipt: { committed: 1, unconfirmed: 1 },
          beforeReceipt: { committed: 1, unconfirmed: 1 },
          singleBeforeReceipt: { committed: 1, unconfirmed: 0 },
          replayed: 0,
        },
      };
    });

    await step('receipt-temp-maintenance', async () => {
      const { persist, originals, ordinary, generic, legacy, live, invalid, stale, large } = receiptSamples;
      const unchanged = [...originals, ordinary, generic, live, invalid, large, legacy];
      const before = unchanged.map(snapshot);
      const dialog = () => page.getByTestId('receipt-temp-dialog');
      const row = (file) => dialog().getByTestId('receipt-temp-row').filter({ hasText: path.basename(file) });
      const ready = () => expect(dialog().getByTestId('receipt-temp-refresh')).toBeEnabled({ timeout: 20_000 });
      async function openReview(interrupted = false) {
        await testInstance();
        const settings = await openSettings();
        await settings.getByTestId('settings-nav-advanced').click();
        await settings.getByTestId('receipt-temp-open').click();
        await ready();
        for (const file of [ordinary, generic]) await expect(row(file)).toHaveCount(0);
        await expect(row(live)).toContainText('可能仍在写入');
        await expect(row(invalid)).toContainText('回执格式无法核实');
        for (const file of [live, invalid]) await expect(row(file).getByRole('button')).toHaveCount(0);
        await expect(row(large)).toContainText('超过 32 MiB');
        for (const file of [legacy, large]) {
          await expect(row(file)).toHaveCount(1);
          await expect(row(file)).toContainText(interrupted && file === legacy ? '上次移动中断' : '无法确认所属操作');
          await expect(row(file).getByTestId('receipt-temp-trash')).toHaveCount(0);
        }
        return settings;
      }
      async function closeReview(settings) {
        await dialog().getByRole('button', { name: '关闭', exact: true }).click();
        await expect(dialog()).toBeHidden();
        await closeSettings(settings);
      }
      async function restartReview() {
        await closeReview(settings);
        await withTimeout(app.close(), 15_000, 'close after reviewing receipts');
        app = null;
        await relaunch();
        settings = await openReview();
      }
      async function choose(file, action) {
        await row(file).getByTestId('receipt-temp-' + action).click();
        await expect(dialog().getByTestId('receipt-temp-confirm')).toBeEnabled();
        await expect(dialog()).toContainText(path.basename(file));
      }
      async function finish(confirm) {
        await dialog().getByTestId(confirm ? 'receipt-temp-confirm' : 'receipt-temp-cancel').click();
        await ready();
      }

      let settings = await openReview();
      await row(large).scrollIntoViewIfNeeded();
      await capture('receipt-temp-review');
      // A confirmation is bound to a scan. Change only this disposable
      // candidate after scanning and check the UI discards every stale action.
      await choose(stale, 'isolate');
      assert.equal(fs.realpathSync.native(stale), path.join(fs.realpathSync.native(persist), path.basename(stale)));
      assert.equal(fs.lstatSync(stale).nlink, 1);
      fs.appendFileSync(stale, '\n');
      const changed = snapshot(stale);
      await finish(true);
      const notice = dialog().getByTestId('receipt-temp-notice');
      await expect(notice).toContainText('操作未完成');
      await expect(notice).not.toContainText(persist);
      await expect(dialog().getByTestId('receipt-temp-row')).toHaveCount(0);
      assert.deepEqual(snapshot(stale), changed);
      await capture('receipt-temp-stale-action-rejected');
      await dialog().getByTestId('receipt-temp-refresh').click();
      await ready();

      async function moveSamples(action, reverse) {
        for (const file of [large, legacy]) {
          const present = action === 'isolate';
          await choose(file, action);
          if (file === large) {
            await capture('receipt-temp-confirm-' + action);
            await finish(false);
            assert.equal(fs.existsSync(file), present, 'Cancellation moved a receipt');
            await choose(file, action);
          }
          await finish(true);
          await expect(row(file).getByTestId('receipt-temp-' + reverse)).toBeEnabled();
          await expect(row(file).getByTestId('receipt-temp-trash')).toHaveCount(0);
          assert.equal(fs.existsSync(file), !present);
        }
      }
      await moveSamples('isolate', 'restore');
      await restartReview();
      for (const file of [large, legacy]) {
        await expect(row(file)).toContainText('已隔离');
        assert.equal(fs.existsSync(file), false);
      }
      await row(large).scrollIntoViewIfNeeded();
      await capture('receipt-temp-isolated-after-restart');
      await moveSamples('restore', 'isolate');
      await capture('receipt-temp-restored');

      // All four crashes use the same unbound legacy receipt. Only a valid
      // move intent can distinguish the direction from the two names.
      const expected = snapshot(legacy);
      const canonical = fs.realpathSync.native(persist);
      let isolated;
      function assertPair() {
        const folder = path.basename(path.dirname(isolated));
        assert.match(folder, /^\.whale-receipt-[a-f0-9]{32}-[a-f0-9]{32}$/);
        for (const file of [legacy, isolated]) {
          const parent = file === legacy ? canonical : path.join(canonical, folder);
          assert.equal(fs.realpathSync.native(file), path.join(parent, path.basename(legacy)));
          assert.equal(fs.lstatSync(file).nlink, 2);
          assert.deepEqual(snapshot(file), expected);
        }
      }
      function intentNames() {
        const folder = path.basename(path.dirname(isolated));
        const nonce = /^\.whale-receipt-([a-f0-9]{32})-[a-f0-9]{32}$/.exec(folder);
        assert.ok(nonce);
        return fs.readdirSync(persist).filter((name) =>
          /^\.whale-move-([a-f0-9]{32})-[a-f0-9]{32}\.json$/.exec(name)?.[1] === nonce[1]);
      }
      function checkIntent(action) {
        const names = intentNames();
        assert.equal(names.length, 1, 'Expected one intent for this isolation directory');
        const [name] = names;
        const file = path.join(persist, name);
        assert.equal(fs.realpathSync.native(file), path.join(canonical, name));
        assert.equal(fs.lstatSync(file).nlink, 1);
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).direction, action);
        return file;
      }
      async function interruptMove(action) {
        const isolating = action === 'isolate';
        const source = isolating ? legacy : isolated;
        assert.equal(fs.lstatSync(source).nlink, 1);
        assert.deepEqual(snapshot(source), expected);
        await choose(legacy, action);
        const main = await testInstance();
        const gate = await holdReceiptLink(app, { ...main, source });
        let checkpoint;
        try {
          await dialog().getByTestId('receipt-temp-confirm').click();
          const target = await poll(() => gate.evaluate((state) => state.target), 20_000, 'link during ' + action);
          if (isolating) isolated = target;
          else assert.equal(target, legacy);
          assertPair();
          checkpoint = snapshot(checkIntent(action));
          await interruptInstance(main);
        } finally {
          if (app) await gate.evaluate((state) => state.restore());
        }
        assert.equal(app, null);
        assertPair();
        const intent = checkIntent(action);
        assert.deepEqual(snapshot(intent), checkpoint);
        return intent;
      }
      function assertMoved(action) {
        const isolating = action === 'isolate';
        const kept = isolating ? isolated : legacy;
        assert.equal(fs.existsSync(isolating ? legacy : isolated), false);
        assert.equal(fs.lstatSync(kept).nlink, 1);
        assert.deepEqual(snapshot(kept), expected);
      }
      async function expectMoved(action) {
        const reverse = action === 'isolate' ? 'receipt-temp-restore' : 'receipt-temp-isolate';
        await expect(row(legacy)).toHaveCount(1);
        await expect(row(legacy).getByTestId(reverse)).toBeEnabled();
        await expect(row(legacy).getByTestId('receipt-temp-trash')).toHaveCount(0);
      }
      async function recoverAutomatically(action) {
        await interruptMove(action);
        await relaunch();
        // Settings must not be the trigger for repairing this profile.
        await poll(() => {
          if (intentNames().length) return false;
          assertMoved(action);
          return true;
        }, 20_000, 'startup recovery of ' + action);
        settings = await openReview();
        await expectMoved(action);
        await row(legacy).scrollIntoViewIfNeeded();
        await capture('receipt-temp-auto-' + action);
        await restartReview();
        assert.deepEqual(intentNames(), []);
        assertMoved(action);
        await expectMoved(action);
      }
      async function recoverManually(action, keep) {
        const intent = await interruptMove(action);
        // Only after the disposable process exited, model a pre-intent
        // profile or damage just its verified, single-link intent file.
        let damaged;
        if (action === 'isolate') {
          const archive = fs.mkdtempSync(path.join(outputDirectory, 'legacy-move-'));
          fs.renameSync(intent, path.join(archive, path.basename(intent)));
          assert.deepEqual(intentNames(), []);
        } else {
          fs.appendFileSync(intent, '!');
          damaged = snapshot(intent);
        }
        await relaunch();
        assertPair();
        settings = await openReview(true);
        assertPair();
        await expect(row(legacy).getByRole('button')).toHaveCount(2);
        for (const choice of ['keepOriginal', 'keepIsolated']) {
          await expect(row(legacy).getByTestId('receipt-temp-' + choice)).toBeEnabled();
        }
        await row(legacy).scrollIntoViewIfNeeded();
        await capture('receipt-temp-interrupted-' + action);
        await choose(legacy, keep);
        await capture('receipt-temp-confirm-' + keep);
        await finish(false);
        assertPair();
        await choose(legacy, keep);
        await finish(true);
        assertMoved(action);
        await expectMoved(action);
        if (damaged) assert.deepEqual(snapshot(intent), damaged);
        return { intent, damaged };
      }
      await recoverAutomatically('isolate');
      await recoverAutomatically('restore');
      await recoverManually('isolate', 'keepIsolated');
      const { intent, damaged } = await recoverManually('restore', 'keepOriginal');
      await restartReview();
      assert.deepEqual(snapshot(intent), damaged);
      assertMoved('restore');
      await expectMoved('restore');
      await row(legacy).scrollIntoViewIfNeeded();
      await capture('receipt-temp-moves-recovered');
      await closeReview(settings);
      assert.deepEqual(unchanged.map(snapshot), before, 'Receipt review changed original data');
      assert.deepEqual(snapshot(stale), changed);
      return {
        oversizedBytes: fs.statSync(large).size, isolated: 2, restored: 2,
        cancelled: 2, rejectedChanged: 1, protected: 4, trashUsed: false,
        interruptedMoves: {
          automaticBeforeSettings: ['isolate', 'restore'], secondRestartVerified: true,
          missingIntent: 'keepIsolated', damagedIntent: 'keepOriginal', cancelled: 2, damagedIntentPreserved: true,
        },
      };
    });

    await step('console-page-errors-and-404-empty', async () => {
      const consoleFailures = report.console.filter(
        (message) => message.type === 'warning' || message.type === 'error'
      );
      assert.deepEqual(
        consoleFailures,
        [],
        `Renderer emitted console warnings/errors:\n${JSON.stringify(consoleFailures, null, 2)}`
      );
      assert.deepEqual(
        report.pageErrors,
        [],
        `Renderer emitted page errors:\n${JSON.stringify(report.pageErrors, null, 2)}`
      );
      assert.deepEqual(
        report.requestFailed,
        [],
        `Renderer requests failed (including file:// lazy chunks):\n${JSON.stringify(report.requestFailed, null, 2)}`
      );
      assert.deepEqual(
        report.notFoundResponses,
        [],
        `Renderer received HTTP 404 responses:\n${JSON.stringify(report.notFoundResponses, null, 2)}`
      );
      return {
        consoleMessages: report.console.length,
        consoleFailures: consoleFailures.length,
        extensionConsoleMessages: report.extensionConsole.length,
        extensionConsoleFailures: report.extensionConsole.filter(
          (message) => message.type === 'warning' || message.type === 'error'
        ).length,
        pageErrors: report.pageErrors.length,
        requestFailed: report.requestFailed.length,
        notFoundResponses: report.notFoundResponses.length,
      };
    });

    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.fatal = { step: currentStep, error: errorText(error) };
    process.exitCode = 1;
    console.error(`Packaged GUI regression failed at step "${currentStep}".`);
    console.error(errorText(error));
  } finally {
    if (app) {
      try {
        await withTimeout(app.close(), 10_000, 'Electron GUI shutdown');
      } catch (error) {
        app.process().kill();
        report.ok = false;
        report.shutdownError = errorText(error);
        process.exitCode = 1;
        console.error('Electron GUI shutdown failed; killed the process:', error);
      }
    }
    report.finishedAt = new Date().toISOString();
    saveReport();
    saveVisualReport();
  }

  console.log(
    `Packaged GUI regression ${report.ok ? 'PASSED' : 'FAILED'}: ${report.steps.filter((item) => item.ok).length}/${report.steps.length} steps passed.`
  );
  console.log(`Artifacts: ${outputDirectory}`);
  console.log(`Report: ${reportPath}`);
  if (visualReportPath) console.log(`Visual index: ${visualReportPath}`);
}

main().catch((error) => {
  console.error(`Packaged GUI regression failed at step "setup".`);
  console.error(errorText(error));
  process.exitCode = 1;
});
