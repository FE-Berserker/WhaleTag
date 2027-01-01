import path from 'node:path';
import type { SidecarMeta } from '../../shared/whale-meta';
import { mapWithConcurrency } from '../concurrency';
import { readCopySource, writeSidecars } from '../sidecar';

export interface ImportedFile {
  source: string;
  destPath: string;
  targetId?: string;
  sourceId?: string;
}

/** Files are already copied. Never replay a copy on a metadata failure.
 * Group reads by source and let writeSidecars commit each destination once. */
export async function importSidecars(
  files: ImportedFile[],
  report: (file: ImportedFile, error: unknown, meta?: SidecarMeta) => void
): Promise<void> {
  const groups = new Map<string, ImportedFile[]>();
  for (const item of files) {
    const dir = path.dirname(item.source);
    const group = groups.get(dir) ?? [];
    group.push(item);
    groups.set(dir, group);
  }
  const updates: { filePath: string; meta: SidecarMeta; item: ImportedFile }[] = [];
  const collect = async (dir: string, group: ImportedFile[]) => {
    const meta = await readCopySource(dir, group.map(({ source }) => path.basename(source)));
    for (const item of group) {
      const value = meta.get(path.basename(item.source));
      if (value) updates.push({ filePath: item.destPath, meta: value, item });
    }
  };
  await mapWithConcurrency([...groups], 4, async ([dir, group]) => {
    try {
      await collect(dir, group);
    } catch (error) {
      // A single disputed file should not cost its healthy siblings their tags.
      if (group.length === 1) return report(group[0], error);
      for (const item of group) {
        try {
          await collect(dir, [item]);
        } catch (failure) {
          report(item, failure);
        }
      }
    }
  });
  if (!updates.length) return;
  try {
    await writeSidecars(updates);
  } catch (error) {
    for (const { item, meta } of updates) report(item, error, meta);
  }
}
