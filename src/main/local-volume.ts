import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isLocalWindowsDrive } from './services/trash-support';

/** Do not infer locality from a drive-letter path or a writable SMB mount. */
export async function localVolume(root: string): Promise<boolean> {
  if (process.platform === 'win32') return isLocalWindowsDrive(root);
  // POSIX network volumes and unclassified filesystems stay read-only.
  const { stdout } = await promisify(execFile)('/bin/df', ['-P', root], { timeout: 5000 });
  const source = stdout.split('\n')[1]?.split(/\s+/)[0];
  return !!source && (/^\/dev\//.test(source) || ['tmpfs', 'overlay', 'ramfs'].includes(source));
}
