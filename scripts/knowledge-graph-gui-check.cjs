#!/usr/bin/env node
'use strict';

/**
 * Real-Electron visual inspection for the redesigned knowledge-graph view.
 *
 *   node scripts/knowledge-graph-gui-check.cjs --baseline
 *   node scripts/knowledge-graph-gui-check.cjs
 *   node scripts/knowledge-graph-gui-check.cjs --stress
 *   node scripts/knowledge-graph-gui-check.cjs --depth-real
 *   node scripts/knowledge-graph-gui-check.cjs --stress-matrix
 *   node scripts/knowledge-graph-gui-check.cjs --p1-acceptance
 *   node scripts/knowledge-graph-gui-check.cjs --p1-synthetic-only
 *   node scripts/knowledge-graph-gui-check.cjs --viewport-real
 *   node scripts/knowledge-graph-gui-check.cjs --stress-full-1000
 *   node scripts/knowledge-graph-gui-check.cjs --semantic-acceptance
 *   node scripts/knowledge-graph-gui-check.cjs --semantic-stress-only
 *   node scripts/knowledge-graph-gui-check.cjs --mixed-acceptance
 *   node scripts/knowledge-graph-gui-check.cjs --mixed-stress-only
 *   node scripts/knowledge-graph-gui-check.cjs --explore-acceptance
 *   node scripts/knowledge-graph-gui-check.cjs --saved-views-acceptance
 *   node scripts/knowledge-graph-gui-check.cjs --relations-bulk-acceptance
 *
 * --baseline covers only cold start, the default graph, Dark, and narrow
 * windows. The full mode additionally requires all of the kg-* controls named
 * below. No production file, package manifest, or real WhaleTag profile is
 * modified: the fixture and every profile/temp override live below one fresh
 * artifacts/knowledge-graph-gui-* directory.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { _electron, expect } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '..');
const MAIN = path.join(ROOT, 'release', 'app', 'dist', 'main', 'main.js');
const RENDERER_HTML = path.join(ROOT, 'release', 'app', 'dist', 'renderer', 'index.html');
const ELECTRON = require('electron');
const ARGUMENTS = process.argv.slice(2);
const BASELINE = ARGUMENTS.includes('--baseline');
const STRESS = ARGUMENTS.includes('--stress');
const DEPTH_REAL = ARGUMENTS.includes('--depth-real');
const STRESS_MATRIX = ARGUMENTS.includes('--stress-matrix');
const P1_REAL_ACCEPTANCE = ARGUMENTS.includes('--p1-acceptance');
const P1_SYNTHETIC_ONLY = ARGUMENTS.includes('--p1-synthetic-only');
const P1_ACCEPTANCE = P1_REAL_ACCEPTANCE || P1_SYNTHETIC_ONLY;
const VIEWPORT_REAL = ARGUMENTS.includes('--viewport-real');
const STRESS_FULL_1000 = ARGUMENTS.includes('--stress-full-1000');
const SEMANTIC_STRESS_ONLY = ARGUMENTS.includes('--semantic-stress-only');
const SEMANTIC_ACCEPTANCE = ARGUMENTS.includes('--semantic-acceptance') || SEMANTIC_STRESS_ONLY;
const MIXED_STRESS_ONLY = ARGUMENTS.includes('--mixed-stress-only');
const MIXED_ACCEPTANCE = ARGUMENTS.includes('--mixed-acceptance') || MIXED_STRESS_ONLY;
const EXPLORE_ACCEPTANCE = ARGUMENTS.includes('--explore-acceptance');
const SAVED_VIEWS_ACCEPTANCE = ARGUMENTS.includes('--saved-views-acceptance');
const RELATIONS_BULK_ACCEPTANCE = ARGUMENTS.includes('--relations-bulk-acceptance');
const REAL_GRAPH_WRITE_AUTHORIZED = P1_REAL_ACCEPTANCE || VIEWPORT_REAL;
const USES_REAL_ROOT = DEPTH_REAL || REAL_GRAPH_WRITE_AUTHORIZED || SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE || EXPLORE_ACCEPTANCE || SAVED_VIEWS_ACCEPTANCE || RELATIONS_BULK_ACCEPTANCE;
const UNKNOWN_ARGS = process.argv
  .slice(2)
  .filter(
    (argument) =>
      argument !== '--baseline' &&
      argument !== '--stress' &&
      argument !== '--depth-real' &&
      argument !== '--stress-matrix' &&
      argument !== '--p1-acceptance' &&
      argument !== '--p1-synthetic-only' &&
      argument !== '--viewport-real' &&
      argument !== '--stress-full-1000' &&
      argument !== '--semantic-acceptance' &&
      argument !== '--semantic-stress-only' &&
      argument !== '--mixed-acceptance' &&
      argument !== '--mixed-stress-only' &&
      argument !== '--explore-acceptance' &&
      argument !== '--saved-views-acceptance' &&
      argument !== '--relations-bulk-acceptance'
  );
// A step may cross a view boundary and wait for two independent ECharts force
// layouts to settle, so leave enough room for both rather than masking the
// actual assertion with a short step-level timeout.
const STEP_TIMEOUT = DEPTH_REAL || STRESS_MATRIX || P1_ACCEPTANCE || VIEWPORT_REAL || STRESS_FULL_1000 || SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE || EXPLORE_ACCEPTANCE || SAVED_VIEWS_ACCEPTANCE || RELATIONS_BULK_ACCEPTANCE ? 180_000 : 90_000;
const REAL_TEST_ROOT = path.join(ROOT, 'Test');
const MIXED_V1_ID = 'rel_mixed_v1_legacy_001';
const MIXED_FILE_PATH = 'assets/score.txt';
const MIXED_RENAMED_FILE_PATH = 'assets/score-renamed.txt';
const MIXED_DIRECTORY_PATH = 'collections/classical';

const FIXTURE_FILES = [
  { name: 'A.txt', tags: ['x', 'y', '5star', 'in-progress'] },
  { name: 'B.txt', tags: ['x', 'y'] },
  { name: 'C.txt', tags: ['x', 'z', '3star'] },
  { name: 'D.txt', tags: ['x', 'y', 'z', 'completed'] },
  { name: 'E.txt', tags: ['y', 'z'] },
  { name: 'F.txt', tags: ['x'] },
];

const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function withTimeout(promise, milliseconds, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Timed out after ${milliseconds}ms: ${label}`)),
        milliseconds
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function fileFingerprint(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'),
  };
}

// The renderer bundle name carries the content hash of the current build, so it
// is read from that build instead of being pinned: a pinned name passes only on
// the single build it was written for and rejects every later one.
function currentRendererFilename() {
  const rendererMatch = fs.readFileSync(RENDERER_HTML, 'utf8').match(/main\.[a-f0-9]+\.js/);
  assert.ok(rendererMatch, 'built renderer hash must be present');
  return rendererMatch[0];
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
    await delay(150);
  }
  throw new Error(
    `Timed out waiting for ${label}${
      lastError ? `: ${lastError.message}` : ''
    }`
  );
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function treeFingerprint(root) {
  const entries = [];
  // The fingerprint is deliberately strict (path, size, mtime, hash), so a
  // mode that writes into the real Test root (--p1-acceptance) must never run
  // concurrently with the read-only modes: their before/after comparison would
  // report the other instance's temporary files as a protection violation.
  // SQLite WAL / shm sidecars of the index exist only while some app instance
  // has the database open (a second harness run sharing the real Test root,
  // for example); they are not user content and are ignored here.
  const isIndexSidecar = (name) => /\.db-(wal|shm|journal)$/i.test(name);
  const visit = (directory) => {
    const children = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (child.isFile() && isIndexSidecar(child.name)) continue;
      const absolute = path.join(directory, child.name);
      const relative = path.relative(root, absolute);
      if (child.isDirectory()) {
        entries.push({ type: 'directory', path: relative });
        visit(absolute);
      } else if (child.isFile()) {
        entries.push({ type: 'file', path: relative, ...fileFingerprint(absolute) });
      } else {
        entries.push({ type: 'other', path: relative });
      }
    }
  };
  visit(root);
  const serialized = JSON.stringify(entries);
  return {
    root,
    entries: entries.length,
    files: entries.filter((entry) => entry.type === 'file').length,
    sha256: crypto.createHash('sha256').update(serialized).digest('hex'),
  };
}

function assertWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  assert.ok(
    relative === '' ||
      (!relative.startsWith('..') && !path.isAbsolute(relative)),
    `${candidate} must stay inside ${parent}`
  );
}

/** Create a new fixture; never merge into or remove an existing location. */
function createFixture(artifactDirectory, stress = false) {
  const fixtureRoot = path.join(artifactDirectory, 'fixture');
  const nested = path.join(fixtureRoot, 'nested');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(nested, { recursive: true });

  const aggregate = { version: 1, files: {} };
  for (const entry of FIXTURE_FILES) {
    const filePath = path.join(fixtureRoot, entry.name);
    assertWithin(fixtureRoot, filePath);
    fs.writeFileSync(
      filePath,
      `${entry.name}: isolated knowledge-graph fixture; tags=${entry.tags.join(
        ','
      )}\n`,
      'utf8'
    );
    // src/main/sidecar.ts reads one .whale/wsd.json aggregate per directory:
    // { version: 1, files: { [basename]: { tags?: string[] } } }.
    aggregate.files[entry.name] = { tags: [...entry.tags] };
  }
  if (stress) {
    // One distinct tag per file adds 1,000 eligible tags without an explosive
    // all-pairs edge matrix. The base tags push the request beyond the app's
    // All (up to 1,000) cap, exercising both that cap and reduced-motion mode.
    for (let index = 0; index < 1_000; index += 1) {
      const suffix = String(index).padStart(4, '0');
      const name = `stress-${suffix}.txt`;
      const filePath = path.join(fixtureRoot, name);
      assertWithin(fixtureRoot, filePath);
      fs.writeFileSync(filePath, `isolated stress fixture ${suffix}\n`, 'utf8');
      aggregate.files[name] = { tags: [`bulk-${suffix}`] };
    }
  }
  fs.writeFileSync(
    path.join(nested, 'untagged.txt'),
    'An untagged file proves that the fixture also contains a directory.\n',
    'utf8'
  );

  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  const sidecarPath = path.join(sidecarDirectory, 'wsd.json');
  assertWithin(fixtureRoot, sidecarPath);
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  writeJson(sidecarPath, aggregate);

  return {
    fixtureRoot: fs.realpathSync(fixtureRoot),
    sidecarPath,
    entries: FIXTURE_FILES,
    directories: ['nested'],
    stressFiles: stress ? 1_000 : 0,
  };
}

/** Three tagged files provide real autocomplete choices without touching Test. */
function createSemanticFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'semantic-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  const files = [
    { name: 'music.txt', tags: ['Music', 'Classical'] },
    { name: 'classical.txt', tags: ['Classical', 'Score'] },
    { name: 'score.txt', tags: ['Score'] },
  ];
  const aggregate = { version: 1, files: {} };
  for (const entry of files) {
    fs.writeFileSync(
      path.join(fixtureRoot, entry.name),
      `${entry.name}: isolated semantic GUI fixture\n`,
      'utf8'
    );
    aggregate.files[entry.name] = { tags: [...entry.tags] };
  }
  const sidecarPath = path.join(sidecarDirectory, 'wsd.json');
  writeJson(sidecarPath, aggregate);
  return {
    fixtureRoot: fs.realpathSync(fixtureRoot),
    sidecarPath,
    wrelPath: path.join(sidecarDirectory, 'wrel.json'),
    entries: files,
    isolated: true,
  };
}

// More than 1,000 endpoints and 3,000 edges exercise the renderer's worker
// layout and the relationship dialog's 200-row display cap. The document is
// pre-seeded only in our isolated artifact root; no real Test data is touched.
function createSemanticStressFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'semantic-stress-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'stress.txt'), 'semantic layout stress fixture\n', 'utf8');
  const timestamp = '2026-12-24T00:00:00.000Z';
  const tag = (index) => `Stress ${String(index).padStart(4, '0')}`;
  const relations = [];
  for (const [offset, type] of [[1, 'related'], [7, 'broader'], [31, 'references']]) {
    for (let index = 0; index < 1200; index += 1) {
      // Replace 39 guaranteed-hidden tail rows with in-cap statements below,
      // keeping exactly 3600 source rows while saturating the 3000-edge cap.
      if (type === 'related' && index >= 1000 && index < 1039) continue;
      relations.push({
        id: `stress-${String(relations.length).padStart(6, '0')}`,
        sourceTag: tag(index),
        targetTag: tag((index + offset) % 1200),
        type,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
  }
  for (let index = 0; index < 39; index += 1) {
    relations.push({
      id: `stress-${String(relations.length).padStart(6, '0')}`,
      sourceTag: tag(index),
      targetTag: tag(index + 100),
      type: 'part-of',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, { version: 1, relations });
  return {
    fixtureRoot: fs.realpathSync(fixtureRoot),
    wrelPath,
    endpointCount: 1200,
    edgeCount: relations.length,
    isolated: true,
  };
}

function createMixedFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'mixed-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(path.join(fixtureRoot, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, MIXED_DIRECTORY_PATH), { recursive: true });
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'music.txt'), 'mixed root tags\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, MIXED_FILE_PATH), 'P3 mixed endpoint text-editor proof\n', 'utf8');
  writeJson(path.join(sidecarDirectory, 'wsd.json'), {
    version: 1,
    files: { 'music.txt': { tags: ['Music', 'Classical', 'Score'], description: '' } },
  });
  const legacy = {
    version: 1,
    relations: [{
      id: MIXED_V1_ID,
      sourceTag: 'Music',
      targetTag: 'Classical',
      type: 'broader',
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-01-02T03:04:05.000Z',
    }],
  };
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, legacy);
  return { fixtureRoot: fs.realpathSync(fixtureRoot), wrelPath, legacy, isolated: true };
}

function createSavedViewsFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'saved-views-mixed-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(path.join(fixtureRoot, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, MIXED_DIRECTORY_PATH), { recursive: true });
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'music.txt'), 'Saved views mixed root\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, 'research.txt'), 'Saved views cooccurrence regression\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, MIXED_FILE_PATH), 'Portable JSON file endpoint\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, MIXED_DIRECTORY_PATH, 'nested.txt'), 'Portable JSON directory endpoint\n', 'utf8');
  writeJson(path.join(sidecarDirectory, 'wsd.json'), {
    version: 1,
    files: {
      'music.txt': { tags: ['Music', 'Classical', 'Score'], description: '' },
      'research.txt': { tags: ['Research', 'Fieldwork'], description: '' },
    },
  });
  const stamp = '2026-12-24T00:00:00.000Z';
  const tag = (value) => ({ kind: 'tag', tag: value });
  const file = (value) => ({ kind: 'file', path: value });
  const directory = (value) => ({ kind: 'directory', path: value });
  const relations = [
    { id: 'rel_p5_music_classical', source: tag('Music'), target: tag('Classical'), type: 'broader', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p5_classical_score', source: tag('Classical'), target: tag('Score'), type: 'related', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p5_score_file', source: tag('Score'), target: file(MIXED_FILE_PATH), type: 'references', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p5_file_directory', source: file(MIXED_FILE_PATH), target: directory(MIXED_DIRECTORY_PATH), type: 'part-of', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p5_directory_archive', source: directory(MIXED_DIRECTORY_PATH), target: tag('Archive'), type: 'depends-on', createdAt: stamp, updatedAt: stamp },
  ];
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, { version: 2, relations });
  return { fixtureRoot: fs.realpathSync(fixtureRoot), sidecarDirectory, wrelPath, relations, isolated: true };
}

function createRelationsBulkFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'relations-bulk-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'bulk.txt'), 'P7 isolated bulk relationship fixture\n', 'utf8');
  const tag = (value) => ({ kind: 'tag', tag: value });
  const file = (value) => ({ kind: 'file', path: value });
  const directory = (value) => ({ kind: 'directory', path: value });
  const bulkTag = (index) => `Bulk ${String(index).padStart(3, '0')}`;
  const types = ['related', 'broader', 'references', 'part-of', 'depends-on'];
  const relations = [];
  const stamp = (index) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  for (let index = 0; index < 234; index += 1) {
    relations.push({
      id: `bulk-rel-${String(index).padStart(3, '0')}`,
      source: tag(bulkTag(index)),
      target: tag(bulkTag((index + 1) % 234)),
      type: types[index % types.length],
      createdAt: stamp(index),
      updatedAt: stamp(index),
    });
  }
  relations.push(
    { id: 'bulk-rel-234', source: tag('Keep Missing Tag'), target: file('missing/keep-file.txt'), type: 'references', createdAt: stamp(234), updatedAt: stamp(234) },
    { id: 'bulk-rel-235', source: file('missing/keep-file.txt'), target: directory('missing/keep-directory'), type: 'part-of', createdAt: stamp(235), updatedAt: stamp(235) },
    { id: 'bulk-rel-236', source: directory('missing/keep-directory'), target: tag('Keep Missing Tag'), type: 'depends-on', createdAt: stamp(236), updatedAt: stamp(236) },
    { id: 'bulk-rel-237', source: tag(bulkTag(10)), target: file('missing/selected-file.txt'), type: 'related', createdAt: stamp(237), updatedAt: stamp(237) },
    { id: 'bulk-rel-238', source: file('missing/selected-source.txt'), target: tag(bulkTag(20)), type: 'references', createdAt: stamp(238), updatedAt: stamp(238) },
    { id: 'bulk-rel-239', source: directory('missing/keep-folder'), target: tag('Keep Missing Tag'), type: 'broader', createdAt: stamp(239), updatedAt: stamp(239) }
  );
  assert.equal(relations.length, 240);
  const bulkMatches = relations.filter((relation) => [relation.source, relation.target].some((endpoint) => endpoint.kind === 'tag' && endpoint.tag.includes('Bulk')));
  assert.equal(bulkMatches.length, 236, 'the full-text filter must leave exactly four unselected missing-endpoint statements');
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, { version: 2, relations });
  writeJson(path.join(sidecarDirectory, 'wsd.json'), {
    version: 1,
    files: {
      'bulk.txt': {
        tags: [
          ...Array.from({ length: 234 }, (_, index) => bulkTag(index)),
          'Keep Missing Tag',
          'Single Source',
          'Single Target',
          'Edited Target',
        ],
        description: '',
      },
    },
  });
  return {
    fixtureRoot: fs.realpathSync(fixtureRoot),
    sidecarDirectory,
    wrelPath,
    relations,
    bulkMatches,
    preservedMissingIds: ['bulk-rel-234', 'bulk-rel-235', 'bulk-rel-236', 'bulk-rel-239'],
    isolated: true,
  };
}

function createMixedStressFixture(artifactDirectory) {
  const fixtureRoot = path.join(artifactDirectory, 'mixed-stress-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'root.txt'), 'mixed stress\n', 'utf8');
  const tag = (index) => `Stress ${String(index).padStart(4, '0')}`;
  const file = (index) => `missing/file-${String(index).padStart(4, '0')}.txt`;
  const directory = (index) => `missing/folder-${String(index).padStart(4, '0')}`;
  const relations = [];
  for (let index = 0; index < 1200; index += 1) {
    const base = index % 400;
    const cycle = Math.floor(index / 400);
    relations.push(
      {
        id: `mixed-stress-${String(index * 3).padStart(6, '0')}`,
        source: { kind: 'tag', tag: tag(base) },
        target: { kind: 'file', path: file((base + cycle) % 400) },
        type: 'references',
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: `mixed-stress-${String(index * 3 + 1).padStart(6, '0')}`,
        source: { kind: 'file', path: file(base) },
        target: { kind: 'directory', path: directory((base + cycle) % 400) },
        type: 'part-of',
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: `mixed-stress-${String(index * 3 + 2).padStart(6, '0')}`,
        source: { kind: 'directory', path: directory(base) },
        target: { kind: 'tag', tag: tag((base + cycle + 1) % 400) },
        type: 'broader',
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      }
    );
  }
  const endpoints = new Set();
  for (const relation of relations) {
    for (const endpoint of [relation.source, relation.target]) {
      endpoints.add(endpoint.kind === 'tag' ? `tag:${endpoint.tag}` : `${endpoint.kind}:${endpoint.path}`);
    }
  }
  assert.equal(endpoints.size, 1200, 'mixed fixture must contain exactly 1200 endpoints');
  assert.equal(relations.length, 3600, 'mixed fixture must contain exactly 3600 relations');
  writeJson(path.join(sidecarDirectory, 'wsd.json'), {
    version: 1,
    files: { 'root.txt': { tags: Array.from({ length: 400 }, (_, index) => tag(index)), description: '' } },
  });
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, { version: 2, relations });
  return { fixtureRoot: fs.realpathSync(fixtureRoot), wrelPath, endpointCount: endpoints.size, edgeCount: relations.length, isolated: true };
}

