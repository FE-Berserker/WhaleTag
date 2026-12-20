import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs, { promises as fsp } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  assertLexicallyWithinAllowedRoot,
  assertNotLocationRoot,
  assertWithinAllowedRoot,
  assertWritable,
  assertWritableResolved,
  getRawAllowedRoots,
  isConfiguredRoot,
  isNetworkOrDevicePath,
  isProtectedDir,
  isReadOnlyPath,
  setAllowedRoots,
  setProtectedDirs,
  setReadOnlyRoots,
} from './allowed-roots';
import { CASE_INSENSITIVE_FS } from './path-fold';

/** Per-test scratch directory under the OS temp root. */
async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'whale-allowed-roots-'));
}

const execFileAsync = promisify(execFile);

/**
 * The 8.3 short spelling of an existing folder (`C:\Users\RUNNER~1\...`), or
 * null when this is not Windows or the volume keeps no short names.
 */
async function shortSpelling(dir: string): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  // Verbatim arguments: Node must not re-quote the `for` command.
  const { stdout } = await execFileAsync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], {
    windowsVerbatimArguments: true,
  });
  const short = stdout.trim();
  return short && short.toLowerCase() !== dir.toLowerCase() ? short : null;
}

/**
 * Helper: create a directory symlink, skipping the test on Windows if the
 * process lacks symlink privilege (developer mode / admin).
 */
async function trySymlink(
  target: string,
  linkPath: string
): Promise<boolean> {
  try {
    await fsp.symlink(target, linkPath, 'dir');
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw e;
  }
}

describe('isNetworkOrDevicePath', () => {
  it('flags UNC, WebDAV-redirector and device-namespace spellings on Windows', (t) => {
    if (process.platform !== 'win32') {
      t.skip('UNC and device paths are a Windows-only concern');
      return;
    }
    for (const flagged of [
      '\\\\server\\share',
      '\\\\server\\share\\sub\\dir',
      '\\\\server@8080\\share', // WebDAV redirector, arbitrary host:port
      '\\\\server@SSL\\share',
      '\\\\?\\C:\\data', // Win32 device namespace
      '\\\\.\\PIPE\\name',
      '//server/share', // forward-slash spelling
      '//?/C:/data',
      '//./pipe/name',
      '\\\\server\\share\\..\\..\\other', // `..` is collapsed first
    ]) {
      assert.equal(isNetworkOrDevicePath(flagged), true, flagged);
    }
    for (const plain of [
      'C:\\data',
      'C:\\data\\sub',
      '\\rooted-on-current-drive',
      '/forward/slashes',
      'relative\\path',
      '',
    ]) {
      assert.equal(isNetworkOrDevicePath(plain), false, plain);
    }
    // A malformed payload is treated like the risky kind: nothing may be
    // touched for it.
    assert.equal(isNetworkOrDevicePath(undefined as unknown as string), true);
  });

  it('is never true off Windows', (t) => {
    if (process.platform === 'win32') {
      t.skip('only POSIX spellings are exercised here');
      return;
    }
    assert.equal(isNetworkOrDevicePath('//server/share'), false);
    assert.equal(isNetworkOrDevicePath('/data'), false);
  });
});

