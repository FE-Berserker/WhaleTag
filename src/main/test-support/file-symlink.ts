import { promises as fs } from 'node:fs';
import type { TestContext } from 'node:test';

/** Only the fixture creation can fall back. Permission errors from the
 * operation under test (especially a copy) must still fail the test. */
export async function tryFileSymlink(t: TestContext, target: string, link: string): Promise<boolean> {
  try {
    await fs.symlink(target, link, 'file');
    return true;
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (process.platform !== 'win32' || code !== 'EPERM' || syscall !== 'symlink') throw error;
    t.diagnostic('Windows denied file symlink creation (EPERM). Using the unprivileged fixture.');
    return false;
  }
}
