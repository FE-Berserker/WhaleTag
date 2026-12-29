/**
 * Co-located tests for the sidecar-recovery action extracted from
 * `FileList.tsx` into `file-list/useSidecarRecovery.ts` (P2 FileList split).
 *
 * Every outcome re-reads the authoritative state (refresh) except a failed
 * write, which must neither refresh nor clear the persistent warning — and
 * the notice severity is chosen per outcome, never inferred from the text.
 * `window.whale` is stubbed at the `ipc-api` module boundary.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { TFunction } from 'i18next';

import type {
  RecoverCorruptSidecarResult, ResolveSidecarOwnershipResult, SidecarIssue,
} from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
// Type-only on purpose: the module itself is loaded after the stub is in.
import type { HandleRecoverSidecar } from './useSidecarRecovery';

type HookModule = typeof import('./useSidecarRecovery');

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
let useSidecarRecovery: HookModule['useSidecarRecovery'];

const ISSUE: SidecarIssue = {
  kind: 'corrupt',
  reason: 'invalid-json',
  dirPath: 'C:\\photos',
  sidecarPath: 'C:\\photos\\.whale\\wsd.json',
  sha256: 'a'.repeat(64),
  size: 10,
};
const RENAME = {
  kind: 'ownership',
  dirPath: ISSUE.dirPath,
  sidecarPath: ISSUE.sidecarPath,
  sourceName: '02.txt',
  targetName: 'renamed.txt',
  tags: ['custom-approved'],
  readOnly: false,
  token: 'a'.repeat(64),
} satisfies SidecarIssue;

let resolveResult: ResolveSidecarOwnershipResult = { status: 'conflict' };
const resolveArgs: unknown[] = [];
let recoverResult: RecoverCorruptSidecarResult = {
  status: 'recovered',
  backupPath: 'C:\\photos\\.whale\\wsd.json.bak',
};
let recoverError: Error | null = null;
const recoverArgs: unknown[] = [];
let refreshed = 0;
interface Notice {
  text: string;
  severity: string | undefined;
  opts: { openTrash?: boolean; backupPath?: string } | undefined;
}
const notices: Notice[] = [];

// The hook takes the real i18next `t`; the stub only echoes the key.
const t = ((key: string) => key) as unknown as TFunction;

function Probe({ seen }: { seen: { current: HandleRecoverSidecar | null } }) {
  seen.current = useSidecarRecovery({
    workflowValues: ['custom-review', 'custom-approved'],
    refresh: async () => {
      refreshed += 1;
    },
    showNotice: (text, severity, opts) => notices.push({ text, severity, opts }),
    t,
  });
  return null;
}

function mount() {
  const seen = { current: null as HandleRecoverSidecar | null };
  render(<Probe seen={seen} />);
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  inject('-/services/ipc-api', {
    ipcApi: {
      resolveSidecarOwnership: async (args: unknown) => {
        resolveArgs.push(args);
        if (recoverError) throw recoverError;
        return resolveResult;
      },
      recoverCorruptSidecar: async (args: unknown) => {
        recoverArgs.push(args);
        if (recoverError) throw recoverError;
        return recoverResult;
      },
    },
  });
  // Load the hook against the stub, even if another test file already
  // required it with the real module.
  delete require_.cache[require_.resolve('./useSidecarRecovery')];
  ({ useSidecarRecovery } = require_('./useSidecarRecovery') as HookModule);
});
afterEach(() => {
  cleanup();
  recoverResult = { status: 'recovered', backupPath: 'C:\\photos\\.whale\\wsd.json.bak' };
  recoverError = null;
  recoverArgs.length = 0;
  resolveResult = { status: 'conflict' };
  resolveArgs.length = 0;
  refreshed = 0;
  notices.length = 0;
});
after(() => {
  restore();
  cleanupDom?.();
});

describe('useSidecarRecovery', () => {
  it('submits only the confirmed identity and active workflow, then offers the backup and refreshes', async () => {
    const backupPath = 'C:\\photos\\.whale\\original.bak';
    resolveResult = { status: 'resolved', backupPath };
    await mount().current()(RENAME);
    assert.deepEqual(resolveArgs, [{
      dirPath: RENAME.dirPath, sourceName: RENAME.sourceName, targetName: RENAME.targetName,
      token: RENAME.token, workflowValues: ['custom-review', 'custom-approved'],
    }]);
    assert.deepEqual(recoverArgs, []);
    assert.deepEqual(notices, [
      { text: 'sidecarOwnershipResolved', severity: 'success', opts: { backupPath } },
    ]);
    assert.equal(refreshed, 1);
  });

  it('refreshes a stale ownership conflict without retrying the merge', async () => {
    await mount().current()(RENAME);
    assert.equal(resolveArgs.length, 1);
    assert.deepEqual(notices, [
      { text: 'sidecarOwnershipConflict', severity: 'warning', opts: undefined },
    ]);
    assert.equal(refreshed, 1);
  });

  it('keeps the pending issue on a failed merge', async () => {
    recoverError = new Error('EBUSY');
    await mount().current()(RENAME);
    assert.deepEqual(notices, [
      { text: 'sidecarOwnershipFailed EBUSY', severity: 'error', opts: undefined },
    ]);
    assert.equal(refreshed, 0);
  });

  it('recovers with the expected bytes, reports the backup and re-reads the directory', async () => {
    await mount().current()(ISSUE);
    assert.deepEqual(recoverArgs, [
      { dirPath: ISSUE.dirPath, expectedSha256: ISSUE.sha256 },
    ]);
    assert.deepEqual(notices, [
      {
        text: 'sidecarRecovered',
        severity: 'success',
        opts: { backupPath: 'C:\\photos\\.whale\\wsd.json.bak' },
      },
    ]);
    assert.equal(refreshed, 1);
  });

  it('warns on a conflict and still re-reads the directory', async () => {
    recoverResult = { status: 'conflict' };
    await mount().current()(ISSUE);
    assert.deepEqual(notices, [
      { text: 'sidecarRecoverConflict', severity: 'warning', opts: undefined },
    ]);
    assert.equal(refreshed, 1);
  });

  it('informs when the sidecar turned out not to be corrupt, and re-reads', async () => {
    recoverResult = { status: 'not-corrupt' };
    await mount().current()(ISSUE);
    assert.deepEqual(notices, [
      { text: 'sidecarRecoverNotCorrupt', severity: 'info', opts: undefined },
    ]);
    assert.equal(refreshed, 1);
  });

  it('reports a failed write and leaves the listing untouched', async () => {
    recoverError = new Error('access denied');
    await mount().current()(ISSUE);
    assert.deepEqual(notices, [
      { text: 'sidecarRecoverFailed access denied', severity: 'error', opts: undefined },
    ]);
    assert.equal(refreshed, 0, 'a failed write must not refresh the warning away');
  });

  it('reports a non-Error rejection by its string form', async () => {
    recoverError = 'EBUSY' as unknown as Error;
    await mount().current()(ISSUE);
    assert.deepEqual(notices, [
      { text: 'sidecarRecoverFailed EBUSY', severity: 'error', opts: undefined },
    ]);
  });
});
