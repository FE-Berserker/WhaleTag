import path from 'path';
import { promises as fsp } from 'fs';
import { BrowserWindow, dialog } from 'electron';

/**
 * Guard for `shell.openPath`: decides when "opening" a file would make the
 * OS RUN it instead of showing a document, and asks the user first.
 *
 * `fs:openNative` is reachable from the renderer (and from extension iframes
 * through `openLinkExternally`), so a compromised renderer could write
 * `x.bat` with `fs:createTextFile` and then "open" it — running a command
 * without the native approval `shell:runCommand` requires (docs/13).
 * Anything that would run therefore gets the same kind of native approval.
 * Plain documents (txt, jpg, pdf, …) keep opening with one click.
 *
 * The classification is by file name, not content: ShellExecute picks the
 * handler from the extension, so the extension is exactly what decides
 * whether something runs.
 */

/** Windows: extensions whose default action launches a program or script. */
const WINDOWS_EXEC_EXTENSIONS: ReadonlySet<string> = new Set([
  // Native executables and what the shell launches directly.
  'exe', 'com', 'pif', 'scr', 'gadget', 'application', 'appref-ms',
  'msc', 'cpl', 'hta', 'chm', 'hlp', 'jar', 'rdp',
  // Installers.
  'msi', 'msp', 'mst', 'msix', 'msixbundle', 'appx', 'appxbundle',
  'msu', 'diagcab', 'appinstaller', 'vsto',
  // Script hosts and interpreters commonly installed.
  'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'ws', 'wsf', 'wsh', 'wsc', 'sct',
  'ps1', 'ps2', 'psm1', 'psd1', 'ps1xml', 'ps2xml', 'psc1', 'psc2',
  'msh', 'msh1', 'msh2', 'mshxml', 'msh1xml', 'msh2xml',
  'py', 'pyw', 'pyz', 'pyzw', 'pyc',
  // Shell objects that carry commands or remote targets.
  'lnk', 'url', 'website', 'scf', 'shb', 'shs', 'reg', 'inf', 'ins', 'prf',
  'osd', 'isu', 'kix', 'settingcontent-ms',
  'library-ms', 'search-ms', 'searchconnector-ms',
]);

/** macOS: bundles the Finder launches, plus scripts Terminal runs. */
const MACOS_EXEC_EXTENSIONS: ReadonlySet<string> = new Set([
  'app', 'prefpane', 'command', 'tool', 'sh', 'jar', 'pkg', 'mpkg',
]);

/**
 * Linux: types that carry a launcher. xdg-open refuses to run a bare
 * executable, but the execute bit is checked separately below because
 * desktop environments differ.
 */
const LINUX_EXEC_EXTENSIONS: ReadonlySet<string> = new Set([
  'desktop', 'appimage', 'run', 'sh', 'deb', 'rpm', 'jar', 'exe',
]);

function extensionsForPlatform(platform: NodeJS.Platform): ReadonlySet<string> {
  if (platform === 'win32') return WINDOWS_EXEC_EXTENSIONS;
  if (platform === 'darwin') return MACOS_EXEC_EXTENSIONS;
  return LINUX_EXEC_EXTENSIONS;
}

/** Splits a Windows `PATHEXT` value (`.COM;.EXE;.BAT`) into bare extensions. */
function pathextExtensions(pathext: string): string[] {
  return pathext
    .split(';')
    .map((entry) => entry.trim().replace(/^\./, '').toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Pure name-based check: would the OS run a file with this name?
 * `pathext` only matters on Windows and defaults to the live environment.
 */
export function isExecutableExtension(
  fileName: string,
  platform: NodeJS.Platform = process.platform,
  pathext: string = process.env.PATHEXT ?? ''
): boolean {
  const ext = path.extname(fileName).slice(1).toLowerCase();
  if (ext.length === 0) return false;
  if (extensionsForPlatform(platform).has(ext)) return true;
  return platform === 'win32' && pathextExtensions(pathext).includes(ext);
}

/**
 * Whether opening `targetPath` needs the user's approval first.
 *
 * Beyond the extension list it catches two Win32 spelling tricks:
 * a trailing dot or space is dropped by path normalization (`tool.exe.`
 * runs exactly like `tool.exe`), and a `:` in the name addresses an NTFS
 * alternate data stream (`note.txt:payload.exe`).
 */
export async function needsLaunchConfirmation(targetPath: string): Promise<boolean> {
  const rawName = path.basename(targetPath);
  // Judge the name Windows actually resolves, not the spelling on disk.
  const name = rawName.replace(/[. ]+$/, '');
  if (name !== rawName) return true;
  if (name.includes(':')) return true;
  if (isExecutableExtension(name)) return true;
  if (process.platform === 'linux') {
    // No extension to go by: a regular file with an execute bit is the
    // closest signal that "open" may mean "run". A stat failure is left to
    // shell.openPath, which reports it properly.
    try {
      const st = await fsp.stat(targetPath);
      if (st.isFile() && (st.mode & 0o111) !== 0) return true;
    } catch {
      // Not statable — opening it will fail the same way.
    }
  }
  return false;
}

/**
 * Native yes/no prompt (default and Escape both land on Cancel).
 * `win` parents the dialog to the requesting window when it still exists.
 */
export async function confirmLaunch(
  targetPath: string,
  win: BrowserWindow | null
): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['Open', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Open this program?',
    message: 'This file can run code on your computer.',
    detail:
      `${path.basename(targetPath)}\n\n` +
      'WhaleTag is about to open it with the system default handler. ' +
      'Only continue if you trust this file.',
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}
