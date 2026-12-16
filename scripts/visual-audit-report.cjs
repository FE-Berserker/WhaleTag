#!/usr/bin/env node
'use strict';

/** Render the self-contained, offline HTML index for a visual-audit run. */

const fs = require('node:fs');
const path = require('node:path');

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function countDiagnostics(report) {
  const consoleMessages = Array.isArray(report.console) ? report.console : [];
  const extensionMessages = Array.isArray(report.extensionConsole)
    ? report.extensionConsole
    : [];
  return {
    consoleFailures: consoleMessages.filter(
      (message) => message.type === 'warning' || message.type === 'error'
    ).length,
    extensionConsoleFailures: extensionMessages.filter(
      (message) => message.type === 'warning' || message.type === 'error'
    ).length,
    pageErrors: Array.isArray(report.pageErrors) ? report.pageErrors.length : 0,
    requestFailed: Array.isArray(report.requestFailed) ? report.requestFailed.length : 0,
    notFoundResponses: Array.isArray(report.notFoundResponses)
      ? report.notFoundResponses.length
      : 0,
  };
}

function renderScreenshot(screenshot) {
  const diagnostics = screenshot.diagnostics || {};
  const viewport = screenshot.viewport || {};
  const file = encodeURIComponent(path.basename(String(screenshot.file || '')));
  const title = screenshot.subject || screenshot.name;
  return `<article class="shot">
  <a href="${escapeHtml(file)}" target="_blank" rel="noopener">
    <img src="${escapeHtml(file)}" alt="${escapeHtml(title)}" loading="lazy">
  </a>
  <div class="caption">
    <h3>${escapeHtml(title)}</h3>
    <p><code>${escapeHtml(screenshot.file)}</code></p>
    <p>Step: ${escapeHtml(screenshot.step || 'unknown')} · Viewport: ${escapeHtml(viewport.width)}×${escapeHtml(viewport.height)} · Language: ${escapeHtml(screenshot.lang)}</p>
    <p class="diagnostics">Cumulative diagnostics — console: ${escapeHtml(diagnostics.consoleFailures || 0)}, extension console: ${escapeHtml(diagnostics.extensionConsoleFailures || 0)}, page errors: ${escapeHtml(diagnostics.pageErrors || 0)}, failed requests: ${escapeHtml(diagnostics.requestFailed || 0)}, HTTP 404: ${escapeHtml(diagnostics.notFoundResponses || 0)}</p>
  </div>
</article>`;
}

