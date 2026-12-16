import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildShellCsp, buildShellCspDirectives, DEV_SERVER_ORIGIN } from './shell-csp';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function directive(csp: string, name: string): string {
  const found = csp.split('; ').find((part) => part.startsWith(`${name} `));
  assert.ok(found, `policy has a ${name} directive`);
  return found!;
}

describe('buildShellCsp', () => {
  const prod = buildShellCsp({ development: false });
  const dev = buildShellCsp({ development: true });

  it('production: no eval, no remote scripts, strict connect-src', () => {
    assert.equal(directive(prod, 'script-src'), "script-src 'self' whale-extension://*");
    assert.equal(
      directive(prod, 'connect-src'),
      "connect-src 'self' whale-extension: whale-file: data: blob:"
    );
    assert.equal(prod.includes('unsafe-eval'), false);
    assert.equal(prod.includes('localhost'), false);
  });

  it('production: the custom protocols are usable where the shell needs them', () => {
    // Media lightbox streams <video>/<img> over whale-file://; thumbnails and
    // previews are blob:/data:; the built-in extensions are whale-extension://
    // iframes. Nothing in the shell embeds a plugin document or builds a
    // data: frame, so those two sources are closed rather than carried along.
    assert.match(directive(prod, 'img-src'), /whale-file:\/\/\*/);
    assert.match(directive(prod, 'media-src'), /whale-file:\/\/\*/);
    assert.equal(directive(prod, 'object-src'), "object-src 'none'");
    assert.equal(directive(prod, 'frame-src'), "frame-src 'self' blob: whale-extension://*");
    assert.match(directive(prod, 'worker-src'), /blob:/);
    assert.equal(directive(prod, 'base-uri'), "base-uri 'self'");
    // Never in a meta policy: ignored there, and logged as an error on load.
    assert.equal(prod.includes('frame-ancestors'), false);
  });

  it('development: HMR, eval and the dev server are allowed', () => {
    assert.equal(
      directive(dev, 'script-src'),
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${DEV_SERVER_ORIGIN} whale-extension://*`
    );
    assert.equal(
      directive(dev, 'connect-src'),
      `connect-src 'self' ${DEV_SERVER_ORIGIN} ws://localhost:4002 whale-extension: whale-file: data: blob:`
    );
  });

  it('every directive is well-formed', () => {
    for (const csp of [prod, dev]) {
      for (const part of buildShellCspDirectives({ development: csp === dev })) {
        assert.match(part, /^[a-z-]+ \S(.*\S)?$/);
      }
    }
  });
});

describe('single source of the shell policy', () => {
  const files = [
    'src/main/main.ts',
    '.erb/configs/webpack.config.renderer.dev.ts',
    '.erb/configs/webpack.config.renderer.prod.ts',
  ];

  it('the three delivery points build the policy from shell-csp.ts', () => {
    for (const rel of files) {
      const source = readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      assert.match(source, /buildShellCsp\(/, `${rel} uses buildShellCsp`);
      // A hand-written copy drifting back in would silently win again.
      assert.equal(source.includes("default-src 'self'"), false, `${rel} has no hand-written policy`);
    }
  });
});
