import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { Socket } from 'net';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ELEVATE_SCRIPT } from './scripts';

/**
 * Runs one of the win-share PowerShell scripts in a private temp folder:
 * writes `input.json` + the script (+ the UAC launcher when `elevated`),
 * runs it, reads `result.json` back and removes the folder — the input may
 * carry a password, so nothing is left behind even when the process is killed
 * or the JSON is unreadable.
 *
 * The script runs in one of two PowerShell hosts:
 *   - elevated → a fresh `powershell.exe` running the UAC launcher, exactly
 *     as before (the elevated process is started by Windows, not by us);
 *   - otherwise → the session: one `powershell.exe` that stays up between
 *     requests (`SESSION_HOST_SCRIPT`), so the ~150 ms interpreter start and
 *     the `Add-Type` compiles of the network scripts are paid once per idle
 *     period instead of once per call. The host is given only the path of the
 *     script file this run wrote; a run that outlives its timeout takes the
 *     session down with it and the next run starts a new one. When the session
 *     cannot be started, runs fall back to a fresh process for a while.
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
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const proc = opts.elevated
      ? await spawnPowerShell(
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', entryPath],
          timeoutMs
        )
      : await runInSession(entryPath, timeoutMs);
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
/** Not swept as a leftover: this folder lives as long as the session does. */
const SESSION_FOLDER_PREFIX = 'whaletag-winshare-session-';
/** Folders of runs in flight; every other folder of ours is a leftover. */
const activeFolders = new Set<string>();
/** No run lasts remotely this long (the elevated one is capped at minutes). */
const STALE_FOLDER_AGE_MS = 60 * 60_000;

/**
 * Deletes folders left behind by earlier runs (a crash, or a cleanup Windows
 * refused). Best effort: a folder that is still refused is swept again later.
 *
 * Runs before each script and once at startup: a leftover's `input.json` can
 * hold a share password, and it used to wait for the next share action —
 * indefinitely, for someone who never shares again.
 */
