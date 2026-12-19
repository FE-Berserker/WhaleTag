import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import {
  APP_ORIGIN_PLACEHOLDER,
  CSP_MANIFEST_FILENAME,
} from '../extension-csp';
import { createExtensionRequestHandler } from './whale-extension';

/**
 * The thin `Response` wrapper around `resolveExtensionRequest`: which answers
 * carry a CSP header, which policy they get, and the once-per-id warning for
 * an extension the manifest does not know. Path resolution is covered by
 * extension-protocol.test.ts, the policy text by extension-csp.test.ts.
 */
describe('whale-extension protocol handler', () => {
  let base: string;
  let root: string;

  function directives(extra: Record<string, string[]> = {}): Record<string, string[]> {
    return {
      'default-src': ["'self'"],
      'script-src': ["'self'", 'whale-extension://*'],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'frame-ancestors': ["'self'", APP_ORIGIN_PLACEHOLDER],
      ...extra,
    };
  }

  async function writeManifest(): Promise<void> {
    await writeFile(
      path.join(root, CSP_MANIFEST_FILENAME),
      JSON.stringify({
        version: 1,
        appOriginPlaceholder: APP_ORIGIN_PLACEHOLDER,
        baseline: directives(),
        extensions: {
          demo: directives({ 'img-src': ["'self'", 'data:', 'https:'] }),
        },
      })
    );
  }

  before(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'whale-ext-proto-'));
    root = path.join(base, 'extensions');
    await mkdir(path.join(root, 'demo', 'assets'), { recursive: true });
    await mkdir(path.join(root, 'unknown'));
    await writeFile(
      path.join(root, 'demo', 'index.html'),
      '<!doctype html><title>demo</title>'
    );
    await writeFile(path.join(root, 'demo', 'assets', 'app.js'), 'console.log(1)');
    await writeFile(path.join(root, 'demo', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(path.join(root, 'unknown', 'index.html'), '<p>hi</p>');
    await writeManifest();
  });

  after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const handler = (development = false): ((request: Request) => Promise<Response>) =>
    createExtensionRequestHandler({ extensionsRoot: root, development });
  const get = async (url: string, development = false): Promise<Response> =>
    handler(development)(new Request(url));

  function frameAncestors(res: Response): string[] {
    const csp = res.headers.get('content-security-policy') ?? '';
    const part = csp.split(';').find((p) => p.trim().startsWith('frame-ancestors'));
    return (part ?? '').trim().split(/\s+/).slice(1);
  }

  it('serves an extension document with its own policy and the app as its only ancestor', async () => {
    const res = await get('whale-extension://demo/index.html');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.deepEqual(frameAncestors(res), ["'self'", 'file:']);
    assert.match(csp, /img-src 'self' data: https:/, 'the per-extension policy is used');
    assert.equal(await res.text(), '<!doctype html><title>demo</title>');
  });

  it('names the dev-server origin as the ancestor in development', async () => {
    const res = await get('whale-extension://demo/index.html', true);
    assert.deepEqual(frameAncestors(res), ["'self'", 'http://localhost:4002']);
  });

  it('puts the policy on SVG documents but not on scripts', async () => {
    const svg = await get('whale-extension://demo/logo.svg');
    assert.equal(svg.status, 200);
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    assert.ok(svg.headers.has('content-security-policy'));

    const js = await get('whale-extension://demo/assets/app.js');
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(js.headers.has('content-security-policy'), false);
    assert.equal(await js.text(), 'console.log(1)');
  });

  it('serves an extension missing from the manifest under the baseline, warning once', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.join(' '));
    };
    try {
      const h = handler();
      const first = await h(new Request('whale-extension://unknown/index.html'));
      const second = await h(new Request('whale-extension://unknown/index.html'));
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.ok(first.headers.has('content-security-policy'), 'still protected');
      assert.deepEqual(frameAncestors(first), ["'self'", 'file:']);
    } finally {
      console.warn = original;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no policy for extension "unknown"/);
  });

  it('never serves a document without a policy when the manifest is corrupt', async () => {
    await writeFile(path.join(root, CSP_MANIFEST_FILENAME), '{ not json');
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.join(' '));
    };
    try {
      const res = await get('whale-extension://demo/index.html');
      assert.equal(res.status, 200);
      assert.deepEqual(frameAncestors(res), ["'self'", 'file:'], 'baseline policy');
    } finally {
      console.warn = original;
      await writeManifest();
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /missing or invalid/);
  });

  it('passes resolver failures through with their status', async () => {
    const missing = await get('whale-extension://demo/nope.html');
    assert.equal(missing.status, 404);
    const traversal = await get('whale-extension://demo/..%2Fdemo%2Findex.html');
    assert.ok([200, 403, 404].includes(traversal.status));
  });
});
