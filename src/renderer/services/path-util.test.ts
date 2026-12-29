import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  basename,
  joinPath,
  pathSegments,
  isCaseInsensitivePlatform,
  isSameOrDescendant,
  CASE_INSENSITIVE_FS,
  parentDir,
  relativeParentPath,
} from './path-util';

describe('renderer path-util', () => {
  describe('relativeParentPath', () => {
    it('shows a relative parent for files in the current folder and its descendants', () => {
      assert.equal(relativeParentPath('/work/', '/work/file.txt'), '.');
      assert.equal(relativeParentPath('/', '/file.txt'), '.');
      assert.equal(relativeParentPath('/work', '/work/甲/定稿/photo.jpg'), '甲/定稿');
      assert.equal(relativeParentPath('/', '/work/甲/photo.jpg'), 'work/甲');
      assert.equal(relativeParentPath('C:\\', 'C:\\work/甲/photo.jpg'), 'work/甲');
      assert.equal(relativeParentPath('\\\\nas\\share\\', '//nas/share/a/file.txt'), 'a');
    });

    it('keeps index paths relative and does not strip the wrong root', () => {
      assert.equal(relativeParentPath('/work', 'file.txt'), '.');
      assert.equal(relativeParentPath('C:\\work', '甲\\docs/photo.jpg'), '甲/docs');
      assert.equal(relativeParentPath('/work', '/work-old/d/file'), '/work-old/d');
      assert.equal(relativeParentPath('D:\\work', 'C:\\work\\file'), 'C:\\work');
      assert.equal(relativeParentPath('/Photos', '/photos/a/item'), CASE_INSENSITIVE_FS ? 'a' : '/photos/a');
    });
  });

  describe('basename', () => {
    it('returns the final segment', () => {
      assert.equal(basename('/foo/bar/baz.txt'), 'baz.txt');
      assert.equal(basename('C:\\foo\\bar'), 'bar');
    });

    it('returns empty for empty or root paths', () => {
      assert.equal(basename(''), '');
      assert.equal(basename('/'), '');
    });
  });

  describe('joinPath', () => {
    it('joins POSIX paths', () => {
      assert.equal(joinPath('/foo', 'bar'), '/foo/bar');
      assert.equal(joinPath('/foo/', 'bar'), '/foo/bar');
      assert.equal(joinPath('/foo', '/bar'), '/foo/bar');
    });

    it('joins Windows paths', () => {
      assert.equal(joinPath('C:\\foo', 'bar'), 'C:\\foo\\bar');
      assert.equal(joinPath('C:\\foo\\', 'bar'), 'C:\\foo\\bar');
      assert.equal(joinPath('C:\\foo', '\\bar'), 'C:\\foo\\bar');
    });

    it('preserves the separator style of the base', () => {
      assert.equal(joinPath('C:\\foo', 'bar/baz'), 'C:\\foo\\bar\\baz');
      assert.equal(joinPath('/foo', 'bar\\baz'), '/foo/bar/baz');
    });
  });

  describe('pathSegments', () => {
    it('splits absolute paths', () => {
      assert.deepEqual(pathSegments('/foo/bar/baz'), ['foo', 'bar', 'baz']);
      assert.deepEqual(pathSegments('C:\\foo\\bar'), ['C:', 'foo', 'bar']);
    });

    it('drops empty segments', () => {
      assert.deepEqual(pathSegments('/foo//bar/'), ['foo', 'bar']);
    });
  });

  describe('isSameOrDescendant', () => {
    it('returns true for identical paths', () => {
      assert.ok(isSameOrDescendant('/foo/bar', '/foo/bar'));
      assert.ok(isSameOrDescendant('C:\\foo\\bar', 'C:\\foo\\bar'));
    });

    it('returns true for descendants', () => {
      assert.ok(isSameOrDescendant('/foo/bar', '/foo/bar/baz'));
      assert.ok(isSameOrDescendant('/foo/bar', '/foo/bar/baz/qux'));
    });

    it('returns false for siblings, parents, or unrelated paths', () => {
      assert.ok(!isSameOrDescendant('/foo/bar', '/foo/baz'));
      assert.ok(!isSameOrDescendant('/foo/bar', '/foo'));
      assert.ok(!isSameOrDescendant('/foo/bar', '/'));
      assert.ok(!isSameOrDescendant('/foo/bar', '/qux/bar'));
    });

    it('does not match partial segment names', () => {
      assert.ok(!isSameOrDescendant('/foo/bar', '/foo/bartender'));
    });

    it('handles filesystem roots and still enforces segment boundaries', () => {
      assert.ok(isSameOrDescendant('/', '/foo/bar'));
      assert.ok(isSameOrDescendant('C:\\', 'C:\\foo\\bar'));
      assert.ok(!isSameOrDescendant('/foo/bar', '/foo/bartender'));
    });

    it('handles mixed separators', () => {
      assert.ok(isSameOrDescendant('C:/foo/bar', 'C:\\foo\\bar\\baz'));
      assert.ok(isSameOrDescendant('/foo/bar', '\\foo\\bar\\baz'));
    });

    it('ignores repeated trailing separators on both sides', () => {
      // A watcher or breadcrumb path can arrive with stray separators. The
      // shared implementation strips all of them, exactly like the main
      // process guard.
      assert.ok(isSameOrDescendant('/Data//', '/Data/x'));
      assert.ok(isSameOrDescendant('/Data', '/Data/x//'));
      assert.ok(!isSameOrDescendant('/Data//', '/Database'));
    });

    it('folds case only on case-insensitive filesystems', () => {
      // Explicit seam: Windows/macOS-style disks compare case-insensitively...
      assert.ok(isSameOrDescendant('/Foo/Bar', '/foo/bar/baz', true));
      assert.ok(
        isSameOrDescendant('C:\\Users\\Name', 'c:\\users\\name\\file.txt', true)
      );
      // ...while a case-sensitive disk (Linux) treats them as different paths,
      // matching the main process `foldPath` policy.
      assert.ok(!isSameOrDescendant('/Foo/Bar', '/foo/bar/baz', false));
      assert.ok(
        !isSameOrDescendant(
          'C:\\Users\\Name',
          'c:\\users\\name\\file.txt',
          false
        )
      );
      assert.ok(!isSameOrDescendant('/Foo/Bar', '/foo/bartender', true));
    });

    it('defaults to the platform case policy', () => {
      // The test process always has a real `process.platform`, so the module
      // constant must mirror it (same rule as src/main/path-fold.ts).
      assert.equal(
        CASE_INSENSITIVE_FS,
        isCaseInsensitivePlatform(process.platform)
      );
      const [ancestor, candidate] = CASE_INSENSITIVE_FS
        ? ['/Foo/Bar', '/foo/bar/baz']
        : ['/Foo/Bar', '/Foo/Bar/baz'];
      assert.ok(isSameOrDescendant(ancestor, candidate));
    });
  });

  describe('parentDir', () => {
    it('returns the parent directory preserving separators', () => {
      assert.equal(parentDir('/foo/bar/baz.txt'), '/foo/bar');
      assert.equal(parentDir('C:\\foo\\bar\\baz.txt'), 'C:\\foo\\bar');
    });

    it('returns empty for roots or single-segment paths', () => {
      assert.equal(parentDir('/foo'), '/');
      assert.equal(parentDir('C:\\foo'), 'C:\\');
      assert.equal(parentDir('/'), '');
      assert.equal(parentDir(''), '');
    });

    it('handles trailing separators', () => {
      assert.equal(parentDir('/foo/bar/'), '/foo');
      assert.equal(parentDir('C:\\foo\\bar\\'), 'C:\\foo');
    });
  });
});
