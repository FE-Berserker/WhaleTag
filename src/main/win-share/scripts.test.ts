import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'child_process';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { runPowerShellScript, windowsPowerShellPath } from './run';
import { isValidAccountName, isValidShareName } from '../../shared/win-share-rules';
import {
  APPLY_SCRIPT,
  CONNECT_SCRIPT,
  ELEVATE_SCRIPT,
  LIST_SHARES_SCRIPT,
  NAME_RULES_SCRIPT,
  STATUS_SCRIPT,
} from './scripts';

/**
 * The PowerShell side, exercised READ-ONLY on a real Windows: every script
 * must parse under Windows PowerShell 5.1 (no `??`, no ternary), the status
 * script must answer without elevation, and the apply script in `dryRun` mode
 * must only plan. The network scripts run against this very computer, with no
 * credentials and towards a share that does not exist. Nothing here creates a
 * share, an account or a UAC prompt.
 */

const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};
/**
 * The temp folder in its canonical spelling: a GitHub Windows runner spells
 * it by an 8.3 short name, and the scripts report a folder reached through a
 * link by its resolved long name (docs/09 §39).
 */
const tmp = fs.realpathSync.native(os.tmpdir());
const dir = fs.mkdtempSync(path.join(tmp, 'whaletag-win-share-scripts-'));
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Number of syntax errors Windows PowerShell's own parser reports for `file`. */
function syntaxErrors(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = path.join(dir, 'parse.ps1');
    fs.writeFileSync(
      probe,
      [
        'param([string]$File)',
        '$tokens = $null',
        '$errors = $null',
        '[System.Management.Automation.Language.Parser]::ParseFile($File, [ref]$tokens, [ref]$errors) | Out-Null',
        'Write-Output $errors.Count',
      ].join('\r\n'),
      'utf8'
    );
    const child = spawn(
      windowsPowerShellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probe, file],
      { windowsHide: true }
    );
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => {
      const count = parseInt(out.trim(), 10);
      if (code === 0 && Number.isInteger(count)) resolve(count);
      else reject(new Error(`parser exited ${code}: ${out}`));
    });
  });
}

