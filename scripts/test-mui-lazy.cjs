/**
 * Test-only preload: lazy `@mui/material` barrel.
 *
 * Renderer components import `@mui/material` heavily, and the package barrel
 * eagerly loads ~140 components (measured ~2.1 s per test process). Most test
 * files touch only a handful of components, so requiring the barrel is paid
 * once per file for the whole library. This preload replaces the barrel with a
 * Proxy that resolves each accessed export from its deep module (`./Button`,
 * `./styles`, ...), and only loads the real barrel if an unexpected export is
 * requested. Loaded via `--require` in `scripts/run-tests.cjs`.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const BARREL_REQUEST = '@mui/material';
const barrelFile = require.resolve(BARREL_REQUEST);
const muiDir = path.dirname(barrelFile);
const originalLoad = Module._load;

/** @type {Map<string, string> | null} export name -> direct deep module (e.g. "./Accordion") */
let directGetters = null;
/** @type {string[] | null} modules whose named exports the barrel re-exports wholesale */
let namespaceModules = null;
/** @type {Record<string, unknown> | null} real barrel, loaded only as a fallback */
let realBarrel = null;
/** @type {Map<string, unknown>} lazily resolved exports for this process */
const resolved = new Map();

function parseBarrel() {
  if (directGetters !== null) return;
  const source = fs.readFileSync(barrelFile, 'utf8');
  const varModules = new Map();
  for (const match of source.matchAll(
    /^var (_[\w$]+) = _interopRequire(?:Wildcard|Default)\(require\("(\.\/[^"]+)"\)\);$/gm
  )) {
    varModules.set(match[1], match[2]);
  }
  directGetters = new Map();
  for (const match of source.matchAll(
    /^Object\.defineProperty\(exports, "([^"]+)", \{\n {2}enumerable: true,\n {2}get: function \(\) \{\n {4}return (_[\w$]+)\.default;/gm
  )) {
    const req = varModules.get(match[2]);
    if (req) directGetters.set(match[1], req);
  }
  namespaceModules = [];
  for (const match of source.matchAll(
    /^var (_[\w$]+) = require\("(\.\/[^"]+)"\);\nObject\.keys\(_[\w$]+\)\.forEach/gm
  )) {
    namespaceModules.push(match[2]);
  }
}

function loadRealBarrel() {
  if (realBarrel === null) {
    // The proxy is deliberately not put into require.cache, so this resolves to
    // the real module (or to a test's own cache-installed mock when present).
    realBarrel = originalLoad(barrelFile, module, false);
  }
  return realBarrel;
}

function tryRequire(modulePath) {
  try {
    const resolvedPath = require.resolve(modulePath);
    return require(resolvedPath);
  } catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

function resolveExport(name) {
  if (resolved.has(name)) return resolved.get(name);
  parseBarrel();

  let value;
  let found = false;
  const direct = directGetters.get(name);
  if (direct !== undefined) {
    const mod = require(path.join(muiDir, direct));
    value = mod.default;
    found = true;
  } else if (name === 'colors') {
    value = require(path.join(muiDir, 'colors'));
    found = true;
  } else if (/^[A-Za-z_$][\w$]*$/.test(name)) {
    // Components live in a directory matching their name (`./Box`, `./Button`);
    // styles/utils hooks and helpers are re-exported from namespace modules.
    const mod = tryRequire(path.join(muiDir, name));
    if (mod !== null) {
      if (Object.prototype.hasOwnProperty.call(mod, name)) {
        value = mod[name];
        found = true;
      } else if (Object.prototype.hasOwnProperty.call(mod, 'default')) {
        value = mod.default;
        found = true;
      }
    }
    if (!found) {
      for (const req of namespaceModules) {
        const group = require(path.join(muiDir, req));
        if (Object.prototype.hasOwnProperty.call(group, name)) {
          value = group[name];
          found = true;
          break;
        }
      }
    }
  }

  if (!found) {
    value = loadRealBarrel()[name];
  }
  resolved.set(name, value);
  return value;
}

const lazyBarrel = new Proxy(Object.create(null), {
  get(_target, prop) {
    if (prop === '__esModule') return true;
    if (prop === 'default') return loadRealBarrel().default;
    if (typeof prop !== 'string') return undefined;
    if (realBarrel !== null) return realBarrel[prop];
    return resolveExport(prop);
  },
  has(_target, prop) {
    if (prop === '__esModule') return true;
    if (typeof prop !== 'string') return false;
    if (prop === 'default') return 'default' in loadRealBarrel();
    if (realBarrel !== null) return prop in realBarrel;
    return resolveExport(prop) !== undefined;
  },
  ownKeys() {
    return Reflect.ownKeys(loadRealBarrel());
  },
  getOwnPropertyDescriptor(_target, prop) {
    const descriptor = Object.getOwnPropertyDescriptor(loadRealBarrel(), prop);
    return descriptor ? { ...descriptor, configurable: true } : undefined;
  },
});

Module._load = function (request, _parent, _isMain) {
  if (request === BARREL_REQUEST) {
    const cached = Module._cache[barrelFile];
    if (cached) return cached.exports;
    return lazyBarrel;
  }
  return originalLoad.apply(this, arguments);
};
