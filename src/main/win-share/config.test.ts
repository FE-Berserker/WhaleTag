import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Module from 'node:module';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Intended-state persistence for Windows folder sharing: the computer's
 * share users (a pool) and every shared folder with the pool users who may
 * open it. `config.ts` reads `<userData>/win-share.json` through Electron's
 * `app.getPath`, so `electron` is stubbed before the module is imported
 * (same pattern as mcp-config.test.ts).
 */

const TMP_USER_DATA = path.join(
  os.tmpdir(),
  `whaletag-win-share-config-${process.pid}-${Date.now()}`
);
fs.mkdirSync(TMP_USER_DATA, { recursive: true });
const configFile = path.join(TMP_USER_DATA, 'win-share.json');
after(() => {
  fs.rmSync(TMP_USER_DATA, { recursive: true, force: true });
});

const electronStub: any = {
  app: { getPath: () => TMP_USER_DATA },
};
const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

type ConfigModule = typeof import('./config');
let mod: ConfigModule;
before(async () => {
  mod = await import('./config');
});
after(() => {
  (Module as any)._load = originalLoad;
});
beforeEach(() => {
  mod.__resetWinShareConfigForTest();
  fs.rmSync(configFile, { force: true });
});

const EMPTY = { users: [], shares: [] };

describe('normalizeWinShareConfig', () => {
  it('starts from an empty state', () => {
    assert.deepEqual(mod.normalizeWinShareConfig(undefined), EMPTY);
    assert.deepEqual(mod.normalizeWinShareConfig([1, 2]), EMPTY);
    assert.deepEqual(mod.normalizeWinShareConfig('nope'), EMPTY);
    assert.deepEqual(mod.normalizeWinShareConfig({}), EMPTY);
  });

  it('keeps every pool user once, whatever the case, and only well-formed entries', () => {
    assert.deepEqual(
      mod.normalizeWinShareConfig({
        users: [' kim ', { name: 'Bob' }, { name: 'KIM' }, 42, null, { name: 7 }, { name: '  ' }],
      }),
      { users: [{ name: 'kim' }, { name: 'Bob' }], shares: [] }
    );
  });

  it('keeps only the share users who are in the pool, each once with a coerced permission', () => {
    const cfg = mod.normalizeWinShareConfig({
      users: [{ name: 'reader' }, { name: 'writer' }],
      shares: [
        {
          folderPath: ' C:\\Docs ',
          shareName: 'Docs',
          users: [
            { name: 'reader', permission: 'change' },
            { name: 'WRITER', permission: 'Change' },
            { name: 'reader', permission: 'read' },
            { name: 'stranger', permission: 'change' },
            { permission: 'read' },
            'reader',
          ],
        },
      ],
    });
    assert.deepEqual(cfg.users, [{ name: 'reader' }, { name: 'writer' }]);
    assert.deepEqual(cfg.shares, [
      {
        folderPath: 'C:\\Docs',
        shareName: 'Docs',
        users: [
          { name: 'reader', permission: 'change' },
          { name: 'WRITER', permission: 'read' },
        ],
      },
    ]);
  });

  it('drops a folder or a share name that is already taken, and entries without them', () => {
    const cfg = mod.normalizeWinShareConfig({
      users: ['kim'],
      shares: [
        { folderPath: 'C:\\Docs', shareName: 'Docs', users: ['kim'] },
        { folderPath: 'c:\\docs', shareName: 'Again', users: ['kim'] },
        { folderPath: 'C:\\Photos', shareName: 'docs', users: ['kim'] },
        { folderPath: 'C:\\', shareName: '', users: ['kim'] },
        { folderPath: '', shareName: 'Empty', users: ['kim'] },
        { folderPath: 'C:\\Books', shareName: 'Books', users: ['kim'] },
      ],
    });
    assert.deepEqual(
      cfg.shares.map((s: { shareName: string }) => s.shareName),
      ['Docs', 'Books']
    );
  });

  it('never keeps a password', () => {
    const cfg = mod.normalizeWinShareConfig({
      users: [{ name: 'kim', password: 'must-be-dropped' }],
      password: 'must-be-dropped',
      shares: [{ folderPath: 'C:\\Docs', shareName: 'Docs', users: ['kim'] }],
    });
    assert.equal(JSON.stringify(cfg).includes('must-be-dropped'), false);
    assert.deepEqual(cfg.users, [{ name: 'kim' }]);
  });

  it('takes over the earlier layout of one switched-on shared folder', () => {
    const legacy = {
      enabled: true,
      folderPath: 'C:\\Docs',
      shareName: 'Docs',
      users: [
        { name: 'reader', permission: 'change' },
        { name: 'writer', permission: 'read' },
      ],
    };
    assert.deepEqual(mod.normalizeWinShareConfig(legacy), {
      users: [{ name: 'reader' }, { name: 'writer' }],
      shares: [
        {
          folderPath: 'C:\\Docs',
          shareName: 'Docs',
          users: [
            { name: 'reader', permission: 'change' },
            { name: 'writer', permission: 'read' },
          ],
        },
      ],
    });
    // Switched off: nothing was left on Windows, so nothing is taken over.
    assert.deepEqual(mod.normalizeWinShareConfig({ ...legacy, enabled: false }), EMPTY);
    assert.deepEqual(mod.normalizeWinShareConfig({ ...legacy, enabled: 'yes' }), EMPTY);
  });

  it('stops reading the earlier single folder once a share list exists', () => {
    // The names stay the pool; the folder and its switch are not looked at.
    assert.deepEqual(
      mod.normalizeWinShareConfig({
        enabled: true,
        folderPath: 'C:\\Docs',
        shareName: 'Docs',
        users: ['kim'],
        shares: [],
      }),
      { users: [{ name: 'kim' }], shares: [] }
    );
    assert.deepEqual(
      mod.normalizeWinShareConfig({
        enabled: true,
        folderPath: 'C:\\Docs',
        shareName: 'Docs',
        users: [
          { name: 'kim', permission: 'change' },
          { name: 'bob', permission: 'read' },
        ],
        shares: [{ folderPath: 'C:\\Photos', shareName: 'Photos', users: ['bob'] }],
      }),
      {
       users: [{ name: 'kim' }, { name: 'bob' }],
       shares: [{ folderPath: 'C:\\Photos', shareName: 'Photos', users: [{ name: 'bob', permission: 'read' }] }],
     }
   );
 });

  it('keeps the keep-awake switch only when it is written as true', () => {
    const on = { users: ['kim'], shares: [], keepAwake: true };
    assert.deepEqual(mod.normalizeWinShareConfig(on), {
      users: [{ name: 'kim' }],
      shares: [],
      keepAwake: true,
    });
    // Absent, false or anything but the boolean: off, and the key is not
    // there — a file from before the switch existed reads the same as ever.
    assert.deepEqual(mod.normalizeWinShareConfig({ ...on, keepAwake: false }), {
      users: [{ name: 'kim' }],
      shares: [],
    });
    assert.deepEqual(mod.normalizeWinShareConfig({ ...on, keepAwake: 'yes' }), {
      users: [{ name: 'kim' }],
      shares: [],
    });
    // The earlier single-folder layout carries it too.
    assert.deepEqual(
      mod.normalizeWinShareConfig({
        enabled: true,
        folderPath: 'C:\\Docs',
        shareName: 'Docs',
        users: ['kim'],
        keepAwake: true,
      }).keepAwake,
      true
    );
  });
});