function renderVisualAuditReport(report) {
  const screenshots = Array.isArray(report.screenshots) ? report.screenshots : [];
  const steps = Array.isArray(report.steps) ? report.steps : [];
  const diagnostics = countDiagnostics(report);
  const passedSteps = steps.filter((step) => step.ok).length;
  const status = report.ok === undefined ? 'RUNNING' : report.ok ? 'PASSED' : 'FAILED';
  const groups = new Map();
  for (const screenshot of screenshots) {
    const category = screenshot.category || 'Regression checkpoints';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(screenshot);
  }

  const sections = [...groups.entries()]
    .map(
      ([category, shots]) => `<section>
  <h2>${escapeHtml(category)} <span>${shots.length}</span></h2>
  <div class="grid">${shots.map(renderScreenshot).join('\n')}</div>
</section>`
    )
    .join('\n');

  const stepRows = steps
    .map((step) => {
      const status = step.ok === undefined ? 'RUNNING' : step.ok ? 'PASS' : 'FAIL';
      const className = step.ok === undefined ? 'running' : step.ok ? 'ok' : 'failed';
      return `<li class="${className}"><strong>${status} · ${escapeHtml(step.name)}</strong>${step.error ? `<pre>${escapeHtml(step.error)}</pre>` : ''}</li>`;
    })
    .join('\n');
  const limitations = (Array.isArray(report.limitations) ? report.limitations : [])
    .map((limitation) => `<li>${escapeHtml(limitation)}</li>`)
    .join('\n');
  const fatal = report.fatal
    ? `<section class="fatal"><h2>Fatal error</h2><p>${escapeHtml(report.fatal.step)}</p><pre>${escapeHtml(report.fatal.error)}</pre></section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WhaleTag visual audit — ${escapeHtml(status)}</title>
<style>
:root { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #101419; color: #e8edf2; }
body { margin: 0; }
header, main { max-width: 1600px; margin: auto; padding: 24px; }
header { padding-top: 36px; }
h1 { margin: 0 0 8px; font-size: 30px; }
h2 { margin-top: 38px; border-bottom: 1px solid #39434e; padding-bottom: 10px; }
h2 span { color: #9aa9b7; font-size: 16px; }
.summary { display: flex; flex-wrap: wrap; gap: 10px; margin: 20px 0; }
.badge { background: #1d2630; border: 1px solid #39434e; border-radius: 8px; padding: 8px 12px; }
.status-PASSED { color: #7ee2a8; } .status-FAILED { color: #ff9292; } .status-RUNNING { color: #ffd479; }
a { color: #8fc9ff; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); gap: 18px; }
.shot { overflow: hidden; background: #171e25; border: 1px solid #39434e; border-radius: 12px; }
.shot img { display: block; width: 100%; height: 260px; object-fit: contain; background: #090c0f; }
.caption { padding: 12px 14px; } .caption h3 { margin: 0 0 8px; }
.caption p { margin: 5px 0; color: #afbbc6; font-size: 13px; overflow-wrap: anywhere; }
.diagnostics { line-height: 1.5; }
ol.steps { padding-left: 24px; } .steps li { margin: 8px 0; } .steps .ok { color: #9fdcb6; } .steps .failed { color: #ffaaaa; } .steps .running { color: #ffd479; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #0b0f13; padding: 12px; border-radius: 8px; color: #ffc1c1; }
.meta { color: #afbbc6; line-height: 1.6; } .fatal { color: #ffaaaa; }
</style>
</head>
<body>
<header>
  <h1>WhaleTag visual audit</h1>
  <p class="meta">Generated from a real Electron renderer. Click any image to open its full-resolution PNG.</p>
  <div class="summary">
    <span class="badge status-${escapeHtml(status)}">${escapeHtml(status)}</span>
    <span class="badge">${passedSteps}/${steps.length} steps passed</span>
    <span class="badge">${screenshots.length} screenshots</span>
    <span class="badge">${diagnostics.consoleFailures} console warnings/errors</span>
    <span class="badge">${diagnostics.extensionConsoleFailures} extension console warnings/errors</span>
    <span class="badge">${diagnostics.pageErrors} page errors</span>
    <span class="badge">${diagnostics.requestFailed} failed requests</span>
    <span class="badge">${diagnostics.notFoundResponses} HTTP 404</span>
  </div>
  <p class="meta">Started: ${escapeHtml(report.startedAt)}<br>Finished: ${escapeHtml(report.finishedAt || 'still running')}<br>Executable: ${escapeHtml(report.launch?.executablePath)}<br>Output: ${escapeHtml(report.outputDirectory)}</p>
</header>
<main>
${fatal}
${sections}
<section><h2>Steps</h2><ol class="steps">${stepRows}</ol></section>
<section><h2>Scope and limitations</h2><ul>${limitations}</ul><p>Diagnostic totals are captured cumulatively at each screenshot. This report indexes visual evidence; it does not claim pixel-perfect equivalence to a baseline.</p></section>
</main>
</body>
</html>
`;
}

function writeVisualAuditReport(report, outputDirectory) {
  const outputPath = path.join(outputDirectory, 'index.html');
  fs.writeFileSync(outputPath, renderVisualAuditReport(report), 'utf8');
  return outputPath;
}

module.exports = {
  countDiagnostics,
  escapeHtml,
  renderVisualAuditReport,
  writeVisualAuditReport,
};