export async function sweepStaleFolders(tmp: string = os.tmpdir()): Promise<void> {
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

/* ------------------------------------------------------------------------ *
 * The session
 * ------------------------------------------------------------------------ */

/**
 * The host of the session: reads one script path per line from stdin, runs
 * that file with `&` — so `$PSScriptRoot` is the script's own folder and the
 * scripts need not know they are not alone in the process — and answers every
 * line, however the script ended, with the done marker. What a script loads
 * stays loaded for the next one: the SmbShare module, the `Add-Type` types.
 * ASCII only, no `${` and no backticks (String.raw); not `$input` / `$args`.
 */
const SESSION_HOST_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
[Console]::Out.WriteLine('__WHALETAG_SESSION_READY__')
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    if ($line -eq '__WHALETAG_SESSION_STOP__') { break }
    try {
        & $line
    } catch {
        [Console]::Error.WriteLine([string]$_.Exception.Message)
    }
    [Console]::Out.WriteLine('__WHALETAG_RUN_DONE__')
}
`;

const SESSION_READY = '__WHALETAG_SESSION_READY__';
const SESSION_DONE = '__WHALETAG_RUN_DONE__';
/** An idle session is stopped after this long; the next run starts a new one. */
const SESSION_IDLE_MS = 2 * 60_000;
/** The host prints READY within a second or two; longer means it is not coming. */
const SESSION_START_TIMEOUT_MS = 15_000;
/** After a session that would not start, runs go through a fresh process for this long. */
const SESSION_BROKEN_COOLDOWN_MS = 10 * 60_000;
/** A run gets its timeout, plus this for the marker to arrive, before the host is killed. */
const SESSION_GRACE_MS = 2_000;

interface SessionWaiter {
  /** How much of the host's stderr was already there when the run began. */
  stderrStart: number;
  timer: NodeJS.Timeout | null;
  resolve: (outcome: ProcessOutcome) => void;
}

interface Session {
  child: ChildProcessWithoutNullStreams;
  folder: string;
  /** stdout not yet ended by a newline. */
  tail: string;
  /** What the host wrote since the last done marker, for the current run. */
  output: string;
  stderr: string;
  ready: boolean;
  markReady: () => void;
  markFailed: (error: Error) => void;
  /** Resolves on READY; rejects when the host dies (or stays silent) before it. */
  started: Promise<void>;
  waiter: SessionWaiter | null;
  idleTimer: NodeJS.Timeout | null;
  /** Set when the host was killed because a run outlived its timeout. */
  killedForTimeout: boolean;
}

let session: Session | null = null;
let sessionBrokenUntil = 0;
/** Runs take the session one at a time. */
let sessionTail: Promise<unknown> = Promise.resolve();

/**
 * Runs `entryPath` in the session, starting one when there is none. A run
 * that outlives `timeoutMs` is reported as timed out and costs the session;
 * a session that cannot be started sends this run (and, for a while, the
 * next ones) through a fresh process instead.
 */
async function runInSession(entryPath: string, timeoutMs: number): Promise<ProcessOutcome> {
  const fresh = (): Promise<ProcessOutcome> =>
    spawnPowerShell(
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', entryPath],
      timeoutMs
    );
  if (Date.now() < sessionBrokenUntil) return fresh();
  const run = sessionTail.then(
    () => runNextInSession(entryPath, timeoutMs),
    () => runNextInSession(entryPath, timeoutMs)
  );
  sessionTail = run.catch(() => undefined);
  try {
    return await run;
  } catch {
    sessionBrokenUntil = Date.now() + SESSION_BROKEN_COOLDOWN_MS;
    return fresh();
  }
}

async function runNextInSession(entryPath: string, timeoutMs: number): Promise<ProcessOutcome> {
  const s = session ?? (await startSession());
  await s.started;
  if (session !== s) throw new Error('PowerShell session ended');
  if (s.idleTimer) {
    clearTimeout(s.idleTimer);
    s.idleTimer = null;
  }
  refSession(s);
  return new Promise<ProcessOutcome>((resolve) => {
    const waiter: SessionWaiter = { stderrStart: s.stderr.length, timer: null, resolve };
    s.waiter = waiter;
    waiter.timer = setTimeout(() => {
      s.killedForTimeout = true;
      s.child.kill();
    }, timeoutMs + SESSION_GRACE_MS);
    waiter.timer.unref();
    // The host answers every line, even when it dies right after reading it.
    s.child.stdin.write(`${entryPath}\n`);
  });
}

async function startSession(): Promise<Session> {
  const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), SESSION_FOLDER_PREFIX));
  const hostPath = path.join(folder, 'host.ps1');
  await fs.promises.writeFile(hostPath, `\uFEFF${SESSION_HOST_SCRIPT}`, 'utf8');
  const s: Session = {
    child: null as unknown as ChildProcessWithoutNullStreams,
    folder,
    tail: '',
    output: '',
    stderr: '',
    ready: false,
    markReady: () => undefined,
    markFailed: () => undefined,
    started: Promise.resolve(),
    waiter: null,
    idleTimer: null,
    killedForTimeout: false,
  };
  s.started = new Promise<void>((resolve, reject) => {
    s.markReady = resolve;
    s.markFailed = reject;
  });
  // A host that fails before READY may do so while nobody is awaiting (the
  // start timer, a crash on spawn), so the raw promise gets a catch of its own.
  s.started.catch(() => undefined);
  s.child = spawn(
    windowsPowerShellPath(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', hostPath],
    { windowsHide: true }
  );
  session = s;
  const startTimer = setTimeout(() => {
    if (s.ready) return;
    s.markFailed(new Error('PowerShell session did not start in time'));
    s.child.kill();
  }, SESSION_START_TIMEOUT_MS);
  startTimer.unref();
  s.child.stdout.setEncoding('utf8');
  s.child.stderr.setEncoding('utf8');
  s.child.stdout.on('data', (chunk: string) => onSessionStdout(s, chunk));
  s.child.stderr.on('data', (chunk: string) => {
    s.stderr += chunk;
  });
  // A host that died makes the write fail; the close handler reports the run.
  s.child.stdin.on('error', () => undefined);
  s.child.once('error', () => {
    if (!s.ready) s.markFailed(new Error('PowerShell session could not be spawned'));
  });
  s.child.once('close', (code) => {
    clearTimeout(startTimer);
    if (!s.ready) s.markFailed(new Error('PowerShell session exited before it was ready'));
    endSession(s, code);
  });
  return s;
}

function onSessionStdout(s: Session, chunk: string): void {
  s.tail += chunk;
  for (;;) {
    const newline = s.tail.indexOf('\n');
    if (newline === -1) return;
    const line = s.tail.slice(0, newline);
    s.tail = s.tail.slice(newline + 1);
    const marked = line.trim();
    if (marked === SESSION_READY) {
      s.ready = true;
      s.markReady();
      markIdle(s);
    } else if (marked === SESSION_DONE) {
      finishWaiter(s, 0, false);
      markIdle(s);
    } else {
      // Ordinary output belongs to the running script: keep it for the run.
      s.output += `${line}\n`;
    }
  }
}

function finishWaiter(s: Session, exitCode: number | null, timedOut: boolean): void {
  const waiter = s.waiter;
  if (!waiter) return;
  s.waiter = null;
  if (waiter.timer) clearTimeout(waiter.timer);
  const outcome: ProcessOutcome = {
    stdout: s.output,
    stderr: s.stderr.slice(waiter.stderrStart),
    exitCode,
    timedOut,
  };
  s.output = '';
  s.stderr = '';
  waiter.resolve(outcome);
}

/**
 * Stops the host after a quiet period; the next run then starts a new one.
 * An idle host must not keep the process alive (tests end, the app quits),
 * so its handles are unref'd until the next run.
 */
function markIdle(s: Session): void {
  if (s.waiter || s.idleTimer || session !== s) return;
  s.idleTimer = setTimeout(() => {
    if (session === s) s.child.kill();
  }, SESSION_IDLE_MS);
  s.idleTimer.unref();
  unrefSession(s);
}

function refSession(s: Session): void {
  s.child.ref();
  refStream(s, true);
}

function unrefSession(s: Session): void {
  s.child.unref();
  refStream(s, false);
}

/** The pipes of a child are sockets at runtime (typed as streams). */
function refStream(s: Session, ref: boolean): void {
  for (const stream of [s.child.stdin, s.child.stdout, s.child.stderr] as Socket[]) {
    if (ref) stream.ref();
    else stream.unref();
  }
}

function endSession(s: Session, code: number | null): void {
  if (session === s) session = null;
  if (s.idleTimer) {
    clearTimeout(s.idleTimer);
    s.idleTimer = null;
  }
  finishWaiter(s, code, s.killedForTimeout);
  void removePrivateFolder(s.folder);
}

/**
 * Ends the session now (app quit). A run in flight is reported as ended
 * without an exit code; the next run would start a new session.
 */
export function stopPowerShellSession(): void {
  const s = session;
  if (!s) return;
  session = null;
  if (s.idleTimer) clearTimeout(s.idleTimer);
  finishWaiter(s, null, false);
  s.child.kill();
  try {
    fs.rmSync(s.folder, { recursive: true, force: true });
  } catch {
    // Dying with the app; the folder holds nothing but the host script.
  }
}

/** Test hook: the PID of the session host, or null when there is none. */
export function sessionPidForTests(): number | null {
  return session?.child.pid ?? null;
}

process.on('exit', () => {
  session?.child.kill();
});