describe('protected app data folder', () => {
  it('refuses its paths even when a location contains it, by plain spelling or through a link', async () => {
    const outer = await tmpDir();
    const data = path.join(outer, 'WhaleTag');
    try {
      await fsp.mkdir(path.join(data, 'persist'), { recursive: true });
      await fsp.writeFile(path.join(data, 'known-roots.json'), '{}', 'utf8');
      await fsp.writeFile(path.join(outer, 'notes.txt'), 'user data', 'utf8');
      setAllowedRoots([outer]);

      // Nothing protected yet: the folder is just part of the location.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(data, 'known-roots.json')));

      setProtectedDirs([data]);
      assert.throws(() => assertWithinAllowedRoot(data), /own data folder/);
      assert.throws(
        () => assertWithinAllowedRoot(path.join(data, 'persist', 'store.json')),
        /own data folder/
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(data, 'approved-command-templates.json')),
        /own data folder/
      );
      // The filesystem-free gate refuses too (whale-file://, shell reveal).
      assert.throws(
        () => assertLexicallyWithinAllowedRoot(path.join(data, 'known-roots.json')),
        /own data folder/
      );
      // Case-insensitive spelling on Windows/macOS.
      if (CASE_INSENSITIVE_FS) {
        assert.throws(
          () => assertWithinAllowedRoot(path.join(outer, 'whaletag', 'known-roots.json')),
          /own data folder/
        );
      }
      // The rest of the location is untouched, and a sibling with a shared
      // prefix is not swept up by the string comparison.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(outer, 'notes.txt')));
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(outer, 'WhaleTag-old', 'x.json'))
      );

      // A link inside the location that leads into the data folder (a
      // junction on Windows: creatable without the symlink privilege).
      const link = path.join(outer, 'shortcut');
      await fsp.symlink(data, link, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(
        () => assertWithinAllowedRoot(path.join(link, 'known-roots.json')),
        /own data folder/
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(link, 'not-yet-written.json')),
        /own data folder/,
        'a path that does not exist yet resolves through the link'
      );
    } finally {
      setProtectedDirs([]);
      setAllowedRoots([]);
      await fsp.rm(outer, { recursive: true, force: true });
    }
  });

  it('refuses the folder by either spelling: an 8.3 short name and the long name are one folder', async (t) => {
    const outer = await tmpDir();
    const data = path.join(outer, 'WhaleTag');
    try {
      await fsp.mkdir(data);
      const short = await shortSpelling(data);
      if (short === null) {
        t.skip('this volume keeps no 8.3 short names');
        return;
      }
      // The canonical spelling — what a native realpath reports. (`data`
      // itself may already be spelled through a short-named parent, as on a
      // GitHub Windows runner.)
      const long = fs.realpathSync.native(data);
      assert.equal(fs.realpathSync.native(short).toLowerCase(), long.toLowerCase());

      // Registered by its short name (the spelling os.tmpdir() has on a
      // GitHub Windows runner): the filesystem-free gate still knows the
      // spelling it was given…
      setProtectedDirs([short]);
      assert.equal(isProtectedDir(short), true);
      // …and a guard asking with the long name — the way folder sharing does
      // after resolving a folder with native realpath — recognises it too.
      assert.equal(
        isProtectedDir(path.join(long, 'known-roots.json')),
        true,
        'asked with the long name, the way a native realpath reports it'
      );

      // Registered by its long name.
      setProtectedDirs([long]);
      assert.equal(isProtectedDir(long), true);
      assert.equal(isProtectedDir(path.join(long, 'known-roots.json')), true);
    } finally {
      setProtectedDirs([]);
      await fsp.rm(outer, { recursive: true, force: true });
    }
  });

  it('refuses nothing once the protected list is cleared', async () => {
    const outer = await tmpDir();
    const data = path.join(outer, 'data');
    try {
      await fsp.mkdir(data);
      setAllowedRoots([outer]);
      setProtectedDirs([data]);
      assert.throws(() => assertWithinAllowedRoot(data), /own data folder/);
      setProtectedDirs([]);
      assert.doesNotThrow(() => assertWithinAllowedRoot(data));
    } finally {
      setProtectedDirs([]);
      setAllowedRoots([]);
      await fsp.rm(outer, { recursive: true, force: true });
    }
  });
});