describe('win-share PowerShell scripts', () => {
  let files: Array<[string, string, string]> = [];
  before(() => {
    files = [
      ['status.ps1', STATUS_SCRIPT, 'STATUS_SCRIPT'],
      ['apply.ps1', APPLY_SCRIPT, 'APPLY_SCRIPT'],
      ['elevate.ps1', ELEVATE_SCRIPT, 'ELEVATE_SCRIPT'],
      ['list-shares.ps1', LIST_SHARES_SCRIPT, 'LIST_SHARES_SCRIPT'],
      ['connect.ps1', CONNECT_SCRIPT, 'CONNECT_SCRIPT'],
    ];
    for (const [name, source] of files) {
      fs.writeFileSync(path.join(dir, name), `\uFEFF${source}`, 'utf8');
    }
  });

  it('parse under Windows PowerShell 5.1 without syntax errors', skip, async () => {
    for (const [name, , label] of files) {
      const count = await syntaxErrors(path.join(dir, name));
      assert.equal(count, 0, `${label} has ${count} syntax error(s)`);
    }
  });

  it('STATUS_SCRIPT answers without elevation', skip, async () => {
    const run = await runPowerShellScript({
      script: STATUS_SCRIPT,
      input: { shares: ['C$'], accounts: ['__whaletag_no_such_user__'] },
    });
    assert.ok(run.result, run.stderr || 'status script wrote no result');
    assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
    assert.equal(typeof run.result.computerName, 'string');
    // C$ exists on every Windows machine; it is also outside anything we own.
    const [share] = run.result.shares as Array<{ path?: unknown } | null>;
    assert.equal(typeof share?.path, 'string');
    assert.deepEqual(run.result.accounts, [
      { name: '__whaletag_no_such_user__', exists: false, enabled: false, managed: false },
    ]);
  });

  it('APPLY_SCRIPT in dryRun mode only plans and changes nothing', skip, async () => {
    const folder = fs.mkdtempSync(path.join(dir, 'folder-'));
    const shareName = 'WhaleTagDryRun';
    const account = 'wt_dryrun_user';
    const run = await runPowerShellScript({
      script: APPLY_SCRIPT,
      input: {
        dryRun: true,
        accounts: [account],
        shares: [{ name: shareName, path: folder, users: [{ name: account, permission: 'read' }] }],
        removeShares: [],
        users: [{ name: account, password: 'S3cret-Do-Not-Persist' }],
        removeUsers: [],
        keptShares: [],
        share: null,
      },
    });
    assert.ok(run.result, run.stderr || 'apply script wrote no result');
    assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
    assert.equal(run.result.dryRun, true);
    const plan = run.result.plan as string[];
    assert.ok(Array.isArray(plan) && plan.length > 0, 'dry run must list the planned steps');
    assert.ok(
      !plan.some((step) => step.includes('S3cret-Do-Not-Persist')),
      'the plan must never echo a password'
    );

    const after = await runPowerShellScript({
      script: STATUS_SCRIPT,
      input: { shares: [shareName], accounts: [account] },
    });
    assert.equal(after.result?.ok, true);
    assert.deepEqual(after.result?.shares, [null], 'dry run must not create the share');
    assert.deepEqual(after.result?.accounts, [
      { name: account, exists: false, enabled: false, managed: false },
    ]);
  });

  it('APPLY_SCRIPT checks everything before anything: forbidden names, a folder reached through a link', skip, async () => {
    // The main process already refused such a draft; the script is the last
    // line and must not trust it. A junction stands in for "the folder was
    // swapped for a link after the main process resolved it".
    const target = fs.mkdtempSync(path.join(dir, 'target-'));
    const link = path.join(dir, 'link');
    fs.symlinkSync(target, link, 'junction');
    const account = 'wt_check_user';
    const run = await runPowerShellScript({
      script: APPLY_SCRIPT,
      input: {
        dryRun: true,
        accounts: [account],
        shares: [
          { name: 'Docs$', path: target, users: [{ name: account, permission: 'read' }] },
          { name: 'Photos', path: link, users: [] },
        ],
        removeShares: [],
        users: [{ name: account, password: 'S3cret-Do-Not-Persist' }],
        removeUsers: ['bad.'],
        keptShares: [],
        share: null,
      },
    });
    assert.ok(run.result, run.stderr || 'apply script wrote no result');
    assert.equal(run.result.ok, false);
    assert.deepEqual(run.result.errors, [
      'Invalid account name: bad.',
      'Invalid share name: Docs$',
      `Folder changed since it was checked: ${link} is reached through a link now (${link})`,
    ]);
    assert.deepEqual(run.result.plan, [], 'nothing is planned or done for a refused draft');
  });

  it('APPLY_SCRIPT leaves the grants of a link-reached folder alone when only removing', skip, async () => {
    // A folder that only loses grants is not worth a refused run (the user
    // would see the same prompt again for the same refusal): swapped for a
    // link during the prompt, the removal would have edited the link's
    // target, so that folder is skipped and the run says so instead.
    const target = fs.mkdtempSync(path.join(dir, 'target-'));
    const link = path.join(dir, 'link-skip');
    fs.symlinkSync(target, link, 'junction');
    const plain = fs.mkdtempSync(path.join(dir, 'plain-'));
    const account = 'wt_skip_user';
    const run = await runPowerShellScript({
      script: APPLY_SCRIPT,
      input: {
        dryRun: true,
        accounts: [account],
        shares: [],
        removeShares: [{ name: 'WhaleTagGone', path: link }],
        users: [],
        removeUsers: [account],
        keptShares: [
          { name: 'WhaleTagDocs', path: link },
          { name: 'WhaleTagPlain', path: plain },
        ],
        share: null,
      },
    });
    assert.ok(run.result, run.stderr || 'apply script wrote no result');
    assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
    const plan = run.result.plan as string[];
    assert.deepEqual(
      plan.filter((step) => step.startsWith('Remove NTFS grant')),
      [`Remove NTFS grant for ${account} on ${plain}`],
      'only the real folder loses its grant'
    );
    assert.deepEqual(run.result.skipped, [
      `${link} is reached through a link now (${link}); its grants were left as they are`,
    ]);
  });

  it('NAME_RULES_SCRIPT judges names exactly as win-share-rules.ts does', skip, async () => {
    // Every printable ASCII character on its own and between two letters,
    // the length edges, the reserved names in both cases, and a few
    // Unicode characters the two regex flavours classify differently.
    const ascii = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i));
    const odd = ['', ' ', '\u00a0', '\u3000', '\ufeff', '\u0085', '\u200b', 'ä', '文档', 'a\tb', 'a\nb', 'a\u007fb', 'a\u009fb', 'a\ufeffb'];
    const shareNames = [
      ...ascii,
      ...ascii.map((c) => `a${c}b`),
      ...odd,
      'a', 'x'.repeat(80), 'x'.repeat(81),
      'Docs', 'docs', 'Docs$', 'docs$', 'ADMIN$', 'C$', 'print$', 'ipc$', 'My Photos',
    ];
    const accountNames = [
      ...ascii,
      ...ascii.map((c) => `a${c}b`),
      ...odd,
      'a', 'x'.repeat(20), 'x'.repeat(21),
      'reader', 'kim_dy', 'bad.', 'con', 'CON', 'Con', 'prn', 'aux', 'nul', 'com1', 'Com9', 'lpt9', 'lpt0', 'com0',
    ];
    const driver =
      NAME_RULES_SCRIPT +
      '\n' +
      [
        "$req = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'input.json') -Raw -Encoding UTF8 | ConvertFrom-Json",
        '$out = [ordered]@{ share = @(); account = @() }',
        'foreach ($n in @($req.shareNames)) { $out.share += [bool](Test-ShareName ([string]$n)) }',
        'foreach ($n in @($req.accountNames)) { $out.account += [bool](Test-AccountName ([string]$n)) }',
        "$out | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8",
      ].join('\n');
    const run = await runPowerShellScript({ script: driver, input: { shareNames, accountNames } });
    assert.ok(run.result, run.stderr || 'name rules script wrote no result');
    const judgedDifferently = (names: string[], expected: boolean[], got: unknown) =>
      names.filter((_, i) => expected[i] !== (got as boolean[])[i]).map((name) => JSON.stringify(name));
    assert.deepEqual(
      judgedDifferently(shareNames, shareNames.map(isValidShareName), run.result.share),
      [],
      'share names that PowerShell judges differently from win-share-rules.ts'
    );
    assert.deepEqual(
      judgedDifferently(accountNames, accountNames.map(isValidAccountName), run.result.account),
      [],
      'account names that PowerShell judges differently from win-share-rules.ts'
    );
  });

  /** A failure must come from Windows: a C# helper that failed to build reports code -1 with its text. */
  function assertFromWindows(result: Record<string, unknown>, label: string): void {
    assert.equal(result.ok, false, `${label} unexpectedly succeeded`);
    assert.equal(typeof result.code, 'number', `${label}: ${JSON.stringify(result)}`);
    const message = result.code === -1 ? String(result.message ?? '') : '';
    assert.doesNotMatch(
      message,
      /CompilerError|Add-Type|error CS|not recognized/i,
      `${label} did not build: ${message}`
    );
  }

  it('LIST_SHARES_SCRIPT lists the disk shares of this computer without elevation', skip, async () => {
    const run = await runPowerShellScript({
      script: LIST_SHARES_SCRIPT,
      input: { host: os.hostname() },
    });
    assert.ok(run.result, run.stderr || 'list script wrote no result');
    if (run.result.ok === true) {
      assert.ok(Array.isArray(run.result.shares), 'shares is an array');
      for (const share of run.result.shares as Array<{ name: string; comment: string }>) {
        assert.equal(typeof share.name, 'string');
        assert.equal(typeof share.comment, 'string');
        assert.doesNotMatch(share.name, /[$]$/, 'special and hidden shares stay out of the list');
      }
    } else {
      assertFromWindows(run.result, 'LIST_SHARES_SCRIPT');
    }
    assert.equal(run.result.needsCredentials, false, 'this computer answers to its own user');
  });

  it('CONNECT_SCRIPT reports a share that does not exist', skip, async () => {
    const run = await runPowerShellScript({
      script: CONNECT_SCRIPT,
      input: {
        host: os.hostname(),
        share: '__whaletag_no_such_share__',
        userName: '',
        password: '',
        force: false,
        remember: false,
      },
    });
    assert.ok(run.result, run.stderr || 'connect script wrote no result');
    assertFromWindows(run.result, 'CONNECT_SCRIPT');
    assert.equal(run.result.retried, false);
    assert.equal(run.result.remembered, false);
  });

  /**
   * The UAC prompt cannot be driven from a test, so `Start-Process -Verb
   * RunAs` is swapped for a direct call of the very same encoded guard. What
   * is under test is the guard's decision: `apply.ps1` — here a stand-in that
   * only records that it ran — must run while its hash and its input's still
   * hold, and must not run once either file is not what the launcher hashed.
   */
  const PROMPT_LINE = /Start-Process -FilePath \$exe -ArgumentList[^\n]*\n/;
  const DIRECT_CALL =
    '& $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded\nexit $LASTEXITCODE\n';
  const STAND_IN_APPLY = `[ordered]@{ ok = $true; ran = $true } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8\n`;
  const SWAPPED_MESSAGE =
    'The sharing script or its input changed before it could run; nothing was applied.';

  function runGuard(
    mutate?: (script: string) => string
  ): Promise<{ code: number | null; result: Record<string, unknown> | null }> {
    const work = fs.mkdtempSync(path.join(dir, 'guard-'));
    fs.writeFileSync(path.join(work, 'apply.ps1'), `\uFEFF${STAND_IN_APPLY}`, 'utf8');
    fs.writeFileSync(
      path.join(work, 'input.json'),
      `\uFEFF${JSON.stringify({ folderPath: 'D:\\Docs' })}`,
      'utf8'
    );
    const script = ELEVATE_SCRIPT.replace(PROMPT_LINE, DIRECT_CALL);
    // Never let a change to the launcher turn this test into a real prompt.
    assert.ok(script.includes(DIRECT_CALL) && !script.includes('-Verb RunAs'));
    const mutated = mutate ? mutate(script) : script;
    if (mutate) assert.notEqual(mutated, script, 'the mutation did not apply to the launcher');
    fs.writeFileSync(path.join(work, 'elevate.ps1'), `\uFEFF${mutated}`, 'utf8');
    return new Promise((resolve, reject) => {
      const child = spawn(
        windowsPowerShellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(work, 'elevate.ps1')],
        { windowsHide: true }
      );
      child.stdout.resume();
      child.stderr.resume();
      child.once('error', reject);
      child.once('close', (code) => {
        let result: Record<string, unknown> | null = null;
        try {
          result = JSON.parse(
            fs.readFileSync(path.join(work, 'result.json'), 'utf8').replace(/^\uFEFF/, '')
          );
        } catch {
          result = null;
        }
        fs.rmSync(work, { recursive: true, force: true });
        resolve({ code, result });
      });
    });
  }

  it('ELEVATE_SCRIPT runs the apply script only while both hashes still hold', skip, async () => {
    const intact = await runGuard();
    assert.equal(intact.code, 0);
    assert.equal(
      intact.result?.ran,
      true,
      `nothing changed, so the apply script runs; launcher outcome: ${JSON.stringify(intact)}`
    );

    // "Changed during the prompt" is played by having the launcher hash
    // another file than the one the guard will check.
    const swappedScript = await runGuard((script) =>
      script.replace('Get-Sha256 $applyPath', 'Get-Sha256 $inputPath')
    );
    assert.equal(swappedScript.code, 3);
    assert.equal(swappedScript.result?.ok, false);
    assert.deepEqual(swappedScript.result?.errors, [SWAPPED_MESSAGE]);
    assert.equal(swappedScript.result?.ran, undefined, 'the swapped script must not run');

    const swappedInput = await runGuard((script) =>
      script.replace('Get-Sha256 $inputPath', 'Get-Sha256 $applyPath')
    );
    assert.equal(swappedInput.code, 3);
    assert.equal(swappedInput.result?.ok, false);
    assert.deepEqual(swappedInput.result?.errors, [SWAPPED_MESSAGE]);
    assert.equal(swappedInput.result?.ran, undefined, 'a swapped input must not reach the script');

    // "Get-FileHash cannot be loaded" (a machine whose Windows PowerShell
    // cannot load the built-in module's script functions) is played by
    // shadowing it with a function that throws, on both sides of the guard:
    // .NET alone must then hash alike and let the script run.
    const NO_FILE_HASH = "function Get-FileHash { throw 'not on this machine' }\n";
    const withoutCmdlet = await runGuard(
      (script) =>
        NO_FILE_HASH +
        script.replace('$apply = __APPLY__', () => `${NO_FILE_HASH}$apply = __APPLY__`)
    );
    assert.equal(withoutCmdlet.code, 0, `without Get-FileHash: ${JSON.stringify(withoutCmdlet)}`);
    assert.equal(
      withoutCmdlet.result?.ran,
      true,
      `the .NET fallback must hash alike on both sides: ${JSON.stringify(withoutCmdlet)}`
    );
  });
});
