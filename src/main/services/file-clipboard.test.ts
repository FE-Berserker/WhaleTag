import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseFileClipboardPaths,
  WindowsFileClipboard,
} from './file-clipboard';

describe('Windows file clipboard wire format', () => {
  it('parses empty, single and multi-file FileDrop responses', () => {
    assert.deepEqual(parseFileClipboardPaths(''), []);
    assert.deepEqual(parseFileClipboardPaths('"C:\\\\one.txt"'), ['C:\\one.txt']);
    assert.deepEqual(
      parseFileClipboardPaths('["C:\\\\one.txt","D:\\\\two.txt"]'),
      ['C:\\one.txt', 'D:\\two.txt']
    );
  });

  it('rejects malformed or non-string responses', () => {
    assert.throws(() => parseFileClipboardPaths('{'), SyntaxError);
    assert.throws(
      () => parseFileClipboardPaths('{"path":"C:\\\\one.txt"}'),
      /Malformed Windows file clipboard response/
    );
    assert.throws(
      () => parseFileClipboardPaths('["C:\\\\one.txt",42]'),
      /Malformed Windows file clipboard response/
    );
  });

  it('sends every path as JSON stdin and remembers only successful writes', async () => {
    const calls: Array<{ script: string; input?: string }> = [];
    const clipboard = new WindowsFileClipboard(async (script, input) => {
      calls.push({ script, input });
      return '[]';
    });
    const paths = ['C:\\one.txt', 'D:\\folder'];

    await clipboard.writePaths(paths);
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].input ?? ''), paths);
    assert.match(calls[0].script, /SetDataObject\(\$data, \$true\)/);
    assert.ok(!calls[0].script.includes(paths[0]), 'paths never enter script text');
    assert.equal(clipboard.owns(['c:/ONE.txt', 'd:\\FOLDER']), true);
    assert.equal(clipboard.owns([paths[1], paths[0]]), false);
    assert.equal(clipboard.owns([paths[0]]), false);

    await clipboard.readPaths();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].input, undefined);
  });

  it('does not replace the last successful ownership after a failed write', async () => {
    let fail = false;
    const clipboard = new WindowsFileClipboard(async (_script, input) => {
      if (fail) throw new Error('clipboard busy');
      assert.ok(input);
      return '[]';
    });
    await clipboard.writePaths(['C:\\first.txt']);
    fail = true;
    await assert.rejects(clipboard.writePaths(['C:\\second.txt']), /busy/);
    assert.equal(clipboard.owns(['C:\\first.txt']), true);
    assert.equal(clipboard.owns(['C:\\second.txt']), false);
  });

  it('serializes writes so the last Copy reaches Windows last', async () => {
    const inputs: string[] = [];
    const releases: Array<() => void> = [];
    const clipboard = new WindowsFileClipboard(
      (_script, input) =>
        new Promise<string>((resolve) => {
          inputs.push(input ?? '');
          releases.push(() => resolve(''));
        })
    );
    const first = clipboard.writePaths(['C:\\first.txt']);
    const second = clipboard.writePaths(['C:\\second.txt']);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(inputs.map((input) => JSON.parse(input)), [['C:\\first.txt']]);
    releases[0]();
    await first;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(inputs.map((input) => JSON.parse(input)), [
      ['C:\\first.txt'],
      ['C:\\second.txt'],
    ]);
    releases[1]();
    await second;
    assert.equal(clipboard.owns(['C:\\second.txt']), true);
  });

  it('rejects an empty write without starting a platform process', async () => {
    let runs = 0;
    const clipboard = new WindowsFileClipboard(async () => {
      runs += 1;
      return '[]';
    });
    await assert.rejects(clipboard.writePaths([]), /No files selected/);
    assert.equal(runs, 0);
  });
});
