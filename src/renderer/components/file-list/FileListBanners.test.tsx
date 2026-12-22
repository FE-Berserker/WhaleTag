/**
 * Co-located tests for the banner strip extracted from `FileList.tsx` into
 * `file-list/FileListBanners.tsx` (P2 FileList split): the external-drop
 * overlay, the two "listing truncated" warnings (limits formatted in the
 * interface language), and the pass-through to `SidecarIssuesAlert`, whose
 * confirmation dialog is stubbed at the module boundary as in
 * `FileListSidecarIssues.test.tsx`.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import {
  MAX_DIRECTORY_ENTRIES,
  MAX_RECURSIVE_ENTRIES,
} from '../../../shared/recursive-limits';
import type { SidecarIssue } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
// Type-only on purpose: the module itself is loaded after the stubs are in.
import type { FileListBannersProps as BannersProps } from './FileListBanners';

type BannersModule = typeof import('./FileListBanners');

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
const i18n = i18next.createInstance();
let FileListBanners: BannersModule['default'];
let confirmMock: () => Promise<boolean> = async () => false;

const LIMIT_RECURSIVE = new Intl.NumberFormat('en-US').format(
  MAX_RECURSIVE_ENTRIES
);
const LIMIT_DIRECTORY = new Intl.NumberFormat('en-US').format(
  MAX_DIRECTORY_ENTRIES
);

const corrupt: SidecarIssue = {
  kind: 'corrupt',
  reason: 'invalid-json',
  dirPath: 'C:\\photos',
  sidecarPath: 'C:\\photos\\.whale\\wsd.json',
  sha256: 'a'.repeat(64),
  size: 10,
};

function renderBanners(overrides: Partial<BannersProps> = {}) {
  const navigated: string[] = [];
  const recovered: SidecarIssue[] = [];
  const view = render(
    <I18nextProvider i18n={i18n}>
      <FileListBanners
        isFileOver={false}
        sidecarIssues={[]}
        readOnly={false}
        onNavigate={(dir) => navigated.push(dir)}
        onRecover={async (issue) => {
          recovered.push(issue);
        }}
        recursiveTruncated={false}
        flatTruncated={false}
        t={i18n.t}
        language="en-US"
        {...overrides}
      />
    </I18nextProvider>
  );
  return { view, navigated, recovered };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import(
    '@testing-library/react'
  ));
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          dropToImport: 'Drop to import',
          importingItems_one: 'Importing… {{processed}} / {{count}} item',
          importingItems_other: 'Importing… {{processed}} / {{count}} items',
          importingItemsFinalizing: 'Finishing the import…',
          recursiveEntriesTruncated:
            'Showing at most {{limit}} entries from subfolders',
          flatEntriesTruncated: 'Showing at most {{limit}} entries',
          sidecarIssuesWarning_one: '{{count}} directory needs attention',
          sidecarIssuesWarning_other: '{{count}} directories need attention',
          sidecarRecoverTitle: 'Back up and clear?',
          sidecarRecoverAction: 'Back up and clear',
          sidecarRecoverMessage: 'Reset only {{dirPath}}; back up original bytes.',
          cancel: 'Cancel',
        },
      },
    },
  });
  inject('-/components/ConfirmDialogProvider', {
    useConfirm: () => confirmMock,
  });
  // Load the strip and the alert it renders against the stubbed dialog, even
  // if another test file already required them with the real one.
  for (const id of ['./SidecarIssuesAlert', './FileListBanners']) {
    delete require_.cache[require_.resolve(id)];
  }
  ({ default: FileListBanners } = require_('./FileListBanners') as BannersModule);
});
afterEach(() => {
  cleanup();
  confirmMock = async () => false;
});
after(() => {
  restore();
  cleanupDom?.();
});

describe('FileListBanners', () => {
  it('renders nothing while the listing is quiet', () => {
    const { view } = renderBanners();
    assert.equal(view.container.childElementCount, 0, 'no banner without a reason');
  });

  it('shows the drop overlay while OS files are dragged over the list', () => {
    const { view } = renderBanners({ isFileOver: true });
    assert.ok(view.getByText('Drop to import'));
  });

  it('keeps a determinate import banner visible after the pointer leaves', () => {
    const { view } = renderBanners({
      importProgress: { processed: 8, total: 20 },
    });
    assert.ok(view.getByTestId('import-progress'));
    assert.ok(view.getByText('Importing… 8 / 20 items'));
    assert.equal(
      view.getByRole('progressbar').getAttribute('aria-valuenow'),
      '40'
    );

    view.rerender(
      <I18nextProvider i18n={i18n}>
        <FileListBanners
          isFileOver={false}
          importProgress={{ processed: 20, total: 20 }}
          sidecarIssues={[]}
          readOnly={false}
          onNavigate={() => undefined}
          onRecover={async () => undefined}
          recursiveTruncated={false}
          flatTruncated={false}
          t={i18n.t}
          language="en-US"
        />
      </I18nextProvider>
    );
    assert.ok(view.getByText('Finishing the import…'));
    assert.equal(
      view.getByRole('progressbar').getAttribute('aria-valuenow'),
      '100'
    );
  });

  it('formats the truncation limits in the interface language', () => {
    const { view } = renderBanners({
      recursiveTruncated: true,
      flatTruncated: true,
    });
    assert.ok(
      view.getByText(
        `Showing at most ${LIMIT_RECURSIVE} entries from subfolders`
      )
    );
    assert.ok(view.getByText(`Showing at most ${LIMIT_DIRECTORY} entries`));
  });

  it('hands sidecar issues to the alert; a read-only location only navigates', () => {
    const { view, navigated } = renderBanners({
      sidecarIssues: [corrupt],
      readOnly: true,
    });
    assert.ok(view.getByTestId('sidecar-issues-warning'));
    assert.ok(view.getByText('1 directory needs attention'));
    assert.ok(
      view.queryByRole('button', { name: 'Back up and clear' }) === null,
      'a read-only location offers no recovery'
    );
    fireEvent.click(view.getByRole('button', { name: corrupt.dirPath }));
    assert.deepEqual(navigated, [corrupt.dirPath]);
  });

  it('runs recovery with the reported issue, only after the confirmation', async () => {
    const recoveredByDefault = renderBanners({ sidecarIssues: [corrupt] });
    fireEvent.click(
      recoveredByDefault.view.getByRole('button', { name: 'Back up and clear' })
    );
    await waitFor(() => assert.deepEqual(recoveredByDefault.recovered, []));
    cleanup();

    confirmMock = async () => true;
    const { view, recovered } = renderBanners({ sidecarIssues: [corrupt] });
    fireEvent.click(view.getByRole('button', { name: 'Back up and clear' }));
    await waitFor(() => assert.deepEqual(recovered, [corrupt]));
  });
});
