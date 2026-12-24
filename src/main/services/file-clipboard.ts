import { execFile } from 'child_process';

/** Human-scale clipboard operations must not leave a hanging PowerShell child. */
const CLIPBOARD_PROCESS_TIMEOUT_MS = 10_000;
const CLIPBOARD_PROCESS_MAX_BUFFER = 32 * 1024 * 1024;

const READ_FILE_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[object[]]$paths = @()
if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
  [object[]]$paths = @([System.Windows.Forms.Clipboard]::GetFileDropList())
}
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject $paths))
`;

const WRITE_FILE_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$raw = [Console]::In.ReadToEnd()
[object[]]$paths = @(ConvertFrom-Json -InputObject $raw)
$list = New-Object System.Collections.Specialized.StringCollection
foreach ($path in $paths) {
  if ($path -isnot [string] -or $path.Length -eq 0) {
    throw 'Invalid file clipboard path'
  }
  [void]$list.Add($path)
}
$data = New-Object System.Windows.Forms.DataObject
$data.SetData([System.Windows.Forms.DataFormats]::FileDrop, $list)
# Persist the data after this helper process exits. This writes a real Windows
# FileDrop / CF_HDROP clipboard entry, including every selected path.
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
`;

export type ClipboardPowerShellRunner = (
  script: string,
  input?: string
) => Promise<string>;

/** Execute a fixed script; user paths travel only as JSON on stdin. */
export const runClipboardPowerShell: ClipboardPowerShellRunner = (
  script,
  input
) =>
  new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-EncodedCommand',
        encoded,
      ],
      {
        windowsHide: true,
        timeout: CLIPBOARD_PROCESS_TIMEOUT_MS,
        maxBuffer: CLIPBOARD_PROCESS_MAX_BUFFER,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim().slice(0, 2_000);
          reject(
            new Error(
              `Windows file clipboard operation failed${detail ? `: ${detail}` : ''}`
            )
          );
          return;
        }
        resolve(stdout);
      }
    );
    // A failing process can close stdin before Node finishes writing. The
    // execFile callback above remains the operation's single rejection path.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input ?? '');
  });

export function parseFileClipboardPaths(stdout: string): string[] {
  if (!stdout.trim()) return [];
  const value: unknown = JSON.parse(stdout);
  // ConvertTo-Json can unwrap a one-element Object[] on Windows PowerShell.
  if (typeof value === 'string' && value.length > 0) return [value];
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== 'string' || entry.length === 0)
  ) {
    throw new Error('Malformed Windows file clipboard response');
  }
  return value;
}

function foldClipboardPath(value: string): string {
  return value.replace(/\//g, '\\').replace(/\\+$/, '').toLocaleLowerCase('en-US');
}

/**
 * Windows' real file-list clipboard. Electron 42's raw clipboard API cannot
 * faithfully round-trip a multi-file CF_HDROP, so the small platform adapter
 * uses the .NET implementation already shipped with Windows.
 */
export class WindowsFileClipboard {
  private lastWrittenPaths: string[] | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly run: ClipboardPowerShellRunner = runClipboardPowerShell
  ) {}

  async readPaths(): Promise<string[]> {
    return parseFileClipboardPaths(await this.run(READ_FILE_CLIPBOARD_SCRIPT));
  }

  async writePaths(paths: string[]): Promise<void> {
    if (paths.length === 0) throw new Error('No files selected for clipboard');
    const write = this.writeQueue.then(async () => {
      await this.run(WRITE_FILE_CLIPBOARD_SCRIPT, JSON.stringify(paths));
      this.lastWrittenPaths = [...paths];
    });
    // A failed write must not prevent the user's next Copy from reaching Windows.
    this.writeQueue = write.catch(() => undefined);
    return write;
  }

  /** Whether `paths` are still exactly the list this process most recently wrote. */
  owns(paths: string[]): boolean {
    const previous = this.lastWrittenPaths;
    return (
      previous !== null &&
      previous.length === paths.length &&
      previous.every(
        (entry, index) => foldClipboardPath(entry) === foldClipboardPath(paths[index])
      )
    );
  }
}

export const windowsFileClipboard = new WindowsFileClipboard();
