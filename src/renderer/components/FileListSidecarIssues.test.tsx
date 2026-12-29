import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import type { SidecarIssue } from '../../shared/ipc-types';
import type { ConfirmRequest } from './ConfirmDialogProvider';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
const require_ = createRequire(__filename);
const i18n = i18next.createInstance();
let cleanupDom: (() => void) | undefined;
let SidecarIssuesAlert!: typeof import('./FileList').SidecarIssuesAlert;
let confirmMock: (request: ConfirmRequest) => Promise<boolean> = async () => false;
let savedConfirmModule: NodeJS.Module | undefined;

const corrupt: SidecarIssue = {
  kind: 'corrupt',
  reason: 'invalid-json',
  dirPath: 'C:\\photos',
  sidecarPath: 'C:\\photos\\.whale\\wsd.json',
  sha256: 'a'.repeat(64),
  size: 10,
};
const unreadable: SidecarIssue = {
  kind: 'unreadable',
  reason: 'io',
  dirPath: 'C:\\shape',
  sidecarPath: 'C:\\shape\\.whale\\wsd.json',
};
const ownership = {
  kind: 'ownership',
  dirPath: 'C:\\photos',
  sidecarPath: 'C:\\photos\\.whale\\wsd.json',
  sourceName: '02.txt',
  targetName: 'renamed.txt',
  token: 'f'.repeat(64),
  tags: ['approved', 'trip'],
  readOnly: false,
} satisfies SidecarIssue;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          sidecarIssuesWarning_one: '{{count}} directory needs attention',
          sidecarIssuesWarning_other: '{{count}} directories need attention',
          sidecarRecoverTitle: 'Back up and clear?',
          sidecarRecoverAction: 'Back up and clear',
          sidecarRecoverMessage: 'Reset only {{dirPath}}; back up original bytes.',
          sidecarOwnershipWarning: 'Check tag ownership',
          sidecarOwnershipCandidate: '{{sourceName}} may belong to {{targetName}}',
          sidecarOwnershipBlocked: 'Cannot match {{sourceName}}',
          sidecarOwnershipReview: 'Review',
          sidecarOwnershipTitle: 'Merge into {{targetName}}?',
          sidecarOwnershipMessage: '{{dirPath}}. Move {{tags}} from {{sourceName}} to {{targetName}}.',
          sidecarOwnershipMerge: 'Back up and merge',
          readOnly: 'Read only',
          cancel: 'Cancel',
        },
      },
    },
  });
  const confirmPath = require_.resolve('-/components/ConfirmDialogProvider');
  savedConfirmModule = require_.cache[confirmPath];
  require_.cache[confirmPath] = {
    id: confirmPath,
    filename: confirmPath,
    loaded: true,
    exports: { useConfirm: () => confirmMock },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
  SidecarIssuesAlert = require_('./FileList').SidecarIssuesAlert;
});

afterEach(() => {
  cleanup();
  confirmMock = async () => false;
});
after(() => {
  const confirmPath = require_.resolve('-/components/ConfirmDialogProvider');
  if (savedConfirmModule) require_.cache[confirmPath] = savedConfirmModule;
  else delete require_.cache[confirmPath];
  cleanupDom?.();
});

function renderAlert({
  issues = [corrupt],
  readOnly = false,
  onNavigate = () => undefined,
  onRecover = async () => undefined,
}: {
  issues?: SidecarIssue[];
  readOnly?: boolean;
  onNavigate?: (dir: string) => void;
  onRecover?: (issue: SidecarIssue) => Promise<void>;
} = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <SidecarIssuesAlert
        issues={issues}
        readOnly={readOnly}
        onNavigate={onNavigate}
        onRecover={onRecover}
      />
    </I18nextProvider>
  );
}

