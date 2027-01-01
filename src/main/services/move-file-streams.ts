import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

// CopyFileW preserves named NTFS streams. Writing the last file through an
// exclusive handle must preserve them too, including Zone.Identifier. Node
// can open individual streams, but it cannot enumerate them. The command is
// constant, with the untrusted path passed as data and used only literally.
const enumerate = `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $names = @(Get-Item -LiteralPath $env:WHALE_STREAM_FILE -Force -Stream '*' |
    ForEach-Object { if ($_.Stream -ne ':$DATA') { $_.Stream } })
  [Console]::Write((ConvertTo-Json -Compress -InputObject $names))
`;

async function streamNames(file: string): Promise<string[]> {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-Command', enumerate], {
    env: { ...process.env, WHALE_STREAM_FILE: file }, windowsHide: true, timeout: 30_000, encoding: 'utf8',
  });
  const names: unknown = JSON.parse(stdout);
  if (!Array.isArray(names) || !names.every((name): name is string =>
    typeof name === 'string' && !!name && !/[\\/:\0]/.test(name))) {
    throw new Error('Cannot verify named file streams');
  }
  return names.sort();
}

/** Only names enumerated from the live file are opened. A queue record
 * stores the digest, never paths or commands for reading alternate streams. */
export async function namedStreamDigest(
  file: string, guard: () => void, destination?: string
): Promise<string | undefined> {
  if (process.platform !== 'win32') return;
  guard();
  const names = await streamNames(file);
  if (!names.length) return;
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(128 * 1024);
  for (const name of names) {
    guard();
    const input = await fs.open(file + ':' + name, 'r');
    try {
      const size = (await input.stat({ bigint: true })).size;
      hash.update(JSON.stringify([name, size.toString()]));
      guard();
      const output = destination ? await fs.open(destination + ':' + name, 'wx') : undefined;
      try {
        let total = 0n;
        for (;;) {
          const { bytesRead } = await input.read(buffer);
          if (!bytesRead) break;
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          if (output) await output.writeFile(chunk);
          total += BigInt(bytesRead);
        }
        if (size !== total) throw new Error('Named stream changed during move');
        if (output) await output.sync();
      } finally {
        await output?.close();
      }
    } finally {
      await input.close();
    }
    guard();
  }
  return hash.digest('hex');
}
