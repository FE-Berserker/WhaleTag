import { createHash } from 'node:crypto';
import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { FOLDER_SIDECAR_FILE, META_DIR, type AggregatedSidecar } from '../shared/whale-meta';
import type { SidecarIssue } from '../shared/ipc-types';
import { isReadOnlyPath } from './allowed-roots';
import { mapWithConcurrency } from './concurrency';
import { CASE_INSENSITIVE_FS, foldPath } from './path-fold';

type Ownership = Extract<SidecarIssue, { kind: 'ownership' }>;

/** Neither an untrusted sidecar key nor an IPC argument may select an arbitrary path. */
export function isSafeSidecarName(name: unknown): name is string {
  return typeof name === 'string' && !!name && name !== '.' && name !== '..' &&
    name.toLowerCase() !== META_DIR && !/[\\/:\0]/.test(name) &&
    !(process.platform === 'win32' && (/[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** File IDs can exceed Number.MAX_SAFE_INTEGER on NTFS. Never follow links or
 * infer identity from size, mtime, contents or a pair of watcher events. */
export function identityFromStat(st: BigIntStats): string | undefined {
  if ((!st.isDirectory() && !st.isFile()) || !st.ino) return;
  // NTFS filename tunnelling can give a renamed file the *previous*
  // occupant's creation time. Its 64-bit file reference stays the same.
  const parts = [st.isDirectory() ? 'd' : 'f', st.dev, st.ino];
  if (process.platform !== 'win32') {
    if (st.birthtimeNs <= 0n) return;
    parts.push(st.birthtimeNs);
  }
  return digest(parts.join('/'));
}

export async function entryIdentity(dir: string, name: string): Promise<string | undefined> {
  if (!isSafeSidecarName(name)) return;
  try {
    return identityFromStat(await fs.lstat(path.join(dir, name), { bigint: true }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** Verify the stored objects first. Only look for siblings if a recorded
 * identity moved. A changed file ID alone is common on atomic editor saves.
 * The directory is enumerated once, including when the caller only saw the
 * new end of a rename in a watcher delta. */
export async function ownershipIssues(
  dir: string, doc: AggregatedSidecar, requested: readonly string[], writes = false
): Promise<Ownership[]> {
  const { identities } = doc;
  if (!identities || requested.length === 0) return [];
  const wanted = new Set(requested);
  const observed = new Map<string, string | undefined>();
  // Incremental reads often contain just one new name. Check its ID against
  // the stored ones rather than statting thousands of untouched siblings.
  const lookup = !writes && wanted.size * 2 < Object.keys(identities).length;
  if (lookup) {
    await mapWithConcurrency([...wanted], 16, async (name) => {
      observed.set(name, await entryIdentity(dir, name));
    });
  }
  const wantedIds = new Set(observed.values());
  const aliases = new Map<string, string>();
  if (CASE_INSENSITIVE_FS) {
    for (const name of wanted) {
      const key = foldPath(name);
      aliases.set(key, aliases.has(key) ? '' : name);
    }
  }
  const tracked = Object.entries(identities).filter(([name, id]) =>
    Object.hasOwn(doc.files, name) && isSafeSidecarName(name) && typeof id === 'string' &&
    /^[a-f0-9]{64}$/.test(id) && (wanted.has(name) || (!writes && (!lookup || wantedIds.has(id)))));
  const changed = await mapWithConcurrency(tracked, 16, async ([name, id]) => {
    const now = observed.has(name) ? observed.get(name) : await entryIdentity(dir, name);
    observed.set(name, now);
    // On a case-insensitive volume, lstat(oldSpelling) may still succeed.
    const alias = aliases.get(foldPath(name));
    return id !== now || (alias !== undefined && alias !== name) ? { name, now, id } : null;
  });
  const displaced = changed.filter((item) => item !== null);
  if (!displaced.length) return [];

  const sought = new Set(displaced.map(({ id }) => id));
  const candidates = new Map<string, string[]>();
  const names = (await fs.readdir(dir)).filter(isSafeSidecarName);
  await mapWithConcurrency(names, 16, async (name) => {
    const id = observed.has(name) ? observed.get(name) : await entryIdentity(dir, name);
    if (!id || !sought.has(id)) return;
    const matches = candidates.get(id) ?? [];
    matches.push(name);
    candidates.set(id, matches);
  });
  const issues: Ownership[] = [];
  const revision = digest(JSON.stringify(doc));
  for (const { name, now, id } of displaced) {
    const matches = candidates.get(id);
    if (!matches?.length || matches.includes(name)) continue;
    const targetName = matches.length === 1 ? matches[0] : '';
    const tags = doc.files[name].tags;
    issues.push({
      kind: 'ownership', dirPath: dir, sidecarPath: path.join(dir, META_DIR, FOLDER_SIDECAR_FILE),
      sourceName: name, targetName,
      token: digest(JSON.stringify([revision, name, now, targetName, id])),
      tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [],
      readOnly: isReadOnlyPath(dir) || isReadOnlyPath(path.join(dir, name)) ||
        (!!targetName && isReadOnlyPath(path.join(dir, targetName))),
    });
  }
  // Two files can exchange names. Do not fold one unresolved record into
  // another or choose a target among multiple links to the same file.
  const sources = new Set(issues.map((issue) => issue.sourceName));
  for (const issue of issues) {
    if (!issue.targetName || sources.has(issue.targetName)) issue.blocked = true;
  }
  return issues.filter((issue) => wanted.has(issue.sourceName) || wanted.has(issue.targetName) ||
    (!issue.targetName && candidates.get(identities[issue.sourceName])?.some((name) => wanted.has(name))));
}