describe('FileList sidecar issue alert', () => {
  it('displays pending metadata separately and confirms one exact rename at a time', async () => {
    const other = { ...ownership, sourceName: '03.txt', targetName: 'moved.txt' };
    const recovered: SidecarIssue[] = [];
    const requests: ConfirmRequest[] = [];
    confirmMock = async (request) => {
      requests.push(request);
      return requests.length > 1;
    };
    const view = renderAlert({
      issues: [ownership, other, unreadable],
      onRecover: async (issue) => { recovered.push(issue); },
    });
    assert.ok(view.getByText('1 directory needs attention'));
    assert.ok(view.getByText('Check tag ownership'));
    assert.ok(view.getByText('02.txt may belong to renamed.txt'));
    assert.ok(view.getByText('03.txt may belong to moved.txt'));
    assert.ok(view.queryByRole('button', { name: 'Back up and clear' }) === null);
    const buttons = view.getAllByRole('button', { name: 'Review' });
    fireEvent.click(buttons[0]);
    await waitFor(() => assert.equal(requests.length, 1));
    await waitFor(() => assert.ok(!buttons[1].hasAttribute('disabled')));
    assert.deepEqual(recovered, []);
    assert.equal(requests[0].title, 'Merge into renamed.txt?');
    assert.equal(requests[0].confirmLabel, 'Back up and merge');
    for (const text of [ownership.dirPath, '02.txt', 'renamed.txt', 'approved', 'trip']) {
      assert.ok(requests[0].message.includes(text));
    }
    fireEvent.click(buttons[1]);
    await waitFor(() => assert.deepEqual(recovered, [other]));
  });

  it('leaves read-only, ambiguous and cyclic conflicts visible without a write action', () => {
    const view = renderAlert({ issues: [
      { ...ownership, readOnly: true },
      { ...ownership, sourceName: '03.txt', targetName: '' },
      { ...ownership, sourceName: '04.txt', blocked: true },
    ] });
    assert.ok(view.getByText('Read only'));
    assert.ok(view.getByText('Cannot match 03.txt'));
    assert.ok(view.getByText('Cannot match 04.txt'));
    assert.ok(view.queryByRole('button', { name: 'Review' }) === null);
    view.unmount();
    const location = renderAlert({ issues: [ownership], readOnly: true });
    assert.ok(location.queryByRole('button', { name: 'Review' }) === null);
  });

  it('persists count/directories and navigates without recovery for unreadable/read-only issues', () => {
    const navigated: string[] = [];
    const view = renderAlert({
      issues: [corrupt, unreadable],
      readOnly: true,
      onNavigate: (dir) => navigated.push(dir),
    });
    assert.ok(view.getByTestId('sidecar-issues-warning'));
    assert.ok(view.getByText('2 directories need attention'));
    assert.equal(view.queryByRole('button', { name: 'Back up and clear' }), null);
    fireEvent.click(view.getByRole('button', { name: corrupt.dirPath }));
    assert.deepEqual(navigated, [corrupt.dirPath]);
  });

  it('never offers corrupt-only recovery for an unreadable IO issue', () => {
    const view = renderAlert({ issues: [unreadable], readOnly: false });
    assert.ok(view.getByTestId('sidecar-issues-warning'));
    assert.ok(view.getByText('1 directory needs attention'));
    assert.equal(view.queryByRole('button', { name: 'Back up and clear' }), null);
  });

  it('does not invoke recovery when the confirmation dialog is cancelled', async () => {
    const recovered: SidecarIssue[] = [];
    let confirmations = 0;
    confirmMock = async () => {
      confirmations += 1;
      return false;
    };
    const view = renderAlert({
      onRecover: async (issue) => {
        recovered.push(issue);
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Back up and clear' }));
    await waitFor(() => assert.equal(confirmations, 1));
    assert.deepEqual(recovered, []);
  });

  it('invokes recovery only after explicit confirmation', async () => {
    const recovered: SidecarIssue[] = [];
    let confirmations = 0;
    confirmMock = async () => {
      confirmations += 1;
      return true;
    };
    const view = renderAlert({
      onRecover: async (issue) => {
        recovered.push(issue);
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Back up and clear' }));
    await waitFor(() => assert.deepEqual(recovered, [corrupt]));
    assert.equal(confirmations, 1);
  });
});
