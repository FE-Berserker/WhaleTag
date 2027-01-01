import { app, BrowserWindow, dialog, type WebContents } from 'electron';
import fs from 'fs';
import path from 'path';
import { assertNotProtectedDir } from '../allowed-roots';
import { atomicWriteText } from '../atomic-write';
import { GuideReviewSession, guidePrompt } from '../guide-review';
import { flushKnownRootsWrites, rememberPickedRoot } from '../known-roots';
import { migrateGuide, recoverSampleGuides, samplePath, writableSamplePath } from '../sample-guide-migration';
import { seedSidecars } from '../sidecar';
import { identityFromStat } from '../sidecar-identity';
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
  check: () => void;
}

// A path still inside the selected folder can now name a different file.
// Ignore link count/ctime because publishing a hard link changes both.
function pinSample(root: string, relative: string, original: fs.BigIntStats) {
  const id = identityFromStat(original);
  return () => {
    const target = writableSamplePath(root, relative);
    const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (!id || !current || identityFromStat(current) !== id ||
        (original.isFile() && (original.size !== current.size || original.mtimeNs !== current.mtimeNs))) {
      throw new Error('Sample item changed: ' + target);
    }
  };
}

async function publishSample(root: string, file: SampleFile, pending: SampleMetaWrite[]): Promise<void> {
  const target = writableSamplePath(root, file.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let original: fs.BigIntStats | undefined;
  await atomicWriteText(target, file.content, {
    exclusive: true,
    preparePublish: async (temp) => {
      original = await fs.promises.lstat(temp, { bigint: true });
      return () => { original = undefined; };
    },
    beforePublish: () => { writableSamplePath(root, file.path); },
  });
  if (!original) throw new Error('Cannot identify published sample file: ' + target);
  const check = pinSample(root, file.path, original);
  check();
  if (file.tags || file.color || file.description) {
    pending.push({
      filePath: target, check,
      meta: { tags: file.tags ? [...file.tags] : undefined, color: file.color, description: file.description },
    });
  }
}

async function writePack(root: string, pack: SamplePack): Promise<number> {
  const metaWrites: SampleMetaWrite[] = [];
  for (const file of pack.files) await publishSample(root, file, metaWrites);
  for (const folder of pack.folderTags ?? []) {
    const filePath = writableSamplePath(root, folder.path);
    metaWrites.push({
      filePath, meta: { tags: [...folder.tags] },
      check: pinSample(root, folder.path, fs.lstatSync(filePath, { bigint: true })),
    });
  }
  await seedSidecars(metaWrites, () => metaWrites.forEach((item) => item.check()));
  return pack.files.length;
}

/** The library `createSampleLocation` last found (and proved ours) in this session. */
let lastFoundSample: { root: string; language: string; check: () => void } | null = null;

async function createSampleLocation(
  _event: unknown,
  language: unknown
): Promise<CreateSampleLocationResult> {
  const languageHint = typeof language === 'string' ? language : 'en';
  const pack = samplePackFor(languageHint);
  const problems = validateSamplePack(pack);
  if (problems.length > 0) throw new Error(`Invalid sample library: ${problems.join('; ')}`);

  lastFoundSample = null;
  const picked = await dialog.showOpenDialog({
    title: pack.folderName,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || picked.filePaths.length === 0) {
    return { status: 'cancelled', path: '', locationName: pack.locationName, fileCount: 0, missingCount: 0 };
  }
  const parent = fs.realpathSync.native(picked.filePaths[0]);
  assertNotProtectedDir(parent);
  const root = samplePath(path.join(parent, pack.folderName));

  if (fs.existsSync(root)) {
    // Only reuse a folder this handler wrote before. Anything else with that
    // name is left untouched.
    if (!isOurSampleFolder(root, pack)) {
      throw new Error(
        `Refused: a folder named "${pack.folderName}" already exists here and was not created by WhaleTag`
      );
    }
    const selected = fs.lstatSync(root, { bigint: true });
    await recoverSampleGuides(root, sampleLocaleFor(languageHint));
    if (!isOurSampleFolder(root, pack) ||
        identityFromStat(fs.lstatSync(root, { bigint: true })) !== identityFromStat(selected)) {
      throw new Error('Sample library changed during selection');
    }
    // Check the complete pack before registering this path as a trusted root.
    const missingCount = pack.files.filter((file) => !fs.existsSync(samplePath(root, file.path))).length;
    rememberPickedRoot(root);
    void flushKnownRootsWrites().catch((error: unknown) => {
      console.error('[onboarding] saving the sample location as a known root failed:', error);
    });
    lastFoundSample = missingCount > 0 ? {
      root, language: languageHint, check: pinSample(root, '', selected),
    } : null;
    return {
      status: 'exists',
      path: root,
      locationName: pack.locationName,
      fileCount: pack.files.length - missingCount,
      missingCount,
    };
  }

  const fileCount = await createSampleFolder(root, pack);
  rememberPickedRoot(root);
  void flushKnownRootsWrites().catch((error: unknown) => {
    console.error('[onboarding] saving the sample location as a known root failed:', error);
  });
  return { status: 'created', path: root, locationName: pack.locationName, fileCount, missingCount: 0 };
}

export async function createSampleFolder(root: string, pack: SamplePack): Promise<number> {
  writableSamplePath(root);
  await fs.promises.mkdir(root);
  const checkRoot = pinSample(root, '', fs.lstatSync(root, { bigint: true }));
  let checkMeta: (() => void) | undefined;
  try {
    // A partial pack with a published note can be recognised on retry.
    const meta = writableSamplePath(root, '.whale');
    await fs.promises.mkdir(meta);
    checkMeta = pinSample(root, '.whale', fs.lstatSync(meta, { bigint: true }));
    const count = await writePack(root, pack);
    checkRoot();
    return count;
  } catch (error) {
    // A newly published folder may already contain someone else's files.
    try {
      checkRoot();
      const entries = await fs.promises.readdir(writableSamplePath(root));
      checkRoot();
      if (entries.every((name) => name === '.whale')) {
        if (entries.length && checkMeta) {
          checkMeta();
          await fs.promises.rmdir(writableSamplePath(root, '.whale'));
        }
        checkRoot();
        await fs.promises.rmdir(writableSamplePath(root));
      }
    } catch (cleanupError) {
      console.warn('[onboarding] leaving partial sample folder in place:', cleanupError);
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
export function isOurSampleFolder(root: string, pack: SamplePack): boolean {
  const stat = (relative: string) => fs.lstatSync(samplePath(root, relative), { throwIfNoEntry: false });
  if (!stat('.whale')?.isDirectory()) return false;
  return pack.files.some((file) => stat(file.path)?.isFile());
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
  writableSamplePath(root, '.whale');
  const plan = planSampleUpgrade(pack, locale, (relative) => fs.existsSync(samplePath(root, relative)));
  const writes: SampleFile[] = [...plan.writes];
  const metaWrites: SampleMetaWrite[] = [];
  let writtenCount = 0;
  let movedCount = await recoverSampleGuides(root, locale);

  for (const { file, from } of plan.moves) {
    const outcome = await migrateGuide(root, from, file);
    if (outcome === 'keep') writes.push(file);
    if (outcome === 'moved') movedCount += 1;
  }

  for (const file of writes) {
    await publishSample(root, file, metaWrites);
    writtenCount += 1;
  }
  await seedSidecars(metaWrites, () => metaWrites.forEach((item) => item.check()));
  return { writtenCount, movedCount };
}

async function upgradeSampleLocation(_event: unknown, language: unknown): Promise<UpgradeSampleLocationResult> {
  const languageHint = typeof language === 'string' ? language : 'en';
  const pack = samplePackFor(languageHint);
  const found = lastFoundSample;
  // The renderer names no path: the library is the one main remembered from
  // the preceding create call, checked again to still be ours.
  if (!found || sampleLocaleFor(found.language) !== sampleLocaleFor(languageHint)) return { status: 'none' };
  const parent = path.dirname(found.root);
  if (path.resolve(fs.realpathSync.native(parent)) !== parent) {
    throw new Error('Refused: the selected sample parent has changed');
  }
  found.check();
  if (!isOurSampleFolder(found.root, pack)) return { status: 'none' };
  const { writtenCount, movedCount } = await upgradeSampleFolder(found.root, pack, sampleLocaleFor(languageHint));
  lastFoundSample = writtenCount + movedCount > 0 ? null : found;
  return { status: 'upgraded', path: found.root, writtenCount, movedCount };
}

export function registerOnboardingHandlers(): void {
  typedHandle('onboarding:createSampleLocation', createSampleLocation);
  typedHandle('onboarding:upgradeSampleLocation', upgradeSampleLocation);
  const reviews = new WeakMap<WebContents, GuideReviewSession>();
  typedHandle('onboarding:listLegacyGuides', ({ sender }) => {
    const session = reviews.get(sender) ?? new GuideReviewSession();
    reviews.set(sender, session);
    return session.list();
  });
  typedHandle('onboarding:confirmLegacyGuide', async ({ sender }, token) => {
    const session = reviews.get(sender);
    if (!session || typeof token !== 'string') return 'changed';
    return session.confirm(token, async (row) => {
      const owner = BrowserWindow.fromWebContents(sender);
      if (!owner || owner.isDestroyed()) return false;
      const answer = await dialog.showMessageBox(owner, guidePrompt(app.getLocale(), row));
      return answer.response === 1 && !owner.isDestroyed() && !sender.isDestroyed();
    });
  });
}
