import { dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import { assertNotProtectedDir } from '../allowed-roots';
import { atomicWriteText } from '../atomic-write';
import { flushKnownRootsWrites, rememberPickedRoot } from '../known-roots';
import { moveSidecar, readSidecar, writeSidecars } from '../sidecar';
import type { CreateSampleLocationResult, UpgradeSampleLocationResult } from '../../shared/ipc-types';
import type { SampleFile, SampleLocale, SamplePack } from '../../shared/sample-library';
import {
  planSampleUpgrade,
  sampleLocaleFor,
  samplePackFor,
  validateSamplePack,
} from '../../shared/sample-library';
import { typedHandle } from './typed';

/**
 * Onboarding helper (`onboarding:createSampleLocation`): "Create sample
 * location" on the welcome panel. Writes a small, fully tagged library into
 * a NEW folder under a parent the user picks in a native dialog, so the
 * tutorial's claims can be tried hands-on (docs/10 §18).
 *
 * Trust model — mirrors `dialog:openDirectory`:
 *  - The renderer names nothing on disk. It only sends a UI-language hint
 *    that selects one of the built-in content packs (shared/sample-library.ts).
 *  - The parent comes from the native dialog; the folder name comes from the
 *    pack. Nothing is ever written outside `<parent>/<pack.folderName>`.
 *  - That one folder is registered in known-roots (the user asked for it), so
 *    the renderer's `fs:setAllowedRoots` push accepts the new location.
 *  - An existing folder is never merged into or overwritten: if it is one of
 *    ours it is reused as-is, otherwise the request is refused. Only the
 *    explicit "Update sample content" request (`upgradeSampleLocation`) adds
 *    to it, and only files that are missing.
 */

interface SampleMetaWrite {
  filePath: string;
  meta: { tags?: string[]; color?: string; description?: string };
}

function metaWriteFor(target: string, file: SampleFile): SampleMetaWrite | null {
  if (!file.tags && !file.color && !file.description) return null;
  return {
    filePath: target,
    meta: { tags: file.tags ? [...file.tags] : undefined, color: file.color, description: file.description },
  };
}

function toDiskPath(root: string, relativePath: string): string {
  return path.join(root, ...relativePath.split('/'));
}

async function writePack(root: string, pack: SamplePack): Promise<number> {
  const metaWrites: SampleMetaWrite[] = [];
  for (const file of pack.files) {
    const target = toDiskPath(root, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await atomicWriteText(target, file.content);
    const metaWrite = metaWriteFor(target, file);
    if (metaWrite) metaWrites.push(metaWrite);
  }
  // Folder sidecars live in the PARENT's `.whale` (like a file's), keyed by
  // the folder name — `writeSidecars` does exactly that for a directory path.
  for (const folder of pack.folderTags ?? []) {
    metaWrites.push({ filePath: toDiskPath(root, folder.path), meta: { tags: [...folder.tags] } });
  }
  await writeSidecars(metaWrites);
  return pack.files.length;
}

/** The library `createSampleLocation` last found (and proved ours) in this session. */
let lastFoundSample: { root: string; language: string } | null = null;

async function createSampleLocation(
  _event: unknown,
  language: unknown
): Promise<CreateSampleLocationResult> {
  const languageHint = typeof language === 'string' ? language : 'en';
  const pack = samplePackFor(languageHint);
  const problems = validateSamplePack(pack);
  if (problems.length > 0) throw new Error(`Invalid sample library: ${problems.join('; ')}`);

  const picked = await dialog.showOpenDialog({
    title: pack.folderName,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || picked.filePaths.length === 0) {
    return { status: 'cancelled', path: '', locationName: pack.locationName, fileCount: 0, missingCount: 0 };
  }
  const parent = path.resolve(picked.filePaths[0]);
  assertNotProtectedDir(parent);
  const root = path.join(parent, pack.folderName);

  if (fs.existsSync(root)) {
    // Only reuse a folder this handler wrote before. Anything else with that
    // name is left untouched.
    if (!isOurSampleFolder(root, pack)) {
      throw new Error(
        `Refused: a folder named "${pack.folderName}" already exists here and was not created by WhaleTag`
      );
    }
    rememberPickedRoot(root);
    void flushKnownRootsWrites().catch((error: unknown) => {
      console.error('[onboarding] saving the sample location as a known root failed:', error);
    });
    // An older build's library (or one the user deleted files from) can be
    // brought up to date; the renderer offers that when anything is missing.
    const missingCount = pack.files.filter((file) => !fs.existsSync(toDiskPath(root, file.path))).length;
    lastFoundSample = missingCount > 0 ? { root, language: languageHint } : null;
    return {
      status: 'exists',
      path: root,
      locationName: pack.locationName,
      fileCount: pack.files.length - missingCount,
      missingCount,
    };
  }

  lastFoundSample = null;
  fs.mkdirSync(root);
  try {
    const fileCount = await writePack(root, pack);
    // Provenance for the location guard (known-roots.ts): the user chose the
    // parent and asked for this folder, so it becomes a registrable location.
    // Same recovery-prompt-free path as the native folder picker.
    rememberPickedRoot(root);
    void flushKnownRootsWrites().catch((error: unknown) => {
      // The location works in this session even if the disk write later
      // fails; surface it rather than rejecting a sample that is on disk.
      console.error('[onboarding] saving the sample location as a known root failed:', error);
    });
    return { status: 'created', path: root, locationName: pack.locationName, fileCount, missingCount: 0 };
  } catch (error) {
    // Nothing of the user's is in a folder created a moment ago, so removing
    // the half-written sample is the one safe cleanup here.
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (cleanupError) {
      console.error('[onboarding] removing the half-written sample folder failed:', cleanupError);
    }
    throw error;
  }
}

/**
 * Recognises a sample folder written by `writePack` — including one written by
 * an earlier layout of the pack (the guide files used to live in their own
 * folder). Ours means: it has the `.whale` sidecar folder and at least one of
 * the pack's files at its known place. A stranger's folder of the same name
 * has neither, so it is never merged into or reused.
 */
export function isOurSampleFolder(
  root: string,
  pack: SamplePack,
  exists: (p: string) => boolean = (p) => fs.existsSync(p)
): boolean {
  if (!exists(path.join(root, '.whale'))) return false;
  return pack.files.some((file) => exists(toDiskPath(root, file.path)));
}

/**
 * Removes a guide folder the earlier layout created once its notes have been
 * moved out. Only an empty shell goes: `.whale` holding just a `wsd.json`
 * with no entries left, then the folder itself. Anything else the user keeps
 * there makes a step throw, which is reported and leaves it at that.
 */
function removeEmptiedLegacyDir(dir: string): void {
  try {
    const metaDir = path.join(dir, '.whale');
    const wsdPath = path.join(metaDir, 'wsd.json');
    if (fs.existsSync(wsdPath)) {
      const doc = JSON.parse(fs.readFileSync(wsdPath, 'utf8')) as { files?: unknown; identities?: unknown };
      const empty = (value: unknown) => value === undefined || value === null || Object.keys(value as object).length === 0;
      if (!empty(doc.files) || !empty(doc.identities)) return;
      fs.rmSync(wsdPath);
    }
    if (fs.existsSync(metaDir)) fs.rmdirSync(metaDir);
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
  } catch (error) {
    console.warn('[onboarding] the emptied guide folder was left in place:', error);
  }
}

/**
 * Brings a sample library up to the current pack (docs/10 §18):
 *  - a pack file that is missing is written again — with its sidecar only
 *    when none is left for it, so a sidecar that outlived the user's deletion
 *    keeps its tags, color and description;
 *  - a guide note still at the earlier layout's place is MOVED to where the
 *    pack keeps it now, but only when its content is byte-identical to the
 *    pack's. An edited note is the user's: it stays, and the fresh one is
 *    written beside it.
 * Files that are present are never rewritten. Exported for tests; the IPC
 * wrapper is `upgradeSampleLocation`.
 */
export async function upgradeSampleFolder(
  root: string,
  pack: SamplePack,
  locale: SampleLocale
): Promise<{ writtenCount: number; movedCount: number }> {
  const plan = planSampleUpgrade(pack, locale, (relative) => fs.existsSync(toDiskPath(root, relative)));
  const writes: SampleFile[] = [...plan.writes];
  const metaWrites: SampleMetaWrite[] = [];
  let writtenCount = 0;
  let movedCount = 0;

  for (const { file, from } of plan.moves) {
    const source = toDiskPath(root, from);
    const target = toDiskPath(root, file.path);
    if (fs.readFileSync(source, 'utf8') !== file.content) {
      writes.push(file);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(source, target);
    await moveSidecar(source, target);
    movedCount += 1;
    removeEmptiedLegacyDir(path.dirname(source));
  }

  for (const file of writes) {
    const target = toDiskPath(root, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await atomicWriteText(target, file.content);
    writtenCount += 1;
    const metaWrite = metaWriteFor(target, file);
    if (metaWrite && (await readSidecar(target)) === null) metaWrites.push(metaWrite);
  }
  if (metaWrites.length > 0) await writeSidecars(metaWrites);
  return { writtenCount, movedCount };
}

async function upgradeSampleLocation(_event: unknown, language: unknown): Promise<UpgradeSampleLocationResult> {
  const languageHint = typeof language === 'string' ? language : 'en';
  const pack = samplePackFor(languageHint);
  const found = lastFoundSample;
  // The renderer names no path: the library is the one main remembered from
  // the preceding create call, checked again to still be ours.
  if (!found || !isOurSampleFolder(found.root, pack)) return { status: 'none' };
  const { writtenCount, movedCount } = await upgradeSampleFolder(found.root, pack, sampleLocaleFor(languageHint));
  lastFoundSample = writtenCount + movedCount > 0 ? null : found;
  return { status: 'upgraded', path: found.root, writtenCount, movedCount };
}

export function registerOnboardingHandlers(): void {
  typedHandle('onboarding:createSampleLocation', createSampleLocation);
  typedHandle('onboarding:upgradeSampleLocation', upgradeSampleLocation);
}