function createExploreFixtures(artifactDirectory) {
  const sourceRoot = path.join(artifactDirectory, '..', 'knowledge-graph-gui-vc1Tuc', 'mixed-fixture');
  const sourceWrel = path.join(artifactDirectory, '..', 'knowledge-graph-gui-vc1Tuc', 'capture', 'mixed-wrel-11-dark-wide-read-only.json');
  const fixtureRoot = path.join(artifactDirectory, 'explore-fixture');
  const sidecarDirectory = path.join(fixtureRoot, '.whale');
  assertWithin(artifactDirectory, fixtureRoot);
  for (const directory of ['assets', MIXED_DIRECTORY_PATH, 'empty-classical']) {
    fs.mkdirSync(path.join(fixtureRoot, directory), { recursive: true });
  }
  fs.mkdirSync(sidecarDirectory, { recursive: true });
  fs.copyFileSync(path.join(sourceRoot, 'music.txt'), path.join(fixtureRoot, 'music.txt'));
  fs.copyFileSync(path.join(sourceRoot, MIXED_RENAMED_FILE_PATH), path.join(fixtureRoot, MIXED_RENAMED_FILE_PATH));
  fs.writeFileSync(path.join(fixtureRoot, MIXED_DIRECTORY_PATH, 'nested.txt'), 'loaded after entering the directory\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, MIXED_DIRECTORY_PATH, 'not-loaded.txt'), 'must not appear before this directory is loaded\n', 'utf8');
  fs.writeFileSync(path.join(fixtureRoot, 'empty-classical', 'outside.txt'), 'not a descendant of classical\n', 'utf8');
  fs.copyFileSync(path.join(sourceRoot, '.whale', 'wsd.json'), path.join(sidecarDirectory, 'wsd.json'));
  fs.copyFileSync(path.join(sourceRoot, '.whale', 'wsm.json'), path.join(sidecarDirectory, 'wsm.json'));
  const reused = JSON.parse(fs.readFileSync(sourceWrel, 'utf8'));
  const wanted = new Set(['rel_mixed_v1_legacy_001', 'rel_47ef45b6-5210-4d62-b0d7-6bf10bdd50ff', 'rel_2bd5c010-fa8f-43ab-bf50-15b36f3a8a6f']);
  const relations = reused.relations.filter((relation) => wanted.has(relation.id));
  assert.equal(relations.length, 3, 'P3 final mixed relations must be reused verbatim');
  const stamp = '2026-03-01T00:00:00.000Z';
  const tag = (value) => ({ kind: 'tag', tag: value });
  const file = (value) => ({ kind: 'file', path: value });
  const directory = (value) => ({ kind: 'directory', path: value });
  relations.push(
    { id: 'rel_p4_score_classical', source: tag('Score'), target: tag('Classical'), type: 'references', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p4_score_file', source: tag('Score'), target: file(MIXED_RENAMED_FILE_PATH), type: 'related', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p4_music_missing', source: tag('Music'), target: file('assets/missing.txt'), type: 'references', createdAt: stamp, updatedAt: stamp },
    { id: 'rel_p4_directory_archive', source: directory(MIXED_DIRECTORY_PATH), target: tag('Archive'), type: 'references', createdAt: stamp, updatedAt: stamp }
  );
  const wrelPath = path.join(sidecarDirectory, 'wrel.json');
  writeJson(wrelPath, { version: 2, relations });

  const longRoot = path.join(artifactDirectory, 'explore-long-path-fixture');
  const longSidecar = path.join(longRoot, '.whale');
  fs.mkdirSync(longSidecar, { recursive: true });
  const longRelations = [];
  const longFiles = {};
  for (let index = 0; index < 102; index += 1) {
    const name = `Chain ${String(index).padStart(3, '0')}`;
    longFiles[`${name}.txt`] = { tags: [name], description: '' };
    if (index < 101) {
      longRelations.push({
        id: `rel_p4_chain_${String(index).padStart(3, '0')}`,
        source: tag(name),
        target: tag(`Chain ${String(index + 1).padStart(3, '0')}`),
        type: 'depends-on',
        createdAt: stamp,
        updatedAt: stamp,
      });
    }
  }
  writeJson(path.join(longSidecar, 'wsd.json'), { version: 1, files: longFiles });
  writeJson(path.join(longSidecar, 'wsm.json'), { perspective: 'knowledge-graph' });
  const longWrelPath = path.join(longSidecar, 'wrel.json');
  writeJson(longWrelPath, { version: 2, relations: longRelations });
  return {
    explore: { fixtureRoot: fs.realpathSync(fixtureRoot), wrelPath, sourceWrel, isolated: true },
    longPath: { fixtureRoot: fs.realpathSync(longRoot), wrelPath: longWrelPath, nodeCount: 102, stepCount: 101, isolated: true },
  };
}

async function main() {
  assert.deepEqual(
    UNKNOWN_ARGS,
    [],
    `Unknown arguments: ${UNKNOWN_ARGS.join(', ')}`
  );
  assert.equal(
    [BASELINE, STRESS, DEPTH_REAL, STRESS_MATRIX, P1_ACCEPTANCE, VIEWPORT_REAL, STRESS_FULL_1000, SEMANTIC_ACCEPTANCE, MIXED_ACCEPTANCE, EXPLORE_ACCEPTANCE, SAVED_VIEWS_ACCEPTANCE, RELATIONS_BULK_ACCEPTANCE].filter(Boolean).length <= 1,
    true,
    '--baseline, --stress, --depth-real, --stress-matrix, --p1-acceptance, --p1-synthetic-only, --viewport-real, --stress-full-1000, --semantic-acceptance, --semantic-stress-only, --mixed-acceptance, --mixed-stress-only, --explore-acceptance, --saved-views-acceptance, and --relations-bulk-acceptance are mutually exclusive'
  );
  assert.equal(
    P1_REAL_ACCEPTANCE && P1_SYNTHETIC_ONLY,
    false,
    '--p1-acceptance and --p1-synthetic-only are mutually exclusive'
  );
  assert.ok(
    fs.existsSync(MAIN),
    `Current production build is missing: ${MAIN}. Build it separately; this check never builds the project.`
  );
  assert.ok(
    typeof ELECTRON === 'string' && fs.existsSync(ELECTRON),
    `The repository Electron executable is missing: ${ELECTRON}`
  );

  const artifacts = path.join(ROOT, 'artifacts');
  fs.mkdirSync(artifacts, { recursive: true });
  const artifactDirectory = fs.mkdtempSync(
    path.join(artifacts, 'knowledge-graph-gui-')
  );
  const captureDirectory = path.join(artifactDirectory, 'capture');
  const runtimeDirectory = path.join(artifactDirectory, 'profile');
  const temporaryDirectory = path.join(artifactDirectory, 'temp');
  for (const directory of [
    captureDirectory,
    runtimeDirectory,
    temporaryDirectory,
  ]) {
    assertWithin(artifactDirectory, directory);
    fs.mkdirSync(directory, { recursive: true });
  }
  if (USES_REAL_ROOT) {
    assert.ok(
      fs.existsSync(REAL_TEST_ROOT) && fs.statSync(REAL_TEST_ROOT).isDirectory(),
      `The requested real Test directory is missing: ${REAL_TEST_ROOT}`
    );
  }
  const fixture = USES_REAL_ROOT
    ? {
        fixtureRoot: fs.realpathSync(REAL_TEST_ROOT),
        sidecarPath: path.join(REAL_TEST_ROOT, '.whale', 'wsd.json'),
        realData: true,
        writePolicy: REAL_GRAPH_WRITE_AUTHORIZED
          ? 'temporary graph/list perspective UI writes authorized; mandatory list cleanup; tags/files untouched'
          : 'read-only; no fixture or sidecar is created or modified',
      }
    : createFixture(artifactDirectory, STRESS || STRESS_MATRIX || STRESS_FULL_1000);
  // Full P1 starts on real Test; synthetic-only starts on the first fixture.
  // Both then add this second disposable location through the real Add
  // Location dialog. Every root passes normal main-process validation and
  // allowed-root handling; only synthetic sidecars are ours.
  const p1SyntheticFixture = P1_ACCEPTANCE
    ? createFixture(artifactDirectory, true)
    : null;
  const semanticFixture = SEMANTIC_ACCEPTANCE
    ? createSemanticFixture(artifactDirectory)
    : null;
  const semanticStressFixture = SEMANTIC_ACCEPTANCE
    ? createSemanticStressFixture(artifactDirectory)
    : null;
  const mixedFixture = MIXED_ACCEPTANCE ? createMixedFixture(artifactDirectory) : null;
  const mixedStressFixture = MIXED_ACCEPTANCE ? createMixedStressFixture(artifactDirectory) : null;
  const exploreFixtures = EXPLORE_ACCEPTANCE ? createExploreFixtures(artifactDirectory) : null;
  const exploreFixture = exploreFixtures?.explore ?? null;
  const exploreLongFixture = exploreFixtures?.longPath ?? null;
  const exploreStressFixture = EXPLORE_ACCEPTANCE ? createMixedStressFixture(artifactDirectory) : null;
  const savedViewsFixture = SAVED_VIEWS_ACCEPTANCE ? createSavedViewsFixture(artifactDirectory) : null;
  const relationsBulkFixture = RELATIONS_BULK_ACCEPTANCE ? createRelationsBulkFixture(artifactDirectory) : null;
  const realTreeBefore = SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE || EXPLORE_ACCEPTANCE || SAVED_VIEWS_ACCEPTANCE || RELATIONS_BULK_ACCEPTANCE ? treeFingerprint(REAL_TEST_ROOT) : null;
  const resultPath = path.join(captureDirectory, 'result.json');
  const result = {
    schemaVersion: 1,
    mode: RELATIONS_BULK_ACCEPTANCE
      ? 'relations-bulk-acceptance'
      : SAVED_VIEWS_ACCEPTANCE
      ? 'saved-views-acceptance'
      : EXPLORE_ACCEPTANCE
      ? 'explore-acceptance'
      : MIXED_STRESS_ONLY
      ? 'mixed-stress-only'
      : MIXED_ACCEPTANCE
      ? 'mixed-acceptance'
      : SEMANTIC_STRESS_ONLY
      ? 'semantic-stress-only'
      : SEMANTIC_ACCEPTANCE
      ? 'semantic-acceptance'
      : STRESS_FULL_1000
      ? 'stress-full-1000'
      : VIEWPORT_REAL
      ? 'viewport-real'
      : P1_ACCEPTANCE
      ? P1_SYNTHETIC_ONLY
        ? 'p1-synthetic-only'
        : 'p1-acceptance'
      : DEPTH_REAL
        ? 'depth-real'
      : STRESS_MATRIX
        ? 'stress-matrix'
        : STRESS
          ? 'stress'
          : BASELINE
            ? 'baseline'
            : 'full',
    status: 'running',
    startedAt: new Date().toISOString(),
    main: MAIN,
    buildFingerprint: fileFingerprint(MAIN),
    electron: ELECTRON,
    artifactDirectory,
    resultPath,
    fixture,
    syntheticFixture: p1SyntheticFixture,
    semanticFixture,
    semanticStressFixture,
    mixedFixture,
    mixedStressFixture,
    exploreFixture,
    exploreLongFixture,
    exploreStressFixture,
    savedViewsFixture,
    relationsBulkFixture,
    uiIssues: [],
    steps: [],
    captures: [],
    diagnostics: {
      pageErrors: [],
      consoleWarnings: [],
      consoleErrors: [],
      requestFailures: [],
    },
  };
  const protectedRealFiles = USES_REAL_ROOT
    ? {
        wsd: fixture.sidecarPath,
        wsm: path.join(fixture.fixtureRoot, '.whale', 'wsm.json'),
        ...(SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE || EXPLORE_ACCEPTANCE || SAVED_VIEWS_ACCEPTANCE || RELATIONS_BULK_ACCEPTANCE
          ? { wrel: path.join(fixture.fixtureRoot, '.whale', 'wrel.json') }
          : {}),
      }
    : null;
  const protectedRealBefore = protectedRealFiles
    ? Object.fromEntries(
        Object.entries(protectedRealFiles).map(([key, filePath]) => [key, fileFingerprint(filePath)])
      )
    : null;
  // P1 may perform an explicit, lead-authorized UI cleanup after all real
  // interactions. Any other real Test wsd/wsm change remains a hard failure.
  let protectedRealExpectedAfter = protectedRealBefore;
  if (protectedRealFiles) {
    result.realDataProtection = {
      policy: 'read-only; use existing graph perspective, never invoke folderMeta:write',
      files: protectedRealFiles,
      before: protectedRealBefore,
      ...(realTreeBefore ? { treeBefore: realTreeBefore } : {}),
    };
  }
  const saveResult = () => writeJson(resultPath, result);
  saveResult();

  const env = {
    ...process.env,
    APPDATA: runtimeDirectory,
    LOCALAPPDATA: runtimeDirectory,
    TEMP: temporaryDirectory,
    TMP: temporaryDirectory,
    ELECTRON_ENABLE_LOGGING: '1',
  };
  // A spawned Electron must never degrade into a plain Node process.
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  }
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  const inspectionIpcLog = MIXED_ACCEPTANCE ? path.join(captureDirectory, 'mixed-inspection-ipc.json') : null;
  if (MIXED_ACCEPTANCE) fs.writeFileSync(inspectionIpcLog, '[]\n', 'utf8');

  let app;
  let page;
  let lastCaptureName = null;
  let defaultGraphState;

  const diagnosticCounts = () => ({
    pageErrors: result.diagnostics.pageErrors.length,
    consoleWarnings: result.diagnostics.consoleWarnings.length,
    consoleErrors: result.diagnostics.consoleErrors.length,
    requestFailures: result.diagnostics.requestFailures.length,
  });

  const capture = async (name) => {
    assert.ok(page, 'Cannot capture before the renderer exists');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))
        )
    );
    const fileName = `${name.replace(/[^a-zA-Z0-9._-]/g, '-')}.png`;
    const screenshotPath = path.join(captureDirectory, fileName);
    assertWithin(captureDirectory, screenshotPath);
    await page.screenshot({
      path: screenshotPath,
      fullPage: false,
      animations: 'disabled',
    });
    const metadata = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        viewport: { width: innerWidth, height: innerHeight },
        bodyScrollWidth: document.body.scrollWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
        activeElement: active
          ? {
              tag: active.tagName,
              testId: active.getAttribute('data-testid'),
              role: active.getAttribute('role'),
              ariaLabel: active.getAttribute('aria-label'),
            }
          : null,
      };
    });
    const record = {
      name,
      file: fileName,
      path: screenshotPath,
      ...metadata,
      diagnostics: diagnosticCounts(),
    };
    result.captures.push(record);
    lastCaptureName = name;
    saveResult();
    return record;
  };

  const step = async (name, run) => {
    const startedAt = Date.now();
    const record = { name, status: 'running', startedAt: new Date().toISOString() };
    result.steps.push(record);
    saveResult();
    try {
      const details = await withTimeout(run(), STEP_TIMEOUT, name);
      record.status = 'passed';
      record.details = details ?? null;
      record.durationMs = Date.now() - startedAt;
      saveResult();
      return details;
    } catch (error) {
      record.status = 'failed';
      record.error = error.stack || String(error);
      record.durationMs = Date.now() - startedAt;
      if (page) {
        try {
          record.failureCapture = await capture(`FAIL-${name}`);
        } catch (captureError) {
          record.failureCaptureError =
            captureError.stack || String(captureError);
        }
      }
      saveResult();
      throw error;
    }
  };

  const setContentSize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error('No Electron BrowserWindow to resize');
      window.setContentSize(size.width, size.height);
    }, { width, height });
    const actual = await poll(
      async () => {
        const actual = await page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
        }));
        // Match the existing packaged regression: a platform minimum window
        // height can make the actual renderer taller than requested.
        return Math.abs(actual.width - width) <= 1 && actual.height >= height
          ? actual
          : null;
      },
      5_000,
      `renderer resize to ${width}x${height}`
    );
    // The graph deliberately debounces force-layout refits by 180 ms. Capture
    // only after that real UI work has settled, not at the first resized frame.
    await delay(600);
    return actual;
  };

  const selectView = async (label) => {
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
        return first.overflow === second.overflow && first.list === second.list;
      },
      5_000,
      'stable file-list view switcher'
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const toggleValue = label === 'Knowledge graph' ? 'knowledge-graph' : label === 'List view' ? 'list' : null;
      const inline = toggleValue
        ? page.locator(`button[value="${toggleValue}"]`)
        : page.getByRole('button', { name: label, exact: true });
      if ((await inline.count()) > 0) {
        try {
          await inline.first().click({ timeout: 3_000 });
          return 'inline-toggle';
        } catch {
          // The header may fold between resolving and clicking; retry below.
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
          // A resize can close the overflow menu; retry with fresh locators.
        }
      }
    }
    throw new Error(`Could not select the "${label}" view after 3 attempts`);
  };

  let activeLocationIsReal = USES_REAL_ROOT;
  const openKnowledgeGraph = async () => {
    const view = page.getByTestId('knowledge-graph-view');
    const alreadyOpen = (await view.count()) === 1 && (await view.isVisible());
    // Selecting a perspective persists .whale/wsm.json. Depth-only real Test
    // is strictly read-only. P1 real acceptance has explicit temporary UI
    // permission and restores List view in its mandatory cleanup; all other
    // locations are disposable fixtures.
    // The read-only route relies on a precondition this harness must not
    // establish itself: the real Test location already has to be on the
    // Knowledge graph perspective. --p1-acceptance and --viewport-real switch
    // it back to the list perspective when they finish, so run them after the
    // read-only modes (and never concurrently with them).
    let route = alreadyOpen
      ? 'existing knowledge-graph perspective'
      : activeLocationIsReal && !REAL_GRAPH_WRITE_AUTHORIZED
        ? 'existing read-only Test knowledge-graph perspective'
        : null;
    if (!alreadyOpen && !(activeLocationIsReal && !REAL_GRAPH_WRITE_AUTHORIZED)) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        route = await selectView('Knowledge graph');
        // Park the pointer away from the canvas so no node is hovered on open.
        await page.mouse.move(2, 2);
        try {
          await view.waitFor({ state: 'visible', timeout: 5_000 });
          break;
        } catch (error) {
          if (attempt === 2) throw error;
        }
      }
    }
    await expect(view).toHaveCount(1, { timeout: 30_000 });
    await view.waitFor({ state: 'visible', timeout: activeLocationIsReal ? 30_000 : 15_000 });
    const canvas = page.getByTestId('kg-graph-canvas');
    let state = null;
    if (await canvas.count()) {
      await canvas.waitFor({ state: 'visible', timeout: 15_000 });
      state = await waitForStableGraph();
    } else {
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 15_000 });
    }
    return { route, view, canvas, state };
  };

  const openSettings = async () => {
    const button = page.getByTestId('settings-button');
    await expect(button).toHaveCount(1);
    await button.click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toHaveCount(1);
    await dialog.waitFor({ state: 'visible' });
    return dialog;
  };

  const selectDark = async () => {
    const dialog = await openSettings();
    const group = dialog.getByRole('radiogroup', {
      name: 'Theme',
      exact: true,
    });
    await expect(group).toHaveCount(1);
    const dark = group.getByRole('radio', { name: 'Dark', exact: true });
    await expect(dark).toHaveCount(1);
    await dark.click();
    await expect(dark).toHaveAttribute('aria-checked', 'true');
    const colors = await poll(
      async () => {
        const value = await page.evaluate(() => ({
          background: getComputedStyle(document.body).backgroundColor,
          color: getComputedStyle(document.body).color,
        }));
        return value.background === 'rgb(15, 15, 16)' &&
          value.color === 'rgb(250, 250, 250)'
          ? value
          : null;
      },
      5_000,
      'Dark body colors'
    );
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    return colors;
  };

  /**
   * Filters and exploration controls live in the graph settings: the side
   * column panel on wide viewports, the gear popover on compact ones. A node
   * selection or a path result swaps the side column to its details, so make
   * the settings visible again before touching one of their controls.
   */
  const GRAPH_SETTINGS_TESTIDS = new Set([
    'kg-min-weight',
    'kg-max-tags',
    'kg-view-mode',
    'kg-hide-isolates',
    'kg-reduce-labels',
    'kg-explore-relations',
    'kg-explore-endpoints',
    'kg-explore-depth',
  ]);
  const graphSettingsPanel = () => page.getByTestId('kg-settings-panel');
  const showGraphSettings = async () => {
    if (await graphSettingsPanel().isVisible()) return 'already-visible';
    await page.getByTestId('kg-graph-settings').click();
    await graphSettingsPanel().waitFor({ state: 'visible', timeout: 10_000 });
    return 'reopened';
  };
  const closeGraphSettings = async () => {
    const panel = graphSettingsPanel();
    if (!(await panel.isVisible())) return 'already-closed';
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await panel.waitFor({ state: 'hidden', timeout: 10_000 });
    return 'closed';
  };
  /** Copy / save / export actions sit in the toolbar overflow menu. */
  const openGraphMoreMenu = async () => {
    await page.getByTestId('kg-more').click();
    const menu = page.locator('#kg-more-menu');
    await menu.waitFor({ state: 'visible', timeout: 10_000 });
    return menu;
  };

  /**
   * Include the testid root itself as well as descendants. This supports both a
   * native control carrying data-testid and an MUI wrapper carrying it.
   */
  const roleWithin = (testId, role) =>
    page.locator(
      `[data-testid="${testId}"][role="${role}"], [data-testid="${testId}"] [role="${role}"]`
    );

  const chooseComboboxOption = async (
    testId,
    searchText,
    accessibleOptionName = searchText,
    optionValue
  ) => {
    if (GRAPH_SETTINGS_TESTIDS.has(testId)) await showGraphSettings();
    const combobox = roleWithin(testId, 'combobox');
    await expect(combobox).toHaveCount(1);
    const tagName = await combobox.evaluate((element) => element.tagName);
    if (tagName === 'SELECT') {
      try {
        await combobox.selectOption({ label: searchText });
      } catch {
        await combobox.selectOption(searchText);
      }
      return 'native-select';
    }
    if (tagName === 'INPUT' || tagName === 'TEXTAREA') {
      await combobox.fill(searchText);
    } else {
      await combobox.click();
    }
    const option = optionValue === undefined
      ? page.getByRole('option', {
          name: accessibleOptionName,
          exact: typeof accessibleOptionName === 'string',
        })
      : page.locator(`[role="option"][data-value="${optionValue}"]`);
    await expect(option).toHaveCount(1);
    await option.click();
    if (tagName === 'INPUT' || tagName === 'TEXTAREA') {
      await expect(combobox).toHaveValue(searchText);
    }
    return tagName === 'INPUT' ? 'searchable-combobox' : 'popup-combobox';
  };

  const readGraphState = async () => {
    await page.waitForTimeout(500);
    const readCanvasState = () => page.getByTestId('knowledge-graph-view').evaluate((root) => {
      const canvasRoot = root.querySelector('[data-testid="kg-graph-canvas"]');
      const canvases = canvasRoot
        ? [
            ...(canvasRoot.matches('canvas')
              ? [canvasRoot]
              : canvasRoot.querySelectorAll('canvas')),
          ].map((canvas) => canvas.toDataURL('image/png'))
        : [];
      return {
        summary: (root.querySelector('[data-testid="kg-graph-summary"]')?.textContent || '')
          .replace(/\s+/g, ' ')
          .trim(),
        canvasLabel: canvasRoot ? canvasRoot.getAttribute('aria-label') : null,
        canvases,
      };
    });
    // The graph settles in phases: the force layout runs, then the view is
    // fitted to the settled coordinates and the entry animation of that last
    // render plays. A screenshot taken between phases shows an intermediate
    // state, so wait until the canvas has stopped changing (bounded).
    let state = await readCanvasState();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await page.waitForTimeout(300);
      const next = await readCanvasState();
      if (next.canvases.join('\n') === state.canvases.join('\n')) break;
      state = next;
    }
    assert.ok(state.summary, 'kg-graph-summary must be visible and non-empty');
    assert.ok(state.canvases.length > 0, 'kg-graph-canvas must contain a canvas');
    return {
      summary: state.summary,
      summaryNumbers: (state.summary.match(/\d+/g) || []).map(Number),
      canvasLabel: state.canvasLabel,
      canvasHashes: state.canvases.map((data) =>
        crypto.createHash('sha256').update(data).digest('hex')
      ),
    };
  };

  // Canvas has no per-node DOM. Keep all interactions on accessible controls,
  // but read ECharts' own option/internal layout through the existing React class
  // instance for acceptance of label budgets, visible edges, and fit bounds.
  // This is read-only; no application internals are set.
  const readChartSnapshotOnce = async () => {
    const snapshot = await page.getByTestId('kg-graph-canvas').evaluate((root) => {
      let chart;
      const elements = [root, ...root.querySelectorAll('*')];
      for (const element of elements) {
        for (const key of Object.keys(element)) {
          if (!key.startsWith('__reactFiber$')) continue;
          let fiber = element[key];
          for (let depth = 0; fiber && depth < 64 && !chart; depth += 1) {
            const instance = fiber.stateNode;
            if (instance && typeof instance.getEchartsInstance === 'function') {
              chart = instance.getEchartsInstance();
            }
            fiber = fiber.return;
          }
          if (chart) break;
        }
        if (chart) break;
      }
      if (!chart) return { available: false };
      const option = chart.getOption();
      if (!option?.series?.[0]) return { available: false };
      const series = option.series?.[0] || {};
      const seriesModel = chart.getModel().getSeriesByIndex(0);
      if (!seriesModel) return { available: false };
      const seriesData = seriesModel.getData();
      const coordinateSystem = seriesModel.coordinateSystem;
      const width = chart.getWidth();
      const height = chart.getHeight();
      const layoutPreview = [0, 1, 2].map((index) => {
        const layout = seriesData.getItemLayout(index);
        return {
          index,
          type: Object.prototype.toString.call(layout),
          isArray: Array.isArray(layout),
          raw: layout == null
            ? layout
            : Array.isArray(layout)
              ? [...layout]
              : { ...layout },
        };
      });
      const conversionPreview = [];
      const nodes = (series.data || []).map((node, index) => {
        // getOption data is an input snapshot and does not track force/circular
        // layout. GraphView stores the real position in SeriesData instead.
        const layout = seriesData.getItemLayout(index);
        const layoutX = Array.isArray(layout) ? layout[0] : layout?.x;
        const layoutY = Array.isArray(layout) ? layout[1] : layout?.y;
        const hasLayout = Number.isFinite(layoutX) && Number.isFinite(layoutY);
        const pixel = hasLayout
          ? chart.convertToPixel({ seriesIndex: 0 }, [layoutX, layoutY])
          : null;
        if (index < 2) {
          conversionPreview.push({
            index,
            input: hasLayout ? [layoutX, layoutY] : null,
            raw: pixel == null ? pixel : Array.isArray(pixel) ? [...pixel] : { ...pixel },
          });
        }
        const center = Array.isArray(pixel) && pixel.length >= 2
          ? { x: pixel[0], y: pixel[1] }
          : null;
        return {
          id: String(node.id),
          name: String(node.name ?? node.id),
          kind: node.kind,
          // Option coordinates are the fixed ones once a layout is frozen.
          fixed: node.fixed === true,
          x: typeof node.x === 'number' ? node.x : null,
          y: typeof node.y === 'number' ? node.y : null,
          symbol: node.symbol ?? null,
          path: node.path ?? null,
          missing: Boolean(node.missing),
          itemStyle: node.itemStyle ?? null,
          symbolSize: node.symbolSize ?? null,
          labelShow: node.label?.show === true,
          labelPosition: node.label?.position ?? null,
          labelDistance: node.label?.distance ?? 0,
          labelFontSize: node.label?.fontSize ?? 11,
          center,
          centerOutside:
            center !== null &&
            (center.x < 0 || center.y < 0 || center.x > width || center.y > height),
        };
      });
      return {
        available: true,
        width,
        height,
        debug: {
          optionDataCount: (series.data || []).length,
          seriesDataCount: seriesData.count(),
          layoutPreview,
          coordinateSystem: {
            exists: Boolean(coordinateSystem),
            type: coordinateSystem?.type ?? null,
          },
          conversionPreview,
          optionZoom: series.zoom ?? null,
          optionCenter: series.center ?? null,
          optionDraggable: series.draggable ?? null,
          optionLayout: series.layout ?? null,
          optionLayoutPreview: (series.data || []).slice(0, 3).map((node, index) => ({
            index,
            x: node.x,
            y: node.y,
            xType: typeof node.x,
            yType: typeof node.y,
          })),
        },
        nodes,
        edges: (series.links || []).map((edge) => ({
          id: String(edge.id),
          source: String(edge.source),
          target: String(edge.target),
          kind: edge.kind,
          relationType: edge.relationType ?? null,
          symbol: edge.symbol ?? null,
          symbolSize: edge.symbolSize ?? null,
          label: edge.label ?? null,
          emphasisLabel: edge.emphasis?.label ?? null,
          lineStyle: edge.lineStyle ?? null,
        })),
      };
    });
    if (!snapshot.available) return snapshot;
    return {
      ...snapshot,
      visibleTagLabelIds: snapshot.nodes
        .filter((node) => node.kind === 'tag' && node.labelShow)
        .map((node) => node.id),
      missingCenterIds: snapshot.nodes.filter((node) => !node.center).map((node) => node.id),
      outOfBoundsCenterIds: snapshot.nodes
        .filter((node) => node.centerOutside)
        .map((node) => node.id),
    };
  };

  const readChartSnapshot = async () => poll(
    async () => {
      const snapshot = await readChartSnapshotOnce();
      return snapshot.available ? snapshot : null;
    },
    10_000,
    'mounted ECharts option to become readable'
  );

  // Compact view of a chart snapshot for the result file: layout kind,
  // viewport, and where the node centres ended up on the canvas.
  const chartDigest = (snapshot) => {
    if (!snapshot?.available) return { available: false };
    const centres = snapshot.nodes.filter((node) => node.center).map((node) => node.center);
    const bounds = centres.length
      ? {
          minX: Math.min(...centres.map((centre) => centre.x)),
          maxX: Math.max(...centres.map((centre) => centre.x)),
          minY: Math.min(...centres.map((centre) => centre.y)),
          maxY: Math.max(...centres.map((centre) => centre.y)),
        }
      : null;
    return {
      available: true,
      width: snapshot.width,
      height: snapshot.height,
      layout: snapshot.debug.optionLayout,
      zoom: snapshot.debug.optionZoom,
      center: snapshot.debug.optionCenter,
      nodes: snapshot.nodes.length,
      edges: snapshot.edges.length,
      fixedNodes: snapshot.nodes.filter((node) => node.fixed).length,
      missingCenters: snapshot.missingCenterIds.length,
      outOfBounds: snapshot.outOfBoundsCenterIds.length,
      centreBounds: bounds,
      symbolSizes: [...new Set(snapshot.nodes.map((node) => node.symbolSize))],
      sample: snapshot.nodes.slice(0, 4).map((node) => ({
        id: node.id,
        fixed: node.fixed,
        x: node.x,
        y: node.y,
        center: node.center,
      })),
    };
  };

  const isolatedTagIds = (snapshot) => {
    const connected = new Set();
    for (const edge of snapshot.edges) {
      if (edge.kind !== 'cooccurrence') continue;
      connected.add(edge.source);
      connected.add(edge.target);
    }
    return snapshot.nodes
      .filter((node) => node.kind === 'tag' && !connected.has(node.id))
      .map((node) => node.id);
  };

  const assertAutoFit = (snapshot, label) => {
    assert.deepEqual(snapshot.missingCenterIds, [], `${label}: every node needs layout coordinates`);
    assert.deepEqual(
      snapshot.outOfBoundsCenterIds,
      [],
      [
        `${label}: auto-fit must keep every node center inside ${snapshot.width}x${snapshot.height}`,
        `viewport zoom=${JSON.stringify(snapshot.debug.optionZoom)} center=${JSON.stringify(snapshot.debug.optionCenter)}`,
        ...snapshot.nodes
          .filter((node) => node.centerOutside)
          .map((node) => `${node.id}@${JSON.stringify(node.center)}`),
      ].join('; ')
    );
  };

  // Force layout continues after React has settled. Wait for a genuinely still
  // canvas before using pixels to prove that activeTag did not rebuild nodes.
  const waitForStableGraph = async () =>
    poll(
      async () => {
        const first = await readGraphState();
        const second = await readGraphState();
        return JSON.stringify(first) === JSON.stringify(second) ? second : null;
      },
      15_000,
      'knowledge-graph force layout to become visually stable'
    );

  const setNumericControl = async (testId, value) => {
    if (GRAPH_SETTINGS_TESTIDS.has(testId)) await showGraphSettings();
    const text = String(value);
    const native = page.locator(
      `[data-testid="${testId}"] input:not([type="hidden"]):not([aria-hidden="true"]), input[data-testid="${testId}"], select[data-testid="${testId}"]`
    );
    if ((await native.count()) === 1) {
      const tagName = await native.evaluate((element) => element.tagName);
      if (tagName === 'SELECT') {
        try {
          await native.selectOption({ label: text });
        } catch {
          await native.selectOption(text);
        }
      } else {
        await native.fill(text);
        await native.press('Tab');
      }
      return tagName === 'SELECT' ? 'native-select' : 'numeric-input';
    }
    // MUI Select renders numeric values on role=option. Selecting by that
    // value keeps the check independent of the changing localized label.
    return chooseComboboxOption(testId, text, text, String(value));
  };

  const assertFixtureRows = async (expected) => {
    const list = page.getByTestId('view-list');
    await expect(list).toHaveCount(1);
    await list.waitFor({ state: 'visible' });
    const observed = [];
    for (const entry of FIXTURE_FILES) {
      const row = list.getByTitle(entry.name, { exact: true });
      if (expected.includes(entry.name)) {
        await row.waitFor({ state: 'visible', timeout: 10_000 });
        await expect(row).toHaveCount(1);
        observed.push(entry.name);
      } else {
        assert.equal(
          await row.count(),
          0,
          `${entry.name} must be filtered out of the ordinary file list`
        );
      }
    }
    return observed;
  };

  const readEntryCountsThroughBridge = async (depth) => {
    // This is a read-only count probe through the same isolated preload bridge
    // as DirectoryContentContextProvider. It runs AFTER the UI timing/capture,
    // so a second cached scan cannot inflate or hide the measured UI load.
    const counts = await page.evaluate(
      async ({ rootPath, currentDepth }) => {
        if (!window.whale) throw new Error('window.whale bridge is unavailable');
        const raw =
          currentDepth === 1
            ? await window.whale.listDirectory(rootPath)
            : await window.whale.listDirectoryRecursive(rootPath, {
                maxDepth: currentDepth,
              });
        const visible = raw.filter((entry) => {
          const relative = entry.path.slice(rootPath.length);
          return relative
            .split(/[\\/]+/)
            .filter(Boolean)
            .every((segment) => segment !== '.whale' && !segment.startsWith('.'));
        });
        const listRoot = document.querySelector('[data-testid="view-list"]');
        return {
          source: 'window.whale read-only IPC after UI capture',
          rawEntries: raw.length,
          files: visible.filter((entry) => !entry.isDirectory).length,
          directories: visible.filter((entry) => entry.isDirectory).length,
          total: visible.length,
          hitRecursiveCap: currentDepth > 1 && raw.length >= 10_000,
          renderedFileListRows: listRoot
            ? listRoot.querySelectorAll('.MuiListItemButton-root[title]').length
            : 0,
          renderedTreeRows: document.querySelectorAll('[data-tree-row="true"]').length,
        };
      },
      { rootPath: fixture.fixtureRoot, currentDepth: depth }
    );
    return counts;
  };

  // The app under test must be running the bundle the current build produced.
  // Returns the loaded script URL for the result record.
  const assertCurrentRendererLoaded = async (rendererFilename, label) => {
    const loadedRenderer = await page.evaluate(() => Array.from(document.scripts)
      .map((script) => script.src)
      .find((name) => /main\.[a-f0-9]+\.js(?:$|\?)/.test(name)) ?? null);
    assert.ok(loadedRenderer && loadedRenderer.includes(rendererFilename), `${label} must load the current renderer build ${rendererFilename}, got ${loadedRenderer}`);
    return loadedRenderer;
  };

  const runRealDepthBaseline = async ({ p1 = false } = {}) => {
    await setContentSize(1440, 900);
    await openKnowledgeGraph();
    const depthLabel = page.getByText('Depth', { exact: true });
    await expect(depthLabel).toHaveCount(1);
    // MUI Slider exposes a native input[type=range], hence role=slider. The
    // visible "Depth" label is asserted separately; keyboard input only.
    const slider = page.locator('input[type="range"][min="1"][max="5"]');
    await expect(slider).toHaveCount(1);
    await slider.waitFor({ state: 'visible' });
    if (p1) {
      await expect(page.getByRole('slider', { name: 'Depth', exact: true })).toHaveCount(1);
    }
    const accessibility = await slider.evaluate((element) => ({
      role: element.getAttribute('role') || 'slider (implicit input[type=range])',
      ariaLabel: element.getAttribute('aria-label'),
      ariaLabelledBy: element.getAttribute('aria-labelledby'),
      ariaValueNow: element.getAttribute('aria-valuenow'),
      ariaValueMin: element.getAttribute('aria-valuemin'),
      ariaValueMax: element.getAttribute('aria-valuemax'),
    }));
    if (!accessibility.ariaLabel && !accessibility.ariaLabelledBy) {
      result.uiIssues.push({
        control: 'Depth slider',
        issue: 'The focusable role=slider has no aria-label/aria-labelledby; only a separate visible Depth label.',
      });
    }
    result.depthBaseline = {
      root: fixture.fixtureRoot,
      realData: true,
      sidecarWritesByScript: 0,
      viewport: { width: 1440, height: 900 },
      accessibility,
      runs: [],
    };
    for (let depth = 1; depth <= 5; depth += 1) {
      await step(`${p1 ? 'p1-' : ''}real-test-depth-${depth}`, async () => {
        const startedAt = Date.now();
        await slider.focus();
        const key = depth === 1 ? 'Home' : 'ArrowRight';
        await slider.press(key);
        await poll(
          async () => Number(await slider.inputValue()) === depth,
          5_000,
          `Depth slider keyboard value ${depth}`
        );
        const keyboardValueMs = Date.now() - startedAt;
        // The real provider debounces viewDepth for exactly 200 ms. Wait past
        // that boundary, then wait for the same slider's disabled=loading to
        // clear; fast cached loads are allowed to finish before this sample.
        await delay(250);
        const loadingObservedAt250Ms = await slider.isDisabled();
        await poll(
          async () =>
            Number(await slider.inputValue()) === depth &&
            !(await slider.isDisabled()),
          120_000,
          `Depth ${depth} recursive load to finish`
        );
        const loadingFinishedMs = Date.now() - startedAt;
        // Reduced-motion graph layout intentionally defers the circular
        // fallback by up to 6 s; do not hash the previous depth's still canvas.
        let fitTimingDiagnostics;
        if (p1 && (depth === 3 || depth === 5)) {
          fitTimingDiagnostics = [];
          let elapsed = 0;
          for (const targetMs of [1_000, 3_000, 7_000]) {
            await delay(targetMs - elapsed);
            elapsed = targetMs;
            const sample = await readChartSnapshot();
            fitTimingDiagnostics.push({
              elapsedMs: targetMs,
              debug: sample.debug,
              nodeCount: sample.nodes.length,
              missingCenterIds: sample.missingCenterIds,
              outOfBoundsCenterIds: sample.outOfBoundsCenterIds,
            });
          }
          result.depthBaseline.fitTimingDiagnostics ||= {};
          result.depthBaseline.fitTimingDiagnostics[depth] = fitTimingDiagnostics;
          saveResult();
        } else {
          await delay(6_500);
        }
        const graph = await waitForStableGraph();
        const chart = p1 ? await readChartSnapshot() : null;
        if (p1) {
          assert.ok(
            !/\b0 (?:expanded )?entries\b/.test(graph.summary),
            `Depth ${depth} summary must not report false zero entries: ${graph.summary}`
          );
          assert.equal(chart.nodes.length, graph.summaryNumbers[0]);
          assert.equal(chart.edges.length, graph.summaryNumbers[1]);
          if (depth === 3 || depth === 5) {
            assertAutoFit(chart, `Depth ${depth} automatic fit`);
          }
        }
        const screenshot = await capture(
          `${p1 ? 'p1-' : ''}depth-${depth}${p1 && (depth === 3 || depth === 5) ? '-auto-fit' : ''}`
        );
        const counts = await readEntryCountsThroughBridge(depth);
        const record = {
          depth,
          key,
          debounceWaitMs: 250,
          loadingObservedAt250Ms,
          keyboardValueMs,
          loadingFinishedMs,
          settledTotalMs: Date.now() - startedAt,
          summary: graph.summary,
          summaryNumbers: graph.summaryNumbers,
          canvasHashes: graph.canvasHashes,
          chart: chart
            ? {
                nodeCount: chart.nodes.length,
                edgeCount: chart.edges.length,
                debug: chart.debug,
                visibleTagLabelIds: chart.visibleTagLabelIds,
                missingCenterIds: chart.missingCenterIds,
                outOfBoundsCenterIds: chart.outOfBoundsCenterIds,
              }
            : undefined,
          fitTimingDiagnostics,
          counts,
          screenshot: screenshot.file,
          diagnostics: diagnosticCounts(),
        };
        result.depthBaseline.runs.push(record);
        saveResult();
        return record;
      });
    }
  };

  const runStressMatrix = async () => {
    await setContentSize(1440, 900);
    await openKnowledgeGraph();
    result.stressMatrix = { levels: [80, 150, 1000], runs: [] };
    for (const level of [80, 150, 1000]) {
      await step(`stress-${level}-tags`, async () => {
        const startedAt = Date.now();
        // The production Select represents "All" with value 0; the requested
        // matrix level remains the expected 1,000 fixture tags.
        await setNumericControl('kg-max-tags', level === 1_000 ? 0 : level);
        let automatic = null;
        if (level > 120) {
          const initial = await poll(
            async () => {
              const state = await readGraphState();
              return state.summaryNumbers[0] === 5 || state.summaryNumbers[0] === level
                ? state
                : null;
            },
            30_000,
            `stress ${level} initial auto-hidden or explicitly expanded summary`
          );
          if (initial.summaryNumbers[0] === 5) {
            await expect(page.getByTestId('kg-auto-isolates')).toContainText(
              `${level - 5} isolated tags hidden`
            );
            const hide = page.getByTestId('kg-hide-isolates');
            await expect(hide).toHaveAttribute('aria-pressed', 'true');
            await delay(6_500);
            const stable = await waitForStableGraph();
            const chart = await readChartSnapshot();
            assert.equal(chart.nodes.length, 5);
            assert.equal(chart.edges.length, 7);
            assertAutoFit(chart, `stress ${level} default auto-hidden graph`);
            const screenshot = await capture(`stress-${level}-default-auto-hidden`);
            automatic = {
              summary: stable.summary,
              hiddenIsolates: level - 5,
              nodeCount: chart.nodes.length,
              edgeCount: chart.edges.length,
              screenshot: screenshot.file,
            };
            await hide.click();
            await expect(hide).toHaveAttribute('aria-pressed', 'false');
            await expect(page.getByTestId('kg-auto-isolates')).toHaveCount(0);
          }
        }
        await poll(
          async () => {
            const state = await readGraphState();
            const chart = await readChartSnapshot();
            return state.summaryNumbers[0] === level && chart.nodes.length === level;
          },
          30_000,
          `stress summary and ECharts to reach ${level} tags`
        );
        await delay(6_500);
        const rendered = await waitForStableGraph();
        const renderedChart = await readChartSnapshot();
        assert.equal(renderedChart.edges.length, 7);
        assertAutoFit(renderedChart, `stress ${level} explicit full graph`);
        const renderMs = Date.now() - startedAt;
        const screenshot = await capture(`stress-${level}-tags`);

        const selectionStartedAt = Date.now();
        await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
        const details = page.getByTestId('kg-details');
        await expect(details).toBeVisible();
        await expect(details).toContainText('x');
        const selectionMs = Date.now() - selectionStartedAt;
        await page.getByTestId('kg-reset-focus').click();
        await expect(roleWithin('kg-node-select', 'combobox')).toHaveValue('');

        const relayoutStartedAt = Date.now();
        await page.getByTestId('kg-relayout').click();
        await delay(6_500);
        const relaidOut = await waitForStableGraph();
        const relayoutMs = Date.now() - relayoutStartedAt;
        const record = {
          requestedTags: level,
          summary: rendered.summary,
          summaryNumbers: rendered.summaryNumbers,
          canvasHashes: rendered.canvasHashes,
          renderMs,
          selectionMs,
          relayoutMs,
          relaidOutCanvasHashes: relaidOut.canvasHashes,
          automatic,
          renderedChart: {
            nodeCount: renderedChart.nodes.length,
            edgeCount: renderedChart.edges.length,
            optionDataCount: renderedChart.debug.optionDataCount,
            missingCenterIds: renderedChart.missingCenterIds,
            outOfBoundsCenterIds: renderedChart.outOfBoundsCenterIds,
          },
          reducedMotionLabelVisible:
            (await page.getByTestId('kg-performance-mode').count()) > 0,
          screenshot: screenshot.file,
          diagnostics: diagnosticCounts(),
        };
        result.stressMatrix.runs.push(record);
        saveResult();
        return record;
      });
    }
  };

  const runStressFull1000 = async () => {
    const chartEvidence = (chart) => ({
      nodeCount: chart.nodes.length,
      edgeCount: chart.edges.length,
      optionDataCount: chart.debug.optionDataCount,
      seriesDataCount: chart.debug.seriesDataCount,
      optionZoom: chart.debug.optionZoom,
      optionCenter: chart.debug.optionCenter,
      optionDraggable: chart.debug.optionDraggable,
      optionLayout: chart.debug.optionLayout,
      missingCenterIds: chart.missingCenterIds,
      outOfBoundsCenterIds: chart.outOfBoundsCenterIds,
    });
    const assertFullTopology = (chart, label) => {
      assert.equal(chart.nodes.length, 1_000, `${label}: ECharts nodes`);
      assert.equal(chart.edges.length, 7, `${label}: ECharts edges`);
      assert.equal(chart.debug.optionDataCount, 1_000, `${label}: option data`);
      assert.equal(chart.debug.seriesDataCount, 1_000, `${label}: series data`);
      assert.equal(chart.debug.optionDraggable, false, `${label}: controlled AntV nodes must not be draggable`);
    };
    result.stressFull1000 = {
      interpretation: 'Extreme 1,000-node stress panorama, not the default usable graph view; report the actual layout as rendered.',
      fixtureRoot: fixture.fixtureRoot,
      isolated: true,
      rendererScripts: await page.evaluate(() =>
        Array.from(document.querySelectorAll('script[src]'))
          .map((script) => script.src)
          .filter((name) => /\/main\.[^/]+\.js(?:\?|$)/.test(name))
      ),
    };
    await step('stress-full-1000-explicit-expand-and-panorama', async () => {
      await setContentSize(1440, 900);
      await openKnowledgeGraph();
      await setNumericControl('kg-max-tags', 0);
      const autoChip = page.getByTestId('kg-auto-isolates');
      await expect(autoChip).toContainText('995 isolated tags hidden');
      const hide = page.getByTestId('kg-hide-isolates');
      await expect(hide).toHaveAttribute('aria-pressed', 'true');
      const automatic = await readChartSnapshot();
      assert.equal(automatic.nodes.length, 5);
      assert.equal(automatic.edges.length, 7);
      const beforeCapture = await capture('stress-full-1000-before-expand-auto-hidden');

      const expandStartedAt = Date.now();
      await hide.click();
      const loadingWindow = await page.evaluate(() => {
        // Zoom and fit stay in the toolbar; the export actions live in the
        // more menu and are only in the DOM while that menu is open.
        const labels = ['Smaller', 'Larger', 'Fit to view'];
        return {
          calculating: document.body.innerText.includes('Calculating ForceAtlas2 layout'),
          canvasCount: document.querySelectorAll('[data-testid="kg-graph-canvas"]').length,
          moreMenuTrigger: Boolean(document.querySelector('[data-testid="kg-more"]')),
          controls: labels.map((label) => {
            const button = Array.from(document.querySelectorAll('button')).find(
              (candidate) => candidate.getAttribute('aria-label') === label
            );
            return { label, present: Boolean(button), disabled: button?.disabled ?? null };
          }),
        };
      });
      result.stressFull1000.loadingWindow = loadingWindow;
      if (loadingWindow.calculating) {
        assert.equal(loadingWindow.canvasCount, 0, 'calculating AntV layout must not mount an empty chart');
        for (const control of loadingWindow.controls) {
          assert.ok(control.present, `${control.label}: control must exist during calculation`);
          assert.equal(control.disabled, true, `${control.label}: must be disabled during calculation`);
        }
        assert.ok(loadingWindow.moreMenuTrigger, 'more menu: trigger must exist during calculation');
      }
      saveResult();
      if (loadingWindow.calculating) {
        await openGraphMoreMenu();
        const loadingMenu = await page.evaluate(() => ({
          calculating: document.body.innerText.includes('Calculating ForceAtlas2 layout'),
          items: ['kg-copy', 'kg-save-image', 'kg-save-image-as', 'kg-export-json'].map((id) => {
            const item = document.querySelector(`[data-testid="${id}"]`);
            return {
              id,
              present: Boolean(item),
              disabled: item?.getAttribute('aria-disabled') === 'true' || item?.classList.contains('Mui-disabled') === true,
            };
          }),
        }));
        await page.keyboard.press('Escape');
        await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
        result.stressFull1000.loadingMenu = loadingMenu;
        if (loadingMenu.calculating) {
          for (const item of loadingMenu.items) {
            assert.ok(item.present, `${item.id}: menu item must exist during calculation`);
            assert.ok(item.disabled, `${item.id}: must be disabled during calculation`);
          }
        }
      }
      await expect(hide).toHaveAttribute('aria-pressed', 'false');
      await expect(autoChip).toHaveCount(0);
      const expanded = await poll(
        async () => {
          const state = await readGraphState();
          const chart = await readChartSnapshot();
          return state.summaryNumbers[0] === 1_000 && state.summaryNumbers[1] === 7 &&
            chart.nodes.length === 1_000 && chart.edges.length === 7
            ? { state, chart }
            : null;
        },
        60_000,
        'explicitly expanded 1,000-node topology'
      );
      const expandResponseMs = Date.now() - expandStartedAt;
      await delay(6_500);
      const stable = await waitForStableGraph();
      const panoramaChart = await readChartSnapshot();
      assertFullTopology(panoramaChart, 'stable unselected full panorama');
      assert.deepEqual(panoramaChart.missingCenterIds, [], 'full panorama must have all centers');
      assert.deepEqual(panoramaChart.outOfBoundsCenterIds, [], 'full panorama must fit all centers');
      await expect(roleWithin('kg-node-select', 'combobox')).toHaveValue('');
      const panoramaCapture = await capture('stress-full-1000-all-nodes-unselected');
      result.stressFull1000.automatic = chartEvidence(automatic);
      result.stressFull1000.expanded = {
        expandResponseMs,
        settledTotalMs: Date.now() - expandStartedAt,
        immediateChart: chartEvidence(expanded.chart),
        summary: stable.summary,
        summaryNumbers: stable.summaryNumbers,
        canvasHashes: stable.canvasHashes,
        chart: chartEvidence(panoramaChart),
        beforeScreenshot: beforeCapture.file,
        screenshot: panoramaCapture.file,
      };
      saveResult();

      const fitStartedAt = Date.now();
      await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
      const fitClickMs = Date.now() - fitStartedAt;
      await delay(500);
      const fitted = await readChartSnapshot();
      assertFullTopology(fitted, 'explicit full Fit');
      assert.deepEqual(fitted.missingCenterIds, []);
      assert.deepEqual(fitted.outOfBoundsCenterIds, [], 'explicit Fit must retain all 1,000 centers');
      const fitCapture = await capture('stress-full-1000-explicit-fit');
      result.stressFull1000.fit = {
        clickMs: fitClickMs,
        totalMs: Date.now() - fitStartedAt,
        chart: chartEvidence(fitted),
        screenshot: fitCapture.file,
      };
      saveResult();
      return result.stressFull1000.expanded;
    });

    await step('stress-full-1000-search-selection-and-relayout', async () => {
      const selectionStartedAt = Date.now();
      await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
      await expect(page.getByTestId('kg-details')).toContainText('Node details');
      const selectionMs = Date.now() - selectionStartedAt;
      const immediateSelected = await readChartSnapshot();
      await delay(3_000);
      const selected = await readChartSnapshot();
      assert.equal(selected.nodes.length, 5, 'search local topology node count');
      assert.equal(selected.edges.length, 4, 'search local topology edge count');
      assertAutoFit(selected, 'search local topology after scheduled auto-fit');
      const selectedCapture = await capture('stress-full-1000-search-x-response');
      result.stressFull1000.selection = {
        responseMs: selectionMs,
        settledTotalMs: Date.now() - selectionStartedAt,
        immediateChart: chartEvidence(immediateSelected),
        chart: chartEvidence(selected),
        screenshot: selectedCapture.file,
      };
      saveResult();

      await page.getByTestId('kg-reset-focus').click();
      await expect(roleWithin('kg-node-select', 'combobox')).toHaveValue('');
      await poll(
        async () => (await readChartSnapshot()).nodes.length === 1_000,
        30_000,
        'reset focus to restore all 1,000 nodes'
      );
      const relayoutStartedAt = Date.now();
      await page.getByTestId('kg-relayout').click();
      const relayoutClickMs = Date.now() - relayoutStartedAt;
      await delay(6_500);
      const stable = await waitForStableGraph();
      const relaidOut = await readChartSnapshot();
      assertFullTopology(relaidOut, 'full relayout');
      assert.deepEqual(relaidOut.missingCenterIds, []);
      assert.deepEqual(relaidOut.outOfBoundsCenterIds, []);
      const relayoutCapture = await capture('stress-full-1000-relayout');
      result.stressFull1000.relayout = {
        clickMs: relayoutClickMs,
        totalMs: Date.now() - relayoutStartedAt,
        summary: stable.summary,
        canvasHashes: stable.canvasHashes,
        chart: chartEvidence(relaidOut),
        screenshot: relayoutCapture.file,
      };
      saveResult();
      return result.stressFull1000.relayout;
    });
    await step('stress-full-1000-show-all-labels', async () => {
      // 1,000 tags start with only the five connected names; the notice hands
      // every name back in one click.
      const notice = page.getByTestId('kg-auto-labels');
      await expect(notice).toBeVisible();
      const reduced = await readChartSnapshot();
      assert.equal(reduced.visibleTagLabelIds.length, 5, 'large graph names only the connected core');
      await page.getByTestId('kg-show-all-labels').click();
      await expect(notice).toHaveCount(0);
      const all = await poll(
        async () => {
          const chart = await readChartSnapshot();
          return chart.visibleTagLabelIds.length > 5 ? chart : null;
        },
        10_000,
        '"show all names" names the isolates as well'
      );
      assert.equal(all.visibleTagLabelIds.length, 1_000, '"show all names" names every tag');
      const screenshot = await capture('stress-full-1000-show-all-labels');
      result.stressFull1000.showAllLabels = {
        reducedVisibleLabelCount: reduced.visibleTagLabelIds.length,
        allVisibleLabelCount: all.visibleTagLabelIds.length,
        screenshot: screenshot.file,
      };
      saveResult();
    });
    assert.deepEqual(
      diagnosticCounts(),
      { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
      'full 1,000-node stress acceptance requires zero diagnostics'
    );
  };

  const addP1SyntheticLocation = async () => {
    assert.ok(p1SyntheticFixture, 'P1 synthetic fixture must exist');
    await app.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [root],
      });
    }, p1SyntheticFixture.fixtureRoot);
    await page.getByRole('button', { name: 'Add Location', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
    await dialog.waitFor({ state: 'visible' });
    await dialog
      .getByRole('textbox', { name: 'Location name', exact: true })
      .fill('Knowledge Graph P1 synthetic');
    await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
    const pathInput = dialog.getByRole('textbox', { name: 'Folder path', exact: true });
    await poll(async () => (await pathInput.inputValue()) || null, 5_000, 'P1 synthetic path');
    assert.equal(await pathInput.inputValue(), p1SyntheticFixture.fixtureRoot);
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    // The first location auto-opens, but a subsequently added location does
    // not steal focus. Select it through the real Sidebar control.
    await page
      .getByRole('button', { name: /Knowledge Graph P1 synthetic/ })
      .click();
    const firstFile = page.getByTitle('A.txt', { exact: true });
    await firstFile
      .or(page.getByTestId('kg-graph-canvas'))
      .first()
      .waitFor({ state: 'visible', timeout: 30_000 });
    if ((await firstFile.count()) > 0) {
      await page.getByTitle('nested', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 });
    }
    activeLocationIsReal = false;
    return { fixtureRoot: p1SyntheticFixture.fixtureRoot, isolated: true, writes: 'fixture only' };
  };

  const restoreRealTestList = async () => {
    // Authorized data cleanup, not an acceptance assertion: restore only the
    // perspective through the production UI and preserve all other metadata.
    const cleanupBefore = await page.evaluate(
      async (root) => window.whale.readFolderMeta(root),
      fixture.fixtureRoot
    );
    const cleanupRoute = await selectView('List view');
    const cleanupAfter = await poll(
      async () => {
        const metadata = await page.evaluate(
          async (root) => window.whale.readFolderMeta(root),
          fixture.fixtureRoot
        );
        return metadata.perspective === 'list' ? metadata : null;
      },
      10_000,
      'authorized real Test list-perspective cleanup'
    );
    assert.deepEqual(
      { ...cleanupAfter, perspective: cleanupBefore.perspective },
      cleanupBefore,
      'real Test cleanup must preserve entrySize and every non-perspective field'
    );
    const cleanedDiskMeta = JSON.parse(
      fs.readFileSync(path.join(fixture.fixtureRoot, '.whale', 'wsm.json'), 'utf8')
    );
    assert.equal(cleanedDiskMeta.perspective, 'list');
    assert.equal(cleanedDiskMeta.entrySize, 160);
    const cleanupFingerprint = fileFingerprint(path.join(fixture.fixtureRoot, '.whale', 'wsm.json'));
    assert.equal(
      cleanupFingerprint.sha256,
      'e544072f28cd273a95d7ce54a720dc0049494acb5526692c74fb78a0bd769013',
      'real Test cleanup must reproduce the approved list metadata exactly'
    );
    protectedRealExpectedAfter = { ...protectedRealBefore, wsm: cleanupFingerprint };
    result.cleanup = {
      kind: 'authorized data cleanup, not an acceptance step',
      route: cleanupRoute,
      reason: 'restore the evidenced original ordinary list perspective after graph inspection',
      before: cleanupBefore,
      after: cleanupAfter,
      wsmFingerprint: cleanupFingerprint,
    };
    saveResult();
  };

  const runViewportRealRegression = async () => {
    result.viewportReal = {};
    await step('viewport-depth3-selection-resize-and-fit', async () => {
      await setContentSize(1440, 900);
      await openKnowledgeGraph();
      await chooseComboboxOption('kg-view-mode', 'Full network', 'Full network', 'full');
      const slider = page.getByRole('slider', { name: 'Depth', exact: true });
      await slider.focus();
      await slider.press('Home');
      await slider.press('ArrowRight');
      await slider.press('ArrowRight');
      await poll(
        async () => Number(await slider.inputValue()) === 3 && !(await slider.isDisabled()),
        120_000,
        'viewport real Test depth 3'
      );
      await delay(6_500);
      await waitForStableGraph();
      const before = await readChartSnapshot();
      assert.equal(before.nodes.length, 29, 'real Test Depth 3 must contain all 29 tag nodes');
      assertAutoFit(before, 'viewport Depth 3 before details resize');
      const beforeCapture = await capture('viewport-depth3-before-details');
      result.viewportReal.before = before;
      result.viewportReal.beforeScreenshot = beforeCapture.file;
      saveResult();

      const input = roleWithin('kg-node-select', 'combobox');
      await input.click();
      await input.pressSequentially('4star', { delay: 20 });
      await expect(page.getByRole('option', { name: /^4star(?:\s|$)/ })).toHaveCount(1);
      await input.press('ArrowDown');
      await input.press('Enter');
      await expect(input).toHaveValue('4star');
      await expect(page.getByTestId('kg-details')).toContainText('Node details');
      const afterSelection = await readChartSnapshot();
      assert.equal(afterSelection.width, before.width, 'wide Explore/Node details share the same canvas width');
      assert.equal(afterSelection.nodes.length, before.nodes.length);
      assertAutoFit(afterSelection, 'viewport after full-network 4star selection');
      const selectionCapture = await capture('viewport-depth3-selected-before-resize');
      result.viewportReal.afterSelection = afterSelection;
      result.viewportReal.afterSelectionScreenshot = selectionCapture.file;
      saveResult();

      // Wide layouts always show either Explore or Node details, so selecting
      // a node alone does not resize the chart. Exercise the actual ResizeObserver
      // / chartEpoch path with a real BrowserWindow content resize instead.
      await setContentSize(1280, 900);
      const afterResize = await poll(
        async () => {
          const chart = await readChartSnapshot();
          return Math.abs(chart.width - afterSelection.width) > 20 &&
            chart.nodes.length === before.nodes.length
            ? chart
            : null;
        },
        15_000,
        'real window resize to update the full-network canvas'
      );
      const resizeCapture = await capture('viewport-depth3-after-details-resize');
      result.viewportReal.afterResize = afterResize;
      result.viewportReal.afterResizeScreenshot = resizeCapture.file;
      saveResult();

      await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
      await delay(500);
      const fitted = await readChartSnapshot();
      assert.equal(fitted.nodes.length, before.nodes.length, 'fit must retain the full topology');
      assertAutoFit(fitted, 'viewport full topology after details resize and explicit fit');
      const fitCapture = await capture('viewport-depth3-after-fit');
      result.viewportReal.fitted = fitted;
      result.viewportReal.fitScreenshot = fitCapture.file;
      saveResult();
      return {
        before: { width: before.width, height: before.height, out: before.outOfBoundsCenterIds },
        afterSelection: {
          width: afterSelection.width,
          height: afterSelection.height,
          out: afterSelection.outOfBoundsCenterIds,
        },
        afterResize: {
          width: afterResize.width,
          height: afterResize.height,
          out: afterResize.outOfBoundsCenterIds,
        },
        fitted: { width: fitted.width, height: fitted.height, out: fitted.outOfBoundsCenterIds },
        screenshots: [beforeCapture.file, selectionCapture.file, resizeCapture.file, fitCapture.file],
      };
    });

    await step('viewport-zoom-buttons-preserve-center', async () => {
      const initial = await readChartSnapshot();
      const initialCenter = initial.debug.optionCenter;
      const initialZoom = initial.debug.optionZoom;
      assert.ok(
        Array.isArray(initialCenter) && initialCenter.every(Number.isFinite),
        'fitted viewport must expose a numeric ECharts center'
      );
      assert.ok(Number.isFinite(initialZoom), 'fitted viewport must expose numeric zoom');
      const assertCenter = (chart, label) => {
        const center = chart.debug.optionCenter;
        assert.ok(Array.isArray(center) && center.length === 2, `${label}: center missing`);
        assert.ok(
          center.every((value, index) => Math.abs(value - initialCenter[index]) < 1e-7),
          `${label}: center drifted from ${JSON.stringify(initialCenter)} to ${JSON.stringify(center)}`
        );
      };
      const cycles = [];
      for (let cycle = 1; cycle <= 3; cycle += 1) {
        await page.getByRole('button', { name: 'Larger', exact: true }).click();
        await delay(150);
        const zoomedIn = await readChartSnapshot();
        assertCenter(zoomedIn, `cycle ${cycle} zoom in`);
        assert.ok(zoomedIn.debug.optionZoom > initialZoom, 'zoom in must increase zoom');
        await page.getByRole('button', { name: 'Smaller', exact: true }).click();
        await delay(150);
        const zoomedOut = await readChartSnapshot();
        assertCenter(zoomedOut, `cycle ${cycle} zoom out`);
        assert.ok(
          Math.abs(zoomedOut.debug.optionZoom - initialZoom) < 1e-7,
          'zoom out must restore the pre-pair zoom without cumulative drift'
        );
        cycles.push({
          cycle,
          zoomIn: { zoom: zoomedIn.debug.optionZoom, center: zoomedIn.debug.optionCenter },
          zoomOut: { zoom: zoomedOut.debug.optionZoom, center: zoomedOut.debug.optionCenter },
        });
      }
      const finalChart = await readChartSnapshot();
      assert.deepEqual(finalChart.outOfBoundsCenterIds, [], 'zoom round trips must preserve fitted bounds');
      const screenshot = await capture('viewport-zoom-center-stable');
      result.viewportReal.zoom = { initialCenter, initialZoom, cycles, screenshot: screenshot.file };
      saveResult();
      return result.viewportReal.zoom;
    });

    await restoreRealTestList();
    assert.deepEqual(
      diagnosticCounts(),
      { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
      'focused viewport acceptance requires zero diagnostics'
    );
  };

  const selectGraphMode = async (mode) => {
    await chooseComboboxOption('kg-graph-mode', mode === 'semantic' ? 'Semantic relations' : 'Co-occurrence', undefined, mode);
    const control = roleWithin('kg-graph-mode', 'combobox');
    await expect(control).toContainText(mode === 'semantic' ? 'Semantic relations' : 'Co-occurrence');
  };

  const runExploreAcceptance = async () => {
    assert.ok(exploreFixture && exploreLongFixture && exploreStressFixture, 'explore fixtures must exist');
    result.exploreAcceptance = { renderer: null, queries: [], longPath: null, stress: null };
    const rendererFilename = currentRendererFilename();
    result.exploreAcceptance.renderer = rendererFilename;
    const waitSummary = async (nodes, relations) => {
      await page.getByTestId('kg-graph-summary')
        .getByText(`${nodes} nodes · ${relations} semantic relationships`, { exact: true })
        .waitFor({ state: 'visible', timeout: 45_000 });
    };
    const selectNode = async (kind, value) => {
      const input = page.getByTestId('kg-node-select');
      const base = kind === 'tag' ? value : path.basename(value);
      await input.fill(base);
      const option = page.getByRole('option').filter({ has: page.getByText(base, { exact: true }) });
      await expect(option).toHaveCount(1);
      await option.click();
      await expect(input).toHaveValue(base);
      await expect(page.getByTestId('kg-details')).toContainText(base);
    };
    const openSettings = async () => {
      await showGraphSettings();
      await expect(page.getByTestId('kg-explore-relations')).toBeVisible();
    };
    // Closing hands the side column back to the details / path panel it replaced.
    const closeSettings = async () => {
      await closeGraphSettings();
      await expect(page.getByTestId('kg-explore-relations')).toHaveCount(0);
    };
    const setMulti = async (testId, selected, all) => {
      await openSettings();
      const combobox = roleWithin(testId, 'combobox');
      await combobox.click();
      const listbox = page.getByRole('listbox');
      await expect(listbox).toBeVisible();
      for (const value of all) {
        const option = page.locator(`[role="option"][data-value="${value}"]`);
        await expect(option).toBeVisible();
        const isSelected = (await option.getAttribute('aria-selected')) === 'true';
        if (isSelected !== selected.includes(value)) await option.click();
      }
      await page.keyboard.press('Escape');
      await expect(listbox).toHaveCount(0);
      await closeSettings();
    };
    const setDepth = async (depth) => {
      await openSettings();
      const combobox = roleWithin('kg-explore-depth', 'combobox');
      await combobox.click();
      await page.locator(`[role="option"][data-value="${depth}"]`).click();
      await expect(combobox).toHaveText(depth === 0 ? 'Full network' : `${depth} hops`);
      await closeSettings();
    };
    const resetExplore = async () => {
      if (await page.getByTestId('kg-empty-reset-exploration').count() === 1) {
        await page.getByTestId('kg-empty-reset-exploration').click();
        return;
      }
      await openSettings();
      await page.getByTestId('kg-reset-exploration').click();
      await closeSettings();
    };
    const clearSelection = async () => {
      await page.getByTestId('kg-reset-focus').click();
      await expect(roleWithin('kg-node-select', 'combobox')).toHaveValue('');
    };
    const addLocation = async (targetFixture, name) => {
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, targetFixture.fixtureRoot);
      await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
      const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await dialog.getByRole('textbox', { name: 'Location name', exact: true }).fill(name);
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      const pathInput = dialog.getByRole('textbox', { name: 'Folder path', exact: true });
      await expect(pathInput).toHaveValue(targetFixture.fixtureRoot);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 45_000 });
      await page.getByRole('button', { name: new RegExp(name) }).click();
      activeLocationIsReal = false;
      await selectView('List view');
      await openKnowledgeGraph();
      await selectGraphMode('semantic');
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
    };
    const choosePathNode = async (testId, label) => {
      const input = page.getByTestId(testId);
      await input.click();
      await input.fill(label);
      await expect(input).toHaveValue(label);
      const option = page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) });
      await expect(option).toHaveCount(1);
      await option.click();
      await expect(input).toHaveValue(label);
    };
    const findPath = async (source, sourceKind, target, targetKind, direction) => {
      if (await page.getByTestId('kg-path-dialog').count() === 0) {
        // The button lives in the side settings panel; the column shows the
        // details / previous path panel after a selection or an earlier query.
        await showGraphSettings();
        await page.getByTestId('kg-find-path').click();
      }
      const dialog = page.getByTestId('kg-path-dialog');
      await expect(dialog).toBeVisible();
      await choosePathNode('kg-path-source', source);
      await choosePathNode('kg-path-target', target);
      const directionControl = page.getByTestId(direction === 'directed' ? 'kg-path-directed' : 'kg-path-undirected');
      await directionControl.click();
      await expect(directionControl).toHaveAttribute('aria-pressed', 'true');
      const startedAt = Date.now();
      await page.getByTestId('kg-path-submit').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('kg-path-panel')).toBeVisible({ timeout: 45_000 });
      const elapsedMs = Date.now() - startedAt;
      result.exploreAcceptance.queries.push({ source, target, direction, elapsedMs });
      saveResult();
      return elapsedMs;
    };
    const showRelated = async () => {
      const toggle = page.getByTestId('kg-related-entries-toggle');
      await expect(toggle).toBeEnabled();
      if (await page.getByTestId('kg-related-entry-list').count() === 0) await toggle.click();
      const list = page.getByTestId('kg-related-entry-list');
      await expect(list).toBeVisible();
      return list;
    };

    await step('explore-add-p3-derived-isolated-fixture', async () => {
      await assertCurrentRendererLoaded(rendererFilename, 'P4');
      await setContentSize(1440, 900);
      await addLocation(exploreFixture, 'P4 explore mixed');
      await waitSummary(7, 7);
      const screenshot = await capture('explore-01-full-seven-nodes-seven-edges');
      return { sourceWrel: exploreFixture.sourceWrel, screenshot: screenshot.file };
    });

    await step('explore-five-relation-multiselect-filters', async () => {
      const types = ['broader', 'depends-on', 'part-of', 'references', 'related'];
      const expectedEdges = [1, 1, 1, 3, 1];
      const evidence = [];
      for (let index = 0; index < types.length; index += 1) {
        await setMulti('kg-explore-relations', [types[index]], types);
        await waitSummary(7, expectedEdges[index]);
        const chart = await readChartSnapshot();
        assert.equal(chart.edges.length, expectedEdges[index]);
        const screenshot = await capture(`explore-relation-${String(index + 1).padStart(2, '0')}-${types[index]}`);
        evidence.push({ type: types[index], edges: chart.edges.length, screenshot: screenshot.file });
      }
      return evidence;
    });

    await step('explore-endpoint-multiselect-empty-and-reset', async () => {
      await resetExplore();
      await waitSummary(7, 7);
      const cases = [
        { kinds: ['tag'], nodes: 4, edges: 2 },
        { kinds: ['file'], nodes: 2, edges: 0 },
        { kinds: ['directory'], nodes: 1, edges: 0 },
        { kinds: ['tag', 'file'], nodes: 6, edges: 5 },
      ];
      const evidence = [];
      for (let index = 0; index < cases.length; index += 1) {
        const item = cases[index];
        await setMulti('kg-explore-endpoints', item.kinds, ['tag', 'file', 'directory']);
        await waitSummary(item.nodes, item.edges);
        const screenshot = await capture(`explore-endpoints-${index + 1}-${item.kinds.join('-')}`);
        evidence.push({ ...item, screenshot: screenshot.file });
      }
      await setMulti('kg-explore-endpoints', [], ['tag', 'file', 'directory']);
      await page.getByText('No relationships match the current exploration filters. Reset exploration to restore the graph.', { exact: true }).waitFor({ state: 'visible' });
      await expect(page.getByTestId('kg-graph-canvas')).toHaveCount(0);
      await expect(page.getByTestId('kg-empty-create-relation')).toHaveCount(0);
      await expect(page.getByTestId('kg-empty-reset-exploration')).toBeVisible();
      const empty = await capture('explore-endpoints-05-empty-filter-empty-state');
      await resetExplore();
      await waitSummary(7, 7);
      await expect(page.getByTestId('kg-graph-canvas')).toHaveCount(1);
      const reset = await capture('explore-endpoints-06-reset-restores-full-graph');
      return { cases: evidence, empty: empty.file, reset: reset.file };
    });

    await step('explore-selected-node-depth-full-one-two-three', async () => {
      await selectNode('tag', 'Music');
      const expected = [[7, 7], [4, 3], [6, 6], [7, 7]];
      const evidence = [];
      for (let depth = 0; depth <= 3; depth += 1) {
        await setDepth(depth);
        await waitSummary(expected[depth][0], expected[depth][1]);
        const chart = await readChartSnapshot();
        assert.equal(chart.nodes.length, expected[depth][0]);
        assert.equal(chart.edges.length, expected[depth][1]);
        const screenshot = await capture(depth === 0 ? 'explore-depth-full-network' : `explore-depth-${depth}-hops`);
        evidence.push({ depth, nodes: chart.nodes.length, edges: chart.edges.length, screenshot: screenshot.file });
      }
      assert.equal(evidence[3].nodes, 7, 'outer hop must retain exactly the seven-node fixture');
      assert.equal(evidence[3].edges, 7, 'outer hop must retain exactly the seven-edge fixture');
      await clearSelection();
      await waitSummary(7, 7);
      return evidence;
    });

    await step('explore-directed-path-arrows-node-exit-and-clear', async () => {
      await findPath('Music', 'Tag', 'classical', 'Folder', 'directed');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('2 steps');
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(2);
      await expect(page.getByTestId('kg-path-node-0')).toContainText('Music');
      await expect(page.getByTestId('kg-path-node-2')).toContainText('classical');
      await waitSummary(3, 2);
      const screenshot = await capture('explore-path-01-directed-two-steps-forward-arrows');
      await page.getByTestId('kg-path-node-0').click();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await expect(page.getByTestId('kg-details')).toContainText('Music');
      await clearSelection();
      await findPath('Music', 'Tag', 'classical', 'Folder', 'directed');
      await page.getByTestId('kg-clear-path').click();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await waitSummary(7, 7);
      return { steps: 2, arrows: 'forward', nodeExit: true, clear: true, screenshot: screenshot.file };
    });

    await step('explore-reverse-directed-none-undirected-path-find-another', async () => {
      await findPath('classical', 'Folder', 'Music', 'Tag', 'directed');
      await expect(page.getByTestId('kg-path-not-found')).toBeVisible();
      await expect(page.getByTestId('kg-path-summary')).toHaveCount(0);
      const none = await capture('explore-path-02-reverse-directed-no-path');
      await page.getByTestId('kg-path-find-another').click();
      await expect(page.getByTestId('kg-path-dialog')).toBeVisible();
      await findPath('classical', 'Folder', 'Music', 'Tag', 'undirected');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('2 steps');
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="backward"]')).toHaveCount(2);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(0);
      const path = await capture('explore-path-03-undirected-reverse-two-backward-arrows');
      await page.getByTestId('kg-path-node-2').click();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await expect(page.getByTestId('kg-details')).toContainText('Music');
      await clearSelection();
      return { directed: 'none', undirectedSteps: 2, findAnother: true, screenshots: [none.file, path.file] };
    });

    await step('explore-persist-filters-depth-but-not-path-across-reload', async () => {
      await resetExplore();
      await setMulti('kg-explore-relations', ['references'], ['broader', 'depends-on', 'part-of', 'references', 'related']);
      await setMulti('kg-explore-endpoints', ['tag', 'file'], ['tag', 'file', 'directory']);
      await waitSummary(6, 2);
      await selectNode('tag', 'Music');
      await setDepth(2);
      await waitSummary(2, 1);
      await findPath('Music', 'Tag', 'missing.txt', 'File', 'directed');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('1 steps');
      const before = await capture('explore-persist-01-path-before-reload');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
      await waitSummary(6, 2);
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await expect(page.getByTestId('kg-path-dialog')).toHaveCount(0);
      await openSettings();
      await expect(roleWithin('kg-explore-relations', 'combobox')).toHaveText('1 / 5 selected');
      await expect(roleWithin('kg-explore-endpoints', 'combobox')).toHaveText('2 / 3 selected');
      await expect(roleWithin('kg-explore-depth', 'combobox')).toHaveText('2 hops');
      const after = await capture('explore-persist-02-filters-depth-survive-path-gone');
      await closeSettings();
      await resetExplore();
      await waitSummary(7, 7);
      return { before: before.file, after: after.file, filtersPersisted: true, depth: 2, pathPersisted: false };
    });

    await step('explore-missing-endpoint-and-related-tag-file-directory-active-tag', async () => {
      const renamedFile = path.basename(MIXED_RENAMED_FILE_PATH);
      await selectNode('file', 'assets/missing.txt');
      await expect(page.getByTestId('kg-details')).toContainText('The path is missing or its type no longer matches');
      await expect(page.getByTestId('kg-reveal-semantic-entry')).toBeDisabled();
      const missing = await capture('explore-related-01-missing-file-no-reveal');
      await clearSelection();

      await selectNode('tag', 'Music');
      const musicTagFilter = page.locator('[role="button"][aria-label="Music"][aria-pressed]');
      await expect(musicTagFilter).toHaveCount(1);
      await musicTagFilter.click();
      await expect(musicTagFilter).toHaveAttribute('aria-pressed', 'true');
      await waitSummary(7, 7);

      let list = await showRelated();
      await expect(list).toContainText('music.txt');
      const tagCapture = await capture('explore-related-02-tag-list-music');
      await list.getByRole('button', { name: /music\.txt/ }).click();
      let tab = page.getByRole('tab').filter({ hasText: 'music.txt' });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(page.frameLocator('iframe[title="Text Editor"]').locator('.cm-content')).toContainText('mixed root tags', { timeout: 20_000 });
      await tab.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(page.getByTestId('kg-details')).toContainText('Music');

      await musicTagFilter.click();
      await expect(musicTagFilter).toHaveAttribute('aria-pressed', 'false');
      await selectView('List view');
      await page.locator('[data-tree-row="true"]').filter({ hasText: /^assets$/ }).click();
      await expect(page.getByTestId('view-list').getByTitle(renamedFile, { exact: true })).toBeVisible();
      await openKnowledgeGraph();
      await selectNode('file', MIXED_RENAMED_FILE_PATH);
      list = await showRelated();
      await expect(list.getByRole('button').first()).toBeVisible();
      await expect(list).toContainText(renamedFile);
      const fileCapture = await capture('explore-related-03-file-list-score');
      await list.getByRole('button', { name: new RegExp(renamedFile.replace('.', '\\.')) }).click();
      tab = page.getByRole('tab').filter({ hasText: renamedFile });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await tab.getByRole('button', { name: 'Close', exact: true }).click();
      await selectView('List view');
      await page.getByRole('button', { name: 'P4 explore mixed', exact: true }).click();
      await page.locator('[data-tree-row="true"]').filter({ hasText: /^collections$/ }).click();
      await openKnowledgeGraph();

      await selectNode('directory', MIXED_DIRECTORY_PATH);
      list = await showRelated();
      await expect(list).toContainText('classical');
      await expect(list).not.toContainText('nested.txt');
      await expect(list).not.toContainText('not-loaded.txt');
      const directoryInitial = await capture('explore-related-04-directory-loaded-self-no-recursive-claim');
      await list.getByRole('button', { name: /classical/ }).click();
      await expect(page.getByTestId('view-list').getByTitle('nested.txt', { exact: true })).toBeVisible();
      await expect(page.getByTestId('view-list').getByTitle('not-loaded.txt', { exact: true })).toBeVisible();
      await expect(page.getByTestId('view-list').getByTitle('outside.txt', { exact: true })).toHaveCount(0);
      await openKnowledgeGraph();
      await selectNode('directory', MIXED_DIRECTORY_PATH);
      list = await showRelated();
      await expect(list).toContainText('nested.txt', { timeout: 15_000 });
      await expect(list).toContainText('not-loaded.txt');
      await expect(list).not.toContainText('outside.txt');
      const directoryLoaded = await capture('explore-related-05-directory-now-loaded-descendants');

      await selectView('List view');
      await page.getByRole('button', { name: 'P4 explore mixed', exact: true }).click();
      await musicTagFilter.click();
      await expect(musicTagFilter).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('view-list').getByTitle('music.txt', { exact: true })).toBeVisible();
      await expect(page.getByTestId('view-list').getByTitle('score-renamed.txt', { exact: true })).toHaveCount(0);
      await openKnowledgeGraph();
      await expect(musicTagFilter).toHaveAttribute('aria-pressed', 'true');
      const activeTag = await capture('explore-related-06-active-tag-unchanged-after-entry-clicks');
      await musicTagFilter.click();
      await expect(musicTagFilter).toHaveAttribute('aria-pressed', 'false');
      await selectGraphMode('semantic');
      return { screenshots: [missing.file, tagCapture.file, fileCapture.file, directoryInitial.file, directoryLoaded.file, activeTag.file], activeTagStayedMusic: true, directoryUsesLoadedEntries: true };
    });

    const setAppTheme = async (label) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const dialog = page.getByTestId('settings-dialog');
      await dialog.waitFor({ state: 'visible' });
      const option = dialog.getByRole('radio', { name: label, exact: true });
      await option.click();
      await expect(option).toHaveAttribute('aria-checked', 'true');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    };

    await step('explore-real-101-step-path-show-more-and-narrow-dark-scroll', async () => {
      await setContentSize(1440, 900);
      await addLocation(exploreLongFixture, 'P4 explore 101-step chain');
      await waitSummary(102, 101);
      await findPath('Chain 000', 'Tag', 'Chain 101', 'Tag', 'directed');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('101 steps');
      await expect(page.getByTestId('kg-path-node-100')).toHaveCount(1);
      await expect(page.getByTestId('kg-path-node-101')).toHaveCount(0);
      await expect(page.getByTestId('kg-path-show-more')).toHaveText('Show remaining 1 steps');
      const initial = await capture('explore-long-01-first-100-steps-expanded');
      await page.getByTestId('kg-path-show-more').click();
      await expect(page.getByTestId('kg-path-node-101')).toHaveCount(1);
      await expect(page.getByTestId('kg-path-show-more')).toHaveCount(0);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(101);
      const expanded = await capture('explore-long-02-all-101-steps-expanded');
      await setContentSize(720, 480);
      await setAppTheme('Dark');
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 15, 16)');
      const steps = page.getByTestId('kg-path-steps');
      const metrics = await steps.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop }));
      assert.ok(metrics.scrollHeight > metrics.clientHeight, '101-step narrow overlay must have a scrollable steps list');
      assert.ok(metrics.clientHeight >= 48, `narrow overlay must show at least one full path node row, got ${metrics.clientHeight}px`);
      const bounds = await steps.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.wheel(0, 600);
      await poll(async () => (await steps.evaluate((element) => element.scrollTop)) > 0, 5_000, 'real wheel scroll in narrow path overlay');
      const narrow = await capture('explore-long-03-dark-720-path-overlay-scrolled');
      const panel = page.getByTestId('kg-path-panel');
      const outerBefore = await panel.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop }));
      if (outerBefore.scrollHeight > outerBefore.clientHeight) {
        const panelBounds = await panel.boundingBox();
        await page.mouse.move(panelBounds.x + panelBounds.width / 2, panelBounds.y + 20);
        await page.mouse.wheel(0, 600);
        await poll(async () => (await panel.evaluate((element) => element.scrollTop)) > 0, 5_000, 'real wheel scroll on narrow path overlay outer container');
      }
      const outerAfter = await panel.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop }));
      const footer = await capture('explore-long-03b-dark-720-path-footer-after-outer-scroll');
      await page.getByTestId('kg-path-find-another').click();
      await expect(page.getByTestId('kg-path-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('kg-path-dialog')).toHaveCount(0);
      result.exploreAcceptance.longPath = { nodes: 102, steps: 101, initiallyExpandedSteps: 100, showMore: 1, finalSteps: 101, scroll: metrics, outerScroll: { before: outerBefore, after: outerAfter }, findAnother: true, screenshots: [initial.file, expanded.file, narrow.file, footer.file] };

      await page.getByTestId('kg-clear-path').click();
      await setContentSize(720, 360);
      await openSettings();
      const popover = page.locator('.MuiPopover-paper');
      await expect(popover).toBeVisible();
      const popoverBounds = await popover.boundingBox();
      assert.ok(popoverBounds.x >= 0 && popoverBounds.x + popoverBounds.width <= 721, '720px Popover must fit horizontally');
      const popoverMetrics = await popover.evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop }));
      if (popoverMetrics.scrollHeight > popoverMetrics.clientHeight) {
        await page.mouse.move(popoverBounds.x + popoverBounds.width / 2, popoverBounds.y + popoverBounds.height / 2);
        await page.mouse.wheel(0, 300);
        await poll(async () => (await popover.evaluate((element) => element.scrollTop)) > 0, 5_000, 'real wheel scroll in narrow settings Popover');
      }
      const popoverCapture = await capture('explore-long-04-dark-720-settings-popover');
      await closeSettings();
      return { ...result.exploreAcceptance.longPath, popover: { bounds: popoverBounds, metrics: popoverMetrics, screenshot: popoverCapture.file } };
    });

    await step('explore-reused-stress-query-path-no-hang-and-limit-notice', async () => {
      await setContentSize(1440, 900);
      await setAppTheme('Light');
      await addLocation(exploreStressFixture, 'P4 explore mixed stress');
      await waitSummary(1000, 2988);
      const queryMs = await findPath('Stress 0000', 'Tag', 'Stress 0001', 'Tag', 'directed');
      await expect(page.getByTestId('kg-path-summary')).toBeVisible();
      assert.ok(queryMs < 60_000, `stress path query must remain responsive, got ${queryMs}ms`);
      const query = await capture('explore-stress-01-directed-query-responsive');
      await page.getByTestId('kg-clear-path').click();
      await setMulti('kg-explore-relations', ['part-of'], ['broader', 'depends-on', 'part-of', 'references', 'related']);
      await setMulti('kg-explore-endpoints', ['file', 'directory'], ['tag', 'file', 'directory']);
      const noneMs = await findPath('folder-0000', 'Folder', 'file-0000.txt', 'File', 'directed');
      await expect(page.getByTestId('kg-path-not-found')).toBeVisible();
      await expect(page.getByTestId('kg-path-panel')).toContainText('1,000-node / 3,000-relationship loading limits');
      await expect(page.getByTestId('kg-path-panel')).toContainText('filter');
      const limited = await capture('explore-stress-02-no-path-filter-and-upper-limit-notice');
      await page.getByTestId('kg-path-find-another').click();
      const undirectedMs = await findPath('folder-0000', 'Folder', 'file-0000.txt', 'File', 'undirected');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('1 steps');
      const undirected = await capture('explore-stress-03-undirected-one-step-under-cap');
      result.exploreAcceptance.stress = { queryMs, noneMs, undirectedMs, screenshots: [query.file, limited.file, undirected.file] };
      return result.exploreAcceptance.stress;
    });

    assert.deepEqual(
      diagnosticCounts(),
      { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
      'P4 explore acceptance requires zero renderer diagnostics'
    );
  };

  const runSavedViewsAcceptance = async () => {
    assert.ok(savedViewsFixture, 'saved views acceptance requires its isolated mixed fixture');
    const rendererFilename = currentRendererFilename();
    const exportDirectory = path.join(captureDirectory, 'exports');
    const importDirectory = path.join(captureDirectory, 'imports');
    fs.mkdirSync(exportDirectory, { recursive: true });
    fs.mkdirSync(importDirectory, { recursive: true });
    result.savedViewsAcceptance = {
      renderer: rendererFilename,
      exportDirectory,
      importDirectory,
      screenshots: [],
      visualReview: { status: 'pending-external-image-review', reviewedCaptures: [] },
    };
    const acceptance = result.savedViewsAcceptance;
    const fixtureWrelBefore = fileFingerprint(savedViewsFixture.wrelPath);
    const realWsd = path.join(REAL_TEST_ROOT, '.whale', 'wsd.json');
    const realWsm = path.join(REAL_TEST_ROOT, '.whale', 'wsm.json');
    const realWrel = path.join(REAL_TEST_ROOT, '.whale', 'wrel.json');
    const realProtectedBefore = new Map([realWsd, realWsm, realWrel].map((filename) => [filename, fileFingerprint(filename)]));
    const realWrelBefore = fileFingerprint(realWrel);
    const assertReadOnlyBoundaries = () => {
      assert.deepEqual(fileFingerprint(savedViewsFixture.wrelPath), fixtureWrelBefore, 'saved views/export/delete must not mutate isolated wrel.json');
      assert.deepEqual(fileFingerprint(realWrel), realWrelBefore, 'saved views acceptance must not mutate real Test wrel.json');
      for (const protectedFile of [realWsd, realWsm, realWrel]) {
        assert.deepEqual(fileFingerprint(protectedFile), realProtectedBefore.get(protectedFile), `real Test changed: ${protectedFile}`);
      }
    };
    const recordCapture = (captured) => {
      acceptance.screenshots.push(captured.file);
      saveResult();
      return captured;
    };
    const addSavedViewsLocation = async () => {
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, savedViewsFixture.fixtureRoot);
      await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
      const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await dialog.getByRole('textbox', { name: 'Location name', exact: true }).fill('P5 saved views mixed');
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: 'Folder path', exact: true })).toHaveValue(savedViewsFixture.fixtureRoot);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 45_000 });
      await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 45_000 });
      await page.getByRole('button', { name: /P5 saved views mixed/ }).click();
      activeLocationIsReal = false;
      await selectView('List view');
      await openKnowledgeGraph();
      await selectGraphMode('semantic');
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
      await waitSavedSummary(6, 5);
    };
    const reloadKnowledgeGraph = async (expectedSavedViewCount = 2) => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
      await selectGraphMode('semantic');
      await expect(page.getByTestId('kg-saved-views')).toHaveAccessibleName(`Saved views (${expectedSavedViewCount})`);
      return (await page.getByTestId('kg-graph-summary').innerText()).trim();
    };
    const openSavedViews = async () => {
      await page.getByTestId('kg-saved-views').click();
      const dialog = page.getByTestId('kgSavedViewsDialog');
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const closeSavedViews = async () => {
      const dialog = page.getByTestId('kgSavedViewsDialog');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    };
    const readSavedDocument = async (key = acceptance.storageKey) => page.evaluate((storageKey) => {
      const raw = localStorage.getItem(storageKey);
      return raw ? JSON.parse(raw) : null;
    }, key);
    const writeSavedDocument = async (document) => {
      await page.evaluate(({ key, document: value }) => localStorage.setItem(key, JSON.stringify(value)), {
        key: acceptance.storageKey,
        document,
      });
    };
    const copySavedDocument = async (name) => {
      const document = await readSavedDocument();
      const destination = path.join(captureDirectory, `${name}.json`);
      writeJson(destination, document);
      return { document, path: destination };
    };
    const writeImportFile = (name, document) => {
      const filename = path.join(importDirectory, `${name}.json`);
      assertWithin(importDirectory, filename);
      if (typeof document === 'string') fs.writeFileSync(filename, document, 'utf8');
      else writeJson(filename, document);
      return filename;
    };
    const chooseImportFile = async (filename) => {
      const input = page.getByTestId('kgImportViewsInput');
      await expect(input).toBeEnabled();
      await input.setInputFiles({ name: path.basename(filename), mimeType: 'application/json', buffer: fs.readFileSync(filename) });
    };
    const waitImportNotice = async (text) => {
      const notice = page.getByText(text, { exact: true });
      await notice.waitFor({ state: 'visible', timeout: 10_000 });
      return text;
    };
    const saveNamedView = async (name, screenshotName) => {
      const dialog = await openSavedViews();
      const input = dialog.getByTestId('kgSavedViewNameInput');
      await expect(input).toHaveValue('');
      await expect(dialog.getByTestId('kgSaveCurrentView')).toBeDisabled();
      await input.fill(name);
      await expect(dialog.getByTestId('kgSaveCurrentView')).toBeEnabled();
      await dialog.getByTestId('kgSaveCurrentView').click();
      await expect(dialog).toContainText(name);
      await expect(input).toHaveValue('');
      recordCapture(await capture(screenshotName));
      await closeSavedViews();
      const document = await readSavedDocument();
      const view = document.views.find((candidate) => candidate.name === name);
      assert.ok(view, `saved view must persist: ${name}`);
      return view;
    };
    const applySavedView = async (view, screenshotName) => {
      const dialog = await openSavedViews();
      await expect(dialog.getByTestId(`kgSavedView-${view.id}`)).toBeVisible();
      await dialog.getByTestId(`kgApplyView-${view.id}`).click();
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(150);
      if (screenshotName) recordCapture(await capture(screenshotName));
    };
    const resetExploration = async () => {
      if (await page.getByTestId('kg-empty-reset-exploration').count() === 1) {
        await page.getByTestId('kg-empty-reset-exploration').click();
      } else {
        await openSavedSettings();
        await page.getByTestId('kg-reset-exploration').click();
        await closeSavedSettings();
      }
      await openSavedSettings();
      await expect(roleWithin('kg-explore-relations', 'combobox')).toHaveText('5 / 5 selected');
      await expect(roleWithin('kg-explore-endpoints', 'combobox')).toHaveText('3 / 3 selected');
      await expect(roleWithin('kg-explore-depth', 'combobox')).toHaveText('Full network');
      await closeSavedSettings();
    };
    const openSavedSettings = async () => {
      await showGraphSettings();
      await expect(page.getByTestId('kg-explore-relations')).toBeVisible();
    };
    const closeSavedSettings = async () => {
      await closeGraphSettings();
      await expect(page.getByTestId('kg-explore-relations')).toHaveCount(0);
    };
    const setSavedFilters = async (relations, nodeKinds) => {
      for (const [testId, selected, all] of [
        ['kg-explore-relations', relations, ['broader', 'depends-on', 'part-of', 'references', 'related']],
        ['kg-explore-endpoints', nodeKinds, ['tag', 'file', 'directory']],
      ]) {
        await openSavedSettings();
        const combobox = roleWithin(testId, 'combobox');
        await combobox.click();
        const listbox = page.getByRole('listbox');
        await expect(listbox).toBeVisible();
        for (const value of all) {
          const option = page.locator(`[role="option"][data-value="${value}"]`);
          await expect(option).toBeVisible();
          const isSelected = (await option.getAttribute('aria-selected')) === 'true';
          if (isSelected !== selected.includes(value)) await option.click();
        }
        await page.keyboard.press('Escape');
        await expect(listbox).toHaveCount(0);
        await closeSavedSettings();
      }
      await page.waitForTimeout(100);
    };
    const setSavedDepth = async (depth) => {
      await openSavedSettings();
      const combobox = roleWithin('kg-explore-depth', 'combobox');
      await combobox.click();
      await page.locator(`[role="option"][data-value="${depth}"]`).click();
      await expect(combobox).toHaveText(depth === 0 ? 'Full network' : `${depth} hops`);
      await closeSavedSettings();
    };
    const assertEmptySavedFilters = async () => {
      for (const [testId, all] of [
        ['kg-explore-relations', ['broader', 'depends-on', 'part-of', 'references', 'related']],
        ['kg-explore-endpoints', ['tag', 'file', 'directory']],
      ]) {
        await openSavedSettings();
        await roleWithin(testId, 'combobox').click();
        for (const value of all) {
          await expect(page.locator(`[role="option"][data-value="${value}"]`)).toHaveAttribute('aria-selected', 'false');
        }
        await page.keyboard.press('Escape');
        await closeSavedSettings();
      }
    };
    const selectSavedNode = async (label) => {
      const input = page.getByTestId('kg-node-select');
      await input.fill(label);
      const option = page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) });
      await expect(option).toHaveCount(1);
      await option.click();
      await expect(input).toHaveValue(label);
      await expect(page.getByTestId('kg-details')).toContainText(label);
    };
    const selectMusic = async () => selectSavedNode('Music');
    const chooseSavedPathNode = async (testId, label) => {
      const input = page.getByTestId(testId);
      await input.click();
      await input.fill(label);
      await expect(input).toHaveValue(label);
      const option = page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) });
      await expect(option).toHaveCount(1);
      await option.click();
      await expect(input).toHaveValue(label);
    };
    const findSavedPath = async ({ source = 'Music', expectedSteps = 3, screenshotName = 'saved-path-01-dialog-directed-file-endpoint' } = {}) => {
      await showGraphSettings();
      await page.getByTestId('kg-find-path').click();
      const dialog = page.getByTestId('kg-path-dialog');
      await expect(dialog).toBeVisible();
      await chooseSavedPathNode('kg-path-source', source);
      await chooseSavedPathNode('kg-path-target', path.basename(MIXED_FILE_PATH));
      await page.getByTestId('kg-path-directed').click();
      await expect(page.getByTestId('kg-path-directed')).toHaveAttribute('aria-pressed', 'true');
      recordCapture(await capture(screenshotName));
      await page.getByTestId('kg-path-submit').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('kg-path-summary')).toHaveText(`${expectedSteps} steps`, { timeout: 45_000 });
    };
    const assertTheme = async (label) => {
      if (label === 'Dark') {
        await selectDark();
      } else {
        const dialog = await openSettings();
        const light = dialog.getByRole('radio', { name: 'Light', exact: true });
        await light.click();
        await expect(light).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      const colors = await page.evaluate(() => ({
        background: getComputedStyle(document.body).backgroundColor,
        foreground: getComputedStyle(document.body).color,
      }));
      if (label === 'Dark') {
        assert.deepEqual(colors, { background: 'rgb(15, 15, 16)', foreground: 'rgb(250, 250, 250)' });
      }
      return colors;
    };
    const assertNoHorizontalOverflow = async (dialogVisible = false) => {
      const metrics = await page.evaluate((checkDialog) => {
        const root = document.documentElement;
        const body = document.body;
        const paper = checkDialog ? document.querySelector('[data-testid="kgSavedViewsDialog"]') : null;
        const content = paper?.querySelector('.MuiDialogContent-root');
        const graph = document.querySelector('[data-testid="kg-graph-canvas"]');
        const rect = (element) => element ? {
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
          width: element.getBoundingClientRect().width,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        } : null;
        return {
          innerWidth,
          innerHeight,
          rootClientWidth: root.clientWidth,
          rootScrollWidth: root.scrollWidth,
          bodyClientWidth: body.clientWidth,
          bodyScrollWidth: body.scrollWidth,
          dialog: rect(paper),
          dialogContent: rect(content),
          graph: rect(graph),
        };
      }, dialogVisible);
      assert.ok(metrics.rootScrollWidth <= metrics.innerWidth + 1, `document overflows viewport: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth + 1, `body overflows viewport: ${JSON.stringify(metrics)}`);
      for (const key of dialogVisible ? ['dialog', 'dialogContent'] : ['graph']) {
        const box = metrics[key];
        assert.ok(box, `${key} must be visible for overflow inspection`);
        assert.ok(box.left >= -1 && box.right <= metrics.innerWidth + 1, `${key} escapes viewport: ${JSON.stringify(box)}`);
        assert.ok(box.scrollWidth <= box.clientWidth + 1, `${key} has horizontal overflow: ${JSON.stringify(box)}`);
      }
      return metrics;
    };
    const captureResponsive = async (name, dialogVisible) => {
      const metrics = await assertNoHorizontalOverflow(dialogVisible);
      const captured = await capture(name);
      captured.overflow = metrics;
      recordCapture(captured);
      return { file: captured.file, metrics };
    };
    const waitForNewFile = async (directory, predicate, previous = new Set()) =>
      poll(async () => {
        if (!fs.existsSync(directory)) return null;
        const candidate = fs.readdirSync(directory).find((name) => !previous.has(name) && predicate(name));
        if (!candidate) return null;
        const filename = path.join(directory, candidate);
        return fs.statSync(filename).size > 0 ? filename : null;
      }, 20_000, `new export in ${directory}`);
    const waitSavedSummary = async (nodes, relations) => {
      await page.getByTestId('kg-graph-summary')
        .getByText(`${nodes} nodes · ${relations} semantic relationships`, { exact: true })
        .waitFor({ state: 'visible', timeout: 45_000 });
    };
    const assertSemanticControls = async (relations, nodeKinds, depth) => {
      // Only leave the settings open when they already were: later steps
      // assert the details / path panel the settings would have replaced.
      const wasVisible = await graphSettingsPanel().isVisible();
      await showGraphSettings();
      await expect(roleWithin('kg-explore-relations', 'combobox')).toHaveText(`${relations} / 5 selected`);
      await expect(roleWithin('kg-explore-endpoints', 'combobox')).toHaveText(`${nodeKinds} / 3 selected`);
      await expect(roleWithin('kg-explore-depth', 'combobox')).toHaveText(depth === 0 ? 'Full network' : `${depth} hops`);
      if (!wasVisible) await closeGraphSettings();
    };
    const inspectPng = (filename, cssBounds) => {
      const bytes = fs.readFileSync(filename);
      assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG', `${filename} must be a PNG`);
      const dimensions = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      assert.ok(Math.abs(dimensions.width - Math.round(cssBounds.width * 2)) <= 2, `PNG width must use the existing 2x path: ${JSON.stringify({ dimensions, cssBounds })}`);
      assert.ok(Math.abs(dimensions.height - Math.round(cssBounds.height * 2)) <= 2, `PNG height must use the existing 2x path: ${JSON.stringify({ dimensions, cssBounds })}`);
      return { path: filename, bytes: bytes.length, dimensions, pixelRatio: 2, file: fileFingerprint(filename) };
    };

    await step('saved-views-real-launch-read-only-test-and-isolated-mixed-fixture', async () => {
      await assertCurrentRendererLoaded(rendererFilename, 'P5');
      assert.ok(activeLocationIsReal, 'P5 must begin at real Test in read-only mode');
      assert.equal(fixture.fixtureRoot, REAL_TEST_ROOT);
      const networkKeysBefore = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('whale.kg.network.') && !key.startsWith('whale.kg.network.views.')));
      recordCapture(await capture('saved-launch-01-real-test-read-only'));
      assertReadOnlyBoundaries();
      await addSavedViewsLocation();
      const networkPrefsKey = await poll(async () => page.evaluate((before) => {
        const keys = Object.keys(localStorage).filter((key) => key.startsWith('whale.kg.network.') && !key.startsWith('whale.kg.network.views.'));
        const added = keys.filter((key) => !before.includes(key));
        return added.length === 1 ? added[0] : null;
      }, networkKeysBefore), 10_000, 'current fixture network preference key');
      acceptance.storageKey = networkPrefsKey.replace('whale.kg.network.', 'whale.kg.network.views.');
      acceptance.userDataDirectory = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      acceptance.localStorageLevelDbDirectory = path.join(acceptance.userDataDirectory, 'Local Storage', 'leveldb');
      acceptance.fixtureRoot = savedViewsFixture.fixtureRoot;
      acceptance.fixtureWrelBefore = fixtureWrelBefore;
      acceptance.realWrelBefore = realWrelBefore;
      assert.equal(await readSavedDocument(), null, 'isolated location must start without saved views');
      recordCapture(await capture('saved-launch-02-isolated-semantic-graph'));
      assertReadOnlyBoundaries();
      return { storageKey: acceptance.storageKey, userDataDirectory: acceptance.userDataDirectory };
    });

    await step('saved-views-empty-list-and-empty-name-disabled', async () => {
      const dialog = await openSavedViews();
      await expect(dialog.getByText('No saved views yet', { exact: true })).toBeVisible();
      await expect(dialog.locator('[data-testid^="kgSavedView-"]')).toHaveCount(0);
      const input = dialog.getByTestId('kgSavedViewNameInput');
      const save = dialog.getByTestId('kgSaveCurrentView');
      await expect(save).toBeDisabled();
      await input.fill('First valid view');
      await expect(save).toBeEnabled();
      await input.fill('   ');
      await expect(save).toBeDisabled();
      recordCapture(await capture('saved-empty-01-list-and-name-validation'));
      await closeSavedViews();
      acceptance.emptyState = { emptyList: true, emptyNameDisabled: true, validNameEnabled: true };
      assertReadOnlyBoundaries();
    });

    await step('saved-views-create-filtered-depth-view-rename-reset-and-apply', async () => {
      await setSavedFilters(['broader', 'related'], ['tag']);
      await selectMusic();
      await setSavedDepth(2);
      await assertSemanticControls(2, 1, 2);
      const focused = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 3 && chart?.edges.length === 2 ? chart : null;
      }, 10_000, 'Music two-hop filtered network');
      assert.equal(focused.nodes.length, 3);
      recordCapture(await capture('saved-focus-01-before-save'));
      const focusView = await saveNamedView('Fieldwork focus', 'saved-focus-02-created');
      assert.equal(focusView.prefs.graphMode, 'semantic');
      assert.deepEqual([...focusView.prefs.semanticRelationTypes].sort(), ['broader', 'related']);
      assert.deepEqual([...focusView.prefs.semanticNodeKinds].sort(), ['tag']);
      assert.equal(focusView.prefs.semanticNeighborhoodDepth, 2);
      assert.deepEqual(focusView.focusNode, { kind: 'tag', tag: 'Music' });
      assert.equal(focusView.path, null);
      const dialog = await openSavedViews();
      await dialog.getByTestId(`kgRenameView-${focusView.id}`).click();
      await dialog.getByTestId('kgRenameViewInput').fill('Fieldwork focus renamed');
      await dialog.getByTestId('kgConfirmRenameView').click();
      await expect(dialog.getByTestId(`kgSavedView-${focusView.id}`)).toContainText('Fieldwork focus renamed');
      recordCapture(await capture('saved-focus-03-renamed'));
      await closeSavedViews();
      const renamed = (await readSavedDocument()).views.find((view) => view.id === focusView.id);
      assert.equal(renamed.name, 'Fieldwork focus renamed');
      await page.getByTestId('kg-reset-focus').click();
      await resetExploration();
      await waitSavedSummary(6, 5);
      recordCapture(await capture('saved-focus-04-reset'));
      await applySavedView(renamed, 'saved-focus-05-applied-after-reset');
      const restored = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 3 && chart?.edges.length === 2 ? chart : null;
      }, 10_000, 'renamed focus view restoration');
      await assertSemanticControls(2, 1, 2);
      await expect(page.getByTestId('kg-details')).toContainText('Music');
      assert.equal(await page.getByTestId('kg-path-panel').count(), 0);
      acceptance.focusView = renamed;
      assertReadOnlyBoundaries();
      return { id: renamed.id, restoredFilters: { relationTypes: ['broader', 'related'], nodeKinds: ['tag'], depth: 2 }, selected: 'Music', nodes: restored.nodes.length };
    });

    await step('saved-views-create-directed-file-path-view-reset-and-apply', async () => {
      await page.getByTestId('kg-reset-focus').click();
      await resetExploration();
      await setSavedFilters(['broader', 'related', 'references'], ['tag', 'file']);
      await findSavedPath();
      if (await page.getByTestId('kg-path-show-more').count()) await page.getByTestId('kg-path-show-more').click();
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(2);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="undirected"]')).toHaveCount(1);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="backward"]')).toHaveCount(0);
      await assertSemanticControls(3, 2, 0);
      const pathChart = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 4 && chart?.edges.length === 3 ? chart : null;
      }, 10_000, 'directed Music to score.txt path network');
      assert.equal(pathChart.nodes.length, 4);
      recordCapture(await capture('saved-path-02-result-before-save'));
      const pathView = await saveNamedView('Music to score file', 'saved-path-03-created');
      assert.equal(pathView.prefs.graphMode, 'semantic');
      assert.deepEqual([...pathView.prefs.semanticRelationTypes].sort(), ['broader', 'references', 'related']);
      assert.deepEqual([...pathView.prefs.semanticNodeKinds].sort(), ['file', 'tag']);
      assert.equal(pathView.prefs.semanticNeighborhoodDepth, 0);
      assert.equal(pathView.focusNode, null);
      assert.deepEqual(pathView.path, {
        source: { kind: 'tag', tag: 'Music' },
        target: { kind: 'file', path: MIXED_FILE_PATH },
        direction: 'directed',
      });
      await page.getByTestId('kg-reset-focus').click();
      await resetExploration();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await applySavedView(pathView, 'saved-path-04-applied-after-reset');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('3 steps', { timeout: 45_000 });
      if (await page.getByTestId('kg-path-show-more').count()) await page.getByTestId('kg-path-show-more').click();
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(2);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="undirected"]')).toHaveCount(1);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="backward"]')).toHaveCount(0);
      recordCapture(await capture('saved-path-05-expanded'));
      const applied = await readChartSnapshot();
      assert.equal(applied.nodes.length, 4);
      assert.equal(applied.edges.length, 3);
      await assertSemanticControls(3, 2, 0);
      acceptance.pathView = pathView;
      assertReadOnlyBoundaries();
      return { id: pathView.id, nodes: applied.nodes.length, edges: applied.edges.length, steps: 3 };
    });

    await step('saved-views-real-json-export-schema-disabled-state-and-png-regression', async () => {
      await app.evaluate(({ dialog }) => {
        globalThis.__p5OriginalShowSaveDialog = dialog.showSaveDialog;
        globalThis.__p5SaveDialogCalls = [];
        globalThis.__p5NextSaveDialogTarget = null;
        dialog.showSaveDialog = async (browserWindowOrOptions, maybeOptions) => {
          const options = maybeOptions ?? browserWindowOrOptions;
          const target = globalThis.__p5NextSaveDialogTarget;
          globalThis.__p5SaveDialogCalls.push({ defaultPath: options?.defaultPath ?? null, target });
          if (!target) throw new Error('P5 export isolation target was not armed');
          return { canceled: false, filePath: target };
        };
      });
      const armSaveDialog = async (target) => {
        assertWithin(exportDirectory, target);
        await app.evaluate(({ dialog: _dialog }, filename) => {
          globalThis.__p5NextSaveDialogTarget = filename;
        }, target);
      };
      const jsonPath = path.join(exportDirectory, 'semantic-path-view.json');
      await armSaveDialog(jsonPath);
      await openGraphMoreMenu();
      await expect(page.getByTestId('kg-export-json')).toBeEnabled();
      await page.getByTestId('kg-export-json').click();
      await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
      await poll(async () => fs.existsSync(jsonPath) && fs.statSync(jsonPath).size > 0, 20_000, 'real JSON save dialog export');
      await page.getByText('Graph JSON exported', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
      const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      assert.equal(exported.format, 'whale-knowledge-graph-view');
      assert.equal(exported.version, 1);
      assert.ok(!Number.isNaN(Date.parse(exported.exportedAt)), 'JSON exportedAt must be an ISO date');
      assert.equal(exported.view.graphMode, 'semantic');
      assert.deepEqual([...exported.view.semanticRelationTypes].sort(), ['broader', 'references', 'related']);
      assert.deepEqual([...exported.view.semanticNodeKinds].sort(), ['file', 'tag']);
      assert.equal(exported.view.semanticNeighborhoodDepth, 0);
      assert.equal(exported.view.focusNodeId, null);
      assert.equal(exported.network.nodes.length, 4);
      assert.equal(exported.network.edges.length, 3);
      assert.equal(exported.path.nodeIds.length, 4);
      assert.equal(exported.path.steps.length, 3);
      const exportedIds = new Set(exported.network.nodes.map((node) => node.id));
      for (const edge of exported.network.edges) {
        assert.ok(exportedIds.has(edge.source) && exportedIds.has(edge.target), 'edge endpoints must map to exported nodes');
        assert.equal(edge.kind, 'semantic');
      }
      assert.deepEqual(exported.path.steps.map((stepValue) => stepValue.direction), ['forward', 'undirected', 'forward']);
      for (const stepValue of exported.path.steps) {
        assert.ok(exportedIds.has(stepValue.from) && exportedIds.has(stepValue.to), 'path steps must map to exported nodes');
      }
      for (let index = 0; index < exported.path.nodeIds.length; index += 1) {
        assert.ok(exportedIds.has(exported.path.nodeIds[index]), 'path nodeIds must map to exported nodes');
        if (index > 0) {
          assert.equal(exported.path.steps[index - 1].from, exported.path.nodeIds[index - 1]);
          assert.equal(exported.path.steps[index - 1].to, exported.path.nodeIds[index]);
        }
      }
      assert.equal(exported.view.pathQuery.sourceId, exported.path.nodeIds[0]);
      assert.equal(exported.view.pathQuery.targetId, exported.path.nodeIds[exported.path.nodeIds.length - 1]);
      assert.equal(exported.view.pathQuery.direction, 'directed');
      const fileNode = exported.network.nodes.find((node) => node.kind === 'file');
      assert.ok(fileNode, 'path JSON must include its file endpoint');
      assert.equal(fileNode.relativePath, MIXED_FILE_PATH);
      assert.ok(!Object.hasOwn(fileNode, 'path'), 'portable JSON must not contain an absolute node path');
      const serialized = JSON.stringify(exported).toLowerCase();
      for (const root of [savedViewsFixture.fixtureRoot, REAL_TEST_ROOT]) {
        assert.ok(!serialized.includes(root.toLowerCase()), `JSON leaked absolute root: ${root}`);
        assert.ok(!serialized.includes(root.replace(/\\/g, '/').toLowerCase()), `JSON leaked slash-normalized root: ${root}`);
      }
      recordCapture(await capture('saved-export-01-json-success'));
      acceptance.jsonExport = { path: jsonPath, file: fileFingerprint(jsonPath), format: exported.format, version: exported.version, nodes: exported.network.nodes.length, edges: exported.network.edges.length, pathNodes: exported.path.nodeIds.length, pathSteps: exported.path.steps.length, fileRelativePath: fileNode.relativePath };

      await resetExploration();
      await waitSavedSummary(6, 5);
      await setSavedFilters([], []);
      await assertEmptySavedFilters();
      await waitSavedSummary(0, 0);
      await openGraphMoreMenu();
      await expect(page.getByTestId('kg-export-json')).toBeDisabled();
      await page.keyboard.press('Escape');
      await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
      recordCapture(await capture('saved-export-02-json-disabled-empty-network'));
      await resetExploration();
      await waitSavedSummary(6, 5);
      await applySavedView(acceptance.pathView);
      await expect(page.getByTestId('kg-path-summary')).toHaveText('3 steps');

      const cssBounds = await page.getByTestId('kg-graph-canvas').boundingBox();
      assert.ok(cssBounds, 'graph canvas must have real dimensions before PNG export');
      const pngsBefore = new Set(fs.readdirSync(savedViewsFixture.fixtureRoot).filter((name) => name.toLowerCase().endsWith('.png')));
      await openGraphMoreMenu();
      await page.getByTestId('kg-save-image').click();
      await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
      const directPng = await waitForNewFile(savedViewsFixture.fixtureRoot, (name) => name.toLowerCase().endsWith('.png'), pngsBefore);
      const saveAsPath = path.join(exportDirectory, 'semantic-path-view.png');
      await armSaveDialog(saveAsPath);
      await openGraphMoreMenu();
      await page.getByTestId('kg-save-image-as').click();
      await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
      await poll(async () => fs.existsSync(saveAsPath) && fs.statSync(saveAsPath).size > 0, 20_000, 'real PNG Save image as export');
      acceptance.pngExports = [inspectPng(directPng, cssBounds), inspectPng(saveAsPath, cssBounds)];
      const dialogCalls = await app.evaluate(() => globalThis.__p5SaveDialogCalls);
      assert.equal(dialogCalls.length, 2, 'only JSON and Save image as should use the patched native save dialog');
      assert.ok(dialogCalls.every((call) => call.target && path.dirname(call.target) === exportDirectory), 'every native save target must be isolated');
      await app.evaluate(({ dialog }) => {
        dialog.showSaveDialog = globalThis.__p5OriginalShowSaveDialog;
        delete globalThis.__p5OriginalShowSaveDialog;
        delete globalThis.__p5NextSaveDialogTarget;
      });
      acceptance.saveDialogCalls = dialogCalls;
      recordCapture(await capture('saved-export-03-png-two-paths-success'));
      assertReadOnlyBoundaries();
      return { json: acceptance.jsonExport, png: acceptance.pngExports, dialogCalls };
    });

    await step('saved-views-reload-persistence', async () => {
      const before = await copySavedDocument('saved-persistence-01-before-reload');
      assert.equal(before.document.version, 1);
      assert.equal(before.document.views.length, 2);
      const idsBefore = before.document.views.map((view) => view.id).sort();
      await reloadKnowledgeGraph();
      await expect(page.getByTestId('kg-saved-views')).toContainText('2');
      await assertSemanticControls(3, 2, 0);
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      recordCapture(await capture('saved-persistence-02-draft-after-reload'));
      const dialog = await openSavedViews();
      for (const id of idsBefore) await expect(dialog.getByTestId(`kgSavedView-${id}`)).toBeVisible();
      recordCapture(await capture('saved-persistence-02-after-reload'));
      await closeSavedViews();
      const after = await copySavedDocument('saved-persistence-03-after-reload');
      assert.deepEqual(after.document, before.document, 'saved view documents must survive reload byte-for-byte as parsed data');
      await applySavedView(acceptance.pathView, 'saved-persistence-04-explicit-path-apply');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('3 steps');
      const reloadedPathChart = await readChartSnapshot();
      assert.equal(reloadedPathChart.nodes.length, 4);
      assert.equal(reloadedPathChart.edges.length, 3);
      acceptance.persistence = {
        before: before.path,
        after: after.path,
        ids: idsBefore,
        storageKey: acceptance.storageKey,
        userDataDirectory: acceptance.userDataDirectory,
        localStorageLevelDbDirectory: acceptance.localStorageLevelDbDirectory,
        levelDbExists: fs.existsSync(acceptance.localStorageLevelDbDirectory),
        draftFilters: { relationTypes: 3, nodeKinds: 2, depth: 0 },
        transientPathClearedOnReload: true,
        explicitPathApply: { nodes: 4, edges: 3, steps: 3 },
      };
      assertReadOnlyBoundaries();
      return acceptance.persistence;
    });

    await step('saved-views-update-preserves-identity-and-applies-new-snapshot', async () => {
      await resetExploration();
      await setSavedFilters(['related', 'references'], ['tag', 'file']);
      await selectSavedNode('Score');
      await setSavedDepth(1);
      await findSavedPath({ source: 'Classical', expectedSteps: 2, screenshotName: 'saved-update-01-path-dialog' });
      if (await page.getByTestId('kg-path-show-more').count()) await page.getByTestId('kg-path-show-more').click();
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="forward"]')).toHaveCount(1);
      await expect(page.getByTestId('kg-path-steps').locator('[aria-label="undirected"]')).toHaveCount(1);
      await assertSemanticControls(2, 2, 1);
      const pathChart = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 3 && chart?.edges.length === 2 ? chart : null;
      }, 10_000, 'updated Classical to score file path network');
      const before = await readSavedDocument();
      const previous = before.views.find((view) => view.id === acceptance.pathView.id);
      assert.ok(previous, 'path view must exist before Update');
      recordCapture(await capture('saved-update-02-new-state-before-update'));
      const dialog = await openSavedViews();
      await expect(dialog.getByTestId(`kgUpdateView-${previous.id}`)).toBeVisible();
      await expect(dialog.getByTestId(`kgUpdateView-${previous.id}`)).toBeEnabled();
      await dialog.getByTestId(`kgUpdateView-${previous.id}`).click();
      const updated = await poll(async () => {
        const document = await readSavedDocument();
        const candidate = document.views.find((view) => view.id === previous.id);
        return candidate && candidate.updatedAt > previous.updatedAt ? candidate : null;
      }, 10_000, 'saved view Update persistence');
      assert.equal(updated.id, previous.id);
      assert.equal(updated.name, previous.name);
      assert.equal(updated.createdAt, previous.createdAt);
      assert.ok(updated.updatedAt > previous.updatedAt);
      assert.deepEqual([...updated.prefs.semanticRelationTypes].sort(), ['references', 'related']);
      assert.deepEqual([...updated.prefs.semanticNodeKinds].sort(), ['file', 'tag']);
      assert.equal(updated.prefs.semanticNeighborhoodDepth, 1);
      assert.equal(updated.focusNode, null, 'submitting a path intentionally clears the transient node selection while preserving depth');
      assert.deepEqual(updated.path, {
        source: { kind: 'tag', tag: 'Classical' },
        target: { kind: 'file', path: MIXED_FILE_PATH },
        direction: 'directed',
      });
      recordCapture(await capture('saved-update-03-dialog-updated'));
      await closeSavedViews();
      await resetExploration();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      await applySavedView(updated, 'saved-update-04-applied-new-snapshot');
      await expect(page.getByTestId('kg-path-summary')).toHaveText('2 steps', { timeout: 45_000 });
      await assertSemanticControls(2, 2, 1);
      const restored = await readChartSnapshot();
      assert.equal(restored.nodes.length, 3);
      assert.equal(restored.edges.length, 2);
      const after = await readSavedDocument();
      assert.deepEqual(after.views.find((view) => view.id === updated.id), updated, 'Apply must not rewrite the updated entry');
      acceptance.pathView = updated;
      acceptance.update = {
        id: updated.id,
        name: updated.name,
        createdAt: updated.createdAt,
        previousUpdatedAt: previous.updatedAt,
        updatedAt: updated.updatedAt,
        identityPreserved: true,
        filters: { relationTypes: ['related', 'references'], nodeKinds: ['tag', 'file'], depth: 1 },
        focusNode: updated.focusNode,
        path: updated.path,
        restored: { nodes: restored.nodes.length, edges: restored.edges.length, steps: 2 },
        beforeNodes: pathChart.nodes.length,
      };
      assertReadOnlyBoundaries();
      return acceptance.update;
    });

    await step('saved-views-export-all-real-json-version-one', async () => {
      await app.evaluate(({ dialog }) => {
        globalThis.__p6OriginalShowSaveDialog = dialog.showSaveDialog;
        globalThis.__p6SaveDialogCalls = [];
        globalThis.__p6NextSaveDialogTarget = null;
        dialog.showSaveDialog = async (browserWindowOrOptions, maybeOptions) => {
          const options = maybeOptions ?? browserWindowOrOptions;
          const target = globalThis.__p6NextSaveDialogTarget;
          globalThis.__p6SaveDialogCalls.push({ defaultPath: options?.defaultPath ?? null, target });
          if (!target) throw new Error('P6 saved-views export isolation target was not armed');
          return { canceled: false, filePath: target };
        };
      });
      const jsonPath = path.join(exportDirectory, 'saved-views-all.json');
      await app.evaluate(({ dialog: _dialog }, filename) => {
        globalThis.__p6NextSaveDialogTarget = filename;
      }, jsonPath);
      const expected = await readSavedDocument();
      assert.equal(expected.views.length, 2);
      const dialog = await openSavedViews();
      await expect(dialog.getByTestId('kgExportViews')).toBeVisible();
      await expect(dialog.getByTestId('kgExportViews')).toBeEnabled();
      await expect(dialog.getByTestId('kgImportViews')).toBeEnabled();
      await dialog.getByTestId('kgExportViews').click();
      await poll(async () => fs.existsSync(jsonPath) && fs.statSync(jsonPath).size > 0, 20_000, 'real saved-views JSON export');
      await waitImportNotice('Exported 2 saved views');
      const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      assert.equal(exported.version, 1);
      assert.equal(exported.views.length, 2);
      assert.deepEqual(exported, expected, 'Export views must contain the complete current collection');
      assert.deepEqual(exported.views.map((view) => view.id).sort(), expected.views.map((view) => view.id).sort());
      const serialized = JSON.stringify(exported).toLowerCase();
      for (const root of [savedViewsFixture.fixtureRoot, REAL_TEST_ROOT]) {
        assert.ok(!serialized.includes(root.toLowerCase()), `saved-views export leaked absolute root: ${root}`);
        assert.ok(!serialized.includes(root.replace(/\\/g, '/').toLowerCase()), `saved-views export leaked slash-normalized root: ${root}`);
      }
      for (const view of exported.views) {
        if (view.focusNode && view.focusNode.kind !== 'tag') assert.ok(!path.isAbsolute(view.focusNode.path));
        if (view.path) {
          if (view.path.source.kind !== 'tag') assert.ok(!path.isAbsolute(view.path.source.path));
          if (view.path.target.kind !== 'tag') assert.ok(!path.isAbsolute(view.path.target.path));
        }
      }
      recordCapture(await capture('saved-export-views-01-all-version-one'));
      await closeSavedViews();
      const calls = await app.evaluate(() => globalThis.__p6SaveDialogCalls);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].target, jsonPath);
      assert.ok(calls[0].defaultPath.includes('knowledge-graph-views-'));
      await app.evaluate(({ dialog }) => {
        dialog.showSaveDialog = globalThis.__p6OriginalShowSaveDialog;
        delete globalThis.__p6OriginalShowSaveDialog;
        delete globalThis.__p6NextSaveDialogTarget;
      });
      acceptance.viewsExport = { path: jsonPath, file: fileFingerprint(jsonPath), version: 1, count: exported.views.length, ids: exported.views.map((view) => view.id), dialogCalls: calls };
      assertReadOnlyBoundaries();
      return acceptance.viewsExport;
    });

    await step('saved-views-delete-confirmation-and-wrel-immutable', async () => {
      const before = await readSavedDocument();
      const dialog = await openSavedViews();
      await dialog.getByTestId(`kgDeleteView-${acceptance.pathView.id}`).click();
      await expect(dialog.getByTestId('kgDeleteViewConfirm')).toBeVisible();
      await expect(dialog.getByTestId('kgDeleteViewConfirm')).toContainText('Music to score file');
      recordCapture(await capture('saved-delete-01-confirmation'));
      await dialog.getByTestId('kgDeleteViewConfirm').getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog.getByTestId('kgDeleteViewConfirm')).toHaveCount(0);
      await expect(dialog.getByTestId(`kgSavedView-${acceptance.pathView.id}`)).toBeVisible();
      assert.deepEqual(await readSavedDocument(), before, 'canceling delete must leave saved views unchanged');
      await dialog.getByTestId(`kgDeleteView-${acceptance.pathView.id}`).click();
      await dialog.getByTestId('kgConfirmDeleteView').click();
      await expect(dialog.getByTestId(`kgSavedView-${acceptance.pathView.id}`)).toHaveCount(0);
      await expect(dialog.getByTestId(`kgSavedView-${acceptance.focusView.id}`)).toBeVisible();
      recordCapture(await capture('saved-delete-02-confirmed'));
      await closeSavedViews();
      const after = await readSavedDocument();
      assert.equal(after.views.length, 1);
      assert.equal(after.views[0].id, acceptance.focusView.id);
      assertReadOnlyBoundaries();
      acceptance.delete = { canceledFirst: true, deletedId: acceptance.pathView.id, remainingId: acceptance.focusView.id, wrelUnchanged: true };
    });

    await step('saved-views-missing-focus-path-warning-and-entry-retained', async () => {
      const document = await readSavedDocument();
      const injected = {
        ...document,
        views: [{
          ...document.views[0],
          focusNode: { kind: 'tag', tag: 'Missing focus' },
          path: {
            source: { kind: 'tag', tag: 'Missing path' },
            target: { kind: 'file', path: MIXED_FILE_PATH },
            direction: 'directed',
          },
        }],
      };
      await writeSavedDocument(injected);
      await reloadKnowledgeGraph(1);
      const before = await readSavedDocument();
      await applySavedView(before.views[0]);
      const warning = page.getByText(/unavailable focus or path endpoints were cleared/);
      await warning.waitFor({ state: 'visible', timeout: 10_000 });
      const warningText = await warning.textContent();
      recordCapture(await capture('saved-missing-01-apply-warning'));
      // The focus did not survive, so the side column falls back to the graph
      // settings page instead of mounting an empty details placeholder.
      await expect(page.getByTestId('kg-details')).toHaveCount(0);
      await expect(page.getByTestId('kg-settings-panel')).toBeVisible();
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      const chart = await readChartSnapshot();
      assert.equal(chart.nodes.length, 4);
      assert.equal(chart.edges.length, 2);
      await assertSemanticControls(2, 1, 2);
      assert.deepEqual(await readSavedDocument(), before, 'Apply with missing refs must not rewrite the saved entry');
      const dialog = await openSavedViews();
      await expect(dialog.getByTestId(`kgSavedView-${before.views[0].id}`)).toBeVisible();
      recordCapture(await capture('saved-missing-02-entry-retained'));
      await closeSavedViews();
      acceptance.missingRefs = { warning: warningText, savedEntryRetained: true, documentUnchanged: true, focusCleared: true, pathCleared: true };
      assertReadOnlyBoundaries();
    });

    await step('saved-views-import-invalid-json-invalid-entry-and-oversize-are-atomic', async () => {
      const invalidJson = writeImportFile('invalid-json', '{bad');
      const invalidEntries = writeImportFile('invalid-entries', { version: 1, views: [{ id: 'bad' }] });
      const exported = JSON.parse(fs.readFileSync(acceptance.viewsExport.path, 'utf8'));
      const oversize = writeImportFile('oversize', { version: 1, views: [exported.views[0]], padding: 'x'.repeat(256 * 1024) });
      assert.ok(fs.statSync(oversize).size > 256 * 1024);
      const focusSource = exported.views.find((view) => view.id === acceptance.focusView.id);
      assert.ok(focusSource && focusSource.path === null, 'import failure visuals use the clean portable focus view, not the prior missing-reference fixture');
      await writeSavedDocument({ version: 1, views: [focusSource] });
      await reloadKnowledgeGraph(1);
      const before = await readSavedDocument();
      const dialog = await openSavedViews();
      await expect(dialog.getByTestId('kgImportViews')).toBeEnabled();
      const notices = [];
      for (const [filename, screenshot, expectedNotice] of [
        [invalidJson, 'saved-import-invalid-01-json', 'Could not import views. Choose a valid portable JSON file up to 256 KiB.'],
        [invalidEntries, 'saved-import-invalid-02-entry', 'No views imported; 1 entries skipped'],
        [oversize, 'saved-import-invalid-03-oversize', 'Could not import views. Choose a valid portable JSON file up to 256 KiB.'],
      ]) {
        await chooseImportFile(filename);
        notices.push(await waitImportNotice(expectedNotice));
        assert.deepEqual(await readSavedDocument(), before, `failed import must be atomic: ${filename}`);
        recordCapture(await capture(screenshot));
      }
      await closeSavedViews();
      acceptance.importFailures = {
        invalidJson,
        invalidEntries,
        oversize,
        oversizeBytes: fs.statSync(oversize).size,
        notices,
        originalDocumentUnchanged: true,
      };
      assertReadOnlyBoundaries();
      return acceptance.importFailures;
    });

    await step('saved-views-import-after-clear-reload-nfkc-merge-partial-invalid-and-cap', async () => {
      const exported = JSON.parse(fs.readFileSync(acceptance.viewsExport.path, 'utf8'));
      const focusSource = exported.views.find((view) => view.id === acceptance.focusView.id);
      const pathSource = exported.views.find((view) => view.id === acceptance.pathView.id);
      assert.ok(focusSource && pathSource, 'portable export must contain both source views');
      const stamp = Date.now();
      const seedSource = { ...focusSource, id: 'import-old-seed', name: 'Research', path: null, createdAt: stamp, updatedAt: stamp };
      const seedFile = writeImportFile('empty-after-reload-seed', { version: 1, views: [seedSource] });
      const conflictFile = writeImportFile('nfkc-conflicts', {
        version: 1,
        views: [
          { ...seedSource, id: 'import-old-conflict-1', name: 'Ｒesearch' },
          { ...pathSource, id: 'import-old-conflict-2', name: 'Research' },
        ],
      });
      await writeSavedDocument({ version: 1, views: [] });
      await reloadKnowledgeGraph(0);
      const dialog = await openSavedViews();
      await expect(dialog.getByText('No saved views yet', { exact: true })).toBeVisible();
      await expect(dialog.getByTestId('kgImportViews')).toBeEnabled();
      await expect(dialog.getByTestId('kgExportViews')).toBeDisabled();
      recordCapture(await capture('saved-import-00-empty-after-reload'));

      await chooseImportFile(seedFile);
      const seedNotice = await waitImportNotice('Imported 1 views · 0 renamed · 0 skipped');
      const seedDocument = await readSavedDocument();
      assert.equal(seedDocument.views.length, 1);
      const seed = seedDocument.views[0];
      assert.equal(seed.name, 'Research');
      assert.notEqual(seed.id, seedSource.id, 'import must generate a new id');
      recordCapture(await capture('saved-import-01-empty-after-reload-seed'));

      await page.evaluate(() => {
        const original = File.prototype.text;
        globalThis.__p6ConflictTextStarted = false;
        globalThis.__p6ConflictDelayUsed = false;
        File.prototype.text = function () {
          if (this.name === 'nfkc-conflicts.json' && !globalThis.__p6ConflictDelayUsed) {
            globalThis.__p6ConflictDelayUsed = true;
            globalThis.__p6ConflictTextStarted = true;
            return new Promise((resolve, reject) => {
              setTimeout(() => {
                File.prototype.text = original;
                original.call(this).then(resolve, reject);
              }, 1500);
            });
          }
          return original.call(this);
        };
      });
      await chooseImportFile(conflictFile);
      await poll(async () => page.evaluate(() => globalThis.__p6ConflictTextStarted === true), 5000, 'delayed conflict File.text');
      await dialog.getByTestId('kgSavedViewNameInput').fill('Concurrent mutation');
      await dialog.getByTestId('kgSaveCurrentView').click();
      await poll(async () => (await readSavedDocument()).views.length === 2, 5000, 'concurrent saved-view mutation during import');
      const beforeMerge = await readSavedDocument();
      assert.ok(beforeMerge.views.some((view) => view.name === 'Concurrent mutation'));
      const conflictNotice = await waitImportNotice('Imported 2 views · 2 renamed · 0 skipped');
      const merged = await readSavedDocument();
      assert.equal(merged.views.length, 4);
      assert.deepEqual(merged.views.slice(0, 2), beforeMerge.views, 'entries saved while File.text was pending must not be overwritten');
      assert.deepEqual(merged.views.map((view) => view.name), ['Research', 'Concurrent mutation', 'Ｒesearch (2)', 'Research (3)']);
      assert.ok(merged.views.slice(2).every((view) => !['import-old-conflict-1', 'import-old-conflict-2'].includes(view.id)), 'all imported entries need fresh ids');
      assert.notEqual(merged.views[2].id, merged.views[3].id);
      assert.deepEqual(merged.views[3].path, pathSource.path, 'relative path must survive import');
      recordCapture(await capture('saved-import-02-nfkc-conflicts-merged'));

      const beforeOverflow = await readSavedDocument();
      const overflowViews = Array.from({ length: 18 }, (_, index) => ({
        ...seedSource,
        id: `import-old-overflow-${index + 1}`,
        name: `Overflow ${String(index + 1).padStart(2, '0')}`,
        createdAt: stamp + index,
        updatedAt: stamp + index,
      }));
      overflowViews.push({ id: 'bad' }, null);
      const overflowFile = writeImportFile('partial-invalid-and-cap', { version: 1, views: overflowViews });
      await chooseImportFile(overflowFile);
      const overflowNotice = await waitImportNotice('Imported 16 views · 0 renamed · 4 skipped');
      const capped = await readSavedDocument();
      assert.equal(capped.views.length, 20);
      assert.deepEqual(capped.views.slice(0, 4), beforeOverflow.views, 'partial import must preserve every existing entry');
      assert.ok(capped.views.slice(4).every((view) => !view.id.startsWith('import-old-overflow-')), 'partial import ids must all be regenerated');
      assert.ok(capped.views.some((view) => view.name === 'Overflow 16'));
      assert.ok(!capped.views.some((view) => view.name === 'Overflow 17'), 'entries over the twenty-view cap must be skipped');
      await expect(dialog.getByTestId('kgImportViews')).toBeDisabled();
      await expect(dialog.getByTestId('kgImportViewsInput')).toBeDisabled();
      await expect(dialog.getByTestId('kgExportViews')).toBeEnabled();
      await expect(dialog.locator('[data-testid^="kgUpdateView-"]')).toHaveCount(20);
      await expect(dialog.getByTestId('kgSaveCurrentView')).toBeDisabled();
      recordCapture(await capture('saved-import-03-partial-invalid-and-twenty-cap'));
      await closeSavedViews();
      acceptance.importMerge = {
        seedFile,
        conflictFile,
        overflowFile,
        clearAndReload: true,
        seedNotice,
        conflictNotice,
        overflowNotice,
        seedId: seed.id,
        conflictNames: merged.views.map((view) => view.name),
        conflictIds: merged.views.slice(2).map((view) => view.id),
        concurrentMutationPreserved: true,
        originalEntriesPreserved: true,
        freshIds: true,
        partial: { validEntries: 18, invalidEntries: 2, imported: 16, skipped: 4, finalCount: 20, capDisabled: true },
      };
      assertReadOnlyBoundaries();
      return acceptance.importMerge;
    });

    await step('saved-views-imported-relative-focus-path-cross-location-warning', async () => {
      const originalBefore = await readSavedDocument();
      assert.equal(originalBefore.views.length, 20);
      await page.getByRole('tab', { name: 'Locations', exact: true }).click();
      await page.getByRole('button', { name: /Knowledge Graph real Test baseline/ }).click();
      activeLocationIsReal = true;
      await openKnowledgeGraph();
      await selectGraphMode('semantic');
      await page.getByTestId('kg-saved-views').waitFor({ state: 'visible', timeout: 30_000 });
      const dialog = await openSavedViews();
      await expect(dialog.getByText('No saved views yet', { exact: true })).toBeVisible();
      await chooseImportFile(acceptance.viewsExport.path);
      const importNotice = await waitImportNotice('Imported 2 views · 0 renamed · 0 skipped');
      const realStorageKey = await poll(async () => page.evaluate((originalKey) => {
        const keys = Object.keys(localStorage).filter((key) => key.startsWith('whale.kg.network.views.') && key !== originalKey);
        return keys.length === 1 ? keys[0] : null;
      }, acceptance.storageKey), 10_000, 'real Test saved-views storage key after cross-location import');
      const realDocument = await readSavedDocument(realStorageKey);
      assert.equal(realDocument.views.length, 2);
      assert.ok(realDocument.views.every((view) => !acceptance.viewsExport.ids.includes(view.id)), 'cross-location import must generate new ids');
      recordCapture(await capture('saved-cross-location-01-real-test-imported'));
      await closeSavedViews();
      const importedFocus = realDocument.views.find((view) => view.name === 'Fieldwork focus renamed');
      assert.deepEqual(importedFocus?.focusNode, { kind: 'tag', tag: 'Music' });
      await applySavedView(importedFocus);
      const focusWarningText = `Applied “${importedFocus.name}”; unavailable focus or path endpoints were cleared`;
      await page.getByText(focusWarningText, { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
      assert.deepEqual(await readSavedDocument(realStorageKey), realDocument, 'cross-location focus Apply must not rewrite imported entries');
      recordCapture(await capture('saved-cross-location-02-missing-focus-warning'));
      const importedPath = realDocument.views.find((view) => view.name === 'Music to score file');
      assert.ok(importedPath?.path);
      assert.equal(importedPath.focusNode, null);
      await applySavedView(importedPath);
      const warningText = `Applied “${importedPath.name}”; unavailable focus or path endpoints were cleared`;
      const pathSnackbar = page.locator('.MuiSnackbar-root');
      await pathSnackbar.waitFor({ state: 'visible', timeout: 5_000 });
      const actualPathNotice = (await pathSnackbar.innerText()).trim();
      recordCapture(await capture('saved-cross-location-03-missing-path-warning'));
      assert.equal(actualPathNotice, warningText, 'cross-location path Apply must show the actual unavailable-reference warning');
      await expect(page.getByTestId('kg-path-panel')).toHaveCount(0);
      assert.deepEqual(await readSavedDocument(realStorageKey), realDocument, 'cross-location Apply must not rewrite imported entries');
      const retainedDialog = await openSavedViews();
      await expect(retainedDialog.getByTestId(`kgSavedView-${importedPath.id}`)).toBeVisible();
      recordCapture(await capture('saved-cross-location-04-entry-retained'));
      await closeSavedViews();
      assertReadOnlyBoundaries();

      await page.getByRole('tab', { name: 'Locations', exact: true }).click();
      await page.getByRole('button', { name: /P5 saved views mixed/ }).click();
      activeLocationIsReal = false;
      await openKnowledgeGraph();
      await selectGraphMode('semantic');
      await expect(page.getByTestId('kg-saved-views')).toHaveAccessibleName('Saved views (20)');
      assert.deepEqual(await readSavedDocument(), originalBefore, 'cross-location import must not alter the source location collection');
      acceptance.crossLocation = {
        from: savedViewsFixture.fixtureRoot,
        to: REAL_TEST_ROOT,
        exportFile: acceptance.viewsExport.path,
        realStorageKey,
        importNotice,
        importedFocusId: importedFocus.id,
        focusWarning: focusWarningText,
        warning: warningText,
        importedPathId: importedPath.id,
        path: importedPath.path,
        savedEntryRetained: true,
        documentUnchangedAfterApply: true,
        sourceDocumentUnchanged: true,
        realWrelUnchanged: true,
      };
      assertReadOnlyBoundaries();
      return acceptance.crossLocation;
    });

    await step('saved-views-empty-duplicate-and-twenty-cap', async () => {
      const previous = await readSavedDocument();
      const stamp = Date.now();
      const basePrefs = previous.views[0].prefs;
      const views = Array.from({ length: 21 }, (_, index) => ({
        id: `boundary-${String(index + 1).padStart(2, '0')}`,
        name: `Boundary ${String(index + 1).padStart(2, '0')}`,
        createdAt: stamp + index,
        updatedAt: stamp + index,
        prefs: { ...basePrefs, semanticNeighborhoodDepth: 0 },
        focusNode: null,
        path: null,
        expandedTag: null,
      }));
      await writeSavedDocument({ version: 1, views });
      await reloadKnowledgeGraph(20);
      await expect(page.getByTestId('kg-saved-views')).toContainText('20');
      const dialog = await openSavedViews();
      await expect(dialog.locator('[data-testid^="kgSavedView-"]')).toHaveCount(20);
      await expect(dialog.getByTestId('kgSavedView-boundary-21')).toHaveCount(0);
      const input = dialog.getByTestId('kgSavedViewNameInput');
      const save = dialog.getByTestId('kgSaveCurrentView');
      await expect(save).toBeDisabled();
      await input.fill('   ');
      await expect(save).toBeDisabled();
      await input.fill('  boundary 01  ');
      await expect(save).toBeDisabled();
      await expect(dialog.getByText('A view with this name already exists', { exact: true })).toBeVisible();
      await input.fill('Unique twenty-first view');
      await expect(save).toBeDisabled();
      await dialog.getByTestId('kgRenameView-boundary-02').click();
      await dialog.getByTestId('kgRenameViewInput').fill('Boundary 01');
      await expect(dialog.getByTestId('kgConfirmRenameView')).toBeDisabled();
      await dialog.getByTestId('kgRenameViewInput').fill('   ');
      await expect(dialog.getByTestId('kgConfirmRenameView')).toBeDisabled();
      await dialog.getByTestId('kgCancelRenameView').click();
      recordCapture(await capture('saved-boundary-01-empty-duplicate-twenty-cap'));
      await closeSavedViews();
      acceptance.boundaries = { injected: 21, normalized: 20, emptySaveDisabled: true, duplicateSaveDisabled: true, emptyRenameDisabled: true, duplicateRenameDisabled: true, capSaveDisabled: true };
      assertReadOnlyBoundaries();
    });

    await step('saved-views-import-byte-overflow-skips-one-and-accepts-later-smaller-entry', async () => {
      const boundarySource = await readSavedDocument();
      assert.equal(boundarySource.views.length, 21, 'direct localStorage seeding retains the raw extra entry; the rendered collection normalizes it to twenty');
      const boundaryDocument = { ...boundarySource, views: boundarySource.views.slice(0, 20) };
      const byteBase = boundaryDocument.views.slice(0, 18).map((view, index) => ({
        ...view,
        id: `${String(index + 1).padStart(2, '0')}${'i'.repeat(126)}`,
        name: `Byte base ${String(index + 1).padStart(2, '0')} ${'n'.repeat(67)}`,
        focusNode: { kind: 'file', path: 'c'.repeat(4096) },
        path: {
          source: { kind: 'file', path: 'a'.repeat(4096) },
          target: { kind: 'file', path: 'b'.repeat(4096) },
          direction: 'directed',
        },
        expandedTag: 'x'.repeat(512),
      }));
      await writeSavedDocument({ version: 1, views: byteBase });
      await reloadKnowledgeGraph(18);
      const before = await readSavedDocument();
      const source = before.views[0];
      const largeName = `Byte accepted large ${'L'.repeat(60)}`;
      const overflowName = `Byte skipped overflow ${'O'.repeat(58)}`;
      const smallName = 'Byte accepted after skip';
      const large = {
        ...source,
        id: `import-old-byte-large${'i'.repeat(107)}`,
        name: largeName,
      };
      const overflow = {
        ...source,
        id: `import-old-byte-overflow${'o'.repeat(104)}`,
        name: overflowName,
      };
      const small = {
        ...source,
        id: 'import-old-byte-small',
        name: smallName,
        focusNode: null,
        path: null,
        expandedTag: null,
      };
      const sizeOf = (views) => Buffer.byteLength(JSON.stringify({ version: 1, views }), 'utf8');
      assert.ok(sizeOf([...before.views, large]) <= 256 * 1024, 'the first large import must fit');
      assert.ok(sizeOf([...before.views, large, overflow]) > 256 * 1024, 'the second large import must cross the merged byte cap');
      assert.ok(sizeOf([...before.views, large, small]) <= 256 * 1024, 'the later small import must fit after the overflow is skipped');
      const byteFile = writeImportFile('merged-byte-overflow', {
        version: 1,
        views: [large, overflow, small],
      });
      assert.ok(fs.statSync(byteFile).size <= 256 * 1024, 'the byte-overflow merge fixture itself must remain importable');
      await openSavedViews();
      await chooseImportFile(byteFile);
      const byteSnackbar = page.locator('.MuiSnackbar-root');
      await byteSnackbar.waitFor({ state: 'visible', timeout: 5000 });
      const notice = (await byteSnackbar.innerText()).trim();
      const merged = await readSavedDocument();
      writeJson(path.join(captureDirectory, 'saved-import-byte-actual.json'), { notice, document: merged });
      recordCapture(await captureResponsive('saved-import-byte-01-overflow-skipped-smaller-accepted', true));
      assert.equal(notice, 'Imported 2 views · 0 renamed · 1 skipped');
      assert.equal(merged.views.length, 20);
      assert.deepEqual(merged.views.slice(0, 18), before.views, 'byte-limited import must preserve existing entries');
      assert.ok(merged.views.some((view) => view.name === largeName));
      assert.ok(!merged.views.some((view) => view.name === overflowName), 'the entry that crosses the merged 256 KiB limit must be skipped');
      assert.ok(merged.views.some((view) => view.name === smallName), 'a later smaller entry must still be accepted');
      assert.ok(merged.views.slice(18).every((view) => !view.id.startsWith('import-old-byte-')), 'byte-limited imports still require fresh ids');
      const mergedBytes = Buffer.byteLength(JSON.stringify(merged), 'utf8');
      assert.ok(mergedBytes <= 256 * 1024, `merged saved views exceed the byte cap: ${mergedBytes}`);
      await closeSavedViews();
      await writeSavedDocument(boundaryDocument);
      await reloadKnowledgeGraph(20);
      assert.deepEqual(await readSavedDocument(), boundaryDocument, 'visual-regression boundary collection must be restored');
      acceptance.byteOverflow = {
        path: byteFile,
        fileBytes: fs.statSync(byteFile).size,
        baseCount: 18,
        imported: 2,
        skipped: 1,
        finalCount: 20,
        mergedBytes,
        notice,
        acceptedAfterSkipped: true,
        existingEntriesPreserved: true,
        restoredTwentyForVisuals: true,
      };
      assertReadOnlyBoundaries();
      return acceptance.byteOverflow;
    });

    await step('saved-views-dark-1024-and-720-overflow-and-cooccurrence-regression', async () => {
      await setContentSize(1024, 640);
      const colors = await assertTheme('Dark');
      await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
      await page.waitForTimeout(650);
      const graph1024 = await captureResponsive('saved-visual-01-dark-1024-graph', false);
      await openSavedViews();
      await expect(page.getByTestId('kgExportViews')).toBeEnabled();
      await expect(page.getByTestId('kgImportViews')).toBeDisabled();
      await expect(page.locator('[data-testid^="kgUpdateView-"]')).toHaveCount(20);
      const dialog1024 = await captureResponsive('saved-visual-02-dark-1024-saved-views', true);
      await closeSavedViews();
      const shortBoundaryDocument = await readSavedDocument();
      assert.equal(shortBoundaryDocument.views.length, 20);
      const longBoundaryDocument = {
        version: 1,
        views: shortBoundaryDocument.views.map((view, index) => ({
          ...view,
          name: `${String(index + 1).padStart(2, '0')}-${'W'.repeat(77)}`,
        })),
      };
      assert.ok(longBoundaryDocument.views.every((view) => view.name.length === 80));
      await writeSavedDocument(longBoundaryDocument);
      await reloadKnowledgeGraph(20);
      assert.deepEqual(await assertTheme('Dark'), colors, 'the long-name reload must not silently change the visual theme');
      await setContentSize(720, 480);
      await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
      await page.waitForTimeout(650);
      const graph720 = await captureResponsive('saved-visual-03-dark-720-graph', false);
      await openSavedViews();
      await expect(page.getByTestId('kgExportViews')).toBeEnabled();
      await expect(page.getByTestId('kgImportViews')).toBeDisabled();
      await expect(page.locator('[data-testid^="kgUpdateView-"]')).toHaveCount(20);
      const dialog720 = await captureResponsive('saved-visual-04-dark-720-saved-views', true);
      const firstId = longBoundaryDocument.views[0].id;
      await page.getByTestId(`kgUpdateView-${firstId}`).click();
      const afterFirstUpdate = await poll(async () => {
        const document = await readSavedDocument();
        return (document.views.find((view) => view.id === firstId)?.updatedAt ?? 0) > longBoundaryDocument.views[0].updatedAt
          ? document
          : null;
      }, 5000, 'first long-name view update at 720px');
      assert.equal(afterFirstUpdate.views.length, 20);
      assert.equal(afterFirstUpdate.views.find((view) => view.id === firstId)?.name, longBoundaryDocument.views[0].name);
      await page.getByTestId(`kgRenameView-${firstId}`).click();
      const renamedLongName = 'R'.repeat(80);
      await page.getByTestId('kgRenameViewInput').fill(renamedLongName);
      await page.getByTestId('kgConfirmRenameView').click();
      await expect(page.getByTestId(`kgSavedView-${firstId}`)).toContainText(renamedLongName);
      await page.getByTestId(`kgDeleteView-${firstId}`).click();
      await expect(page.getByTestId('kgDeleteViewConfirm')).toContainText(renamedLongName);
      await page.getByTestId('kgDeleteViewConfirm').scrollIntoViewIfNeeded();
      const delete720 = await captureResponsive('saved-visual-04b-dark-720-long-delete-confirm', true);
      await page.getByTestId('kgDeleteViewConfirm').getByRole('button', { name: 'Cancel', exact: true }).click();
      assert.equal((await readSavedDocument()).views.length, 20);
      const last = longBoundaryDocument.views.at(-1);
      await page.getByTestId(`kgUpdateView-${last.id}`).click();
      const afterLastUpdate = await poll(async () => {
        const document = await readSavedDocument();
        return (document.views.find((view) => view.id === last.id)?.updatedAt ?? 0) > last.updatedAt ? document : null;
      }, 5000, 'last long-name view update after vertical scrolling at 720px');
      assert.equal(afterLastUpdate.views.length, 20);
      assert.equal(afterLastUpdate.views.find((view) => view.id === last.id)?.name, last.name);
      assert.equal(afterLastUpdate.views.find((view) => view.id === firstId)?.name, renamedLongName);
      await closeSavedViews();
      await setContentSize(1024, 640);
      await selectGraphMode('cooccurrence');
      const cooccurrence = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 5 && chart?.edges.length === 4 ? chart : null;
      }, 15_000, 'cooccurrence regression graph');
      assert.ok(cooccurrence.nodes.every((node) => node.kind === 'tag'));
      assert.ok(cooccurrence.edges.every((edge) => edge.kind === 'cooccurrence'));
      await expect(page.getByTestId('kg-saved-views')).toBeVisible();
      await openGraphMoreMenu();
      await expect(page.getByTestId('kg-export-json')).toBeEnabled();
      await page.keyboard.press('Escape');
      await page.locator('#kg-more-menu').waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
      await page.waitForTimeout(650);
      const cooccurrenceCapture = await captureResponsive('saved-visual-05-dark-1024-cooccurrence', false);
      acceptance.visual = {
        colors,
        graph1024,
        dialog1024,
        graph720,
        dialog720,
        delete720,
        cooccurrence: cooccurrenceCapture,
        longName720: {
          count: 20,
          nameLength: 80,
          fitToView: true,
          animationSettledMs: 650,
          updatedFirst: true,
          renamedFirst: true,
          deleteConfirmationCanceled: true,
          updatedLastAfterVerticalScroll: true,
        },
        p6Controls: { exportEnabled: true, importDisabledAtCap: true, updateButtons: 20 },
      };
      acceptance.cooccurrenceRegression = { nodes: cooccurrence.nodes.length, edges: cooccurrence.edges.length, allTagNodes: true, allCooccurrenceEdges: true };
      assertReadOnlyBoundaries();
    });

    assert.deepEqual(
      diagnosticCounts(),
      { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
      'P5/P6 saved views acceptance requires zero renderer diagnostics'
    );

  };

  const runRelationsBulkAcceptance = async () => {
    assert.ok(relationsBulkFixture, 'P7 requires the isolated 240-relation fixture');
    const acceptance = {
      renderer: currentRendererFilename(),
      fixtureRoot: relationsBulkFixture.fixtureRoot,
      fixtureWrelPath: relationsBulkFixture.wrelPath,
      initialRelationCount: 240,
      screenshots: [],
      visualReview: { status: 'pending-external-image-review', reviewedCaptures: [] },
    };
    result.relationsBulkAcceptance = acceptance;
    saveResult();
    const readWrel = () => JSON.parse(fs.readFileSync(relationsBulkFixture.wrelPath, 'utf8'));
    const copyWrel = (name, source = relationsBulkFixture.wrelPath) => {
      const destination = path.join(captureDirectory, `${name}.json`);
      if (fs.existsSync(source)) fs.copyFileSync(source, destination);
      else writeJson(destination, { exists: false, source });
      return { path: destination, exists: fs.existsSync(source), file: fs.existsSync(source) ? fileFingerprint(source) : null };
    };
    acceptance.fixtureWrelBefore = copyWrel('p7-wrel-before-240');
    acceptance.realTestWrelBefore = copyWrel('p7-real-test-wrel-before', path.join(REAL_TEST_ROOT, '.whale', 'wrel.json'));
    const realProtectedBefore = new Map(['wsd.json', 'wsm.json', 'wrel.json'].map((name) => {
      const filename = path.join(REAL_TEST_ROOT, '.whale', name);
      return [filename, fileFingerprint(filename)];
    }));
    const assertReadOnlyBoundaries = () => {
      for (const [filename, before] of realProtectedBefore) {
        assert.deepEqual(fileFingerprint(filename), before, `P7 real Test protected sidecar changed: ${filename}`);
      }
    };
    const recordCapture = (captured) => {
      acceptance.screenshots.push(captured.file);
      return captured;
    };
    const openManager = async () => {
      const dialog = page.getByTestId('kg-relations-dialog');
      if (await dialog.count()) return dialog;
      await page.getByTestId('kg-manage-relations').click();
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const addLocation = async () => {
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, relationsBulkFixture.fixtureRoot);
      await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
      const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await dialog.getByRole('textbox', { name: 'Location name', exact: true }).fill('P7 relations bulk isolated');
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: 'Folder path', exact: true })).toHaveValue(relationsBulkFixture.fixtureRoot);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 45_000 });
      await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 45_000 });
      await page.getByRole('button', { name: /P7 relations bulk isolated/ }).click();
      activeLocationIsReal = false;
      await selectView('List view');
      await openKnowledgeGraph();
      await selectGraphMode('semantic');
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
    };
    const closeManager = async () => {
      const dialog = page.getByTestId('kg-relations-dialog');
      if (!(await dialog.count())) return;
      await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
      await expect(dialog).toHaveCount(0);
    };
    const visibleRows = (dialog) => dialog.locator('[data-testid^="kg-relation-bulk-rel-"]');
    const expectRows = async (dialog, count, firstId) => {
      await expect(visibleRows(dialog)).toHaveCount(count);
      if (firstId) await expect(dialog.getByTestId(`kg-relation-${firstId}`)).toBeVisible();
    };
    const nextPage = async (dialog) => {
      await dialog.locator('.MuiTablePagination-actions button').nth(1).click();
    };
    const setRowsPerPage = async (dialog, count) => {
      await dialog.getByRole('combobox', { name: 'Rows per page', exact: true }).click();
      await page.getByRole('option', { name: String(count), exact: true }).click();
      await expect(dialog.getByRole('combobox', { name: 'Rows per page', exact: true })).toHaveText(String(count));
    };
    const setSort = async (dialog, value, label) => {
      const combobox = dialog.getByRole('combobox', { name: 'Sort by', exact: true });
      await combobox.click();
      await page.locator(`[role="option"][data-value="${value}"]`).click();
      await expect(dialog.getByTestId('kg-relation-sort')).toHaveValue(value);
      await expect(combobox).toHaveText(label);
    };
    const captureManager = async (name) => {
      const metrics = await page.evaluate(() => {
        const root = document.documentElement;
        const body = document.body;
        const dialog = document.querySelector('[data-testid="kg-relations-dialog"] .MuiDialog-paper');
        const content = dialog?.querySelector('.MuiDialogContent-root');
        const pagination = document.querySelector('[data-testid="kg-relation-pagination"]');
        const list = document.querySelector('[data-testid="kg-relation-list"]');
        const filterToolbar = document.querySelector('[data-testid="kg-relation-filter"]')?.parentElement;
        const measure = (element) => element ? {
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        } : null;
        return {
          innerWidth,
          innerHeight,
          rootClientWidth: root.clientWidth,
          rootScrollWidth: root.scrollWidth,
          bodyClientWidth: body.clientWidth,
          bodyScrollWidth: body.scrollWidth,
          dialog: measure(dialog),
          content: measure(content),
          pagination: measure(pagination),
          list: measure(list),
          filterToolbar: measure(filterToolbar),
        };
      });
      assert.ok(metrics.rootScrollWidth <= metrics.innerWidth + 1, `P7 document overflow: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth + 1, `P7 body overflow: ${JSON.stringify(metrics)}`);
      for (const key of ['dialog', 'content', 'pagination', 'list', 'filterToolbar']) {
        const box = metrics[key];
        assert.ok(box, `P7 ${key} must be visible for overflow inspection`);
        assert.ok(box.left >= -1 && box.right <= metrics.innerWidth + 1, `P7 ${key} escapes viewport: ${JSON.stringify(metrics)}`);
        assert.ok(box.scrollWidth <= box.clientWidth + 1, `P7 ${key} horizontal overflow: ${JSON.stringify(metrics)}`);
      }
      const captured = await capture(name);
      captured.overflow = metrics;
      recordCapture(captured);
      return { file: captured.file, metrics };
    };
    const expectWrelIds = async (expectedIds, label) => {
      const sortedExpected = [...expectedIds].sort();
      const document = await poll(async () => {
        const current = readWrel();
        const ids = current.relations.map((relation) => relation.id).sort();
        return current.version === 2 && ids.length === sortedExpected.length && ids.every((id, index) => id === sortedExpected[index]) ? current : null;
      }, 15_000, label);
      assert.equal(new Set(document.relations.map((relation) => relation.id)).size, expectedIds.length);
      return document;
    };
    const fillTag = async (dialog, testId, value) => {
      const input = dialog.getByTestId(testId);
      await input.click();
      await input.fill(value);
      const option = page.getByRole('option', { name: value, exact: true });
      if (await option.count()) {
        await input.press('ArrowDown');
        await input.press('Enter');
      } else {
        // SemanticEndpointField is freeSolo: new tags need no option.
        await input.press('Escape');
      }
      await expect(input).toHaveValue(value);
    };
    const chooseType = async (dialog, type) => {
      await dialog.getByRole('combobox', { name: 'Relation type', exact: true }).click();
      await page.locator(`[role="option"][data-value="${type}"]`).click();
      await expect(dialog.getByTestId('kg-relation-type')).toHaveValue(type);
    };

    await step('p7-real-readonly-launch-and-isolated-240-relation-fixture', async () => {
      const loadedRenderer = await assertCurrentRendererLoaded(acceptance.renderer, 'P7');
      assert.ok(activeLocationIsReal, 'P7 starts at real Test read-only');
      assert.equal(fixture.fixtureRoot, REAL_TEST_ROOT);
      assertReadOnlyBoundaries();
      recordCapture(await capture('p7-launch-01-real-test-read-only'));
      await addLocation();
      await page.getByText('240 nodes · 240 semantic relationships', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 });
      const chart = await poll(async () => {
        const current = await readChartSnapshot();
        return current?.nodes.length === 240 && current?.edges.length === 240 ? current : null;
      }, 30_000, 'P7 complete 240-node/240-edge graph');
      assert.equal(chart.nodes.length, 240);
      const dialog = await openManager();
      await expect(dialog.getByText('Authored relationships (240)', { exact: true })).toBeVisible();
      await expectRows(dialog, 50, 'bulk-rel-239');
      recordCapture(await capture('p7-launch-02-isolated-240-relations'));
      acceptance.launch = { loadedRenderer, initialGraph: { nodes: 240, edges: 240 }, initialManagerRows: 50 };
      assertReadOnlyBoundaries();
    });

    await step('p7-dark-pagination-sorting-50-100-200-and-overflow', async () => {
      await closeManager();
      await selectDark();
      const colors = await page.evaluate(() => ({ background: getComputedStyle(document.body).backgroundColor, foreground: getComputedStyle(document.body).color }));
      assert.deepEqual(colors, { background: 'rgb(15, 15, 16)', foreground: 'rgb(250, 250, 250)' });
      acceptance.darkColors = colors;
      const dialog = await openManager();
      await setContentSize(1024, 640);
      const dark1024Page1 = await captureManager('p7-dark-1024-page1-50');
      await nextPage(dialog);
      await expectRows(dialog, 50, 'bulk-rel-189');
      await expect(dialog.getByTestId('kg-relation-pagination')).toContainText('51–100 of 240');
      await setRowsPerPage(dialog, 100);
      await expectRows(dialog, 100, 'bulk-rel-239');
      await expect(dialog.getByTestId('kg-relation-pagination')).toContainText('1–100 of 240');
      await nextPage(dialog);
      await expectRows(dialog, 100, 'bulk-rel-139');
      await expect(dialog.getByTestId('kg-relation-pagination')).toContainText('101–200 of 240');
      await nextPage(dialog);
      await expectRows(dialog, 40, 'bulk-rel-039');
      await expect(dialog.getByTestId('kg-relation-pagination')).toContainText('201–240 of 240');
      await setRowsPerPage(dialog, 200);
      await expectRows(dialog, 200, 'bulk-rel-239');
      await expect(dialog.getByTestId('kg-relation-pagination')).toContainText('1–200 of 240');
      const dark1024Page200 = await captureManager('p7-dark-1024-page1-200');
      await nextPage(dialog);
      await expectRows(dialog, 40, 'bulk-rel-039');
      const dark1024Page2 = await captureManager('p7-dark-1024-page2-40-after-200');
      await setRowsPerPage(dialog, 50);
      await setSort(dialog, 'source', 'Source');
      if ((await dialog.getByTestId('kg-relation-sort-direction').innerText()).trim() !== 'Ascending') {
        await dialog.getByTestId('kg-relation-sort-direction').click();
      }
      await expect(dialog.getByTestId('kg-relation-sort-direction')).toHaveText('Ascending');
      await expect(dialog.getByTestId('kg-relation-bulk-rel-000')).toBeVisible();
      await dialog.getByTestId('kg-relation-sort-direction').click();
      await expect(dialog.getByTestId('kg-relation-sort-direction')).toHaveText('Descending');
      await expect(dialog.getByTestId('kg-relation-bulk-rel-000')).toHaveCount(0);
      await setSort(dialog, 'updatedAt', 'Recently updated');
      if ((await dialog.getByTestId('kg-relation-sort-direction').innerText()).trim() !== 'Descending') {
        await dialog.getByTestId('kg-relation-sort-direction').click();
      }
      await expect(dialog.getByTestId('kg-relation-sort-direction')).toHaveText('Descending');
      await expectRows(dialog, 50, 'bulk-rel-239');
      await setContentSize(720, 480);
      const dark720Page50 = await captureManager('p7-dark-720-page1-50');
      await setRowsPerPage(dialog, 200);
      const dark720Page200 = await captureManager('p7-dark-720-page1-200');
      await nextPage(dialog);
      await expectRows(dialog, 40, 'bulk-rel-039');
      const dark720Page2 = await captureManager('p7-dark-720-page2-40-after-200');
      await setRowsPerPage(dialog, 50);
      await setContentSize(1440, 900);
      acceptance.visual = { dark1024Page1, dark1024Page200, dark1024Page2, dark720Page50, dark720Page200, dark720Page2 };
      acceptance.pagination = {
        pageSizes: [50, 100, 200],
        ranges: ['1–50 of 240', '51–100 of 240', '101–200 of 240', '201–240 of 240', '1–200 of 240'],
        completePageBeyond200: true,
        sourceAscendingFirstId: 'bulk-rel-000',
        sortDirectionToggled: true,
      };
      assertReadOnlyBoundaries();
    });

    await step('p7-cross-page-selection-cancel-then-one-atomic-filtered-batch-with-missing', async () => {
      const dialog = await openManager();
      await expectRows(dialog, 50, 'bulk-rel-239');
      await dialog.getByTestId('kg-relation-select-page').click();
      await expect(dialog.getByText('50 selected', { exact: true })).toBeVisible();
      await nextPage(dialog);
      await dialog.getByTestId('kg-relation-select-page').click();
      await expect(dialog.getByText('100 selected', { exact: true })).toBeVisible();
      const cancelBefore = fileFingerprint(relationsBulkFixture.wrelPath);
      await dialog.getByTestId('kg-relation-delete-selected').click();
      const confirm = page.getByTestId('kg-relation-confirm-bulk-delete');
      await expect(confirm).toBeVisible();
      await expect(page.getByText('Delete the 100 selected relationships?', { exact: true })).toBeVisible();
      recordCapture(await capture('p7-bulk-cancel-100-cross-page'));
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(confirm).toHaveCount(0);
      assert.deepEqual(fileFingerprint(relationsBulkFixture.wrelPath), cancelBefore, 'cancel must not write wrel');
      await expect(dialog.getByText('100 selected', { exact: true })).toBeVisible();
      acceptance.cancel = { count: 100, crossPage: true, wrelUnchanged: true };

      await dialog.getByTestId('kg-relation-filter').fill('Bulk');
      await expect(dialog.getByText('236 of 240 relationships match', { exact: true })).toBeVisible();
      // "What is selected is what can be seen": narrowing the filter keeps every
      // selection that still matches instead of clearing the whole selection.
      // 96 of the 100 selected relations match "Bulk"; the four missing-endpoint
      // relations of the fixture do not and leave the selection.
      await expect(dialog.getByText('96 selected', { exact: true })).toBeVisible();
      await expectRows(dialog, 50, 'bulk-rel-238');
      // Every row of the filtered first page is already selected, so the page
      // checkbox stays checked and only the filtered set is added.
      await expect(dialog.getByTestId('kg-relation-select-page')).toBeChecked();
      await dialog.getByTestId('kg-relation-select-filtered').click();
      await expect(dialog.getByText('236 selected', { exact: true })).toBeVisible();
      recordCapture(await capture('p7-bulk-236-filtered-selected'));
      await app.evaluate(({ ipcMain }) => {
        globalThis.__p7DeleteManyCalls = [];
        const handlers = ipcMain._invokeHandlers;
        const original = handlers?.get('semanticRelations:deleteMany');
        if (!handlers || !original) throw new Error('P7 cannot observe semanticRelations:deleteMany invoke handler');
        globalThis.__p7OriginalDeleteManyHandler = original;
        handlers.set('semanticRelations:deleteMany', function observeP7DeleteMany(event, ...args) {
          globalThis.__p7DeleteManyCalls.push({ locationRoot: args[0], ids: Array.isArray(args[1]) ? [...args[1]] : args[1] });
          return globalThis.__p7OriginalDeleteManyHandler.call(this, event, ...args);
        });
      });
      await dialog.getByTestId('kg-relation-delete-selected').click();
      await expect(page.getByText('Delete the 236 selected relationships?', { exact: true })).toBeVisible();
      assert.deepEqual(fileFingerprint(relationsBulkFixture.wrelPath), cancelBefore, 'opening confirmation alone must not write');
      recordCapture(await capture('p7-bulk-confirm-236-before-concurrent-missing'));
      const concurrentDocument = readWrel();
      const concurrentlyMissingIds = ['bulk-rel-000', 'bulk-rel-001'];
      concurrentDocument.relations = concurrentDocument.relations.filter((relation) => !concurrentlyMissingIds.includes(relation.id));
      writeJson(relationsBulkFixture.wrelPath, concurrentDocument);
      acceptance.concurrentMissing = { ids: concurrentlyMissingIds, file: copyWrel('p7-wrel-concurrent-two-removed-before-confirm') };
      await expect(confirm).toBeEnabled({ timeout: 15_000 });
      await confirm.click();
      const notice = page.getByText('Deleted 234 relationships; 2 selected ids were already absent.', { exact: true });
      await expect(notice).toBeVisible({ timeout: 15_000 });
      const remaining = await expectWrelIds(relationsBulkFixture.preservedMissingIds, 'P7 four unselected missing-endpoint relations after one batch');
      const calls = await app.evaluate(() => globalThis.__p7DeleteManyCalls ?? []);
      await app.evaluate(({ ipcMain }) => {
        if (globalThis.__p7OriginalDeleteManyHandler) {
          ipcMain._invokeHandlers.set('semanticRelations:deleteMany', globalThis.__p7OriginalDeleteManyHandler);
        }
        delete globalThis.__p7OriginalDeleteManyHandler;
      });
      assert.equal(calls.length, 1, `one confirmation must emit one atomic batch IPC call: ${JSON.stringify(calls)}`);
      assert.equal(calls[0].locationRoot, relationsBulkFixture.fixtureRoot);
      assert.deepEqual([...calls[0].ids].sort(), relationsBulkFixture.bulkMatches.map((relation) => relation.id).sort());
      assert.equal(calls[0].ids.length, 236);
      assert.deepEqual(remaining.relations.map((relation) => relation.id).sort(), [...relationsBulkFixture.preservedMissingIds].sort());
      await dialog.getByTestId('kg-relation-filter').fill('');
      await expectRows(dialog, 4);
      await expect(dialog.getByText('Authored relationships (4)', { exact: true })).toBeVisible();
      await expect(dialog.getByText(/^\d+ selected$/)).toHaveCount(0);
      recordCapture(await capture('p7-bulk-after-delete-four-missing-preserved'));
      acceptance.batch = {
        filter: 'Bulk',
        filteredCount: 236,
        keptAfterFilter: 96,
        selectedAllFiltered: true,
        candidateCount: 236,
        ipcCalls: calls,
        deletedCount: 234,
        alreadyAbsentCount: 2,
        notice: await notice.textContent(),
        remainingIds: remaining.relations.map((relation) => relation.id).sort(),
        after: copyWrel('p7-wrel-after-bulk-four-preserved'),
        selectionCleared: true,
      };
      assertReadOnlyBoundaries();
    });

    await step('p7-graph-linkage-and-reload-persistence', async () => {
      await closeManager();
      await page.getByText('4 nodes · 4 semantic relationships', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 });
      const graph = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 4 && chart?.edges.length === 4 ? chart : null;
      }, 15_000, 'P7 graph after batch deletion');
      assert.deepEqual(graph.edges.map((edge) => edge.id.replace(/^semantic:/, '')).sort(), [...relationsBulkFixture.preservedMissingIds].sort());
      recordCapture(await capture('p7-graph-after-bulk-four-preserved'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('kg-graph-summary').waitFor({ state: 'visible', timeout: 45_000 });
      await selectGraphMode('semantic');
      const reloadedGraph = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 4 && chart?.edges.length === 4 ? chart : null;
      }, 30_000, 'P7 reloaded graph persistence');
      const persisted = await expectWrelIds(relationsBulkFixture.preservedMissingIds, 'P7 wrel after reload');
      const dialog = await openManager();
      await expect(dialog.getByText('Authored relationships (4)', { exact: true })).toBeVisible();
      await expectRows(dialog, 4);
      const managerIds = await dialog.locator('[data-testid^="kg-relation-bulk-rel-"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid').slice('kg-relation-'.length)));
      assert.deepEqual(managerIds.sort(), [...relationsBulkFixture.preservedMissingIds].sort());
      recordCapture(await capture('p7-reload-01-four-persisted'));
      acceptance.reload = { graph: { nodes: reloadedGraph.nodes.length, edges: reloadedGraph.edges.length }, persistedIds: persisted.relations.map((relation) => relation.id), after: copyWrel('p7-wrel-after-reload-four') };
      assertReadOnlyBoundaries();
    });

    await step('p7-single-create-update-delete-retained-after-bulk', async () => {
      const dialog = await openManager();
      await fillTag(dialog, 'kg-relation-source', 'Single Source');
      await fillTag(dialog, 'kg-relation-target', 'Single Target');
      await chooseType(dialog, 'related');
      await dialog.getByTestId('kg-relation-save').click();
      const createdDocument = await poll(async () => {
        const current = readWrel();
        const created = current.relations.find((relation) => relation.source.kind === 'tag' && relation.source.tag === 'Single Source');
        return current.relations.length === 5 && created ? { current, created } : null;
      }, 15_000, 'P7 single relation creation');
      const created = createdDocument.created;
      assert.deepEqual(created.target, { kind: 'tag', tag: 'Single Target' });
      await expect(dialog.getByTestId(`kg-relation-${created.id}`)).toBeVisible();
      recordCapture(await capture('p7-single-01-created'));
      await dialog.getByTestId(`kg-relation-edit-${created.id}`).click();
      await fillTag(dialog, 'kg-relation-target', 'Edited Target');
      await chooseType(dialog, 'broader');
      await dialog.getByTestId('kg-relation-save').click();
      const edited = await poll(async () => {
        const relation = readWrel().relations.find((candidate) => candidate.id === created.id);
        return relation?.type === 'broader' && relation.target.kind === 'tag' && relation.target.tag === 'Edited Target' ? relation : null;
      }, 15_000, 'P7 single relation update');
      assert.equal(edited.source.tag, 'Single Source');
      recordCapture(await capture('p7-single-02-edited'));
      await dialog.getByTestId(`kg-relation-delete-${created.id}`).click();
      await page.getByTestId('kg-relation-confirm-delete').click();
      const finalDocument = await expectWrelIds(relationsBulkFixture.preservedMissingIds, 'P7 single deletion returns to four preserved relations');
      assert.ok(!finalDocument.relations.some((relation) => relation.id === created.id));
      await expect(dialog.getByText('Authored relationships (4)', { exact: true })).toBeVisible();
      recordCapture(await capture('p7-single-03-deleted'));
      acceptance.singleCrud = { id: created.id, created: true, edited: true, deleted: true, final: copyWrel('p7-wrel-after-single-crud-four') };
      await closeManager();
      const finalChart = await poll(async () => {
        const chart = await readChartSnapshot();
        return chart?.nodes.length === 4 && chart?.edges.length === 4 ? chart : null;
      }, 15_000, 'P7 final graph after single CRUD');
      acceptance.finalGraph = { nodes: finalChart.nodes.length, edges: finalChart.edges.length };
      acceptance.realTestWrelAfter = copyWrel('p7-real-test-wrel-after', path.join(REAL_TEST_ROOT, '.whale', 'wrel.json'));
      assert.deepEqual(acceptance.realTestWrelAfter.file, acceptance.realTestWrelBefore.file, 'real Test wrel must remain byte-identical');
      assertReadOnlyBoundaries();
      assert.deepEqual(diagnosticCounts(), { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 }, 'P7 requires zero renderer diagnostics');
    });
  };

  const runSemanticAcceptance = async () => {
    assert.ok(semanticFixture || mixedFixture, 'semantic/mixed acceptance requires an isolated fixture');
    result.semanticAcceptance = { wrelEvidence: [] };
    result.mixedAcceptance = MIXED_ACCEPTANCE ? { wrelEvidence: [] } : undefined;
    const wrelPath = MIXED_ACCEPTANCE ? mixedFixture.wrelPath : semanticFixture.wrelPath;
    const readWrel = async (expectedCount) =>
      poll(
        async () => {
          if (!fs.existsSync(wrelPath)) return null;
          const document = JSON.parse(fs.readFileSync(wrelPath, 'utf8'));
          return document.version === 2 && document.relations.length === expectedCount
            ? document
            : null;
        },
        10_000,
        `isolated wrel.json to contain ${expectedCount} relations`
      );
    const copyWrel = (name, document) => {
      const destination = path.join(captureDirectory, `${name}.json`);
      assertWithin(captureDirectory, destination);
      writeJson(destination, document);
      const evidence = {
        name,
        path: destination,
        sha256: fileFingerprint(destination).sha256,
        relations: document.relations,
      };
      (MIXED_ACCEPTANCE ? result.mixedAcceptance : result.semanticAcceptance).wrelEvidence.push(evidence);
      saveResult();
      return evidence;
    };
    const recordUiIssue = (issue) => {
      if (!result.uiIssues.some((candidate) => candidate.code === issue.code)) {
        result.uiIssues.push(issue);
        saveResult();
      }
    };
    const closeRelationsDialog = async () => {
      const dialog = page.getByTestId('kg-relations-dialog');
      await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const fillTagAutocomplete = async (testId, value) => {
      const input = page.getByTestId(testId);
      await expect(input).toHaveCount(1);
      await input.fill(value);
      const option = page.getByRole('option', { name: value, exact: true });
      await option.waitFor({ state: 'visible' });
      await input.press('ArrowDown');
      await input.press('Enter');
      await expect(input).toHaveValue(value);
    };
    const chooseRelationType = async (type) => {
      const control = page.getByRole('combobox', { name: 'Relation type', exact: true });
      await expect(control).toHaveCount(1);
      await control.click();
      const option = page.locator(`[role="option"][data-value="${type}"]`);
      await option.waitFor({ state: 'visible' });
      await option.click();
      await expect(page.getByTestId('kg-relation-type')).toHaveValue(type);
    };
    const saveNewRelation = async (source, type, target, expectedCount, screenshotName) => {
      await fillTagAutocomplete('kg-relation-source', source);
      await chooseRelationType(type);
      await fillTagAutocomplete('kg-relation-target', target);
      const formCapture = await capture(`${screenshotName}-form`);
      await page.getByTestId('kg-relation-save').click();
      const document = await readWrel(expectedCount);
      await expect(page.getByTestId('kg-relation-source')).toHaveValue('');
      await expect(page.getByTestId('kg-relation-target')).toHaveValue('');
      return { document, formCapture };
    };
    const openManageRelations = async () => {
      const button = page.getByTestId('kg-manage-relations');
      await expect(button).toBeEnabled();
      await button.click();
      const dialog = page.getByTestId('kg-relations-dialog');
      await dialog.waitFor({ state: 'visible' });
      return dialog;
    };
    const assertSemanticVisualEncoding = (chart, expectedCount) => {
      assert.equal(chart.edges.length, expectedCount, 'semantic chart edge count');
      for (const edge of chart.edges) {
        assert.equal(edge.kind, 'semantic');
        const directed = edge.relationType !== 'related';
        assert.equal(
          Array.isArray(edge.symbol) && edge.symbol.includes('arrow'),
          directed,
          `${edge.relationType} arrow direction must match directed=${directed}`
        );
        if (directed) assert.deepEqual(edge.symbolSize, [0, 9], 'directed semantic arrow size');
        assert.equal(edge.label?.show, false, 'semantic edge labels start unobtrusive');
        assert.equal(edge.emphasisLabel?.show, true, 'semantic edge label appears on emphasis');
        assert.ok(edge.emphasisLabel?.formatter, 'semantic emphasis label needs text');
        assert.ok(Number.isFinite(edge.lineStyle?.curveness), 'semantic edge needs numeric curveness');
      }
    };
    const semanticLabelFooterCollisions = (chart) => {
      const zoom = Math.abs(chart.debug.optionZoom || 1);
      const footerTop = chart.height - 26;
      return chart.nodes.flatMap((node) => {
        // Names take turns on the four sides of their marker; the side only
        // changes how far down a name reaches.
        if (!node.labelShow || !node.labelPosition || !node.center) return [];
        const rawSize = Array.isArray(node.symbolSize)
          ? Math.max(...node.symbolSize)
          : Number(node.symbolSize);
        if (!Number.isFinite(rawSize)) return [];
        const effectiveRadius = (rawSize * zoom) / 2;
        const lineHeight = node.labelFontSize * 1.2;
        const labelTop = node.labelPosition === 'bottom'
          ? node.center.y + effectiveRadius + node.labelDistance
          : node.labelPosition === 'top'
            ? node.center.y - effectiveRadius - node.labelDistance - lineHeight
            : node.center.y - lineHeight / 2;
        const labelBottom = labelTop + lineHeight;
        const footerHorizontalRange = node.center.x < Math.min(430, chart.width);
        return labelBottom > footerTop && footerHorizontalRange
          ? [{ id: node.id, center: node.center, position: node.labelPosition, rawSize, zoom, effectiveRadius, labelTop, labelBottom, footerTop }]
          : [];
      });
    };

    const runMixedAcceptance = async () => {
      const readMixedWrel = async (expectedCount, version = 2, matches = null) =>
        poll(async () => {
          if (!fs.existsSync(wrelPath)) return null;
          const document = JSON.parse(fs.readFileSync(wrelPath, 'utf8'));
          return document.version === version && document.relations.length === expectedCount && (!matches || matches(document))
            ? document
            : null;
        }, 12_000, `mixed wrel v${version} to contain ${expectedCount} relations`);
      const copyMixedWrel = (name) => {
        const document = JSON.parse(fs.readFileSync(wrelPath, 'utf8'));
        return copyWrel(name, document);
      };
      const addMixedLocation = async (targetFixture, locationName) => {
        await app.evaluate(({ dialog }, root) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
        }, targetFixture.fixtureRoot);
        await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
        const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
        await dialog.waitFor({ state: 'visible' });
        await dialog.getByRole('textbox', { name: 'Location name', exact: true }).fill(locationName);
        await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
        const pathInput = dialog.getByRole('textbox', { name: 'Folder path', exact: true });
        await poll(async () => (await pathInput.inputValue()) || null, 8_000, `${locationName} path`);
        assert.equal(await pathInput.inputValue(), targetFixture.fixtureRoot);
        await dialog.getByRole('button', { name: 'Add', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 45_000 });
        await page.getByRole('button', { name: new RegExp(locationName) }).click();
        activeLocationIsReal = false;
        await selectView('List view');
        await openKnowledgeGraph();
      };
      const remountMixedGraph = async (expectLoadError = false) => {
        await selectView('List view');
        await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 30_000 });
        if (expectLoadError) {
          await selectView('Knowledge graph');
          await page.getByTestId('knowledge-graph-view').waitFor({ state: 'visible', timeout: 30_000 });
          return;
        }
        await openKnowledgeGraph();
      };
      const chooseEndpointKind = async (testId, kind) => {
        const input = page.getByTestId(testId);
        const combobox = input.locator('..').getByRole('combobox');
        await expect(combobox).toHaveCount(1);
        if ((await input.inputValue()) !== kind) {
          await combobox.click();
          await page.locator(`[role="option"][data-value="${kind}"]`).click();
        }
        await expect(input).toHaveValue(kind);
      };
      const fillEndpoint = async (testId, kind, value) => {
        await chooseEndpointKind(`${testId}-kind`, kind);
        const input = page.getByTestId(testId);
        if (kind === 'tag') await fillTagAutocomplete(testId, value);
        else {
          await input.fill(value);
          await expect(input).toHaveValue(value);
        }
      };
      const selectGraphEndpoint = async (kind, value) => {
        const input = page.getByTestId('kg-node-select');
        await input.fill(kind === 'tag' ? value : path.basename(value));
        const base = kind === 'tag' ? value : path.basename(value);
        const kindLabel = kind === 'tag' ? 'Tag' : kind === 'file' ? 'File' : 'Folder';
        const option = page.getByRole('option', { name: new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+${kindLabel}(?:\\s+Missing)?$`) });
        await option.waitFor({ state: 'visible', timeout: 10_000 });
        await input.press('ArrowDown');
        await input.press('Enter');
        await expect(input).toHaveValue(base);
        await page.getByTestId('kg-details').waitFor({ state: 'visible' });
      };
      const mixedNodeId = (kind, relativePath) => `${kind}:${path.resolve(mixedFixture.fixtureRoot, relativePath)}`;
      const expectMixedDetailsPath = async (relativePath) => {
        await poll(async () => {
          const text = (await page.getByTestId('kg-details').innerText()).replace(/\\/g, '/');
          return text.includes(relativePath) ? text : null;
        }, 8_000, `Details to show ${relativePath}`);
      };
      const relationById = (document, id) => {
        const relation = document.relations.find((candidate) => candidate.id === id);
        assert.ok(relation, `relation ${id} must persist`);
        return relation;
      };
      const waitMixedSummary = async (nodes, relations) => {
        await page.getByTestId('kg-graph-summary')
          .getByText(`${nodes} nodes · ${relations} semantic relationships`, { exact: true })
          .waitFor({ state: 'visible', timeout: 30_000 });
      };
      await step('mixed-real-test-default-cooccurrence-read-only', async () => {
        await setContentSize(1440, 900);
        const graph = await openKnowledgeGraph();
        await expect(roleWithin('kg-graph-mode', 'combobox')).toContainText('Co-occurrence');
        const chart = await readChartSnapshot();
        assert.ok(chart.nodes.length > 0 && chart.edges.every((edge) => edge.kind === 'cooccurrence'));
        const screenshot = await capture('mixed-real-01-default-cooccurrence');
        assert.equal(fileFingerprint(path.join(REAL_TEST_ROOT, '.whale', 'wrel.json')), null);
        return { route: graph.route, nodes: chart.nodes.length, edges: chart.edges.length, screenshot: screenshot.file };
      });

      await step('mixed-real-test-empty-read-only', async () => {
        await selectGraphMode('semantic');
        await page.getByText('No semantic relationships yet. Create the first statement to start your knowledge graph.', { exact: true }).waitFor({ state: 'visible' });
        await expect(page.getByTestId('kg-graph-canvas')).toHaveCount(0);
        const screenshot = await capture('mixed-real-02-empty-no-writes');
        for (const [key, filePath] of Object.entries(protectedRealFiles)) {
          assert.deepEqual(fileFingerprint(filePath), protectedRealBefore[key], `real Test ${key} unchanged`);
        }
        return { empty: true, realWrelCreated: false, screenshot: screenshot.file };
      });

      await step('mixed-add-isolated-v1-location', async () => {
        await addMixedLocation(mixedFixture, 'P3 mixed isolated');
        const screenshot = await capture('mixed-isolated-01-location-added');
        return { fixtureRoot: mixedFixture.fixtureRoot, screenshot: screenshot.file };
      });

      if (!MIXED_STRESS_ONLY) {
        await step('mixed-v1-load-is-read-only', async () => {
          await selectGraphMode('semantic');
          await waitMixedSummary(2, 1);
          const chart = await readChartSnapshot();
          assertSemanticVisualEncoding(chart, 1);
          assert.ok(chart.nodes.every((node) => node.kind === 'tag'));
          const before = fileFingerprint(wrelPath);
          const graphShot = await capture('mixed-v1-01-two-tag-graph');
          await openManageRelations();
          await expect(page.getByTestId(`kg-relation-${MIXED_V1_ID}`)).toHaveCount(1);
          const dialogShot = await capture('mixed-v1-02-dialog-loaded');
          assert.deepEqual(fileFingerprint(wrelPath), before, 'v1 read and dialog must not migrate on disk');
          const evidence = copyMixedWrel('mixed-wrel-01-v1-read-unchanged');
          return { before, after: fileFingerprint(wrelPath), graphShot: graphShot.file, dialogShot: dialogShot.file, evidence };
        });

        await step('mixed-v1-edit-migrates-v2-preserving-identity', async () => {
          const legacy = mixedFixture.legacy.relations[0];
          await page.getByTestId(`kg-relation-edit-${MIXED_V1_ID}`).click();
          await fillEndpoint('kg-relation-target', 'tag', 'Score');
          const form = await capture('mixed-v1-03-edit-target-score-form');
          await page.getByTestId('kg-relation-save').click();
          const document = await readMixedWrel(1, 2);
          const relation = relationById(document, MIXED_V1_ID);
          assert.deepEqual(relation.source, { kind: 'tag', tag: 'Music' });
          assert.deepEqual(relation.target, { kind: 'tag', tag: 'Score' });
          assert.equal(relation.createdAt, legacy.createdAt);
          assert.ok(Date.parse(relation.updatedAt) > Date.parse(legacy.updatedAt));
          const dialogShot = await capture('mixed-v1-04-v2-dialog');
          const evidence = copyMixedWrel('mixed-wrel-02-v2-after-legacy-edit');
          return { relation, form: form.file, dialogShot: dialogShot.file, evidence };
        });

        let tagFileId;
        await step('mixed-create-tag-to-file-with-relative-path', async () => {
          await fillEndpoint('kg-relation-source', 'tag', 'Music');
          await chooseRelationType('references');
          await fillEndpoint('kg-relation-target', 'file', MIXED_FILE_PATH);
          await expect(page.getByTestId('kg-relation-target-browse')).toBeVisible();
          const form = await capture('mixed-create-01-tag-file-form');
          await page.getByTestId('kg-relation-save').click();
          const document = await readMixedWrel(2);
          const relation = document.relations.find((candidate) =>
            candidate.source.kind === 'tag' && candidate.target.kind === 'file');
          assert.ok(relation);
          assert.deepEqual(relation.target, { kind: 'file', path: MIXED_FILE_PATH });
          tagFileId = relation.id;
          const dialogShot = await capture('mixed-create-02-tag-file-dialog');
          const evidence = copyMixedWrel('mixed-wrel-03-tag-file-created');
          return { relation, form: form.file, dialogShot: dialogShot.file, evidence };
        });

        let fileDirectoryId;
        await step('mixed-create-file-to-directory-with-relative-paths', async () => {
          await fillEndpoint('kg-relation-source', 'file', MIXED_FILE_PATH);
          await chooseRelationType('part-of');
          await fillEndpoint('kg-relation-target', 'directory', MIXED_DIRECTORY_PATH);
          await expect(page.getByTestId('kg-relation-source-browse')).toBeVisible();
          await expect(page.getByTestId('kg-relation-target-browse')).toBeVisible();
          const form = await capture('mixed-create-03-file-directory-form-browse-visible');
          await page.getByTestId('kg-relation-save').click();
          const document = await readMixedWrel(3);
          const relation = document.relations.find((candidate) =>
            candidate.source.kind === 'file' && candidate.target.kind === 'directory');
          assert.ok(relation);
          assert.deepEqual(relation.source, { kind: 'file', path: MIXED_FILE_PATH });
          assert.deepEqual(relation.target, { kind: 'directory', path: MIXED_DIRECTORY_PATH });
          fileDirectoryId = relation.id;
          const dialogShot = await capture('mixed-create-04-three-mixed-relations-dialog');
          const evidence = copyMixedWrel('mixed-wrel-04-three-mixed-relations');
          return { relation, tagFileId, form: form.file, dialogShot: dialogShot.file, evidence };
        });

        await step('mixed-graph-icons-arrows-and-existing-paths', async () => {
          await closeRelationsDialog();
          await waitMixedSummary(4, 3);
          const chart = await readChartSnapshot();
          assert.equal(chart.nodes.length, 4);
          assertSemanticVisualEncoding(chart, 3);
          const file = chart.nodes.find((node) => node.id === mixedNodeId('file', MIXED_FILE_PATH));
          const directory = chart.nodes.find((node) => node.id === mixedNodeId('directory', MIXED_DIRECTORY_PATH));
          assert.ok(file && directory, JSON.stringify(chart.nodes.map((node) => ({ id: node.id, kind: node.kind, path: node.path }))));
          assert.equal(file.symbol, 'roundRect');
          assert.equal(directory.symbol, 'diamond');
          assert.ok(chart.nodes.filter((node) => node.kind === 'tag').every((node) => node.symbol === 'circle'));
          assert.ok(chart.nodes.every((node) => !node.missing));
          assert.ok(chart.edges.every((edge) => edge.lineStyle?.type !== 'dashed'));
          const evidence = copyMixedWrel('mixed-wrel-05-graph-existing-paths');
          const screenshot = await capture('mixed-graph-01-file-folder-icons-arrows');
          return { nodes: chart.nodes.map(({ id, kind, symbol, path: value, missing }) => ({ id, kind, symbol, path: value, missing })), screenshot: screenshot.file, evidence };
        });

        await step('mixed-file-details-reveal-opens-and-locates', async () => {
          await selectGraphEndpoint('file', MIXED_FILE_PATH);
          await expectMixedDetailsPath(MIXED_FILE_PATH);
          const reveal = page.getByTestId('kg-reveal-semantic-entry');
          await expect(reveal).toBeEnabled();
          const before = await capture('mixed-details-01-file-existing-path');
          await reveal.click();
          await page.getByRole('tab', { name: 'score.txt', exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
          const openedTab = page.getByRole('tab', { name: 'score.txt', exact: false }).last();
          await expect(openedTab).toHaveAttribute('aria-selected', 'true');
          await page.getByRole('button', { name: 'assets', exact: true }).waitFor({ state: 'visible' });
          const after = await capture('mixed-details-02-file-reveal-opened-tab');
          await openedTab.getByRole('button', { name: 'Close', exact: true }).click();
          await openKnowledgeGraph();
          await page.getByTestId('kg-node-select').waitFor({ state: 'visible' });
          const evidence = copyMixedWrel('mixed-wrel-06-file-reveal-read-only');
          return { path: MIXED_FILE_PATH, opened: true, parentLocated: true, before: before.file, after: after.file, evidence };
        });

        await step('mixed-directory-details-reveal-navigates', async () => {
          await selectGraphEndpoint('directory', MIXED_DIRECTORY_PATH);
          await expectMixedDetailsPath(MIXED_DIRECTORY_PATH);
          const reveal = page.getByTestId('kg-reveal-semantic-entry');
          await expect(reveal).toBeEnabled();
          const before = await capture('mixed-details-03-directory-existing-path');
          await reveal.click();
          await page.getByRole('navigation', { name: 'breadcrumb', exact: true }).getByRole('button', { name: 'classical', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
          const breadcrumbNames = await page.locator('[aria-label="breadcrumb"], nav').allTextContents();
          assert.ok(breadcrumbNames.some((text) => text.includes('collections') && text.includes('classical')));
          const after = await capture('mixed-details-04-directory-navigated');
          const evidence = copyMixedWrel('mixed-wrel-07-directory-reveal-read-only');
          await openKnowledgeGraph();
          return { path: MIXED_DIRECTORY_PATH, navigated: true, before: before.file, after: after.file, evidence };
        });

        await step('mixed-external-rename-relayout-missing-without-relation-loss', async () => {
          fs.renameSync(path.join(mixedFixture.fixtureRoot, MIXED_FILE_PATH), path.join(mixedFixture.fixtureRoot, MIXED_RENAMED_FILE_PATH));
          const before = fileFingerprint(wrelPath);
          await page.getByTestId('kg-relayout').click();
          await poll(async () => {
            const chart = await readChartSnapshot();
            return chart.nodes.find((node) => node.id === mixedNodeId('file', MIXED_FILE_PATH))?.missing ? chart : null;
          }, 30_000, 'external file rename to mark node missing');
          const chart = await readChartSnapshot();
          assert.equal(chart.nodes.length, 4);
          assert.equal(chart.edges.length, 3);
          const missing = chart.nodes.find((node) => node.id === mixedNodeId('file', MIXED_FILE_PATH));
          assert.equal(missing.symbol, 'roundRect');
          assert.equal(missing.itemStyle?.borderType, 'dashed', 'missing endpoint must use a dashed node border');
          assert.deepEqual(fileFingerprint(wrelPath), before, 'missing inspection must not delete relations');
          await selectGraphEndpoint('file', MIXED_FILE_PATH);
          await expectMixedDetailsPath(MIXED_FILE_PATH);
          await expect(page.getByTestId('kg-reveal-semantic-entry')).toBeDisabled();
          const graphShot = await capture('mixed-missing-01-dashed-edges-after-relayout');
          const detailsShot = await capture('mixed-missing-02-details-reveal-disabled');
          const evidence = copyMixedWrel('mixed-wrel-08-missing-relations-preserved');
          return { missing, dashedEdges: chart.edges.filter((edge) => edge.lineStyle?.type === 'dashed').map((edge) => edge.id), graphShot: graphShot.file, detailsShot: detailsShot.file, evidence };
        });

      await step('mixed-missing-unchanged-path-allows-type-edit', async () => {
          await openManageRelations();
          await page.getByTestId(`kg-relation-edit-${tagFileId}`).click();
          await expect(page.getByTestId('kg-relation-target')).toHaveValue(MIXED_FILE_PATH);
          await chooseRelationType('depends-on');
          await expect(page.getByTestId('kg-relation-save')).toBeEnabled();
          const formShot = await capture('mixed-missing-03-type-edit-with-unchanged-missing-path');
          await page.getByTestId('kg-relation-save').click();
          const document = await readMixedWrel(3, 2, (candidate) => relationById(candidate, tagFileId).type === 'depends-on');
          const relation = relationById(document, tagFileId);
          assert.equal(relation.type, 'depends-on');
          assert.deepEqual(relation.target, { kind: 'file', path: MIXED_FILE_PATH });
          const dialogShot = await capture('mixed-missing-04-type-edit-saved-without-relink');
          const evidence = copyMixedWrel('mixed-wrel-09-missing-type-edit-preserved-path');
          await closeRelationsDialog();
          await page.getByTestId('kg-relayout').click();
          const chart = await poll(async () => {
            const snapshot = await readChartSnapshot();
            return snapshot.nodes.find((node) => node.id === mixedNodeId('file', MIXED_FILE_PATH))?.missing ? snapshot : null;
          }, 20_000, 'type-only edit to retain missing endpoint');
          assert.equal(chart.nodes.find((node) => node.id === mixedNodeId('file', MIXED_FILE_PATH))?.itemStyle?.borderType, 'dashed');
          return { relation, formShot: formShot.file, dialogShot: dialogShot.file, evidence };
        });

        await step('mixed-explicit-relink-both-file-endpoints', async () => {
          await openManageRelations();
          await page.getByTestId(`kg-relation-edit-${tagFileId}`).click();
          await fillEndpoint('kg-relation-target', 'file', MIXED_RENAMED_FILE_PATH);
          const firstForm = await capture('mixed-relink-01-tag-file-new-relative-path');
          await page.getByTestId('kg-relation-save').click();
          let document = await readMixedWrel(3, 2, (candidate) => relationById(candidate, tagFileId).target.path === MIXED_RENAMED_FILE_PATH);
          assert.deepEqual(relationById(document, tagFileId).target, { kind: 'file', path: MIXED_RENAMED_FILE_PATH });
          const firstEvidence = copyMixedWrel('mixed-wrel-09-first-explicit-relink');
          await page.getByTestId(`kg-relation-edit-${fileDirectoryId}`).click();
          await fillEndpoint('kg-relation-source', 'file', MIXED_RENAMED_FILE_PATH);
          const secondForm = await capture('mixed-relink-02-file-directory-new-relative-path');
          await page.getByTestId('kg-relation-save').click();
          document = await readMixedWrel(3, 2, (candidate) => relationById(candidate, fileDirectoryId).source.path === MIXED_RENAMED_FILE_PATH);
          assert.deepEqual(relationById(document, fileDirectoryId).source, { kind: 'file', path: MIXED_RENAMED_FILE_PATH });
          assert.equal(document.relations.length, 3);
          assert.ok(document.relations.some((relation) => relation.id === MIXED_V1_ID));
          const dialogShot = await capture('mixed-relink-03-dialog-three-stable-ids');
          const secondEvidence = copyMixedWrel('mixed-wrel-10-both-explicit-relinks');
          await closeRelationsDialog();
          await page.getByTestId('kg-relayout').click();
          await waitMixedSummary(4, 3);
          const chart = await readChartSnapshot();
          assert.ok(chart.nodes.every((node) => !node.missing));
          assert.ok(chart.nodes.every((node) => node.itemStyle?.borderType !== 'dashed'));
          assert.ok(chart.nodes.some((node) => node.id === mixedNodeId('file', MIXED_RENAMED_FILE_PATH) && !node.missing));
          const graphShot = await capture('mixed-relink-04-graph-existing-after-explicit-relink');
          return { tagFileId, fileDirectoryId, firstForm: firstForm.file, secondForm: secondForm.file, dialogShot: dialogShot.file, graphShot: graphShot.file, firstEvidence, secondEvidence };
        });

        await step('mixed-corrupt-upsert-rejected-preserved-then-external-retry', async () => {
          const validRaw = fs.readFileSync(wrelPath, 'utf8');
          const validEvidence = copyMixedWrel('mixed-wrel-13-valid-before-corrupt');
          const malformedRaw = '{"version":2,"relations":[';
          await openManageRelations();
          fs.writeFileSync(wrelPath, malformedRaw, 'utf8');
          const malformedFingerprint = fileFingerprint(wrelPath);
          await fillEndpoint('kg-relation-source', 'tag', 'Score');
          await chooseRelationType('depends-on');
          await fillEndpoint('kg-relation-target', 'tag', 'Music');
          await page.getByTestId('kg-relation-save').click();
          const dialog = page.getByTestId('kg-relations-dialog');
          await dialog.getByText(/Malformed semantic relationships at/).waitFor({ state: 'visible' });
          await expect(page.getByTestId('kg-relation-save')).toBeEnabled();
          assert.equal(fs.readFileSync(wrelPath, 'utf8'), malformedRaw, 'failed upsert must preserve corrupt bytes');
          assert.deepEqual(fileFingerprint(wrelPath), malformedFingerprint);
          const sidecarEntries = fs.readdirSync(path.dirname(wrelPath));
          assert.deepEqual(sidecarEntries.filter((name) => name.startsWith('wrel') && name !== 'wrel.json'), [], 'corrupt save must not quarantine/rewrite');
          const rejectedShot = await capture('mixed-corrupt-01-upsert-rejected-original-preserved');
          const corruptEvidence = path.join(captureDirectory, 'mixed-wrel-14-corrupt-preserved-after-rejected-upsert.json');
          fs.writeFileSync(corruptEvidence, malformedRaw, 'utf8');
          await closeRelationsDialog();
          await remountMixedGraph(true);
          await page.getByText(/Could not load semantic relationships:/).waitFor({ state: 'visible', timeout: 15_000 });
          const loadErrorShot = await capture('mixed-corrupt-02-load-error-before-retry');
          assert.equal(fs.readFileSync(wrelPath, 'utf8'), malformedRaw);
          fs.writeFileSync(wrelPath, validRaw, 'utf8');
          await page.getByRole('button', { name: 'Retry', exact: true }).click();
          await waitMixedSummary(4, 3);
          assert.equal(fs.readFileSync(wrelPath, 'utf8'), validRaw, 'Retry must recover the externally restored document');
          const recoveredShot = await capture('mixed-corrupt-03-external-restored-retry-recovered');
          const recoveredEvidence = copyMixedWrel('mixed-wrel-15-externally-restored-after-retry');
          return {
            malformedFingerprint,
            corruptPreservedAfterUpsert: true,
            quarantineCreated: false,
            retryRecovered: true,
            validEvidence,
            corruptEvidence,
            recoveredEvidence,
            rejectedShot: rejectedShot.file,
            loadErrorShot: loadErrorShot.file,
            recoveredShot: recoveredShot.file,
          };
        });

        await step('mixed-dark-1440-graph-and-form', async () => {
          await selectDark();
          await setContentSize(1440, 900);
          const graphShot = await capture('mixed-dark-01-wide-1440-graph');
          await openManageRelations();
          await page.getByTestId(`kg-relation-edit-${fileDirectoryId}`).click();
          const formShot = await capture('mixed-dark-02-wide-1440-file-directory-form');
          const evidence = copyMixedWrel('mixed-wrel-11-dark-wide-read-only');
          return { graphShot: graphShot.file, formShot: formShot.file, evidence };
        });

        await step('mixed-dark-720-toolbar-form-details-no-overflow', async () => {
          const viewport = await setContentSize(720, 640);
          const dialog = page.getByTestId('kg-relations-dialog');
          const dialogBounds = await dialog.boundingBox();
          assert.ok(dialogBounds.x >= 0 && dialogBounds.x + dialogBounds.width <= viewport.width + 1);
          const controlBounds = {};
          for (const testId of ['kg-relation-source-kind', 'kg-relation-source', 'kg-relation-target-kind', 'kg-relation-target', 'kg-relation-save']) {
            const locator = testId.endsWith('-kind') ? page.getByTestId(testId).locator('..') : page.getByTestId(testId);
            const bounds = await locator.boundingBox();
            assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1, `${testId} horizontal overflow`);
            controlBounds[testId] = bounds;
          }
          const formShot = await capture('mixed-dark-03-narrow-720-form');
          await closeRelationsDialog();
          const toolbarShot = await capture('mixed-dark-04-narrow-720-toolbar');
          await selectGraphEndpoint('directory', MIXED_DIRECTORY_PATH);
          const details = page.getByTestId('kg-details');
          await expectMixedDetailsPath(MIXED_DIRECTORY_PATH);
          const detailsBounds = await details.boundingBox();
          assert.ok(detailsBounds.x >= 0 && detailsBounds.x + detailsBounds.width <= viewport.width + 1);
          const detailsShot = await capture('mixed-dark-05-narrow-720-details');
          const evidence = copyMixedWrel('mixed-wrel-12-dark-narrow-read-only');
          return { viewport, dialogBounds, controlBounds, detailsBounds, formShot: formShot.file, toolbarShot: toolbarShot.file, detailsShot: detailsShot.file, evidence };
        });
      }

      const readInspectionIpcCalls = async (root) => {
        const calls = await app.evaluate(() => Array.isArray(globalThis.__kgMixedInspectionCalls)
          ? globalThis.__kgMixedInspectionCalls.map((call) => ({ ...call }))
          : []);
        fs.writeFileSync(inspectionIpcLog, `${JSON.stringify(calls, null, 2)}\n`, 'utf8');
        return calls.filter((entry) => typeof entry.count === 'number' && (!root || entry.root === root));
      };

      await step('mixed-install-inspection-probe', async () => {
        const probe = await app.evaluate(({ ipcMain }, channel) => {
          const handlers = ipcMain && ipcMain._invokeHandlers;
          const original = handlers && handlers.get(channel);
          if (typeof original !== 'function') {
            return { available: false, wrapped: false, reason: `${channel} main handler unavailable` };
          }
          globalThis.__kgMixedInspectionCalls = [];
          handlers.set(channel, function inspected(event, ...args) {
            globalThis.__kgMixedInspectionCalls.push({
              root: args[0],
              count: Array.isArray(args[1]) ? args[1].length : -1,
              at: new Date().toISOString(),
            });
            return original.call(this, event, ...args);
          });
          return {
            available: true,
            wrapped: handlers.get(channel) !== original,
            kind: 'main-process ipcMain invoke-handler wrapper',
            channel,
          };
        }, 'semanticRelations:inspectPaths');
        assert.ok(probe.available && probe.wrapped, 'inspection probe must wrap the real main IPC handler');
        result.mixedInspectionProbe = { ...probe, log: inspectionIpcLog };
        result.mixedAcceptance.inspectionProbe = probe;
        const screenshot = await capture('mixed-stress-00-inspection-probe-ready');
        return { ...result.mixedInspectionProbe, screenshot: screenshot.file };
      });

      await step('mixed-add-1200-endpoint-3600-relation-fixture', async () => {
        const before = fileFingerprint(mixedStressFixture.wrelPath);
        await addMixedLocation(mixedStressFixture, 'P3 mixed stress');
        const screenshot = await capture('mixed-stress-01-location-added');
        assert.deepEqual(fileFingerprint(mixedStressFixture.wrelPath), before);
        return { fixtureRoot: mixedStressFixture.fixtureRoot, before, screenshot: screenshot.file };
      });

      await step('mixed-stress-1000-node-cap-inspection-responsive', async () => {
        const started = Date.now();
        await setContentSize(1440, 900);
        await selectGraphMode('semantic');
        // Node admission is capped before the independent 3000-edge ceiling:
        // this fixture reaches 1000 nodes after 2988 accepted statements.
        await waitMixedSummary(1000, 2988);
        const chart = await readChartSnapshot();
        assert.equal(chart.nodes.length, 1000);
        assert.equal(chart.edges.length, 2988);
        const nonTagPaths = chart.nodes.filter((node) => node.kind !== 'tag').length;
        const initialStressDocument = JSON.parse(fs.readFileSync(mixedStressFixture.wrelPath, 'utf8'));
        const authoredPaths = new Set();
        for (const relation of initialStressDocument.relations) {
          for (const endpoint of [relation.source, relation.target]) {
            if (endpoint.kind !== 'tag') authoredPaths.add(endpoint.path);
          }
        }
        assert.equal(authoredPaths.size, 800);
        const inspectionCalls = await readInspectionIpcCalls(mixedStressFixture.fixtureRoot);
        assert.ok(inspectionCalls.length > 0, 'real path inspection IPC must be observed');
        assert.ok(inspectionCalls.every((call) => call.count <= 2000), 'every inspection batch must be <=2000');
        const latest = inspectionCalls[inspectionCalls.length - 1];
        assert.equal(latest.count, authoredPaths.size, 'inspection must cover every authored path, not only displayed nodes');
        assert.ok(latest.root.includes('mixed-stress-fixture'));
        const stressWrelBefore = fileFingerprint(mixedStressFixture.wrelPath);
        const graphShot = await capture('mixed-stress-02-1000-nodes-2988-edges');
        await openManageRelations();
        // The manager opens on its default 50-row page, not on the whole document.
        await expect(page.getByTestId('kg-relation-list').locator(':scope > li[data-testid^="kg-relation-"]')).toHaveCount(50);
        const rows = await page.getByTestId('kg-relation-list').evaluate((list) => Array.from(list.children).filter((child) => child.getAttribute('data-testid')?.startsWith('kg-relation-')).length);
        assert.equal(rows, 50);
        const managerShot = await capture('mixed-stress-03-manager-200-rows');
        // The relation manager intentionally filters its displayed basename,
        // not the hidden relative parent path.
        await page.getByTestId('kg-relation-filter').fill('file-0399.txt');
        const expectedMatches = initialStressDocument.relations.filter((relation) => [relation.source, relation.target]
          .some((endpoint) => endpoint.kind === 'file' && endpoint.path === 'missing/file-0399.txt')).length;
        assert.equal(expectedMatches, 6);
        await poll(async () => {
          const count = await page.getByTestId('kg-relation-list').evaluate((list) => list.children.length);
          return count === expectedMatches ? count : null;
        }, 10_000, 'mixed stress manager unique file filter');
        const filterShot = await capture('mixed-stress-04-manager-file-filter-six-rows');
        const filterMs = await page.evaluate(() => new Promise((resolve) => {
          const start = performance.now();
          requestAnimationFrame(() => resolve(performance.now() - start));
        }));
        assert.ok(filterMs < 2000, 'manager must remain responsive after filtering');
        const screenshotDocument = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: window.innerWidth }));
        assert.ok(screenshotDocument.width <= screenshotDocument.viewport + 1);
        assert.deepEqual(fileFingerprint(mixedStressFixture.wrelPath), stressWrelBefore);
        const evidenceDestination = path.join(captureDirectory, 'mixed-wrel-13-stress-unchanged.json');
        fs.copyFileSync(mixedStressFixture.wrelPath, evidenceDestination);
        const stressDocument = JSON.parse(fs.readFileSync(mixedStressFixture.wrelPath, 'utf8'));
        assert.equal(stressDocument.relations.length, 3600);
        const elapsedMs = Date.now() - started;
        assert.ok(elapsedMs < 120_000, 'mixed graph and manager must not hang');
        return {
          generatedEndpoints: mixedStressFixture.endpointCount,
          generatedRelations: mixedStressFixture.edgeCount,
          displayedNodes: chart.nodes.length,
          displayedEdges: chart.edges.length,
          displayedNonTagPaths: nonTagPaths,
          authoredPathCount: authoredPaths.size,
          hiddenNodes: 200,
          hiddenEdges: 612,
          inspectionCalls: inspectionCalls.slice(-10),
          inspectionCap: 2000,
          managerRows: rows,
          filterRows: expectedMatches,
          filterMs,
          elapsedMs,
          graphShot: graphShot.file,
          managerShot: managerShot.file,
          filterShot: filterShot.file,
          stressWrelBefore,
          stressWrelAfter: fileFingerprint(mixedStressFixture.wrelPath),
          wrelEvidence: evidenceDestination,
        };
      });

      await step('mixed-stress-2100-paths-inspection-two-batches', async () => {
        await closeRelationsDialog();
        const originalRaw = fs.readFileSync(mixedStressFixture.wrelPath, 'utf8');
        const originalFingerprint = fileFingerprint(mixedStressFixture.wrelPath);
        const augmented = JSON.parse(originalRaw);
        for (let index = 0; index < 1300; index += 1) {
          augmented.relations.push({
            id: `mixed-inspection-${String(index).padStart(6, '0')}`,
            source: { kind: 'tag', tag: 'Stress 0000' },
            target: { kind: 'file', path: `missing/inspection-${String(index).padStart(4, '0')}.txt` },
            type: 'references',
            createdAt: '2026-02-01T00:00:00.000Z',
            updatedAt: '2026-02-01T00:00:00.000Z',
          });
        }
        assert.equal(augmented.relations.length, 4900);
        writeJson(mixedStressFixture.wrelPath, augmented);
        const augmentedFingerprint = fileFingerprint(mixedStressFixture.wrelPath);
        await app.evaluate(() => { globalThis.__kgMixedInspectionCalls = []; });
        await remountMixedGraph();
        const calls = await poll(async () => {
          const observed = await readInspectionIpcCalls(mixedStressFixture.fixtureRoot);
          return observed.some((call) => call.count === 2000) && observed.some((call) => call.count === 100)
            ? observed
            : null;
        }, 45_000, '2100 authored paths to use IPC batches 2000 + 100');
        assert.ok(calls.every((call) => call.count <= 2000));
        const finalPair = calls.slice(-2).map((call) => call.count);
        assert.deepEqual(finalPair, [2000, 100]);
        await waitMixedSummary(1000, 2988);
        const chart = await readChartSnapshot();
        assert.equal(chart.nodes.length, 1000);
        assert.equal(chart.edges.length, 2988);
        assert.deepEqual(fileFingerprint(mixedStressFixture.wrelPath), augmentedFingerprint, 'inspection batches must remain read-only');
        const evidence = path.join(captureDirectory, 'mixed-wrel-18-augmented-2100-paths-inspection-unchanged.json');
        fs.copyFileSync(mixedStressFixture.wrelPath, evidence);
        const screenshot = await capture('mixed-stress-05-inspection-2000-plus-100');
        return { originalFingerprint, augmentedFingerprint, authoredPathCount: 2100, relationCount: 4900, batches: finalPair, screenshot: screenshot.file, evidence };
      });

      assert.deepEqual(diagnosticCounts(), { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 }, 'mixed acceptance diagnostics must stay zero');
      assert.deepEqual(result.uiIssues, [], 'mixed acceptance UI issues');
    };

    if (MIXED_ACCEPTANCE) {
      await runMixedAcceptance();
      return;
    }

    if (!SEMANTIC_STRESS_ONLY) {
    await step('semantic-real-test-default-cooccurrence-read-only', async () => {
      const viewport = await setContentSize(1440, 900);
      const graph = await openKnowledgeGraph();
      await expect(roleWithin('kg-graph-mode', 'combobox')).toContainText('Co-occurrence');
      const chart = await readChartSnapshot();
      assert.ok(chart.nodes.length > 0, 'real Test default graph must retain nodes');
      assert.ok(chart.edges.every((edge) => edge.kind === 'cooccurrence'));
      const screenshot = await capture('semantic-real-01-default-cooccurrence');
      assert.equal(
        fileFingerprint(path.join(REAL_TEST_ROOT, '.whale', 'wrel.json')),
        null,
        'real Test must not gain wrel.json during read-only inspection'
      );
      return { viewport, route: graph.route, nodes: chart.nodes.length, edges: chart.edges.length, screenshot: screenshot.file };
    });

    await step('semantic-real-test-empty-read-only', async () => {
      await selectGraphMode('semantic');
      await page.getByText('No semantic relationships yet. Create the first statement to start your knowledge graph.', { exact: true })
        .waitFor({ state: 'visible' });
      await expect(page.getByTestId('kg-graph-canvas')).toHaveCount(0);
      const screenshot = await capture('semantic-real-02-empty-no-writes');
      for (const filePath of Object.values(protectedRealFiles)) {
        const key = Object.keys(protectedRealFiles).find((candidate) => protectedRealFiles[candidate] === filePath);
        assert.deepEqual(
          fileFingerprint(filePath),
          protectedRealBefore[key],
          `real Test ${key} must remain byte-for-byte unchanged`
        );
      }
      return { empty: true, realWrelCreated: false, screenshot: screenshot.file };
    });

    await step('semantic-add-isolated-location', async () => {
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, semanticFixture.fixtureRoot);
      // The graph route also exposes an app-toolbar Add Location action. The
      // sidebar button is the last match and is the one wired to Browse/Add.
      await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
      const dialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await dialog.getByRole('textbox', { name: 'Location name', exact: true })
        .fill('Knowledge Graph semantic isolated');
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      const pathInput = dialog.getByRole('textbox', { name: 'Folder path', exact: true });
      await poll(async () => (await pathInput.inputValue()) || null, 5_000, 'semantic isolated path');
      assert.equal(await pathInput.inputValue(), semanticFixture.fixtureRoot);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: /Knowledge Graph semantic isolated/ }).click();
      await page.getByTitle('music.txt', { exact: true })
        .or(page.getByTestId('kg-graph-canvas'))
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 });
      activeLocationIsReal = false;
      const screenshot = await capture('semantic-isolated-01-location-added');
      return { fixtureRoot: semanticFixture.fixtureRoot, isolated: true, screenshot: screenshot.file };
    });

    await step('semantic-isolated-default-and-empty-form', async () => {
      await setContentSize(1440, 900);
      await openKnowledgeGraph();
      await expect(roleWithin('kg-graph-mode', 'combobox')).toContainText('Co-occurrence');
      const defaultCapture = await capture('semantic-isolated-02-default-cooccurrence');
      await selectGraphMode('semantic');
      const emptyCreate = page.getByTestId('kg-empty-create-relation');
      await emptyCreate.waitFor({ state: 'visible' });
      const emptyCapture = await capture('semantic-isolated-03-empty');
      await emptyCreate.click();
      const dialog = page.getByTestId('kg-relations-dialog');
      await dialog.waitFor({ state: 'visible' });
      await expect(page.getByTestId('kg-relation-save')).toBeDisabled();
      const formCapture = await capture('semantic-isolated-04-empty-form');
      return { defaultScreenshot: defaultCapture.file, emptyScreenshot: emptyCapture.file, formScreenshot: formCapture.file };
    });

    let createdDocument;
    await step('semantic-create-three-relations-with-keyboard', async () => {
      const first = await saveNewRelation('Music', 'broader', 'Classical', 1, 'semantic-create-01-music-broader-classical');
      const second = await saveNewRelation('Classical', 'references', 'Score', 2, 'semantic-create-02-classical-references-score');
      const third = await saveNewRelation('Music', 'related', 'Score', 3, 'semantic-create-03-music-related-score');
      createdDocument = third.document;
      const listCapture = await capture('semantic-create-04-three-relations-dialog');
      const evidence = copyWrel('wrel-01-after-three-creates', createdDocument);
      return {
        relationIds: createdDocument.relations.map((relation) => relation.id),
        formScreenshots: [first.formCapture.file, second.formCapture.file, third.formCapture.file],
        listScreenshot: listCapture.file,
        wrel: evidence.path,
      };
    });

    await step('semantic-three-edge-graph-visual-encoding', async () => {
      await closeRelationsDialog();
      await page.getByTestId('kg-graph-canvas').waitFor({ state: 'visible' });
      await delay(3_000);
      await waitForStableGraph();
      const chart = await readChartSnapshot();
      assert.equal(chart.nodes.length, 3);
      assert.deepEqual(
        chart.edges.map((edge) => edge.relationType).sort(),
        ['broader', 'references', 'related']
      );
      assertSemanticVisualEncoding(chart, 3);
      for (const edge of chart.edges) assert.equal(edge.lineStyle.curveness, 0.04);
      const summary = (await page.getByTestId('kg-graph-summary').textContent()) || '';
      const summaryNumbers = (summary.match(/\d+/g) || []).map(Number);
      if (summaryNumbers[1] !== 3) {
        recordUiIssue({
          code: 'semantic-summary-counts-cooccurrence',
          control: 'kg-graph-summary',
          issue: `Semantic graph has three rendered relationships but summary says "${summary}".`,
          source: 'src/renderer/components/knowledge-graph/KnowledgeNetworkView.tsx:407-410',
          expected: '3 tags · 3 semantic relationships',
        });
      }
      const screenshot = await capture('semantic-create-05-graph-arrows-labels');
      const labelFooterCollisions = semanticLabelFooterCollisions(chart);
      if (labelFooterCollisions.length > 0) {
        recordUiIssue({
          code: 'semantic-node-label-footer-collision',
          control: 'kg-graph-canvas',
          issue: `Bottom node label(s) overlap the canvas operation hint: ${labelFooterCollisions.map((node) => node.id).join(', ')}.`,
          source: 'src/renderer/components/knowledge-graph/chartOptions.ts:152-167; KnowledgeNetworkView.tsx:646',
          expected: 'Auto-fit reserves enough bottom space for zoom-scaled symbols and their labels.',
          screenshot: screenshot.file,
          geometry: labelFooterCollisions,
        });
      }
      return { summary, chart, labelFooterCollisions, screenshot: screenshot.file };
    });

    let editedDocument;
    let editedRelationId;
    await step('semantic-edit-related-to-make-parallel-edge', async () => {
      const related = createdDocument.relations.find((relation) => relation.type === 'related');
      assert.ok(related, 'created Music related Score must exist');
      editedRelationId = related.id;
      await openManageRelations();
      await page.getByTestId(`kg-relation-edit-${related.id}`).click();
      await expect(page.getByTestId('kg-relation-source')).toHaveValue('Music');
      await expect(page.getByTestId('kg-relation-target')).toHaveValue('Score');
      await fillTagAutocomplete('kg-relation-source', 'Classical');
      const editFormCapture = await capture('semantic-edit-01-related-source-classical');
      await page.getByTestId('kg-relation-save').click();
      editedDocument = await poll(
        async () => {
          const document = JSON.parse(fs.readFileSync(wrelPath, 'utf8'));
          const edited = document.relations.find((relation) => relation.id === related.id);
          return edited?.source?.tag === 'Classical' && edited.target?.tag === 'Score' && edited.type === 'related'
            ? document
            : null;
        },
        10_000,
        'edited relation to persist with the same id'
      );
      const persisted = editedDocument.relations.find((relation) => relation.id === related.id);
      assert.ok(Date.parse(persisted.updatedAt) > Date.parse(related.updatedAt));
      const listCapture = await capture('semantic-edit-02-dialog-persisted');
      const evidence = copyWrel('wrel-02-after-edit', editedDocument);
      return { relationId: editedRelationId, before: related, after: persisted, editFormScreenshot: editFormCapture.file, listScreenshot: listCapture.file, wrel: evidence.path };
    });

    await step('semantic-parallel-edge-curvature', async () => {
      await closeRelationsDialog();
      await delay(3_000);
      await waitForStableGraph();
      const chart = await readChartSnapshot();
      assertSemanticVisualEncoding(chart, 3);
      const parallel = chart.edges.filter((edge) =>
        [edge.source, edge.target].sort().join('|') === ['tag:Classical', 'tag:Score'].sort().join('|')
      );
      assert.equal(parallel.length, 2, 'references + related must share an unordered endpoint pair');
      assert.deepEqual(parallel.map((edge) => edge.lineStyle.curveness).sort((a, b) => a - b), [-0.08, 0.08]);
      assert.equal(parallel.find((edge) => edge.relationType === 'references')?.lineStyle?.type, 'dotted');
      const screenshot = await capture('semantic-edit-03-parallel-curves');
      return { parallel, screenshot: screenshot.file };
    });

    await step('semantic-edit-survives-real-renderer-reload', async () => {
      const beforeReloadFingerprint = fileFingerprint(wrelPath);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await setContentSize(1440, 900);
      await openKnowledgeGraph();
      await expect(roleWithin('kg-graph-mode', 'combobox')).toContainText('Semantic relations');
      const chart = await readChartSnapshot();
      assertSemanticVisualEncoding(chart, 3);
      const reloadedDocument = await readWrel(3);
      assert.deepEqual(reloadedDocument, editedDocument, 'reload must preserve ids, timestamps and edited endpoints');
      assert.deepEqual(fileFingerprint(wrelPath), beforeReloadFingerprint, 'reload itself must not rewrite wrel');
      const graphCapture = await capture('semantic-persist-01-after-reload-graph');
      await openManageRelations();
      const row = page.getByTestId(`kg-relation-${editedRelationId}`);
      await expect(row).toContainText('Classical ↔ Score');
      await expect(row).toContainText('Related');
      const dialogCapture = await capture('semantic-persist-02-after-reload-dialog');
      await closeRelationsDialog();
      return { relationId: editedRelationId, graphScreenshot: graphCapture.file, dialogScreenshot: dialogCapture.file, document: reloadedDocument };
    });

    let finalDocument;
    await step('semantic-delete-requires-confirmation', async () => {
      await openManageRelations();
      const beforeDeleteFingerprint = fileFingerprint(wrelPath);
      await page.getByTestId(`kg-relation-delete-${editedRelationId}`).click();
      const confirm = page.getByTestId('kg-relation-confirm-delete');
      await confirm.waitFor({ state: 'visible' });
      const confirmationCapture = await capture('semantic-delete-01-confirmation-required');
      assert.deepEqual(fileFingerprint(wrelPath), beforeDeleteFingerprint, 'opening confirmation must not delete');
      await confirm.click();
      finalDocument = await readWrel(2);
      assert.ok(!finalDocument.relations.some((relation) => relation.id === editedRelationId));
      const listCapture = await capture('semantic-delete-02-confirmed-dialog');
      const evidence = copyWrel('wrel-03-after-confirmed-delete', finalDocument);
      await closeRelationsDialog();
      await poll(async () => (await readChartSnapshot()).edges.length === 2, 10_000, 'deleted semantic edge to leave chart');
      const graphCapture = await capture('semantic-delete-03-graph-two-relations');
      return { deletedRelationId: editedRelationId, confirmationScreenshot: confirmationCapture.file, listScreenshot: listCapture.file, graphScreenshot: graphCapture.file, wrel: evidence.path };
    });

    await step('semantic-malformed-store-visible-error-and-retry', async () => {
      const validBackup = path.join(captureDirectory, 'wrel-valid-before-malformed.json');
      fs.copyFileSync(wrelPath, validBackup);
      const malformed = '{ "version": 1, "relations": [';
      fs.writeFileSync(wrelPath, malformed, 'utf8');
      fs.writeFileSync(path.join(captureDirectory, 'wrel-malformed-evidence.txt'), malformed, 'utf8');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await setContentSize(1440, 900);
      const alert = page.getByRole('alert').filter({ hasText: 'Could not load semantic relationships' });
      await alert.waitFor({ state: 'visible', timeout: 30_000 });
      const errorText = (await alert.textContent()) || '';
      assert.ok(errorText.includes('Malformed semantic relationships'), errorText);
      assert.ok(errorText.includes('wrel.json'), errorText);
      await expect(page.getByTestId('kg-graph-canvas')).toHaveCount(0);
      await expect(page.getByTestId('kg-empty-create-relation')).toHaveCount(0);
      await expect(page.getByTestId('kg-manage-relations')).toBeDisabled();
      const errorCapture = await capture('semantic-corrupt-01-visible-error-not-empty');
      assert.equal(fs.readFileSync(wrelPath, 'utf8'), malformed, 'failed load must not overwrite malformed data');
      fs.copyFileSync(validBackup, wrelPath);
      await alert.getByRole('button', { name: 'Retry', exact: true }).click();
      await page.getByTestId('kg-graph-canvas').waitFor({ state: 'visible' });
      await poll(async () => (await readChartSnapshot()).edges.length === 2, 10_000, 'retry to restore semantic graph');
      const recoveryCapture = await capture('semantic-corrupt-02-retry-recovered');
      assert.deepEqual(JSON.parse(fs.readFileSync(wrelPath, 'utf8')), finalDocument);
      return { errorText, malformedPreservedOnError: true, retryRecovered: true, errorScreenshot: errorCapture.file, recoveryScreenshot: recoveryCapture.file, validBackup };
    });

    await step('semantic-dark-wide', async () => {
      const colors = await selectDark();
      await page.getByTestId('kg-graph-canvas').waitFor({ state: 'visible' });
      const screenshot = await capture('semantic-dark-01-wide-1440');
      return { colors, screenshot: screenshot.file };
    });

    await step('semantic-dark-720-toolbar-dialog-details', async () => {
      const viewport = await setContentSize(720, 640);
      const toolbarCapture = await capture('semantic-narrow-01-dark-720-toolbar');
      assert.ok(toolbarCapture.documentScrollWidth <= viewport.width + 1, '720 semantic toolbar must not overflow document');
      const toolbarBounds = {};
      for (const testId of ['kg-graph-mode', 'kg-manage-relations', 'kg-node-select']) {
        const control = page.getByTestId(testId);
        await control.waitFor({ state: 'visible' });
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1, `${testId} fits 720px`);
        toolbarBounds[testId] = bounds;
      }
      await openManageRelations();
      const dialog = page.getByTestId('kg-relations-dialog');
      const paper = dialog.locator('.MuiDialog-paper');
      const paperBounds = await paper.boundingBox();
      assert.ok(paperBounds && paperBounds.x >= 0 && paperBounds.y >= 0);
      assert.ok(paperBounds.x + paperBounds.width <= viewport.width + 1 && paperBounds.y + paperBounds.height <= viewport.height + 1, 'dialog paper fits 720px viewport');
      const controlBounds = {};
      for (const testId of ['kg-relation-source', 'kg-relation-type', 'kg-relation-target', 'kg-relation-save']) {
        const control = testId === 'kg-relation-type'
          ? page.getByRole('combobox', { name: 'Relation type', exact: true })
          : page.getByTestId(testId);
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= paperBounds.x && bounds.x + bounds.width <= paperBounds.x + paperBounds.width + 1, `${testId} must not overflow dialog horizontally`);
        controlBounds[testId] = bounds;
      }
      const dialogCapture = await capture('semantic-narrow-02-dark-720-dialog');
      assert.ok(dialogCapture.documentScrollWidth <= viewport.width + 1, '720 dialog must not cause document overflow');
      await closeRelationsDialog();
      const search = page.getByTestId('kg-node-select');
      await search.fill('Classical');
      await page.getByRole('option', { name: /^Classical(?:\s|$)/ }).waitFor({ state: 'visible' });
      await search.press('ArrowDown');
      await search.press('Enter');
      const details = page.getByTestId('kg-details');
      await details.waitFor({ state: 'visible' });
      await expect(details).toContainText('Classical');
      const detailsBounds = await details.boundingBox();
      assert.ok(detailsBounds && detailsBounds.x >= 0 && detailsBounds.y >= 0);
      assert.ok(detailsBounds.x + detailsBounds.width <= viewport.width + 1 && detailsBounds.y + detailsBounds.height <= viewport.height + 1, 'details overlay fits 720px viewport');
      const detailsCapture = await capture('semantic-narrow-03-dark-720-details');
      await page.getByTestId('kg-reset-focus').click();
      await expect(details).toHaveCount(0);
      return { viewport, toolbarBounds, paperBounds, controlBounds, detailsBounds, screenshots: [toolbarCapture.file, dialogCapture.file, detailsCapture.file] };
    });

    await step('semantic-default-cooccurrence-regression-and-diagnostics', async () => {
      await setContentSize(1440, 900);
      await selectGraphMode('cooccurrence');
      await delay(3_000);
      await waitForStableGraph();
      const chart = await readChartSnapshot();
      assert.equal(chart.nodes.length, 3, 'isolated default co-occurrence must retain all three tags');
      assert.equal(chart.edges.length, 2, 'isolated default co-occurrence must retain its two inferred edges');
      assert.ok(chart.edges.every((edge) => edge.kind === 'cooccurrence'));
      await showGraphSettings();
      await expect(page.getByTestId('kg-min-weight')).toBeVisible();
      await expect(page.getByTestId('kg-max-tags')).toBeVisible();
      const screenshot = await capture('semantic-final-01-default-cooccurrence-regression');
      assert.deepEqual(
        diagnosticCounts(),
        { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
        'semantic acceptance requires zero diagnostics'
      );
      return { nodes: chart.nodes.length, edges: chart.edges.length, diagnostics: diagnosticCounts(), screenshot: screenshot.file };
    });

    await step('semantic-default-details-and-cooccurrence-toggle', async () => {
      await selectGraphMode('semantic');
      await page.getByTestId('kg-manage-relations').waitFor({ state: 'visible' });
      // Closing the settings page leaves the wide side column on the details
      // placeholder, which carries the semantic explanation and the relations
      // entry point even when nothing is selected.
      await closeGraphSettings();
      const details = page.getByTestId('kg-details');
      await details.waitFor({ state: 'visible' });
      await expect(details).toContainText('This view shows only the relationships you author explicitly');
      await expect(details.getByRole('button', { name: 'Manage relations', exact: true })).toBeVisible();
      const screenshot = await capture('semantic-final-02-default-semantic-details');
      await selectGraphMode('cooccurrence');
      await showGraphSettings();
      await expect(page.getByTestId('kg-min-weight')).toBeVisible();
      return { detailsVisible: true, cooccurrenceToggle: true, screenshot: screenshot.file };
    });
    }

    await step('semantic-stress-1200-endpoints-3600-relations', async () => {
      assert.ok(semanticStressFixture, 'semantic stress fixture must exist');
      const startedAt = Date.now();
      const wrelBefore = fileFingerprint(semanticStressFixture.wrelPath);
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, semanticStressFixture.fixtureRoot);
      // The graph route also exposes an app-toolbar Add Location action. The
      // sidebar button is the last match and is the one wired to Browse/Add.
      await page.getByRole('button', { name: 'Add Location', exact: true }).last().click();
      const addDialog = page.getByRole('dialog', { name: 'Add Location', exact: true });
      await addDialog.getByRole('textbox', { name: 'Location name', exact: true })
        .fill('Knowledge Graph semantic stress');
      await addDialog.getByRole('button', { name: 'Browse', exact: true }).click();
      const pathInput = addDialog.getByRole('textbox', { name: 'Folder path', exact: true });
      await poll(async () => (await pathInput.inputValue()) || null, 5_000, 'semantic stress path');
      assert.equal(await pathInput.inputValue(), semanticStressFixture.fixtureRoot);
      await addDialog.getByRole('button', { name: 'Add', exact: true }).click();
      await addDialog.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: /Knowledge Graph semantic stress/ }).click();
      // Let the location switch settle before probing for the graph or the file.
      await delay(2_000);
      await page.getByTitle('stress.txt', { exact: true })
        .or(page.getByTestId('kg-graph-canvas'))
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 });
      activeLocationIsReal = false;
      // This location has no co-occurrence tags. Open the perspective without
      // using openKnowledgeGraph(), whose contract waits for a co-occurrence
      // canvas; the semantic canvas is created only after the mode switch.
      const stressGraphView = page.getByTestId('knowledge-graph-view');
      if ((await stressGraphView.count()) === 0 || !(await stressGraphView.isVisible())) {
        await selectView('Knowledge graph');
      }
      await stressGraphView.waitFor({ state: 'visible' });
      await selectGraphMode('semantic');
      const manage = page.getByTestId('kg-manage-relations');
      await expect(manage).toBeEnabled({ timeout: 30_000 });
      const relationsReadyMs = Date.now() - startedAt;
      await page.getByTestId('kg-performance-mode').waitFor({ state: 'visible' });
      await page.getByTestId('kg-graph-canvas').waitFor({ state: 'visible', timeout: 45_000 });
      await waitForStableGraph();
      const layoutReadyMs = Date.now() - startedAt;
      const chart = await readChartSnapshot();
      assert.equal(semanticStressFixture.endpointCount, 1200);
      assert.equal(semanticStressFixture.edgeCount, 3600);
      assert.equal(chart.nodes.length, 1000, 'semantic display must cap 1200 endpoints at 1000 nodes');
      assert.equal(chart.edges.length, 3000, 'semantic display must cap 3600 relations at 3000 edges');
      assert.ok(chart.edges.every((edge) => edge.kind === 'semantic'));
      assert.deepEqual(chart.missingCenterIds, [], 'worker layout must provide every displayed node coordinate');
      assertAutoFit(chart, 'semantic stress graph');
      await expect(page.getByTestId('kg-graph-summary')).toHaveText(/1,?000 nodes · 3,?000 semantic relationships/);
      const hiddenChip = page.locator('.MuiChip-root').filter({ hasText: /200.*600|600.*200/ });
      await expect(hiddenChip).toHaveCount(1);
      const graphScreenshot = await capture('semantic-stress-01-capped-worker-layout');

      const managerStartedAt = Date.now();
      await manage.click();
      const dialog = page.getByTestId('kg-relations-dialog');
      await dialog.waitFor({ state: 'visible' });
      const list = page.getByTestId('kg-relation-list');
      await list.waitFor({ state: 'visible', timeout: 30_000 });
      const rows = list.locator('li');
      await expect(rows).toHaveCount(50, { timeout: 30_000 });
      await expect(dialog).toContainText(/1–50 of 3,?600/);
      const managerReadyMs = Date.now() - managerStartedAt;
      const managerScreenshot = await capture('semantic-stress-02-manager-200-row-cap');
      const filter = page.getByTestId('kg-relation-filter');
      const filterStartedAt = Date.now();
      await filter.fill('Stress 1199');
      await expect(rows).toHaveCount(6, { timeout: 10_000 });
      const filteredRowCount = await rows.count();
      const filterMs = Date.now() - filterStartedAt;
      const filteredText = await rows.allTextContents();
      assert.ok(filteredText.every((text) => text.includes('Stress 1199')));
      await expect(dialog).not.toContainText('Showing the first 200');
      const filterScreenshot = await capture('semantic-stress-03-manager-filter-six-matches');
      await closeRelationsDialog();
      await closeGraphSettings();
      const defaultDetails = page.getByTestId('kg-details');
      await expect(defaultDetails).toContainText('This view shows only the relationships you author explicitly');
      await expect(defaultDetails.getByRole('button', { name: 'Manage relations', exact: true })).toBeVisible();
      const defaultDetailsScreenshot = await capture('semantic-stress-04-default-semantic-details');
      await selectGraphMode('cooccurrence');
      await showGraphSettings();
      await expect(page.getByTestId('kg-min-weight')).toBeVisible();
      await expect(page.getByTestId('kg-graph-summary')).toContainText('0 tags');
      const cooccurrenceScreenshot = await capture('semantic-stress-05-default-cooccurrence-toggle');
      assert.deepEqual(fileFingerprint(semanticStressFixture.wrelPath), wrelBefore, 'read/filter stress checks must not rewrite wrel');
      assert.deepEqual(
        diagnosticCounts(),
        { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
        'semantic stress must finish with zero diagnostics'
      );
      return {
        source: { endpoints: 1200, relations: 3600 },
        displayed: { nodes: chart.nodes.length, edges: chart.edges.length, hiddenTags: 200, hiddenEdges: 600 },
        manager: { visibleRows: 200, filteredRows: filteredRowCount, filter: 'Stress 1199' },
        timingMs: { relationsReadyMs, layoutReadyMs, managerReadyMs, filterMs },
        diagnostics: diagnosticCounts(),
        screenshots: [graphScreenshot.file, managerScreenshot.file, filterScreenshot.file, defaultDetailsScreenshot.file, cooccurrenceScreenshot.file],
      };
    });

    if (result.uiIssues.length > 0) {
      throw new Error(`Semantic acceptance found ${result.uiIssues.length} UI issue(s): ${result.uiIssues.map((issue) => issue.code).join(', ')}`);
    }
  };

  const runP1Acceptance = async () => {
    result.p1Acceptance = { syntheticRuns: [] };
    if (P1_SYNTHETIC_ONLY) {
      await openKnowledgeGraph();
    } else {
    await runRealDepthBaseline({ p1: true });

    await step('p1-root-one-hop-4star-and-edge-focus', async () => {
      const slider = page.getByRole('slider', { name: 'Depth', exact: true });
      await slider.focus();
      await slider.press('Home');
      await delay(250);
      await poll(
        async () => Number(await slider.inputValue()) === 1 && !(await slider.isDisabled()),
        120_000,
        'P1 return to real Test root depth'
      );
      await delay(6_500);
      await waitForStableGraph();
      await chooseComboboxOption(
        'kg-view-mode',
        '1-hop neighborhood',
        '1-hop neighborhood',
        'neighborhood'
      );
      await expect(roleWithin('kg-view-mode', 'combobox')).toContainText('1-hop neighborhood');

      const input = roleWithin('kg-node-select', 'combobox');
      await input.click();
      await input.pressSequentially('4star', { delay: 20 });
      const option = page.getByRole('option', { name: /^4star(?:\s|$)/ });
      await expect(option).toHaveCount(1);
      await input.press('ArrowDown');
      await input.press('Enter');
      await expect(input).toHaveValue('4star');
      const searchTimingDiagnostics = [];
      let chart;
      let searchElapsed = 0;
      for (const targetMs of [1_000, 3_000, 7_000]) {
        await delay(targetMs - searchElapsed);
        searchElapsed = targetMs;
        chart = await readChartSnapshot();
        searchTimingDiagnostics.push({
          elapsedMs: targetMs,
          debug: chart.debug,
          nodeIds: chart.nodes.map((node) => node.id),
          missingCenterIds: chart.missingCenterIds,
          outOfBoundsCenterIds: chart.outOfBoundsCenterIds,
        });
      }
      result.p1Acceptance.oneHopSearchTiming = searchTimingDiagnostics;
      saveResult();
      const status = page.getByTestId('kg-neighborhood-status');
      await expect(status).toContainText('1-hop: 2 / 10 tags');
      const details = page.getByTestId('kg-details');
      await expect(details).toBeVisible();
      await expect(details).toContainText('4star');
      const relationships = page.getByTestId('kg-relationship-list');
      await expect(relationships.getByRole('button')).toHaveCount(1);
      await expect(relationships).toContainText('目录图');
      assert.deepEqual(
        chart.nodes.map((node) => node.id).sort(),
        ['tag:4star', 'tag:目录图'].sort(),
        '4star one-hop must contain only the selected tag and its visible neighbor'
      );
      assert.equal(chart.edges.length, 1);
      const selectedCapture = await capture('p1-4star-one-hop');

      await relationships.getByRole('button').click();
      await expect(details).toContainText(/4star ↔ 目录图|目录图 ↔ 4star/);
      await expect(input).toHaveValue('4star');
      await expect(status).toContainText('1-hop: 2 / 10 tags');
      const edgeChart = await readChartSnapshot();
      assert.deepEqual(edgeChart.nodes.map((node) => node.id).sort(), chart.nodes.map((node) => node.id).sort());
      assert.equal(edgeChart.edges.length, 1);
      const edgeCapture = await capture('p1-4star-edge-focus-retained');
      return {
        visibleTagIds: chart.nodes.map((node) => node.id),
        visibleEdgeCount: chart.edges.length,
        searchTimingDiagnostics,
        statusAfterEdge: await status.textContent(),
        screenshots: [selectedCapture.file, edgeCapture.file],
      };
    });

    await step('p1-hide-isolates-root', async () => {
      await page.getByTestId('kg-reset-focus').click();
      await expect(roleWithin('kg-node-select', 'combobox')).toHaveValue('');
      await poll(
        async () => (await readChartSnapshot()).nodes.length === 10,
        15_000,
        'P1 reset to full real Test graph'
      );
      const before = await readChartSnapshot();
      const beforeIsolates = isolatedTagIds(before);
      assert.ok(beforeIsolates.includes('tag:3star'), 'real Test root must include isolated 3star');
      // Clearing the selection leaves the side column on the default details.
      await showGraphSettings();
      const hide = page.getByTestId('kg-hide-isolates');
      await expect(hide).toHaveAttribute('aria-pressed', 'false');
      await hide.click();
      await expect(hide).toHaveAttribute('aria-pressed', 'true');
      await poll(
        async () => (await readChartSnapshot()).nodes.length < before.nodes.length,
        15_000,
        'P1 isolated nodes to disappear'
      );
      const after = await readChartSnapshot();
      assert.deepEqual(isolatedTagIds(after), [], 'hidden graph must have no isolated tag nodes');
      const remaining = new Set(after.nodes.map((node) => node.id));
      assert.ok(beforeIsolates.every((id) => !remaining.has(id)), 'every prior isolate must be removed');
      const screenshot = await capture('p1-hide-isolates-root');
      const storedPrefs = await page.evaluate(() => {
        const entry = Object.entries(localStorage).find(([key]) =>
          key.startsWith('whale.kg.network.')
        );
        return entry ? { key: entry[0], value: JSON.parse(entry[1]) } : null;
      });
      assert.equal(storedPrefs?.value?.neighborhoodMode, true);
      assert.equal(storedPrefs?.value?.hideIsolates, true);
      result.p1Acceptance.hideIsolates = {
        beforeCount: before.nodes.length,
        afterCount: after.nodes.length,
        removedIsolates: beforeIsolates,
        storedPrefs,
        screenshot: screenshot.file,
      };
      return result.p1Acceptance.hideIsolates;
    });

    await step('p1-graph-preferences-after-reload', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await setContentSize(1440, 900);
      await openKnowledgeGraph();
      await delay(6_500);
      await waitForStableGraph();
      await showGraphSettings();
      await expect(roleWithin('kg-view-mode', 'combobox')).toContainText('1-hop neighborhood');
      await expect(page.getByTestId('kg-hide-isolates')).toHaveAttribute('aria-pressed', 'true');
      const storedPrefs = await page.evaluate(() => {
        const entry = Object.entries(localStorage).find(([key]) =>
          key.startsWith('whale.kg.network.')
        );
        return entry ? { key: entry[0], value: JSON.parse(entry[1]) } : null;
      });
      assert.equal(storedPrefs?.value?.neighborhoodMode, true);
      assert.equal(storedPrefs?.value?.hideIsolates, true);
      const chart = await readChartSnapshot();
      assert.equal(chart.nodes.length, result.p1Acceptance.hideIsolates.afterCount);
      assert.deepEqual(isolatedTagIds(chart), []);
      const screenshot = await capture('p1-graph-preferences-after-reload');
      return {
        neighborhoodMode: true,
        hideIsolates: true,
        storedPrefs,
        visibleTagCount: chart.nodes.length,
        screenshot: screenshot.file,
      };
    });

    await restoreRealTestList();
    }

    await step('p1-add-isolated-synthetic-location', async () => {
      const added = await addP1SyntheticLocation();
      const screenshot = await capture('p1-synthetic-location-added');
      return { ...added, screenshot: screenshot.file };
    });

    await setContentSize(1440, 900);
    await openKnowledgeGraph();
    const connectedFixtureTagIds = [
      'tag:3star',
      'tag:5star',
      'tag:x',
      'tag:y',
      'tag:z',
    ];
    const sameIds = (actual, expected) =>
      [...actual].sort().join('\n') === [...expected].sort().join('\n');
    for (const level of [80, 150, 1000]) {
      await step(`p1-synthetic-${level}-auto-isolates-focus-and-fit`, async () => {
        const largeSparse = level > 80;
        const expectedAutoHidden = level - connectedFixtureTagIds.length;
        await setNumericControl('kg-max-tags', level === 1_000 ? 0 : level);
        await poll(
          async () =>
            (await readGraphState()).summaryNumbers[0] ===
            (largeSparse ? connectedFixtureTagIds.length : level),
          30_000,
          `P1 synthetic ${level} visible connected-tag summary`
        );
        await delay(6_500);
        await waitForStableGraph();
        const initial = await readChartSnapshot();
        // Names are the default: a mid-size graph names every tag, a large one
        // keeps the connected core named while its isolates are hidden.
        const expectedDefaultLabels = largeSparse ? connectedFixtureTagIds.length : level;
        assert.equal(
          initial.visibleTagLabelIds.length,
          expectedDefaultLabels,
          `${level} tags must show ${expectedDefaultLabels} tag names by default`
        );
        if (largeSparse) {
          assert.ok(sameIds(initial.nodes.map((node) => node.id), connectedFixtureTagIds));
          assert.equal(initial.edges.length, 7, 'only the 7 visible-category co-occurrence edges remain');
          assert.deepEqual(isolatedTagIds(initial), [], 'default large graph must not render isolated tags');
          await expect(page.getByTestId('kg-auto-isolates')).toContainText(
            `${expectedAutoHidden} isolated tags hidden`
          );
          await expect(page.getByTestId('kg-auto-focus')).toHaveCount(0);
        } else {
          await expect(page.getByTestId('kg-auto-isolates')).toHaveCount(0);
        }
        const initialCapture = await capture(
          `p1-synthetic-${level}-default-${largeSparse ? 'core-names-auto-isolates' : 'all-names'}`
        );

        const input = roleWithin('kg-node-select', 'combobox');
        await input.click();
        await input.pressSequentially('x', { delay: 20 });
        const option = page.getByRole('option', { name: /^x(?:\s|$)/ });
        await expect(option).toHaveCount(1);
        await input.press('ArrowDown');
        await input.press('Enter');
        await expect(input).toHaveValue('x');
        await expect(page.getByTestId('kg-details')).toBeVisible();
        await poll(
          async () =>
            (await readChartSnapshot()).visibleTagLabelIds.includes('tag:x'),
          10_000,
          `P1 ${level} selected node label`
        );
        const selected = await readChartSnapshot();
        if (largeSparse) {
          assert.ok(sameIds(selected.nodes.map((node) => node.id), connectedFixtureTagIds));
          assert.ok(sameIds(selected.visibleTagLabelIds, connectedFixtureTagIds));
          await expect(page.getByTestId('kg-auto-focus')).toContainText('1-hop neighborhood');
          await expect(page.getByTestId('kg-show-full-network')).toBeVisible();
        } else {
          await expect(page.getByTestId('kg-auto-focus')).toHaveCount(0);
        }
        const selectedCapture = largeSparse
          ? await capture(`p1-synthetic-${level}-selected-node-auto-focus`)
          : null;
        const relationships = page.getByTestId('kg-relationship-list');
        const xyRelationship = relationships
          .getByRole('button')
          .filter({ hasText: /^y/ })
          .first();
        await expect(xyRelationship).toBeVisible();
        const edgeClickStartedAt = Date.now();
        await xyRelationship.click();
        await expect(page.getByTestId('kg-details')).toContainText('↔');
        await poll(
          async () => {
            const chart = await readChartSnapshot();
            const hasEdge = chart.edges.some((edge) =>
              edge.kind === 'cooccurrence' &&
              sameIds([edge.source, edge.target], ['tag:x', 'tag:y'])
            );
            return hasEdge && (!largeSparse || chart.nodes.length === connectedFixtureTagIds.length)
              ? chart
              : null;
          },
          10_000,
          `P1 ${level} selected x-y edge and 1-hop nodes`
        );
        const autoFocusSamples = [];
        if (largeSparse) {
          for (const targetMs of [900, 2_500, 4_000]) {
            await delay(Math.max(0, targetMs - (Date.now() - edgeClickStartedAt)));
            const chart = await readChartSnapshot();
            const screenshot = await capture(
              `p1-synthetic-${level}-auto-focus-${String(targetMs).padStart(4, '0')}ms`
            );
            autoFocusSamples.push({
              targetMs,
              elapsedMs: Date.now() - edgeClickStartedAt,
              width: chart.width,
              height: chart.height,
              zoom: chart.debug.optionZoom,
              center: chart.debug.optionCenter,
              visibleTagLabelIds: chart.visibleTagLabelIds,
              missingCenterIds: chart.missingCenterIds,
              outOfBoundsCenterIds: chart.outOfBoundsCenterIds,
              nodeCenters: chart.nodes.map((node) => ({ id: node.id, center: node.center })),
              screenshot: screenshot.file,
            });
          }
        } else {
          await delay(750);
        }
        const edge = await readChartSnapshot();
        if (largeSparse) {
          assert.ok(sameIds(edge.nodes.map((node) => node.id), connectedFixtureTagIds));
          await expect(page.getByTestId('kg-auto-focus')).toBeVisible();
        }
        if (
          largeSparse &&
          (!sameIds(edge.visibleTagLabelIds, connectedFixtureTagIds) ||
            edge.outOfBoundsCenterIds.length > 0 ||
            edge.missingCenterIds.length > 0)
        ) {
          result.uiIssues.push({
            scope: `synthetic-${level}-auto-focus`,
            issue: 'after 4s the automatic 1-hop edge focus still hides neighbor labels/emphasis or leaves geometry out of bounds',
            timedSamples: autoFocusSamples,
            visibleTagLabelIds: edge.visibleTagLabelIds,
            outOfBoundsCenterIds: edge.outOfBoundsCenterIds,
            missingCenterIds: edge.missingCenterIds,
            screenshot: autoFocusSamples.at(-1)?.screenshot,
          });
          saveResult();
        }
        const labelledEdge = edge.edges.find(
          (candidate) =>
            candidate.kind === 'cooccurrence' &&
            sameIds([candidate.source, candidate.target], ['tag:x', 'tag:y'])
        );
        assert.ok(labelledEdge, 'selected x-y edge must remain visible');
        const fileList = page.getByTestId('kg-file-list');
        for (const name of ['A.txt', 'B.txt', 'D.txt']) {
          await expect(fileList).toContainText(name);
        }

        await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
        await delay(500);
        const fitted = await readChartSnapshot();
        assertAutoFit(fitted, `P1 synthetic ${level} explicit fit`);
        const fittedLabels = new Set(fitted.visibleTagLabelIds);
        assert.ok(
          fittedLabels.has('tag:x') && fittedLabels.has('tag:y'),
          'explicit fit must label both selected x-y endpoints'
        );
        // Large-graph selection deliberately budgets labels to the focused
        // x-y endpoints; all five 1-hop centers are checked by assertAutoFit.
        const fittedCapture = await capture(`p1-synthetic-${level}-selected-edge-auto-focus-fit`);
        let fullNetwork = null;
        let fullNetworkCapture = null;
        if (largeSparse) {
          await page.getByTestId('kg-show-full-network').click();
          await expect(page.getByTestId('kg-auto-focus')).toHaveCount(0);
          await expect(page.getByTestId('kg-show-full-network')).toHaveCount(0);
          await expect(page.getByTestId('kg-details')).toContainText('↔');
          await expect(page.getByTestId('kg-auto-isolates')).toContainText(
            `${expectedAutoHidden} isolated tags hidden`
          );
          fullNetwork = await poll(
            async () => {
              const chart = await readChartSnapshot();
              return chart.nodes.length === connectedFixtureTagIds.length && chart.edges.length === 7
                ? chart
                : null;
            },
            10_000,
            `P1 ${level} explicit full connected network`
          );
          assert.deepEqual(isolatedTagIds(fullNetwork), []);
          await page.getByRole('button', { name: 'Fit to view', exact: true }).click();
          await delay(500);
          fullNetwork = await readChartSnapshot();
          assertAutoFit(fullNetwork, `P1 synthetic ${level} show-full connected network`);
          fullNetworkCapture = await capture(`p1-synthetic-${level}-show-full-connected-network`);
          // The isolates stay hidden, so five tags remain on the canvas and no
          // reduction notice is needed. The selected x-y edge keeps its two
          // names; the other three tags are dimmed without names.
          assert.ok(sameIds(fullNetwork.visibleTagLabelIds, ['tag:x', 'tag:y']));
          await expect(page.getByTestId('kg-auto-labels')).toHaveCount(0);
        }
        const record = {
          requestedTags: level,
          automaticIsolateCount: largeSparse ? expectedAutoHidden : 0,
          defaultNodeCount: initial.nodes.length,
          defaultEdgeCount: initial.edges.length,
          defaultVisibleLabelCount: initial.visibleTagLabelIds.length,
          selectedVisibleLabelIds: selected.visibleTagLabelIds,
          selectedEdge: labelledEdge,
          autoFocusVisibleLabelIds: edge.visibleTagLabelIds,
          autoFocusOutOfBoundsCenterIds: edge.outOfBoundsCenterIds,
          autoFocusTimedSamples: autoFocusSamples,
          selectedEdgeVisibleLabelIds: fitted.visibleTagLabelIds,
          automaticFocus: largeSparse,
          fittedNodeCount: fitted.nodes.length,
          fittedOutOfBoundsCenterIds: fitted.outOfBoundsCenterIds,
          fullNetworkNodeCount: fullNetwork?.nodes.length ?? null,
          fullNetworkEdgeCount: fullNetwork?.edges.length ?? null,
          screenshots: [
            initialCapture.file,
            ...(selectedCapture ? [selectedCapture.file] : []),
            ...autoFocusSamples.map((sample) => sample.screenshot),
            fittedCapture.file,
            ...(fullNetworkCapture ? [fullNetworkCapture.file] : []),
          ],
          diagnostics: diagnosticCounts(),
        };
        result.p1Acceptance.syntheticRuns.push(record);
        saveResult();
        await page.getByTestId('kg-reset-focus').click();
        await expect(input).toHaveValue('');
        return record;
      });
    }

    await step('p1-narrow-settings-three-selects', async () => {
      const viewport = await setContentSize(720, 480);
      // 720px is a compact layout: the gear opens the settings popover.
      assert.equal(await showGraphSettings(), 'reopened', 'compact layouts start with the settings popover closed');
      const popover = page.locator('.MuiPopover-root').filter({
        has: page.getByTestId('kg-view-mode'),
      });
      await expect(popover).toHaveCount(1);
      await popover.waitFor({ state: 'visible' });
      const popoverBounds = await popover.boundingBox();
      assert.ok(popoverBounds, 'settings popover must have bounds');
      const controls = [];
      for (const testId of ['kg-min-weight', 'kg-view-mode', 'kg-max-tags']) {
        const control = roleWithin(testId, 'combobox');
        await expect(control).toHaveCount(1);
        const bounds = await control.boundingBox();
        assert.ok(bounds, `${testId} must be visible with bounds`);
        assert.ok(bounds.x >= 0 && bounds.y >= 0, `${testId} starts inside viewport`);
        assert.ok(
          bounds.x + bounds.width <= viewport.width + 1 &&
            bounds.y + bounds.height <= viewport.height + 1,
          `${testId} must fit the 720px viewport`
        );
        assert.ok(
          bounds.x >= popoverBounds.x - 1 &&
            bounds.x + bounds.width <= popoverBounds.x + popoverBounds.width + 1,
          `${testId} must not overflow the settings popover horizontally`
        );
        controls.push({ testId, bounds });
      }
      const screenshot = await capture('p1-narrow-720-settings-three-selects');
      assert.ok(
        screenshot.documentScrollWidth <= viewport.width + 1,
        'narrow settings must not create document horizontal overflow'
      );
      await page.keyboard.press('Escape');
      await popover.waitFor({ state: 'hidden' });
      return { viewport, popoverBounds, controls, screenshot: screenshot.file };
    });

    assert.deepEqual(
      diagnosticCounts(),
      { pageErrors: 0, consoleWarnings: 0, consoleErrors: 0, requestFailures: 0 },
      'P1 acceptance requires zero pageerror/console warning/error/requestfailed'
    );
    assert.deepEqual(result.uiIssues, [], 'P1 acceptance must not hide visual issues behind manual fit');
  };

  try {
    await step('launch-isolated-electron', async () => {
      app = await _electron.launch({
        executablePath: ELECTRON,
        args: [MAIN],
        cwd: ROOT,
        env,
        timeout: 60_000,
      });
      page = await app.firstWindow();
      page.on('pageerror', (error) => {
        result.diagnostics.pageErrors.push({
          message: error.message,
          stack: error.stack,
        });
        saveResult();
      });
      page.on('console', (message) => {
        if (message.type() !== 'warning' && message.type() !== 'error') return;
        const record = {
          text: message.text(),
          location: message.location(),
        };
        if (message.type() === 'warning') {
          result.diagnostics.consoleWarnings.push(record);
        } else {
          result.diagnostics.consoleErrors.push(record);
        }
        saveResult();
      });
      page.on('requestfailed', (request) => {
        result.diagnostics.requestFailures.push({
          method: request.method(),
          url: request.url(),
          failure: request.failure(),
        });
        saveResult();
      });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await withTimeout(
        page.waitForLoadState('domcontentloaded'),
        20_000,
        'renderer DOM load'
      );
      await page
        .getByRole('heading', { name: 'Welcome to WhaleTag', exact: true })
        .waitFor({ state: 'visible', timeout: 30_000 });
      assert.ok(
        page.url().startsWith('file:'),
        `Expected a production file renderer, got ${page.url()}`
      );
      assert.equal(
        await page.locator('html').getAttribute('lang'),
        'en',
        'A cold isolated profile must start in English'
      );
      return { url: page.url(), electronRunAsNodeDeleted: true };
    });

    await step(USES_REAL_ROOT ? 'add-real-test-location-read-only' : 'add-fixture-location', async () => {
      // Bridge only this disposable main process. The Add Location UI and the
      // application's real directory scan/sidecar loader remain in the loop.
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [root],
        });
      }, fixture.fixtureRoot);
      const welcomePanel = page
        .getByRole('heading', { name: 'Welcome to WhaleTag', exact: true })
        .locator('..');
      await welcomePanel
        .getByRole('button', { name: 'Add Location', exact: true })
        .click();
      const dialog = page.getByRole('dialog', {
        name: 'Add Location',
        exact: true,
      });
      await dialog.waitFor({ state: 'visible' });
      await dialog
        .getByRole('textbox', { name: 'Location name', exact: true })
        .fill(USES_REAL_ROOT ? 'Knowledge Graph real Test baseline' : 'Knowledge Graph GUI check');
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      const pathInput = dialog.getByRole('textbox', {
        name: 'Folder path',
        exact: true,
      });
      await poll(
        async () => (await pathInput.inputValue()) || null,
        5_000,
        USES_REAL_ROOT ? 'bridged real Test path' : 'bridged fixture path'
      );
      assert.equal(await pathInput.inputValue(), fixture.fixtureRoot);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      if (USES_REAL_ROOT) {
        await page.getByTestId('file-list').waitFor({ state: 'visible', timeout: 30_000 });
        // An existing real location may already have an index, in which case
        // the toolbar shows Search instead of the empty-fixture Build Index
        // button. Depth is the stable control needed by this mode.
        await page.locator('input[type="range"][min="1"][max="5"]').waitFor({
          state: 'visible',
          timeout: 30_000,
        });
        return { fixtureRoot: fixture.fixtureRoot, realData: true, writes: 0 };
      }
      await page.getByTitle('A.txt', { exact: true }).waitFor({
        state: 'visible',
        timeout: 30_000,
      });
      await page.getByTitle('nested', { exact: true }).waitFor({
        state: 'visible',
        timeout: 10_000,
      });
      return { fixtureRoot: fixture.fixtureRoot, files: FIXTURE_FILES.length };
    });

    if (STRESS_FULL_1000) {
      await runStressFull1000();
      result.status = 'passed';
      return;
    }
    if (VIEWPORT_REAL) {
      await runViewportRealRegression();
      result.status = 'passed';
      return;
    }
    if (P1_ACCEPTANCE) {
      await runP1Acceptance();
      result.status = 'passed';
      return;
    }
    if (EXPLORE_ACCEPTANCE) {
      await runExploreAcceptance();
      result.status = 'passed';
      return;
    }
    if (RELATIONS_BULK_ACCEPTANCE) {
      await runRelationsBulkAcceptance();
      result.status = 'passed';
      return;
    }
    if (SAVED_VIEWS_ACCEPTANCE) {
      await runSavedViewsAcceptance();
      result.status = 'passed';
      return;
    }
    if (SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE) {
      await runSemanticAcceptance();
      result.status = 'passed';
      return;
    }
    if (DEPTH_REAL) {
      await runRealDepthBaseline();
      result.status = 'passed';
      return;
    }
    if (STRESS_MATRIX) {
      await runStressMatrix();
      result.status = 'passed';
      return;
    }

    await step('default-cooccurrence-1440x900', async () => {
      const viewport = await setContentSize(1440, 900);
      const graph = await openKnowledgeGraph();
      defaultGraphState = graph.state;
      if (!BASELINE) {
        for (const testId of [
          'kg-node-select',
          'kg-reset-focus',
          'kg-min-weight',
          'kg-max-tags',
          'kg-relayout',
        ]) {
          await expect(
            page.getByTestId(testId),
            `full mode requires ${testId}; run --baseline for the first vertical slice`
          ).toHaveCount(1);
        }
      }
      const screenshot = await capture('01-default-1440x900');
      // Read-only diagnostics of the settled chart (layout kind, viewport,
      // node centres), recorded for every mode that shows this graph first.
      const chart = chartDigest(await readChartSnapshot());
      return {
        viewport,
        route: graph.route,
        graphState: graph.state,
        chart,
        screenshot: screenshot.file,
        requiredControls: BASELINE ? 'baseline-only' : 'all-present',
      };
    });

    if (STRESS) {
      await step('stress-1000-node-reduced-motion', async () => {
        await setNumericControl('kg-max-tags', 0);
        // The worker layout only runs once the auto-hidden isolates are shown again.
        await page.getByTestId('kg-show-isolates').click({ timeout: 15_000 });
        const performance = page.getByTestId('kg-performance-mode');
        await performance.waitFor({ state: 'visible', timeout: 60_000 });
        await expect(performance).toContainText('ForceAtlas2');
        const summary = await poll(
          async () => {
            const text = await page.getByTestId('kg-graph-summary').textContent();
            const count = Number((text || '').match(/\d+/)?.[0]);
            return count >= 1_000 ? { text, tagNodes: count } : null;
          },
          30_000,
          'unlimited stress graph to contain at least 1,000 tag nodes'
        );
        const screenshot = await capture('stress-1000-nodes-reduced-motion');
        return { summary, screenshot: screenshot.file };
      });
      result.status = 'passed';
      return;
    }

    if (!BASELINE) {
      await step('search-select-x-neighborhood', async () => {
        const before = await readGraphState();
        const inputMode = await chooseComboboxOption(
          'kg-node-select',
          'x',
          /^x(?:\s|$)/
        );
        const details = page.getByTestId('kg-details');
        await expect(details.getByText('x', { exact: true })).toHaveCount(1);
        await expect(page.getByTestId('kg-filter-list')).toBeVisible();
        await expect(page.getByTestId('kg-expand-files')).toBeVisible();
        const after = await waitForStableGraph();
        assert.notDeepEqual(
          after.canvasHashes,
          before.canvasHashes,
          'Selecting x must repaint the neighborhood highlight'
        );
        const screenshot = await capture('02-node-x-neighborhood-details');
        return { inputMode, before, after, screenshot: screenshot.file };
      });

      await step('expand-files-associated-with-x', async () => {
        const before = await readGraphState();
        const expand = page.getByTestId('kg-expand-files');
        await expect(expand).toHaveCount(1);
        await expand.click();
        const after = await waitForStableGraph();
        assert.equal(
          after.summaryNumbers[2],
          5,
          'Expanding x must add A/B/C/D/F, but not E, as five entry nodes'
        );
        assert.notEqual(after.summary, before.summary);
        assert.notDeepEqual(after.canvasHashes, before.canvasHashes);
        const screenshot = await capture('03-expanded-x-files');
        return {
          associated: ['A.txt', 'B.txt', 'C.txt', 'D.txt', 'F.txt'],
          excluded: ['E.txt'],
          before,
          after,
          screenshot: screenshot.file,
        };
      });

      await step('expanded-entry-list-opens-by-keyboard', async () => {
        const list = page.getByTestId('kg-expanded-entry-list');
        await expect(list).toHaveCount(1);
        const first = list.getByRole('button', { name: /^A\.txt(?:\s|$)/ });
        await expect(first).toHaveCount(1);
        await first.focus();
        await page.keyboard.press('Enter');
        // Text files open in the real extension host, not an element named
        // doc-title. Prove both the selected file tab and its loaded fixture.
        const tab = page.getByRole('tab').filter({ hasText: 'A.txt' });
        await expect(tab).toHaveCount(1);
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        const iframe = page.locator('iframe[title="Text Editor"]');
        await expect(iframe).toHaveCount(1);
        await expect(
          page.frameLocator('iframe[title="Text Editor"]').locator('.cm-content')
        ).toContainText('A.txt: isolated knowledge-graph fixture', { timeout: 20_000 });
        const screenshot = await capture('03b-expanded-entry-keyboard-open');

        // Close the editor before continuing the graph-only checks. FileList
        // stays mounted below ExtensionViewPanel, so x and its expansion remain.
        await tab.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(iframe).toHaveCount(0);
        await expect(tab).toHaveCount(0);
        const details = page.getByTestId('kg-details');
        await expect(details.getByText('x', { exact: true })).toHaveCount(1);
        const beforeClose = await waitForStableGraph();
        assert.equal(beforeClose.summaryNumbers[2], 5);

        // Closing details must clear both selection and expanded entry nodes.
        await details.getByRole('button', { name: 'Clear selection', exact: true }).click();
        // The settings panel is closed in this flow, so wide layouts keep the
        // details panel mounted as the "Explore the network" placeholder; only
        // compact layouts remove the overlay from the DOM.
        await expect(details.getByText('x', { exact: true })).toHaveCount(0);
        await expect(details).toContainText('Explore the network');
        await expect(page.getByTestId('kg-expanded-entry-list')).toHaveCount(0);
        const afterClose = await waitForStableGraph();
        assert.equal(afterClose.summaryNumbers[2] ?? 0, 0);
        const clearedScreenshot = await capture('03c-expanded-entries-cleared');

        // Re-establish x for the following relationship-list check.
        await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
        await expect(
          page.getByTestId('kg-details').getByText('x', { exact: true })
        ).toHaveCount(1);
        return {
          opened: 'A.txt',
          input: 'keyboard Enter',
          editorClosed: true,
          expandedEntriesAfterDetailsClose: afterClose.summaryNumbers[2],
          screenshot: screenshot.file,
          clearedScreenshot: clearedScreenshot.file,
        };
      });

      await step('select-xy-cooccurrence-edge', async () => {
        const details = page.getByTestId('kg-details');
        // With x selected, the real relationship list names this row "y" plus
        // its co-occurrence count. Selecting it opens the x ↔ y shared files.
        const edge = page
          .getByTestId('kg-relationship-list')
          .getByRole('button', { name: /^y(?:\s|$)/ });
        await expect(edge).toHaveCount(1);
        await edge.click();
        await expect(details).toContainText(/x\s*↔\s*y/);
        for (const name of ['A.txt', 'B.txt', 'D.txt']) {
          await expect(details).toContainText(name);
        }
        for (const name of ['C.txt', 'E.txt', 'F.txt']) {
          await expect(details).not.toContainText(name);
        }
        const screenshot = await capture('04-edge-xy-common-files');
        return {
          commonFiles: ['A.txt', 'B.txt', 'D.txt'],
          excluded: ['C.txt', 'E.txt', 'F.txt'],
          screenshot: screenshot.file,
        };
      });

      let beforeFilter;
      await step('explicit-filter-keeps-graph-input-stable', async () => {
        await page.getByTestId('kg-reset-focus').click();
        await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
        beforeFilter = await waitForStableGraph();
        const filter = page.getByTestId('kg-filter-list');
        await expect(filter).toHaveCount(1);
        const beforeLabel = (await filter.textContent()) || '';
        await filter.click();
        const afterLabel = await poll(
          async () => {
            const label = (await filter.textContent()) || '';
            return label !== beforeLabel ? label : null;
          },
          5_000,
          'filter-list button to reflect activeTag=x'
        );
        const afterFilter = await readGraphState();
        assert.deepEqual(
          afterFilter,
          beforeFilter,
          'Explicit activeTag filtering must not change graph summary or canvas nodes'
        );
        const screenshot = await capture('05-filter-x-graph-unchanged');
        return { beforeLabel, afterLabel, beforeFilter, afterFilter, screenshot: screenshot.file };
      });

      await step('ordinary-file-list-uses-active-x', async () => {
        await selectView('List view');
        const observed = await assertFixtureRows([
          'A.txt',
          'B.txt',
          'C.txt',
          'D.txt',
          'F.txt',
        ]);
        const screenshot = await capture('06-file-list-active-x');
        return { activeTag: 'x', observed, excluded: 'E.txt', screenshot: screenshot.file };
      });

      await step('return-to-graph-and-reset-focus', async () => {
        await openKnowledgeGraph();
        const reset = page.getByTestId('kg-reset-focus');
        // Returning from List remounts the graph with no local focus, so the
        // already-reset control must be disabled rather than artificially clicked.
        await expect(reset).toBeDisabled();
        const afterReset = await waitForStableGraph();
        assert.deepEqual(
          afterReset.summaryNumbers,
          defaultGraphState.summaryNumbers,
          'Returning from the filtered list must restore the default graph data'
        );
        const screenshot = await capture('07-graph-reset');
        return { afterReset, screenshot: screenshot.file };
      });

      await step('weight-tag-limit-and-relayout-controls', async () => {
        const before = await readGraphState();
        const minMode = await setNumericControl('kg-min-weight', 3);
        const minState = await poll(
          async () => {
            const state = await readGraphState();
            return state.canvasHashes.join(',') !== before.canvasHashes.join(',')
              ? state
              : null;
          },
          10_000,
          'minimum weight 3 to repaint'
        );
        await capture('08-min-weight-3');
        // The real control intentionally starts at 20; eight fixture tags must
        // remain visible at that cap. This exercises the Select without
        // pretending that an unsupported value of two is available.
        const maxMode = await setNumericControl('kg-max-tags', 20);
        const maxState = await readGraphState();
        // The summary carries no hidden count any more (that moved to the
        // conditional "hidden" chip), so the two numbers must be unchanged.
        assert.deepEqual(maxState.summaryNumbers, minState.summaryNumbers.slice(0, 2));
        await capture('09-max-tags-20');
        await page.getByTestId('kg-relayout').click();
        await waitForStableGraph();
        const screenshot = await capture('10-relayout');
        // Restore a useful all-tag view for the theme/narrow-window checks.
        await setNumericControl('kg-min-weight', 1);
        await setNumericControl('kg-max-tags', 80);
        return { minMode, maxMode, minState, screenshot: screenshot.file };
      });

      await step('label-reduction-opt-in-and-persistence', async () => {
        // Names are on by default: a small graph offers no "show all names"
        // escape hatch and the reduction switch starts turned off.
        await showGraphSettings();
        await expect(page.getByTestId('kg-auto-labels')).toHaveCount(0);
        const reduce = page.getByTestId('kg-reduce-labels');
        await expect(reduce).toHaveAttribute('aria-pressed', 'false');
        await reduce.click();
        await expect(reduce).toHaveAttribute('aria-pressed', 'true');
        const storedPrefs = await page.evaluate(() => {
          const entry = Object.entries(localStorage).find(([key]) =>
            key.startsWith('whale.kg.network.')
          );
          return entry ? { key: entry[0], value: JSON.parse(entry[1]) } : null;
        });
        assert.equal(storedPrefs?.value?.reduceLabels, true);
        const screenshot = await capture('10b-reduce-labels-on');
        // The switch is a per-location preference, so it survives a reload.
        await page.reload({ waitUntil: 'domcontentloaded' });
        await setContentSize(1440, 900);
        await openKnowledgeGraph();
        await delay(6_500);
        await waitForStableGraph();
        await showGraphSettings();
        await expect(page.getByTestId('kg-reduce-labels')).toHaveAttribute(
          'aria-pressed',
          'true'
        );
        // Restore the default for the theme and narrow-window checks.
        await page.getByTestId('kg-reduce-labels').click();
        await expect(page.getByTestId('kg-reduce-labels')).toHaveAttribute(
          'aria-pressed',
          'false'
        );
        return { storedPrefs, screenshot: screenshot.file };
      });
    }

    await step('dark-theme-1440x900', async () => {
      const colors = await selectDark();
      await page
        .getByTestId('knowledge-graph-view')
        .waitFor({ state: 'visible' });
      const screenshot = await capture(
        BASELINE ? '02-dark-1440x900' : '11-dark-1440x900'
      );
      return { colors, screenshot: screenshot.file };
    });

    await step('dark-1024x640', async () => {
      const viewport = await setContentSize(1024, 640);
      const screenshot = await capture(
        BASELINE ? '03-dark-1024x640' : '12-dark-1024x640'
      );
      assert.ok(
        screenshot.documentScrollWidth <= viewport.width + 1,
        '1024px layout must not create document-level horizontal overflow'
      );
      return { viewport, screenshot: screenshot.file };
    });

    if (!BASELINE) {
      await step('dark-1024-node-details-overlay', async () => {
        await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
        const details = page.getByTestId('kg-details');
        await expect(details).toBeVisible();
        await expect(details.getByText('x', { exact: true })).toHaveCount(1);
        const bounds = await details.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0, '1024 overlay must start inside the viewport');
        assert.ok(bounds.x + bounds.width <= 1025, '1024 overlay must fit horizontally');
        const screenshot = await capture('12b-dark-1024x640-node-overlay');
        await page.getByTestId('kg-reset-focus').click();
        await expect(details).toHaveCount(0);
        return { bounds, screenshot: screenshot.file };
      });
    }

    await step('dark-720x480', async () => {
      const viewport = await setContentSize(720, 480);
      const screenshot = await capture(
        BASELINE ? '04-dark-720x480' : '13-dark-720x480'
      );
      assert.ok(
        screenshot.documentScrollWidth <= viewport.width + 1,
        '720px layout must not create document-level horizontal overflow'
      );
      return { viewport, screenshot: screenshot.file };
    });

    if (!BASELINE) {
      await step('dark-720-node-details-overlay', async () => {
        await chooseComboboxOption('kg-node-select', 'x', /^x(?:\s|$)/);
        const details = page.getByTestId('kg-details');
        await expect(details).toBeVisible();
        await expect(details.getByText('x', { exact: true })).toHaveCount(1);
        const bounds = await details.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0, '720 overlay must start inside the viewport');
        assert.ok(bounds.x + bounds.width <= 721, '720 overlay must fit horizontally');
        const screenshot = await capture('14-dark-720x480-node-overlay');
        await page.getByTestId('kg-reset-focus').click();
        await expect(details).toHaveCount(0);
        return { bounds, closed: true, screenshot: screenshot.file };
      });
    }

    result.status = 'passed';
  } catch (error) {
    result.status = 'failed';
    result.error = error.stack || String(error);
    // Covers failures outside a named step after the renderer has appeared.
    if (page && !result.captures.some((item) => item.name.startsWith('FAIL-'))) {
      try {
        await capture(`FAIL-unhandled-after-${lastCaptureName || 'launch'}`);
      } catch (captureError) {
        result.unhandledCaptureError = captureError.stack || String(captureError);
      }
    }
    process.exitCode = 1;
  } finally {
    if (REAL_GRAPH_WRITE_AUTHORIZED && page && !result.cleanup) {
      try {
        await withTimeout(restoreRealTestList(), 30_000, 'real Test list cleanup in finally');
      } catch (error) {
        result.cleanupError = error.stack || String(error);
        result.status = 'failed';
        process.exitCode = 1;
        if (!result.error) result.error = result.cleanupError;
      }
    }
    if (app) {
      try {
        await withTimeout(app.close(), 15_000, 'Electron application close');
        result.appClosed = true;
      } catch (error) {
        result.appClosed = false;
        result.closeError = error.stack || String(error);
        try {
          app.process().kill();
          result.appKilledAfterCloseTimeout = true;
        } catch (killError) {
          result.killError = killError.stack || String(killError);
        }
        process.exitCode = 1;
        if (result.status === 'passed') result.status = 'failed';
      }
    }
    if (protectedRealFiles) {
      const after = Object.fromEntries(
        Object.entries(protectedRealFiles).map(([key, filePath]) => [key, fileFingerprint(filePath)])
      );
      const unchanged = JSON.stringify(after) === JSON.stringify(protectedRealExpectedAfter);
      result.realDataProtection.after = after;
      result.realDataProtection.matchesExpectedFinalState = unchanged;
      result.realDataProtection.authorizedListCleanup = Boolean(result.cleanup);
      if (!unchanged) {
        result.status = 'failed';
        process.exitCode = 1;
        if (!result.error) result.error = 'Protected real Test wsd/wsm fingerprint changed during inspection';
      }
    }
    if ((SEMANTIC_ACCEPTANCE || MIXED_ACCEPTANCE || EXPLORE_ACCEPTANCE || SAVED_VIEWS_ACCEPTANCE || RELATIONS_BULK_ACCEPTANCE) && realTreeBefore) {
      const realTreeAfter = treeFingerprint(REAL_TEST_ROOT);
      const unchanged = realTreeAfter.sha256 === realTreeBefore.sha256;
      result.realDataProtection.treeAfter = realTreeAfter;
      result.realDataProtection.treeUnchanged = unchanged;
      if (!unchanged) {
        result.status = 'failed';
        process.exitCode = 1;
        if (!result.error) result.error = 'Protected real Test tree content, names or mtimes changed during semantic inspection';
      }
    }
    result.finishedAt = new Date().toISOString();
    result.diagnostics.summary = diagnosticCounts();
    saveResult();
    console.log(`Knowledge graph GUI artifacts: ${captureDirectory}`);
    console.log(`Knowledge graph GUI result: ${resultPath}`);
    console.log(`Knowledge graph GUI status: ${result.status}`);
    if (result.error) console.error(result.error);
  }
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
