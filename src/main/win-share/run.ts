import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ELEVATE_SCRIPT } from './scripts';

/**
 * Runs one of the win-share PowerShell scripts in a private temp folder:
 * writes `input.json` + the script (+ the UAC launcher when `elevated`),
 * waits for `powershell.exe` to exit, reads `result.json` back and removes
 * the folder — the input may carry a password, so nothing is left behind even
 * when the process is killed or the JSON is unreadable.
 */

export interface PowerShellRunOptions {
  script: string;
  /** Serialized into `input.json` (UTF-8 with BOM so PowerShell 5.1 reads it as UTF-8). */
  input: Record<string, unknown>;
  /** Run through the UAC launcher instead of directly. */
  elevated?: boolean;
  /** Default 30 s; the elevated run gets minutes because a human must answer the prompt. */
  timeoutMs?: number;
}

export interface PowerShellRunResult {
  /** Parsed `result.json`, or null when the script never wrote one. */
  result: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  /** True when `result.cancelled` was set: the user declined the UAC prompt. */
  cancelled: boolean;
  timedOut: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Windows PowerShell 5.1 — present on every Windows; `pwsh` 7 is not assumed. */
export function windowsPowerShellPath(): string {
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(exe) ? exe : 'powershell.exe';
}

export async function runPowerShellScript(
  opts: PowerShellRunOptions
): Promise<PowerShellRunResult> {
  if (process.platform !== 'win32') {
    throw new Error('PowerShell scripts only run on Windows');
  }
  await sweepStaleFolders();
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), PRIVATE_FOLDER_PREFIX));
  activeFolders.add(dir);
  try {
    const resultPath = path.join(dir, 'result.json');
    await fs.promises.writeFile(
      path.join(dir, 'input.json'),
      `\uFEFF${JSON.stringify(opts.input)}`,
      'utf8'
    );
    const applyPath = path.join(dir, 'apply.ps1');
    await fs.promises.writeFile(applyPath, `\uFEFF${opts.script}`, 'utf8');
    let entryPath = applyPath;
    if (opts.elevated) {
      entryPath = path.join(dir, 'elevate.ps1');
      await fs.promises.writeFile(entryPath, `\uFEFF${ELEVATE_SCRIPT}`, 'utf8');
    }
    const proc = await spawnPowerShell(
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', entryPath],
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );
    const result = await readJsonFile(resultPath);
    return {
      result,
      stdout: proc.stdout,
      stderr: proc.stderr,
      exitCode: proc.exitCode,
      cancelled: result?.cancelled === true,
      timedOut: proc.timedOut,
    };
  } finally {
    await removePrivateFolder(dir);
    activeFolders.delete(dir);
  }
}

const PRIVATE_FOLDER_PREFIX = 'whaletag-winshare-';
/** Folders of runs in flight; every other folder of ours is a leftover. */
const activeFolders = new Set<string>();
/** No run lasts remotely this long (the elevated one is capped at minutes). */
const STALE_FOLDER_AGE_MS = 60 * 60_000;

/**
 * Deletes folders left behind by earlier runs (a crash, or a cleanup Windows
 * refused). Best effort: a folder that is still refused is swept again later.
 */
async function sweepStaleFolders(): Promise<void> {
  const tmp = os.tmpdir();
  let entries: string[];
  try {
    entries = await fs.promises.readdir(tmp);
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_FOLDER_AGE_MS;
  for (const entry of entries) {
    if (!entry.startsWith(PRIVATE_FOLDER_PREFIX)) continue;
    const dir = path.join(tmp, entry);
    if (activeFolders.has(dir)) continue;
    try {
      const stat = await fs.promises.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mtimeMs > cutoff) continue;
      await removePrivateFolder(dir);
    } catch {
      // Someone else's folder now, or already gone.
    }
  }
}

/**
 * Removes the folder that holds `input.json`. Never throws: the elevated run
 * can outlive its launcher and keep Windows from releasing the files, so the
 * input is blanked first — a password never outlives the run — and the next
 * run sweeps whatever is still left.
 */
async function removePrivateFolder(dir: string): Promise<boolean> {
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;
  try {
    await fs.promises.rm(dir, options);
    return true;
  } catch {
    // Fall through and retry after blanking the input.
  }
  try {
    await fs.promises.writeFile(path.join(dir, 'input.json'), '{}', 'utf8');
  } catch {
    // Nothing to blank (already gone or not ours).
  }
  try {
    await fs.promises.rm(dir, options);
    return true;
  } catch {
    return false;
  }
}

interface ProcessOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function spawnPowerShell(args: string[], timeoutMs: number): Promise<ProcessOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(windowsPowerShellPath(), args, {
      windowsHide: true,
      timeout: timeoutMs,
    });
    let stdout = '';
    let stderr = '';
    // PowerShell writes diagnostics in the console code page; only
    // `result.json` is authoritative, these strings are for error displays.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      const timedOut = signal === 'SIGTERM' && code === null;
      resolve({ stdout, stderr, exitCode: code, timedOut });
    });
  });
}

async function readJsonFile(file: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