describe('allowed roots guard', () => {
  it('refuses all writes when no roots are configured', () => {
    setAllowedRoots([]);
    assert.throws(
      () => assertWithinAllowedRoot('/some/path'),
      /Refused: no configured locations/
    );
  });

  it('allows paths inside a configured root', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.doesNotThrow(() => assertWithinAllowedRoot(dir));
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'child.txt')));
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(dir, 'nested', 'deep.txt'))
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('allows descendants when the configured root is a filesystem root', () => {
    const root = path.parse(process.cwd()).root;
    try {
      setAllowedRoots([root]);
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(root, 'whale-root-guard', 'child.txt'))
      );
    } finally {
      setAllowedRoots([]);
    }
  });

  it('refuses paths outside all configured roots', async () => {
    const dir = await tmpDir();
    const other = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.throws(
        () => assertWithinAllowedRoot(other),
        /Refused: path is outside/
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(other, 'child.txt')),
        /Refused: path is outside/
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(other, { recursive: true, force: true });
    }
  });

  it('refuses an out-of-root target WITHOUT touching the filesystem (UNC / NTLM leak guard)', async () => {
    // `realpathSync` on an attacker-supplied `\\host\share\x` makes the main
    // process open an SMB session (Windows authenticates automatically). The
    // lexical gate must refuse every non-root path before that call happens.
    const dir = await tmpDir();
    const sibling = `${dir}-sibling`;
    const originalRealpath = fs.realpathSync;
    let realpathCalls = 0;
    const counting = (...args: unknown[]): string => {
      realpathCalls += 1;
      return (originalRealpath as (...a: unknown[]) => string)(...args);
    };
    try {
      setAllowedRoots([dir]);
      setReadOnlyRoots([dir]);
      fs.realpathSync = counting as typeof fs.realpathSync;

      const unc = process.platform === 'win32' ? '\\\\attacker.example\\s\\x' : '//attacker.example/s/x';
      const outside = [
        unc,
        sibling,
        path.join(sibling, 'child.txt'),
        path.join(dir, '..', 'elsewhere', 'x.txt'),
        'relative/entry.txt',
      ];
      for (const target of outside) {
        assert.throws(
          () => assertWithinAllowedRoot(target),
          /Refused: path is outside any configured location/,
          `expected refusal for ${target}`
        );
        assert.throws(
          () => assertLexicallyWithinAllowedRoot(target),
          /Refused: path is outside any configured location/,
          `expected lexical refusal for ${target}`
        );
        assert.equal(isConfiguredRoot(target), false, `isConfiguredRoot(${target})`);
        assert.equal(isReadOnlyPath(target), false, `isReadOnlyPath(${target})`);
      }
      assert.equal(
        realpathCalls,
        0,
        'realpathSync must never run for a path that is not lexically under a root'
      );

      // In-root targets still go through the realpath stage (symlink escapes).
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'child.txt')));
      assert.ok(realpathCalls >= 1, 'in-root target is resolved through realpathSync');
      assert.equal(isReadOnlyPath(path.join(dir, 'child.txt')), true);

      // Refuse-all default is unchanged for the lexical stage.
      setAllowedRoots([]);
      assert.throws(
        () => assertLexicallyWithinAllowedRoot(path.join(dir, 'x')),
        /Refused: no configured locations/
      );
    } finally {
      fs.realpathSync = originalRealpath;
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('honors filesystem case-sensitivity (fold on win/mac, exact on linux)', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      const upper = dir.toUpperCase();
      if (CASE_INSENSITIVE_FS) {
        // Windows/macOS: /TMP/... is the same dir as the registered /tmp/...
        assert.doesNotThrow(() => assertWithinAllowedRoot(upper));
      } else {
        // Linux/ext4: /TMP/... is a DIFFERENT path than registered /tmp/... —
        // folding them together would let a case-colliding sibling slip in.
        assert.throws(() => assertWithinAllowedRoot(upper), /Refused/);
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a display-correct raw snapshot for late MCP subscribers', () => {
    const roots = [path.join('C:', 'MixedCase', 'Location')];
    setAllowedRoots(roots);
    assert.deepEqual(getRawAllowedRoots(), roots);
    const copy = getRawAllowedRoots();
    copy.push('mutated');
    assert.deepEqual(getRawAllowedRoots(), roots, 'callers cannot mutate module state');
    setAllowedRoots([]);
  });

  it('replaces previous roots when set again', async () => {
    const dir1 = await tmpDir();
    const dir2 = await tmpDir();
    try {
      setAllowedRoots([dir1]);
      assert.doesNotThrow(() => assertWithinAllowedRoot(dir1));
      assert.throws(() => assertWithinAllowedRoot(dir2));

      setAllowedRoots([dir2]);
      assert.doesNotThrow(() => assertWithinAllowedRoot(dir2));
      assert.throws(() => assertWithinAllowedRoot(dir1));
    } finally {
      await fsp.rm(dir1, { recursive: true, force: true });
      await fsp.rm(dir2, { recursive: true, force: true });
    }
  });

  it('rejects writes through a symlink that escapes the root', async () => {
    const dir = await tmpDir();
    const outside = await tmpDir();
    try {
      const link = path.join(dir, 'escape');
      if (!(await trySymlink(outside, link))) return; // Windows privilege skip

      setAllowedRoots([dir]);
      assert.throws(
        () => assertWithinAllowedRoot(path.join(link, 'file.txt')),
        /Refused: path is outside/
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('allows writes to a symlink that stays inside the root', async () => {
    const dir = await tmpDir();
    try {
      const realDir = path.join(dir, 'real');
      const link = path.join(dir, 'link');
      await fsp.mkdir(realDir);
      if (!(await trySymlink(realDir, link))) return; // Windows privilege skip

      setAllowedRoots([dir]);
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(link, 'file.txt'))
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('allows non-existent targets whose resolved parent is inside the root', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(dir, 'new', 'file.txt'))
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects non-existent targets whose resolved parent escapes the root', async () => {
    const dir = await tmpDir();
    const outside = await tmpDir();
    try {
      const link = path.join(dir, 'escape');
      if (!(await trySymlink(outside, link))) return; // Windows privilege skip

      setAllowedRoots([dir]);
      assert.throws(
        () => assertWithinAllowedRoot(path.join(link, 'new', 'file.txt')),
        /Refused: path is outside/
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('isConfiguredRoot', () => {
  it('is false when no roots are configured (refuse-all default)', () => {
    setAllowedRoots([]);
    assert.equal(isConfiguredRoot('/some/path'), false);
  });

  it('matches the root itself but not entries inside it', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.equal(isConfiguredRoot(dir), true);
      assert.equal(isConfiguredRoot(path.join(dir, 'file.txt')), false);
      assert.equal(isConfiguredRoot(path.join(dir, 'nested', 'deep.txt')), false);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('normalizes trailing separators and relative segments', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.equal(isConfiguredRoot(`${dir}${path.sep}`), true);
      assert.equal(isConfiguredRoot(path.join(dir, '.', '')), true);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('reports a path outside every root as not a root', async () => {
    const dir = await tmpDir();
    const other = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.equal(isConfiguredRoot(other), false);
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(other, { recursive: true, force: true });
    }
  });
});

describe('assertNotLocationRoot', () => {
  it('refuses the configured root itself', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.throws(() => assertNotLocationRoot(dir), /configured location root/);
      // Trailing separator / `./` spellings must be caught too — the guard is
      // what stops delete/move/copy of a whole workspace, and the renderer
      // builds these paths by joining user-visible segments.
      assert.throws(
        () => assertNotLocationRoot(`${dir}${path.sep}`),
        /configured location root/
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('allows entries inside a root', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      assert.doesNotThrow(() => assertNotLocationRoot(path.join(dir, 'file.txt')));
      assert.doesNotThrow(() =>
        assertNotLocationRoot(path.join(dir, 'nested', 'deep.txt'))
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('allows everything when no roots are configured (the within-root check rejects)', async () => {
    setAllowedRoots([]);
    // No locations configured is a "nothing is inside" state: this guard only
    // answers the root question, and assertWithinAllowedRoot is what refuses.
    assert.doesNotThrow(() => assertNotLocationRoot('/anywhere/file.txt'));
  });
});

describe('read-only locations', () => {
  it('refuses writes inside a read-only root, including the root itself', async () => {
    const locked = await tmpDir();
    const writable = await tmpDir();
    try {
      setAllowedRoots([locked, writable]);
      setReadOnlyRoots([locked]);
      assert.equal(isReadOnlyPath(locked), true);
      assert.equal(isReadOnlyPath(path.join(locked, 'file.txt')), true);
      assert.equal(isReadOnlyPath(path.join(writable, 'file.txt')), false);
      assert.throws(
        () => assertWritable(path.join(locked, 'file.txt')),
        /read-only/
      );
      assert.throws(() => assertWritable(locked), /read-only/);
      assert.throws(
        () => assertWritable(path.join(locked, 'nested', 'deep.txt')),
        /read-only/
      );
      assert.doesNotThrow(() => assertWritable(path.join(writable, 'file.txt')));
    } finally {
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(locked, { recursive: true, force: true });
      await fsp.rm(writable, { recursive: true, force: true });
    }
  });

  it('refuses a path under a read-only location even when another root contains it', async () => {
    const outer = await tmpDir();
    const inner = path.join(outer, 'locked');
    try {
      await fsp.mkdir(inner);
      // A read-only location nested inside a writable one: the containment
      // check must refuse, not pick the first matching root.
      setAllowedRoots([outer, inner]);
      setReadOnlyRoots([inner]);
      assert.throws(
        () => assertWritable(path.join(inner, 'file.txt')),
        /read-only/
      );
      assert.doesNotThrow(() => assertWritable(path.join(outer, 'other.txt')));
    } finally {
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(outer, { recursive: true, force: true });
    }
  });

  it('allows writes once the location is no longer read-only', async () => {
    const dir = await tmpDir();
    try {
      setAllowedRoots([dir]);
      setReadOnlyRoots([dir]);
      assert.throws(() => assertWritable(path.join(dir, 'a.txt')), /read-only/);
      setReadOnlyRoots([]);
      assert.doesNotThrow(() => assertWritable(path.join(dir, 'a.txt')));
    } finally {
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a link in a writable location that leads into a read-only one', async () => {
    // The delete / move / copy targets here are spelled inside a WRITABLE
    // location; only the disk knows they land in the read-only one. The guard
    // resolves every in-location path before it answers, existing or not.
    const writable = await tmpDir();
    const locked = await tmpDir();
    try {
      await fsp.mkdir(path.join(locked, 'sub'));
      const link = path.join(writable, 'shortcut');
      await fsp.symlink(locked, link, process.platform === 'win32' ? 'junction' : 'dir');
      setAllowedRoots([writable, locked]);
      setReadOnlyRoots([locked]);

      const throughTheLink = [
        path.join(link, 'sub', 'victim.txt'),
        path.join(link, 'note.txt'),
        path.join(link, 'new', 'note.txt'),
        link,
      ];
      for (const target of throughTheLink) {
        assert.equal(isReadOnlyPath(target), true, `isReadOnlyPath(${target})`);
        assert.throws(() => assertWritable(target), /read-only/, target);
      }
      assert.doesNotThrow(() => assertWritable(path.join(writable, 'note.txt')));
    } finally {
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(writable, { recursive: true, force: true });
      await fsp.rm(locked, { recursive: true, force: true });
    }
  });

  it('assertWritableResolved refuses a path outside every location that leads into a read-only one', async () => {
    // A "Save image as…" target folder is not a location, so isReadOnlyPath
    // never looks at it (see the UNC guard test above). The resolved check is
    // for that path alone: it follows a junction and still enforces the mark.
    const locked = await tmpDir();
    const picked = await tmpDir();
    const open = await tmpDir();
    try {
      const toLocked = path.join(picked, 'to-locked');
      const toOpen = path.join(picked, 'to-open');
      await fsp.symlink(locked, toLocked, process.platform === 'win32' ? 'junction' : 'dir');
      await fsp.symlink(open, toOpen, process.platform === 'win32' ? 'junction' : 'dir');
      setAllowedRoots([locked]);
      setReadOnlyRoots([locked]);

      assert.equal(isReadOnlyPath(path.join(toLocked, 'out.png')), false);
      assert.equal(isReadOnlyPath(picked), false);
      assert.throws(() => assertWritableResolved(path.join(toLocked, 'out.png')), /read-only/);
      assert.throws(() => assertWritableResolved(toLocked), /read-only/);
      assert.doesNotThrow(() => assertWritableResolved(path.join(picked, 'out.png')));
      assert.doesNotThrow(() => assertWritableResolved(path.join(toOpen, 'out.png')));
    } finally {
      setAllowedRoots([]);
      setReadOnlyRoots([]);
      await fsp.rm(path.join(picked, 'to-locked'), { force: true });
      await fsp.rm(path.join(picked, 'to-open'), { force: true });
      await fsp.rm(picked, { recursive: true, force: true });
      await fsp.rm(open, { recursive: true, force: true });
      await fsp.rm(locked, { recursive: true, force: true });
    }
  });

  it('assertWritableResolved has nothing to refuse while no location is read-only', () => {
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    assert.doesNotThrow(() =>
      assertWritableResolved(path.join(os.tmpdir(), 'not-a-location', 'out.png'))
    );
  });
});

describe('directory realpath cache', () => {
  it('resolves a folder once for every file it holds, instead of once per file', async () => {
    const dir = await tmpDir();
    const sub = path.join(dir, 'photos');
    const originalRealpath = fs.realpathSync;
    let realpathCalls = 0;
    const counting = (...args: unknown[]): string => {
      realpathCalls += 1;
      return (originalRealpath as (...a: unknown[]) => string)(...args);
    };
    try {
      await fsp.mkdir(sub);
      for (const name of ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']) {
        await fsp.writeFile(path.join(sub, name), 'x', 'utf8');
      }
      setAllowedRoots([dir]);
      fs.realpathSync = counting as typeof fs.realpathSync;

      for (const name of ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']) {
        assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(sub, name)));
      }
      // One resolve for `sub` itself; the four files rode on it.
      assert.equal(realpathCalls, 1, 'realpathSync runs once per directory, not per file');
      // A file that does not exist yet resolves through the same folder.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(sub, 'new.jpg')));
      assert.equal(realpathCalls, 1);
      // A plain file in the location root resolves that folder too.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'root.txt')));
      assert.equal(realpathCalls, 2);
    } finally {
      fs.realpathSync = originalRealpath;
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('forgets a cached folder as soon as it is replaced by an escaping link', async () => {
    const dir = await tmpDir();
    const outside = await tmpDir();
    const sub = path.join(dir, 'photos');
    try {
      await fsp.mkdir(sub);
      await fsp.writeFile(path.join(sub, 'a.jpg'), 'x', 'utf8');
      setAllowedRoots([dir]);
      // Warm the cache for `sub`.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(sub, 'a.jpg')));

      // Swap the real folder for a junction to somewhere outside the
      // location (a junction needs no symlink privilege on Windows).
      await fsp.rm(sub, { recursive: true, force: true });
      await fsp.symlink(
        outside,
        sub,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(sub, 'a.jpg')),
        /Refused: path is outside/,
        'the swapped link must not be served from the cache'
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(sub, 'new.jpg')),
        /Refused: path is outside/,
        'a not-yet-existing file through the swapped link is refused too'
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('notices a link swapped in ABOVE the cached folder', async () => {
    const dir = await tmpDir();
    const outside = await tmpDir();
    const branch = path.join(dir, 'branch');
    const sub = path.join(branch, 'photos');
    try {
      await fsp.mkdir(sub, { recursive: true });
      await fsp.writeFile(path.join(sub, 'a.jpg'), 'x', 'utf8');
      setAllowedRoots([dir]);
      // Warm the cache for both `branch` and `branch/photos`.
      assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(sub, 'a.jpg')));

      // Replace the whole branch with a link out of the location; the
      // leaf folder's own stat now reports the outside folder's identity.
      await fsp.rm(branch, { recursive: true, force: true });
      await fsp.mkdir(outside, { recursive: true });
      await fsp.mkdir(path.join(outside, 'photos'), { recursive: true });
      await fsp.writeFile(path.join(outside, 'photos', 'a.jpg'), 'x', 'utf8');
      await fsp.symlink(
        outside,
        branch,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      assert.throws(
        () => assertWithinAllowedRoot(path.join(sub, 'a.jpg')),
        /Refused: path is outside/,
        'the ancestor swap changes the leaf folder identity, so the cache misses'
      );
    } finally {
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('is dropped whenever the locations, read-only set or protected folders change', async () => {
    const dir = await tmpDir();
    try {
      await fsp.writeFile(path.join(dir, 'a.jpg'), 'x', 'utf8');
      setAllowedRoots([dir]);
      const originalRealpath = fs.realpathSync;
      let realpathCalls = 0;
      const counting = (...args: unknown[]): string => {
        realpathCalls += 1;
        return (originalRealpath as (...a: unknown[]) => string)(...args);
      };
      try {
        fs.realpathSync = counting as typeof fs.realpathSync;
        assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'a.jpg')));
        assert.equal(realpathCalls, 1);
        assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'a.jpg')));
        assert.equal(realpathCalls, 1, 'second ask is served from the cache');
        // (setProtectedDirs resolves the folders it registers itself, so
        // the counter is read relative to that call.)
        setProtectedDirs([path.join(dir, 'elsewhere')]);
        const before = realpathCalls;
        assert.doesNotThrow(() => assertWithinAllowedRoot(path.join(dir, 'a.jpg')));
        assert.equal(realpathCalls - before, 1, 'changing the protected folders drops the cache');
      } finally {
        fs.realpathSync = originalRealpath;
      }
    } finally {
      setProtectedDirs([]);
      setAllowedRoots([]);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
