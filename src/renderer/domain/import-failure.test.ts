import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import { describeImportFailure } from './import-failure';

// Echoes `key:options`, so an assertion sees both the key and the file name.
const t = ((key: string, opts?: Record<string, unknown>) =>
  `${key}:${JSON.stringify(opts ?? {})}`) as unknown as TFunction;

/** A Node fs error as `importExternal` reports it on Windows. */
function nodeError(code: string, syscall: string, source: string, dest?: string): string {
  const descriptions: Record<string, string> = {
    EBUSY: 'resource busy or locked',
    EACCES: 'permission denied',
    EPERM: 'operation not permitted',
    ENOENT: 'no such file or directory',
    ENOSPC: 'no space left on device',
    EEXIST: 'file already exists',
    EIO: 'i/o error',
  };
  const paths = dest ? `'${source}' -> '${dest}'` : `'${source}'`;
  return `${code}: ${descriptions[code] ?? 'something went wrong'}, ${syscall} ${paths}`;
}

describe('describeImportFailure (docs/19 P3-38: a readable reason for a failed copy)', () => {
  it('names the dragged file and its cause, not the errno and the two paths', () => {
    assert.equal(
      describeImportFailure(
        nodeError(
          'EBUSY',
          'copyfile',
          'C:\\Users\\me\\Desktop\\report.docx',
          'C:\\Library\\report.docx'
        ),
        t
      ),
      'importReasonBusy:{"name":"report.docx"}'
    );
  });

  it('maps each errno to the sentence that explains it', () => {
    const cases: Array<[string, string]> = [
      ['EACCES', 'importReasonPermission'],
      ['EPERM', 'importReasonPermission'],
      ['ENOENT', 'importReasonMissing'],
      ['ENOSPC', 'importReasonDiskFull'],
      ['EEXIST', 'importReasonExists'],
    ];
    for (const [code, key] of cases) {
      assert.equal(
        describeImportFailure(nodeError(code, 'copyfile', 'C:\\a\\b.txt', 'C:\\c\\b.txt'), t),
        `${key}:{"name":"b.txt"}`,
        code
      );
    }
  });

  it('takes the file from a single-path error and from a POSIX path', () => {
    assert.equal(
      describeImportFailure(nodeError('ENOENT', 'stat', 'C:\\a\\gone.txt'), t),
      'importReasonMissing:{"name":"gone.txt"}'
    );
    assert.equal(
      describeImportFailure("EPERM: operation not permitted, copyfile '/home/me/plan.md' -> '/lib/plan.md'", t),
      'importReasonPermission:{"name":"plan.md"}'
    );
  });

  it('keeps a file name that contains an apostrophe', () => {
    const message = nodeError(
      'EBUSY',
      'copyfile',
      "C:\\Users\\me\\bob's notes.txt",
      "C:\\Library\\bob's notes.txt"
    );
    assert.equal(describeImportFailure(message, t), 'importReasonBusy:{"name":"bob\'s notes.txt"}');
  });

  it('passes through what it cannot explain instead of guessing', () => {
    // An errno outside the table.
    assert.equal(
      describeImportFailure(nodeError('EIO', 'read', 'C:\\a\\c.txt', 'C:\\c\\c.txt'), t),
      'EIO: i/o error, read \'C:\\a\\c.txt\' -> \'C:\\c\\c.txt\''
    );
    // A known errno without any file to name.
    assert.equal(describeImportFailure('File already exists', t), 'File already exists');
    assert.equal(describeImportFailure('EBUSY: resource busy or locked, copyfile', t), 'EBUSY: resource busy or locked, copyfile');
    // A message that is already user-facing: the read-only refusal.
    assert.equal(describeImportFailure('This location is read-only.', t), 'This location is read-only.');
  });
});
