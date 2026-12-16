import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';

import {
  blockRemoteImages,
  isRemoteUrl,
  relabelRemotePlaceholders,
  remoteHostOf,
} from './remote-images';

describe('html-viewer remote-images isRemoteUrl', () => {
  it('flags every network reference form', () => {
    for (const ref of [
      'https://cdn.example.com/pixel.gif',
      'http://example.com/a.png',
      'HTTPS://EXAMPLE.COM/x',
      '//cdn.example.com/x.png',
      '\\\\cdn.example.com\\x.png',
      'ftp://example.com/x.png',
      'file:///C:/private.png',
      '  https://example.com/spaced.png  ',
    ]) {
      assert.equal(isRemoteUrl(ref), true, ref);
    }
  });

  it('keeps local and self-contained references', () => {
    for (const ref of [
      './pic.png',
      'pic.png',
      '../img/pic.png',
      'images/pic.png',
      '/local/absolute.png',
      'C:\\photos\\pic.png',
      'data:image/png;base64,iVBORw0KGgo=',
      'blob:whale-extension://abc',
      '',
      '   ',
      null,
      undefined,
    ]) {
      assert.equal(isRemoteUrl(ref), false, String(ref));
    }
  });

  it('names the host, or a trimmed excerpt when the URL does not parse', () => {
    assert.equal(remoteHostOf('https://cdn.example.com/pixel.gif?u=1'), 'cdn.example.com');
    assert.equal(remoteHostOf('http://[::1]:8080/x.png'), '[::1]:8080');
    assert.equal(remoteHostOf('ftp://example.com/x.png'), 'example.com');
    assert.equal(remoteHostOf('//cdn.example.com/x.png').length > 0, true);
    assert.ok(remoteHostOf(`https://example.com/${'a'.repeat(200)}`).length <= 70);
  });
});

describe('html-viewer remote-images placeholders', () => {
  let jsdomCleanup: (() => void) | null = null;

  // global-jsdom's globals are removed after each test, so re-install per test.
  beforeEach(() => {
    jsdomCleanup = globalJsdom() as unknown as () => void;
  });
  afterEach(() => {
    jsdomCleanup?.();
    jsdomCleanup = null;
  });

  function render(html: string): HTMLElement {
    const root = document.createElement('div');
    root.innerHTML = html;
    return root;
  }

  it('replaces only network images and leaves local ones untouched', () => {
    const root = render(`
      <p><img src="https://tracker.example/pixel.gif?user=7" alt="pixel"></p>
      <img src="./pic.png" alt="local">
      <img src="data:image/png;base64,iVBORw0KGgo=">
      <img src="//cdn.example.com/x.png">
      <img>
    `);
    const blocked = blockRemoteImages(root, 'Remote image blocked:');
    assert.equal(blocked, 2);
    const placeholders = root.querySelectorAll('.whale-remote-blocked');
    assert.equal(placeholders.length, 2);
    assert.equal(placeholders[0].getAttribute('data-whale-host'), 'tracker.example');
    assert.equal(placeholders[0].getAttribute('data-whale-alt'), 'pixel');
    assert.equal(placeholders[0].getAttribute('title'), 'https://tracker.example/pixel.gif?user=7');
    assert.equal(placeholders[0].textContent, 'Remote image blocked: tracker.example — pixel');
    assert.ok((placeholders[1]?.getAttribute('data-whale-host') ?? '').length > 0);
    // Nothing left in the tree points at the network.
    const remainingSrcs = Array.from(root.querySelectorAll('img')).map((img) =>
      img.getAttribute('src')
    );
    assert.deepEqual(remainingSrcs, ['./pic.png', 'data:image/png;base64,iVBORw0KGgo=', null]);
  });

  it('re-labels placeholders after a locale change without touching host or title', () => {
    const root = render('<img src="https://tracker.example/p.gif" alt="p">');
    blockRemoteImages(root, 'Remote image blocked:');
    relabelRemotePlaceholders(root, '已拦截远程图片:');
    const placeholder = root.querySelector('.whale-remote-blocked')!;
    assert.equal(placeholder.textContent, '已拦截远程图片: tracker.example — p');
    assert.equal(placeholder.getAttribute('title'), 'https://tracker.example/p.gif');
    // Without an alt text there is no trailing part.
    const bare = render('<img src="https://tracker.example/q.gif">');
    blockRemoteImages(bare, 'x');
    relabelRemotePlaceholders(bare, 'y');
    assert.equal(bare.querySelector('.whale-remote-blocked')!.textContent, 'y tracker.example');
  });

  it('is a no-op when nothing is remote', () => {
    const root = render('<img src="./a.png"><img src="data:image/gif;base64,R0lG">');
    assert.equal(blockRemoteImages(root, 'x'), 0);
    assert.equal(root.querySelectorAll('.whale-remote-blocked').length, 0);
  });
});
