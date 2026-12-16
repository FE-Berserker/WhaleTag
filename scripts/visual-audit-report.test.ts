import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const {
  countDiagnostics,
  escapeHtml,
  renderVisualAuditReport,
  writeVisualAuditReport,
} = require('./visual-audit-report.cjs') as {
  countDiagnostics: (report: Record<string, unknown>) => {
    consoleFailures: number;
    extensionConsoleFailures: number;
    pageErrors: number;
    requestFailed: number;
    notFoundResponses: number;
  };
  escapeHtml: (value: unknown) => string;
  renderVisualAuditReport: (report: Record<string, unknown>) => string;
  writeVisualAuditReport: (
    report: Record<string, unknown>,
    outputDirectory: string
  ) => string;
};

function fixtureReport(): Record<string, unknown> {
  return {
    name: 'visual-audit',
    ok: true,
    startedAt: '2026-12-15T08:00:00.000Z',
    finishedAt: '2026-12-15T08:01:00.000Z',
    launch: { executablePath: 'C:\\WhaleTag\\WhaleTag.exe' },
    outputDirectory: 'C:\\artifacts\\visual-audit-test',
    steps: [
      { name: 'view-cycle', ok: true },
      { name: 'broken <step>', ok: false, error: '<img src=x onerror=alert(1)>' },
    ],
    screenshots: [
      {
        name: 'view-grid',
        subject: 'Grid <view>',
        file: '01-view-grid.png',
        category: 'Perspectives',
        step: 'view-cycle',
        viewport: { width: 1440, height: 900 },
        lang: 'en',
        diagnostics: {
          consoleFailures: 1,
          extensionConsoleFailures: 0,
          pageErrors: 0,
          requestFailed: 0,
          notFoundResponses: 0,
        },
      },
      {
        name: 'settings-section-general',
        file: '02-settings-section-general.png',
        category: 'Settings sections',
        step: 'visual-audit-settings-sections',
        viewport: { width: 1440, height: 900 },
        lang: 'en',
      },
    ],
    console: [
      { type: 'log', text: 'ready' },
      { type: 'warning', text: 'warning' },
      { type: 'error', text: 'error' },
    ],
    extensionConsole: [{ type: 'error', text: 'extension CSP' }],
    pageErrors: ['page error'],
    requestFailed: [{ url: 'https://invalid.example' }],
    notFoundResponses: [{ url: 'file:///missing', status: 404 }],
    limitations: ['No pixel baseline'],
  };
}

describe('visual audit HTML report', () => {
  it('escapes report content and renders grouped, relative screenshot links', () => {
    const html = renderVisualAuditReport(fixtureReport());

    assert.match(html, /WhaleTag visual audit/);
    assert.match(html, /1\/2 steps passed/);
    assert.match(html, /2 screenshots/);
    assert.match(html, /Perspectives/);
    assert.match(html, /Settings sections/);
    assert.match(html, /src="01-view-grid\.png"/);
    assert.match(html, /Grid &lt;view&gt;/);
    assert.match(html, /broken &lt;step&gt;/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img src=x onerror/);
    assert.match(html, /Cumulative diagnostics/);
    assert.match(html, /No pixel baseline/);
  });

  it('counts host and extension diagnostics without conflating them', () => {
    assert.deepEqual(countDiagnostics(fixtureReport()), {
      consoleFailures: 2,
      extensionConsoleFailures: 1,
      pageErrors: 1,
      requestFailed: 1,
      notFoundResponses: 1,
    });
  });

  it('renders incomplete runs and tolerates omitted diagnostic arrays', () => {
    const html = renderVisualAuditReport({
      startedAt: 'now',
      launch: {},
      steps: [{ name: 'capturing views' }],
      screenshots: [],
    });
    assert.match(html, /RUNNING/);
    assert.match(html, /RUNNING · capturing views/);
    assert.doesNotMatch(html, /FAIL · capturing views/);
    assert.match(html, /still running/);
    assert.match(html, /0 screenshots/);
  });

  it('escapes every HTML metacharacter', () => {
    assert.equal(
      escapeHtml(`&<>"'`),
      '&amp;&lt;&gt;&quot;&#39;'
    );
  });

  it('writes a UTF-8 offline index and returns its path', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-visual-report-'));
    try {
      const outputPath = writeVisualAuditReport(fixtureReport(), directory);
      assert.equal(outputPath, path.join(directory, 'index.html'));
      const html = fs.readFileSync(outputPath, 'utf8');
      assert.match(html, /src="01-view-grid\.png"/);
      assert.match(html, /No pixel baseline/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
