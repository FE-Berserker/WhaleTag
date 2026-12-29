import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { assertWithinAllowedRoot } from '../../src/main/allowed-roots';
import { editDirectoryTags, writeSidecar } from '../../src/main/sidecar';
import {
  FOLDER_SIDECAR_FILE, META_DIR, SIDECAR_VERSION, type AggregatedSidecar,
} from '../../src/shared/whale-meta';

export type Role = 'A' | 'B';
/** A client's filesystem IDs depend on its mount. Validate and report them
 * separately from the portable metadata oracle. The raw digest covers both. */
export function parseFixtureWsd(text: string) {
  const { identities, ...data } = JSON.parse(text) as AggregatedSidecar;
  if (identities !== undefined) {
    assert.ok(identities && typeof identities === 'object' && !Array.isArray(identities));
    for (const [name, value] of Object.entries(identities)) {
      assert.ok(name === 'a.txt' || name === 'b.txt');
      assert.match(value, /^[0-9a-f]{64}$/);
    }
  }
  return { data, identities };
}
export type Scenario = 'different' | 'same' | 'description' | 'workflow';

export function initial(id: string): AggregatedSidecar {
  return {
    version: SIDECAR_VERSION,
    files: {
      'a.txt': { tags: [`original-${id}-A`], description: `original description ${id} A` },
      'b.txt': { tags: [`original-${id}-B`], description: `original description ${id} B` },
    },
  };
}

const marker = (id: string, role: Role) => `smb-${id}-${role}`;
const state = { A: 'in-progress', B: 'completed' };

/** Build the oracle from the seed and the confirmed commit order only. */
export function expected(id: string, scenario: Scenario, order: Role[]): AggregatedSidecar {
  const result = initial(id);
  const a = result.files['a.txt'];
  const b = result.files['b.txt'];
  for (const role of order) {
    const value = marker(id, role);
    if (scenario === 'description' && role === 'B') {
      a.description = value;
    } else {
      const file = scenario === 'different' && role === 'B' ? b : a;
      file.tags = [...file.tags!.filter((tag) => tag !== value), value];
    }
  }
  if (scenario === 'workflow' && order.length) a.tags!.push(state[order[order.length - 1]]);
  return result;
}

export async function edit(dir: string, id: string, scenario: Scenario, role: Role): Promise<unknown> {
  const filePath = path.join(dir, scenario === 'different' && role === 'B' ? 'b.txt' : 'a.txt');
  assertWithinAllowedRoot(filePath);
  const value = marker(id, role);
  if (scenario === 'description' && role === 'B') return writeSidecar(filePath, { description: value });
  const add = scenario === 'workflow' ? [value, state[role]] : [value];
  const result = await editDirectoryTags([{ filePath, add, remove: [] }], new Set(Object.values(state)));
  assert.equal(result.length, 1);
  for (const tag of add) assert.ok(result[0].includes(tag), 'Tag edit omitted ' + tag);
  return result;
}

/** Run in a dedicated writer process. Only the targeted sidecar can pause,
 * even if the lock implementation also renames files or retries a rename. */
export async function pauseAt<T>(
  dir: string,
  point: 'read' | 'temp' | 'published',
  pause: (temp?: string) => Promise<void>,
  action: () => Promise<T>
): Promise<T> {
  const target = path.resolve(dir, META_DIR, FOLDER_SIDECAR_FILE);
  let entered = false;
  const hold = async (temp?: string) => {
    entered = true;
    try {
      await pause(temp);
    } catch (cause) {
      // A barrier error must not become a missing sidecar (ENOENT) or
      // a transient rename error (EPERM/EBUSY/EACCES) in the real writer.
      throw new Error(`SMB ${point} pause failed: ${String(cause)}`, { cause });
    }
  };
  const read = fs.readFile;
  const rename = fs.rename;
  const hook = point === 'read'
    ? mock.method(fs, 'readFile', async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      const file = args[0];
      if (!entered && typeof file === 'string' && path.resolve(file) === target) await hold();
      return bytes;
    })
    : mock.method(fs, 'rename', async (from: string, to: string) => {
      if (entered || typeof to !== 'string' || path.resolve(to) !== target) return rename(from, to);
      const temp = path.resolve(from);
      assert.equal(path.dirname(temp), path.dirname(target));
      assert.match(path.basename(temp), /^\.whale-[0-9a-f]{32}\.tmp$/);
      if (point === 'temp') await hold(temp);
      await rename(from, to);
      if (point === 'published') await hold(temp);
    });
  try {
    const result = await action();
    assert.ok(entered, `SMB writer did not reach ${point}`);
    return result;
  } finally {
    hook.mock.restore();
  }
}
