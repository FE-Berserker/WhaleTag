import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { FOLDER_SHARE_FILE, META_DIR } from '../../shared/whale-meta';
import { isSameOrInsidePath, parseShareDescriptor } from '../../shared/win-share-rules';
import type {
  ShareLocationRole,
  WinShareConfig,
  WinShareDescriptor,
  WinShareFolder,
} from '../../shared/win-share-types';
import { atomicWriteText } from '../atomic-write';
import { assertRealMetaPath, metaPathIsReal, metaPathIsRealAsync } from '../meta-dir';
import { getWinShareConfig } from './config';

/** `<folder>/.whale/wss.json` (a reserved meta file, not a legacy sidecar). */
export function shareDescriptorPath(folder: string): string {
  return path.join(folder, META_DIR, FOLDER_SHARE_FILE);
}

/**
 * The description another WhaleTag left in `owner`, or null when there is
 * none, it cannot be read, or it is reached through a link. Null is the
 * ordinary answer for every location that is not a shared folder, so a
 * missing or damaged file is "not recognised", not a failure to report.
 */
export async function readShareDescriptor(owner: string): Promise<WinShareDescriptor | null> {
  const target = shareDescriptorPath(owner);
  if (!(await metaPathIsRealAsync(owner, target))) return null;
  try {
    const text = await fs.promises.readFile(target, 'utf8');
    return parseShareDescriptor(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch {
    return null;
  }
}

/** Write the description of the folder this computer shares. */
export async function writeShareDescriptor(folder: string, descriptor: WinShareDescriptor): Promise<void> {
  const target = shareDescriptorPath(folder);
  assertRealMetaPath(folder, target);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await atomicWriteText(target, `${JSON.stringify(descriptor, null, 2)}\n`);
}

/** Remove the description; nothing happens when there is none. */
export async function removeShareDescriptor(folder: string): Promise<void> {
  const target = shareDescriptorPath(folder);
  if (!metaPathIsReal(folder, target)) return;
  await fs.promises.rm(target, { force: true });
}

function depthOf(p: string): number {
  return p.split(/[\\/]+/).filter(Boolean).length;
}

function byFolder(a: WinShareFolder, b: WinShareFolder): number {
  return a.folderPath.toLowerCase().localeCompare(b.folderPath.toLowerCase(), 'en');
}

/**
 * The shared folders of `config` that lie around `locationPath` (it is one
 * of them or lies inside it) or inside it, in a fixed order: those around
 * the location first, the one closest to it before those above it; then
 * those inside it, the topmost first; equals by folder. The first is the
 * shared folder the location's messages belong to (`ShareLocationRole`).
 */
export function relatedShares(locationPath: string, config: WinShareConfig): WinShareFolder[] {
  const around: WinShareFolder[] = [];
  const inside: WinShareFolder[] = [];
  for (const share of config.shares) {
    if (isSameOrInsidePath(share.folderPath, locationPath)) around.push(share);
    else if (isSameOrInsidePath(locationPath, share.folderPath)) inside.push(share);
  }
  around.sort((a, b) => depthOf(b.folderPath) - depthOf(a.folderPath) || byFolder(a, b));
  inside.sort((a, b) => depthOf(a.folderPath) - depthOf(b.folderPath) || byFolder(a, b));
  return [...around, ...inside];
}

/**
 * How a location relates to sharing; null for an ordinary location. The
 * sharing side covers every shared folder itself and every location around
 * or inside it, and wins when both sides apply.
 */
export function classifyShareLocation(
  locationPath: string,
  config: WinShareConfig,
  descriptor: WinShareDescriptor | null
): ShareLocationRole | null {
  const shares = relatedShares(locationPath, config);
  if (shares.length > 0) return { kind: 'admin', folderPath: shares[0].folderPath };
  if (descriptor) return { kind: 'member', descriptor };
  return null;
}

/**
 * A reachable location's relation to folder sharing, read from the live
 * config and the folder's own description: the one test every caller —
 * the board, the location description and the message channels — goes
 * through, so they cannot disagree about which locations take part.
 */
export async function shareRoleOf(
  locationPath: string,
  config: WinShareConfig = getWinShareConfig()
): Promise<ShareLocationRole | null> {
  return classifyShareLocation(locationPath, config, await readShareDescriptor(locationPath));
}

/**
 * Whether files can be created in `folder`: a short-lived empty file in its
 * `.whale` is created and deleted again. False when that is refused, which is
 * what a read-only share answers; null when the probe could not say (its
 * file name was taken every time) — such an answer must not be kept by
 * {@link rememberWritable}.
 */
export async function probeFolderWritable(folder: string): Promise<boolean | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // A random tail: two probes in the same millisecond must not take each
    // other's file for a refusal (which would have been kept for a minute).
    const probe = path.join(
      folder,
      META_DIR,
      `.share-probe-${process.pid}-${randomBytes(6).toString('hex')}.tmp`
    );
    const answer = await probeOnce(folder, probe);
    if (answer !== 'EEXIST') return answer === true;
  }
  return null;
}

async function probeOnce(folder: string, probe: string): Promise<true | false | 'EEXIST'> {
  try {
    // A folder that is not there (an offline share) must not be created by the probe.
    if (!(await fs.promises.stat(folder)).isDirectory()) return false;
    assertRealMetaPath(folder, probe);
    await fs.promises.mkdir(path.dirname(probe), { recursive: true });
    const handle = await fs.promises.open(probe, 'wx');
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'EEXIST';
    return false;
  } finally {
    await fs.promises.rm(probe, { force: true }).catch(() => undefined);
  }
}

/** How long the answer of the write probe is reused. */
const WRITABLE_MEMO_MS = 60_000;
/** Kept answers, one per folder and at most this many (the oldest go first). */
const WRITABLE_MEMO_MAX = 16;
const writableMemo = new Map<string, { at: number; value: boolean }>();

/** The probe's answer for `folder` when one from the last minute is kept. */
export function rememberedWritable(folder: string): boolean | null {
  const kept = writableMemo.get(folder);
  if (!kept) return null;
  if (Date.now() - kept.at >= WRITABLE_MEMO_MS) {
    writableMemo.delete(folder);
    return null;
  }
  return kept.value;
}

export function rememberWritable(folder: string, value: boolean): void {
  // Re-inserted, so the first entry is always the one kept longest ago.
  writableMemo.delete(folder);
  writableMemo.set(folder, { at: Date.now(), value });
  while (writableMemo.size > WRITABLE_MEMO_MAX) {
    const oldest = writableMemo.keys().next().value;
    if (oldest === undefined) break;
    writableMemo.delete(oldest);
  }
}

/** Forget the kept answer: sharing was applied, so the folder may answer differently now. */
export function forgetWritableProbes(): void {
  writableMemo.clear();
}
