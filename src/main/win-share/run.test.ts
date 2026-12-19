/**
 * The PowerShell session (docs/22 §3.6) against the real Windows PowerShell.
 * Only the non-elevated path goes through it; the elevated one (UAC) is not
 * exercised here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { runPowerShellScript, sessionPidForTests, stopPowerShellSession } from './run';

const skip = process.platform !== 'win32' ? { skip: 'Windows only' } : {};

/** Writes the host's PID and whether the probe type is loaded to result.json. */
const PID_SCRIPT = String.raw`$result = [ordered]@{ ok = $true; pid = $PID; loaded = [bool]('WhaleSessionProbe' -as [type]) }
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8`;

const LOAD_SCRIPT = String.raw`Add-Type -TypeDefinition 'public static class WhaleSessionProbe { }'
${PID_SCRIPT}`;

function pidOf(result: Record<string, unknown> | null): number {
  assert.ok(result, 'the script wrote result.json');
  return Number(result.pid);
}

describe('runPowerShellScript session', () => {
  it('runs non-elevated scripts in one host and keeps what a script loaded', skip, async () => {
    stopPowerShellSession();
    const first = await runPowerShellScript({ script: LOAD_SCRIPT, input: {} });
    const second = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    assert.equal(first.timedOut, false);
    assert.equal(second.timedOut, false);
    assert.equal(pidOf(first.result), pidOf(second.result));
    assert.equal(sessionPidForTests(), pidOf(second.result));
    assert.equal(first.result?.loaded, true, 'the first script loaded the type itself');
    assert.equal(second.result?.loaded, true, 'the type of the first script is still there');
    stopPowerShellSession();
  });

  it('answers a script that throws, and keeps the host for the next one', skip, async () => {
    stopPowerShellSession();
    const throwing = String.raw`throw 'whale session probe failure'
`;
    const failed = await runPowerShellScript({ script: throwing, input: {} });
    assert.equal(failed.result, null);
    assert.equal(failed.timedOut, false);
    assert.match(failed.stderr, /whale session probe failure/);
    const next = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    assert.equal(pidOf(next.result), sessionPidForTests());
    assert.equal(next.result?.loaded, false, 'a new host starts empty');
    stopPowerShellSession();
  });

  it('reports a hanging script as timed out and replaces the host', skip, async () => {
    stopPowerShellSession();
    const before = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    const hanging = String.raw`Start-Sleep -Seconds 30
`;
    const timedOut = await runPowerShellScript({ script: hanging, input: {}, timeoutMs: 1_000 });
    assert.equal(timedOut.timedOut, true);
    assert.equal(timedOut.result, null);
    assert.equal(sessionPidForTests(), null, 'the host that hung is gone');
    const after = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    assert.notEqual(pidOf(after.result), pidOf(before.result));
    assert.equal(after.result?.loaded, false, 'a new host starts empty');
    stopPowerShellSession();
  });

  it('ends the host on request, and the next run starts a new one', skip, async () => {
    stopPowerShellSession();
    const first = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    const pid = pidOf(first.result);
    stopPowerShellSession();
    assert.equal(sessionPidForTests(), null);
    const second = await runPowerShellScript({ script: PID_SCRIPT, input: {} });
    assert.notEqual(pidOf(second.result), pid);
    stopPowerShellSession();
  });
});
