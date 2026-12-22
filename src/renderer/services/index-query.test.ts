import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPendingQuery } from '../domain/task-reminder';
import { queryExistingIndex } from './index-query';

describe('queryExistingIndex', () => {
  it('builds a missing index once before querying reminders', async () => {
    const calls: string[] = [];
    const entries = await queryExistingIndex('/root', buildPendingQuery(['todo']), {
      indexStatus: async () => ({ exists: false, ready: false, count: 0 }),
      buildLocationIndex: async (root) => {
        calls.push(`build:${root}`);
        return { count: 0 };
      },
      advancedIndex: async () => {
        calls.push('advanced');
        return [];
      },
    });
    assert.deepEqual(entries, []);
    assert.deepEqual(calls, ['build:/root', 'advanced']);
  });

  it('runs the pending-tag query against an existing index without rebuilding it', async () => {
    const calls: string[] = [];
    const entries = await queryExistingIndex('/root', buildPendingQuery(['todo']), {
      indexStatus: async (root) => {
        calls.push(`status:${root}`);
        return { exists: true, ready: true, count: 1 };
      },
      buildLocationIndex: async () => {
        calls.push('unexpected-build');
        return { count: 0 };
      },
      advancedIndex: async (root) => {
        calls.push(`advanced:${root}`);
        return [
          { name: 'a.txt', path: 'a.txt', isDir: false, size: 1, mtime: 1, ext: 'txt', tags: ['todo'] },
        ];
      },
    });
    assert.equal(entries.length, 1);
    assert.deepEqual(calls, ['status:/root', 'advanced:/root']);
  });
});
