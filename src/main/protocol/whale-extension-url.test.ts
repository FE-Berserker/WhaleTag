import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseExtensionUrl } from './whale-extension-url';

describe('parseExtensionUrl', () => {
  it('accepts the bare scheme with a host, with or without a path', () => {
    assert.equal(
      parseExtensionUrl('whale-extension://text-editor/index.html')?.hostname,
      'text-editor'
    );
    // A non-special scheme keeps the path exactly as written: no leading
    // slash is invented for the bare origin.
    assert.equal(
      parseExtensionUrl('whale-extension://text-editor')?.pathname,
      ''
    );
    assert.equal(
      parseExtensionUrl('whale-extension://image-viewer/assets/app.js')?.pathname,
      '/assets/app.js'
    );
  });

  it('rejects other schemes, credentials, ports and unparseable input', () => {
    for (const bad of [
      'https://text-editor/index.html',
      'file:///text-editor/index.html',
      'whale-file:///text-editor/index.html',
      // A lookalike host with credentials or a port never served a bundled
      // document; the permission policy must not treat it as one.
      'whale-extension://user@text-editor/index.html',
      'whale-extension://:secret@text-editor/index.html',
      'whale-extension://text-editor:8080/index.html',
      'whale-extension:///index.html',
      'not a url',
      '',
    ]) {
      assert.equal(parseExtensionUrl(bad), null, bad);
    }
  });
});
