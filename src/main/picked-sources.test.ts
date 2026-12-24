import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearPickedFiles, isPickedFile, rememberPickedFile } from './picked-sources';

describe('picked-sources', () => {
  afterEach(() => {
    clearPickedFiles();
  });

  it('accepts a path main handed out, exactly once', () => {
    rememberPickedFile('C:\\Users\\me\\Pictures\\cover.jpg');
    assert.equal(isPickedFile('C:\\Users\\me\\Pictures\\cover.jpg'), true);
    // One dialog answer authorizes one operation.
    assert.equal(isPickedFile('C:\\Users\\me\\Pictures\\cover.jpg'), false);
  });

  it('refuses a path that was never picked, in either spelling', () => {
    rememberPickedFile('C:\\Users\\me\\Pictures\\cover.jpg');
    assert.equal(isPickedFile('C:\\Users\\me\\.ssh\\id_rsa'), false);
    assert.equal(isPickedFile('c:\\users\\me\\pictures\\cover.jpg'), false);
    assert.equal(isPickedFile(''), false);
    assert.equal(isPickedFile(undefined as unknown as string), false);
    assert.equal(isPickedFile(null as unknown as string), false);
  });

  it('binds a grant to its purpose without consuming it on a cross-channel attempt', () => {
    rememberPickedFile('/tmp/report.json', 'image-source');
    assert.equal(isPickedFile('/tmp/report.json', 'text-export'), false);
    assert.equal(isPickedFile('/tmp/report.json', 'image-source'), true);
    rememberPickedFile('/tmp/chart.png', 'image-export');
    assert.equal(isPickedFile('/tmp/chart.png', 'image-source'), false);
    assert.equal(isPickedFile('/tmp/chart.png', 'image-export'), true);
  });

  it('expires a grant that sat unused for ten minutes', () => {
    const tenMinutesLater = Date.now() + 10 * 60 * 1000 + 1_000;
    rememberPickedFile('/tmp/report.png');
    assert.equal(isPickedFile('/tmp/report.png', tenMinutesLater), false);
    rememberPickedFile('/tmp/report.png');
    assert.equal(isPickedFile('/tmp/report.png', Date.now() + 1_000), true);
  });

  it('re-picking the same path refreshes its grant instead of adding one', () => {
    rememberPickedFile('/tmp/a.png');
    rememberPickedFile('/tmp/a.png');
    assert.equal(isPickedFile('/tmp/a.png'), true);
    assert.equal(isPickedFile('/tmp/a.png'), false);
  });

  it('keeps at most eight grants and drops the oldest first', () => {
    for (let i = 0; i < 9; i += 1) rememberPickedFile(`/tmp/${i}.png`);
    assert.equal(isPickedFile('/tmp/0.png'), false, 'the oldest grant is evicted');
    for (let i = 1; i < 9; i += 1) {
      assert.equal(isPickedFile(`/tmp/${i}.png`), true, `grant ${i} must survive`);
    }
  });

  it('clearPickedFiles forgets everything outstanding', () => {
    rememberPickedFile('/tmp/gone.png');
    clearPickedFiles();
    assert.equal(isPickedFile('/tmp/gone.png'), false);
  });
});
