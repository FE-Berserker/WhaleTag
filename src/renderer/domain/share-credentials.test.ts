import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isValidAccountName } from '../../shared/win-share-rules';
import {
  NAME_WORDS,
  SHARE_PASSWORD_LENGTH,
  clearSharePasswords,
  forgetSharePassword,
  formatShareCredentials,
  generateSharePassword,
  generateShareUserName,
  knownSharePassword,
  rememberSharePassword,
} from './share-credentials';

/** Enough draws for a broken generator to show; fast enough to stay well under a second. */
const rounds = 300;

describe('generateShareUserName', () => {
  it('returns a lower-case word pair ending in two digits', () => {
    for (let i = 0; i < rounds; i += 1) {
      const name = generateShareUserName();
      assert.match(name, /^[a-z]+-[a-z]+-\d{2}$/);
      assert.equal(isValidAccountName(name), true);
    }
  });

  it('never hands out a name that is already taken, whatever its case', () => {
    const taken = new Set<string>();
    for (let i = 0; i < rounds; i += 1) {
      // Stored the way a user might type them, not the way they are generated.
      const name = generateShareUserName([...taken].map((n) => ` ${n.toUpperCase()} `));
      assert.equal(taken.has(name), false);
      taken.add(name);
    }
  });

  it('checks the fallback names the same way once every word pair is taken', () => {
    // Every `word-word-dd` there is: the first fifty draws cannot but fail.
    const taken: string[] = [];
    for (const a of NAME_WORDS) {
      for (const b of NAME_WORDS) {
        for (let d = 20; d < 100; d += 1) taken.push(`${a}-${b}-${d}`);
      }
    }
    const name = generateShareUserName(taken);
    assert.equal(taken.includes(name), false);
    assert.equal(isValidAccountName(name), true);
    assert.match(name, /^[a-z]+-[a-z]+-\d{2}$/);
  });
});

describe('generateSharePassword', () => {
  it('is twelve characters with a lower-case letter, a capital and a digit', () => {
    for (let i = 0; i < rounds; i += 1) {
      const password = generateSharePassword();
      assert.equal(password.length, SHARE_PASSWORD_LENGTH);
      // No 0/o and 1/l: nothing that reads differently when typed from a message.
      assert.match(password, /^[A-HJKMNP-Za-kmnp-z2-9]+$/);
      assert.match(password, /[a-z]/);
      assert.match(password, /[A-Z]/);
      assert.match(password, /[2-9]/);
    }
  });

  it('does not repeat itself', () => {
    const seen = new Set<string>();
    for (let i = 0; i < rounds; i += 1) seen.add(generateSharePassword());
    assert.ok(seen.size >= rounds - 2);
  });
});

describe('formatShareCredentials', () => {
  const labels = {
    heading: 'Folder sharing sign-in',
    addressLabel: 'Address',
    userLabel: 'User name',
    passwordLabel: 'Password',
  };

  it('lists the address, the user name and the password', () => {
    assert.equal(
      formatShareCredentials({
        ...labels,
        address: '\\\\OFFICE\\Docs',
        name: 'calm-falcon-48',
        password: 'AmberRiver48',
      }),
      'Folder sharing sign-in\nAddress: \\\\OFFICE\\Docs\nUser name: calm-falcon-48\nPassword: AmberRiver48',
    );
  });

  it('leaves out the address and the password when they are unknown', () => {
    assert.equal(
      formatShareCredentials({ ...labels, address: null, name: 'reader', password: null }),
      'Folder sharing sign-in\nUser name: reader',
    );
  });
});

describe('the passwords of the current run', () => {
  it('are kept by lower-cased name until they are forgotten or cleared', () => {
    clearSharePasswords();
    assert.equal(knownSharePassword('writer'), null);

    rememberSharePassword(' Writer ', 'one');
    assert.equal(knownSharePassword('WRITER'), 'one');
    rememberSharePassword('reader', 'two');
    assert.equal(knownSharePassword('reader'), 'two');

    forgetSharePassword('Reader');
    assert.equal(knownSharePassword('reader'), null);
    assert.equal(knownSharePassword('writer'), 'one');

    clearSharePasswords();
    assert.equal(knownSharePassword('writer'), null);
  });
});
