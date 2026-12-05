/**
 * Name-based half of the `fs:openNative` launch guard (docs/13): which file
 * names make the OS run a program instead of showing a document. The dialog
 * half is covered at the IPC level in `ipc.test.ts`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isExecutableExtension, needsLaunchConfirmation } from './executable-launch';

describe('isExecutableExtension', () => {
  it('flags executables, installers and script hosts on Windows', () => {
    for (const name of [
      'tool.exe',
      'TOOL.EXE',
      'setup.msi',
      'run.bat',
      'x.cmd',
      'x.ps1',
      'x.vbs',
      'x.js',
      'x.lnk',
      'x.url',
      'x.msc',
      'x.hta',
    ]) {
      assert.equal(isExecutableExtension(name, 'win32', ''), true, name);
    }
  });

  it('treats ordinary documents as documents on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      for (const name of [
        'notes.txt',
        'photo.JPG',
        'report.pdf',
        'data.csv',
        'diagram.drawio',
        'clip.mp4',
        'archive.zip',
        'Makefile',
      ]) {
        assert.equal(isExecutableExtension(name, platform, ''), false, `${platform} ${name}`);
      }
    }
  });

  it('only matches the whole extension, never a suffix of it', () => {
    assert.equal(isExecutableExtension('tool.exe.txt', 'win32', ''), false);
    assert.equal(isExecutableExtension('notexe', 'win32', ''), false);
    assert.equal(isExecutableExtension('report.exe-summary.pdf', 'win32', ''), false);
  });

  it('adds PATHEXT on Windows and ignores it elsewhere', () => {
    assert.equal(isExecutableExtension('plugin.foo', 'win32', '.COM;.EXE;.FOO'), true);
    assert.equal(isExecutableExtension('plugin.foo', 'win32', '.COM;.EXE'), false);
    assert.equal(isExecutableExtension('plugin.foo', 'linux', '.FOO'), false);
  });

  it('uses the macOS and Linux lists for those platforms', () => {
    assert.equal(isExecutableExtension('Notes.app', 'darwin', ''), true);
    assert.equal(isExecutableExtension('run.command', 'darwin', ''), true);
    assert.equal(isExecutableExtension('Notes.exe', 'darwin', ''), false);
    assert.equal(isExecutableExtension('launcher.desktop', 'linux', ''), true);
    assert.equal(isExecutableExtension('app.AppImage', 'linux', ''), true);
    assert.equal(isExecutableExtension('tool.msi', 'linux', ''), false);
  });
});

describe('needsLaunchConfirmation', () => {
  it('is true for the spelling Windows normalizes back into an executable', async () => {
    assert.equal(await needsLaunchConfirmation('C:\\lib\\tool.exe.'), true);
    assert.equal(await needsLaunchConfirmation('C:\\lib\\tool.exe '), true);
    assert.equal(await needsLaunchConfirmation('C:\\lib\\note.txt:payload.exe'), true);
  });

  it('is false for an ordinary document name', async () => {
    if (process.platform === 'linux') return; // decided by the execute bit there
    assert.equal(await needsLaunchConfirmation('C:\\lib\\notes.txt'), false);
  });

  it('does not fail when the target cannot be stated', async () => {
    // Opening it will fail in shell.openPath; the guard must not pre-empt
    // that with its own error.
    assert.equal(await needsLaunchConfirmation('Z:\\definitely\\missing\\file.txt'), false);
  });
});