describe('win-share config persistence', () => {
  const next = () => ({
    users: [{ name: 'reader' }, { name: 'writer' }],
    shares: [
      { folderPath: 'C:\\Docs', shareName: 'Docs', users: [{ name: 'reader', permission: 'read' as const }] },
      {
        folderPath: 'C:\\Photos',
        shareName: 'Photos',
        users: [{ name: 'writer', permission: 'change' as const }],
      },
    ],
  });

  it('saves atomically without a password and reloads it after a cache reset', async () => {
    const saved = await mod.saveWinShareConfig({
      ...next(),
      users: [{ name: 'reader', password: 'never-on-disk' }, { name: 'writer' }],
    } as never);
    assert.deepEqual(saved, next());

    const onDisk = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.deepEqual(onDisk, next());
    assert.equal(fs.readFileSync(configFile, 'utf8').includes('never-on-disk'), false);
    assert.deepEqual(fs.readdirSync(TMP_USER_DATA), ['win-share.json']);

    mod.__resetWinShareConfigForTest();
    assert.deepEqual(mod.getWinShareConfig(), next());
  });

  it('hands out copies so a caller cannot mutate the cached state', async () => {
    await mod.saveWinShareConfig(next());
    const a = mod.getWinShareConfig();
    a.users.push({ name: 'intruder' });
    a.shares[0].users.push({ name: 'intruder', permission: 'change' });
    a.shares.push({ folderPath: 'C:\\', shareName: 'everything', users: [] });
    const b = mod.getWinShareConfig();
    assert.deepEqual(b, next());
  });

  it('round-trips the keep-awake switch, and leaves it out when off', async () => {
    await mod.saveWinShareConfig({ ...next(), keepAwake: true });
    assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).keepAwake, true);
    mod.__resetWinShareConfigForTest();
    assert.equal(mod.getWinShareConfig().keepAwake, true);

    await mod.saveWinShareConfig({ ...next(), keepAwake: false });
    assert.equal('keepAwake' in JSON.parse(fs.readFileSync(configFile, 'utf8')), false);
    mod.__resetWinShareConfigForTest();
    assert.equal('keepAwake' in mod.getWinShareConfig(), false);
  });

  it('falls back to defaults on a corrupt file and leaves it untouched', () => {
    fs.writeFileSync(configFile, '{ not json', 'utf8');
    assert.deepEqual(mod.getWinShareConfig(), EMPTY);
    assert.equal(fs.readFileSync(configFile, 'utf8'), '{ not json');
  });

  it('falls back to defaults when the file is not a JSON object', () => {
    fs.writeFileSync(configFile, '[1, 2]', 'utf8');
    assert.deepEqual(mod.getWinShareConfig(), EMPTY);
    assert.equal(fs.readFileSync(configFile, 'utf8'), '[1, 2]');
  });
});
