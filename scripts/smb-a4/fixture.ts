import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, readdirSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJson, atomicWriteText } from '../../src/main/atomic-write';
import { initial } from './operations';

export type Point = 'read' | 'temp' | 'published';
export interface Session {
  root: string;
  id: string;
  host: string;
  sourceHash: string;
  local: boolean;
  kind: 'pair' | Point;
  rounds: number;
}

export const hostId = createHash('sha256').update(process.platform + '/' + os.hostname()).digest('hex').slice(0, 24);
const files = ['a.txt', 'b.txt'];
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function requireValid(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error('Invalid A4 ' + what);
}

/** Hash local sources only. No name or path in the manifest controls what we read. */
function sourceHash(): string {
  const sources = [
    'scripts/smb-a4.ts',
    ...readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => 'scripts/smb-a4/' + f),
    ...['allowed-roots', 'atomic-write', 'concurrency', 'dir-lock', 'meta-dir', 'path-fold',
      'sidecar-identity', 'sidecar-lock', 'sidecar']
      .map((f) => 'src/main/' + f + '.ts'),
    ...['whale-meta', 'tags', 'smart-tags', 'date-utils', 'path-fold', 'recursive-limits']
      .map((f) => 'src/shared/' + f + '.ts'),
  ];
  const hash = createHash('sha256');
  for (const file of sources.sort()) {
    hash.update(file + '\0').update(readFileSync(path.resolve(__dirname, '../..', file))).update('\0');
  }
  return hash.digest('hex');
}

async function checkType(file: string, directory: boolean): Promise<void> {
  const info = await fs.lstat(file);
  requireValid(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile()), file);
}

function localParent(): string {
  const tmp = os.tmpdir();
  requireValid(!/^[\\/]{2}/.test(tmp), 'local temporary directory');
  return realpathSync.native(tmp);
}

/** Reject invalid UNC spellings before any network access, including .. that
 * path.resolve would otherwise normalize away. Walk all folders below the share. */
async function shareParent(raw: string): Promise<string> {
  requireValid(process.platform === 'win32' && raw.startsWith('\\\\'), 'UNC parent');
  const parts = raw.slice(2).replace(/\\$/, '').split('\\');
  requireValid(parts.length >= 3 && parts.every((part) =>
    part && !/[<>:"/|?*]|[ .]$/.test(part) && ![...part].some((c) => c.charCodeAt(0) < 32) &&
    part.toLowerCase() !== '.whale' && !reserved.test(part)), 'UNC parent');
  let parent = '\\\\' + parts[0] + '\\' + parts[1];
  for (const segment of parts.slice(2)) {
    parent += '\\' + segment;
    await checkType(parent, true);
  }
  const real = realpathSync.native(parent);
  requireValid(path.relative(parent, real) === '', 'UNC parent target');
  return real;
}

function validateRun(kind: Session['kind'], rounds: number): void {
  requireValid(['pair', 'read', 'temp', 'published'].includes(kind), 'scenario');
  requireValid(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100, 'rounds');
}

export async function createSession(
  parent: string | undefined, kind: Session['kind'], rounds: number
): Promise<Session> {
  validateRun(kind, rounds);
  const local = parent === undefined;
  const base = local ? localParent() : await shareParent(parent);
  const id = randomBytes(8).toString('hex');
  const root = path.join(base, 'whale-a4-' + id);
  const manifest = { version: 1, id, host: hostId, local, kind, rounds, sourceHash: sourceHash() };
  await fs.mkdir(root);
  await fs.mkdir(path.join(root, 'control'));
  await atomicWriteJson(path.join(root, 'manifest.json'), manifest);
  return { root, id, host: hostId, local, kind, rounds, sourceHash: manifest.sourceHash };
}

export async function openSession(root: string): Promise<Session> {
  const leaf = path.basename(root);
  const id = /^whale-a4-([a-f0-9]{16})$/.exec(leaf)?.[1];
  requireValid(id, 'session name');
  const local = !/^[\\/]{2}/.test(root);
  const base = local ? localParent() : await shareParent(path.dirname(root));
  const dir = path.join(base, leaf);
  requireValid(root === dir, 'session path');
  await checkType(dir, true);
  requireValid(!(await fs.readdir(dir)).some((n) => n.toLowerCase() === '.whale'), 'session contains metadata');
  await checkType(path.join(dir, 'control'), true);
  const manifest = path.join(dir, 'manifest.json');
  await checkType(manifest, false);
  const m = JSON.parse(await fs.readFile(manifest, 'utf8'));
  requireValid(m?.version === 1 && m.id === id && m.local === local &&
    typeof m.host === 'string' && /^[a-f0-9]{24}$/.test(m.host) && (!local || m.host === hostId) &&
    m.sourceHash === sourceHash(), 'manifest or source hash');
  validateRun(m.kind, m.rounds);
  return { root: dir, id, host: m.host, local, kind: m.kind, rounds: m.rounds, sourceHash: m.sourceHash };
}

async function fixturePath(s: Session, name: string): Promise<string> {
  requireValid(/^[a-z0-9-]+$/.test(name) && name !== 'control' && !reserved.test(name), 'fixture name');
  const active = await openSession(s.root);
  requireValid(active.id === s.id && active.host === s.host && active.local === s.local &&
    active.kind === s.kind && active.rounds === s.rounds, 'session identity');
  return path.join(active.root, name);
}

function content(s: Session, name: string, file: string): string {
  return [s.id, name, file].join('/') + '\n';
}

export async function createFixture(s: Session, name: string): Promise<string> {
  const dir = await fixturePath(s, name);
  await fs.mkdir(dir);
  for (const file of files) await atomicWriteText(path.join(dir, file), content(s, name, file));
  const meta = path.join(dir, '.whale');
  await fs.mkdir(meta);
  await atomicWriteJson(path.join(meta, 'wsd.json'), initial(s.id + '-' + name));
  return dir;
}

export async function checkFixture(s: Session, name: string): Promise<string> {
  const dir = await fixturePath(s, name);
  await checkType(dir, true);
  requireValid((await fs.readdir(dir)).sort().join('/') === '.whale/a.txt/b.txt', 'fixture contents');
  for (const file of files) {
    const target = path.join(dir, file);
    await checkType(target, false);
    requireValid((await fs.readFile(target)).equals(Buffer.from(content(s, name, file))), 'fixture bytes');
  }
  const meta = path.join(dir, '.whale');
  await checkType(meta, true);
  await checkType(path.join(meta, 'wsd.json'), false);
  for (const entry of await fs.readdir(meta)) {
    if (entry === 'wsd.json') continue;
    const lock = /^wsd\.lock(?:-[a-zA-Z0-9]{6})?$/.test(entry);
    requireValid(lock || /^\.whale-[a-f0-9]{32}\.tmp$/.test(entry), 'metadata entry ' + entry);
    try {
      await checkType(path.join(meta, entry), lock);
    } catch (error) {
      // A writer may have published the temp file or released its lock since readdir.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return dir;
}
