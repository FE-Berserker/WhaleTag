import { execFile } from 'child_process';
import path from 'path';

/** `Win32_LogicalDisk.DriveType` values (CIM DriveType enum). */
const DRIVE_TYPE = {
  UNKNOWN: 0,
  NO_ROOT_DIR: 1,
  REMOVABLE: 2,
  FIXED: 3,
  NETWORK: 4,
  CD_ROM: 5,
  RAM: 6,
} as const;

/**
 * Whether the OS Recycle Bin applies to a path — the guard `deletePath` needs
 * before handing anything to `shell.trashItem`.
 *
 * Why a guard at all: on Windows, `shell.trashItem` does not fail for volumes
 * that have no Recycle Bin. The shell operation runs with FOF_ALLOWUNDO and no
 * UI, so when the bin cannot take the item it is deleted permanently and the
 * call resolves — the renderer would then report "moved to trash" for a file
 * that is gone. Volumes Windows keeps no bin on:
 *
 *   - network shares, both UNC (`\\server\share\…`) and mapped drives
 *     (`Win32_LogicalDisk.DriveType` 4);
 *   - removable drives (DriveType 2) — USB sticks and SD cards, whatever
 *     their filesystem. Fixed FAT32 / exFAT disks do have a bin.
 *
 * Other platforms are left as they were: macOS creates `.Trashes` on any
 * volume and Linux depends on the desktop portal, so `true`.
 *
 * Detection on Windows is lexical + one cached CIM query per drive letter
 * (`Win32_LogicalDisk.DriveType`, numeric and locale-independent). An
 * unknowable answer (query failed, PowerShell blocked by policy, no media in
 * the slot) resolves `true`: a wrong "unavailable" would turn every delete on
 * that machine into a real permanent delete, while a wrong "available" only
 * keeps today's behaviour.
 */
export async function isTrashAvailable(targetPath: string): Promise<boolean> {
  if (process.platform !== 'win32') return true;
  const root = path.parse(targetPath).root;
  // UNC and device-path roots (`\\server\share\`, `\\?\`, `\\.\`): no bin.
  if (root.startsWith('\\\\')) return false;
  const drive = /^[A-Za-z]:/.exec(root)?.[0];
  if (!drive) return true;

  const type = await driveTypeOf(drive.toUpperCase());
  if (type === null) return true;
  return (
    type !== DRIVE_TYPE.REMOVABLE &&
    type !== DRIVE_TYPE.NETWORK &&
    type !== DRIVE_TYPE.CD_ROM
  );
}

export type DriveTypeQuery = (drive: string) => Promise<number | null>;

let queryDriveType: DriveTypeQuery = queryDriveTypeViaCim;

/** A collection write needs positive proof of a local drive. Unlike the
 * recycle-bin hint, neither a cached answer nor an unknown drive is safe. */
export async function isLocalWindowsDrive(targetPath: string): Promise<boolean> {
  const root = path.win32.parse(targetPath).root;
  const drive = /^[a-z]:[\\/]$/i.test(root) && root.slice(0, 2).toUpperCase();
  if (!drive) return false;
  const type = await queryDriveType(drive);
  return type === DRIVE_TYPE.FIXED || type === DRIVE_TYPE.REMOVABLE || type === DRIVE_TYPE.RAM;
}

/** Profile maintenance never offers a permanent fallback. Require a fresh,
 * positively identified fixed drive on Windows, even if the recycle-bin
 * hint for ordinary user files had a cached or uncertain answer. */
export async function canTrashReceipt(file: string): Promise<boolean> {
  if (!(await isTrashAvailable(file))) return false;
  if (process.platform !== 'win32') return true;
  const root = path.win32.parse(file).root;
  return /^[a-z]:[\\/]$/i.test(root) && (await queryDriveType(root.slice(0, 2).toUpperCase())) === DRIVE_TYPE.FIXED;
}

/**
 * Tests replace the CIM query (spawning PowerShell from a test is slow and
 * environment-dependent); `null` restores the real one. The cache is cleared
 * either way.
 */
export function setDriveTypeQueryForTests(query: DriveTypeQuery | null): void {
  queryDriveType = query ?? queryDriveTypeViaCim;
  driveTypes.clear();
}

/** drive letter (`E:`) → in-flight or settled drive type. Only known types are kept. */
const driveTypes = new Map<string, Promise<number | null>>();

async function driveTypeOf(drive: string): Promise<number | null> {
  const cached = driveTypes.get(drive);
  if (cached) return cached;
  const pending: Promise<number | null> = queryDriveType(drive)
    .catch(() => null)
    .then((type) => {
      // Unknown / no-media answers are not cached: a card slot that was empty
      // at the first ask can hold the stick by the next one.
      if (type === null || type <= DRIVE_TYPE.NO_ROOT_DIR) driveTypes.delete(drive);
      return type;
    });
  driveTypes.set(drive, pending);
  return pending;
}

/**
 * `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='E:'").DriveType` via
 * `-EncodedCommand` (base64 of the UTF-16LE script): the filter needs embedded
 * quotes, and encoding it side-steps every cmd / PowerShell quoting rule.
 * Prints one integer on success; anything else (non-zero exit, timeout,
 * garbage) is `null`.
 */
async function queryDriveTypeViaCim(drive: string): Promise<number | null> {
  const script = `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'").DriveType`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise<number | null>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 15_000 },
      (error, stdout) => {
        if (error) {
          console.warn(`[trash-support] drive type query failed for ${drive}:`, error.message);
          resolve(null);
          return;
        }
        const text = stdout.trim();
        if (!/^[0-6]$/.test(text)) {
          resolve(null);
          return;
        }
        resolve(Number(text));
      }
    );
  });
}
