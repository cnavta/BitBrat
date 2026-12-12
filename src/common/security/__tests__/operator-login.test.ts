import { createHash } from 'crypto';
import {
  LOGIN_ASSERTION_PURPOSE,
  LOGIN_ASSERTION_TTL_SECONDS,
  LOGIN_REQUEST_PURPOSE,
  LOGIN_STATE_PURPOSE,
  isNonceHash,
  isSafeReturnTo,
  nonceHashOf,
} from '../operator-login';

describe('operator-login helpers', () => {
  it('uses three different purposes, so one kind of token is never read as another', () => {
    expect(new Set([LOGIN_REQUEST_PURPOSE, LOGIN_STATE_PURPOSE, LOGIN_ASSERTION_PURPOSE]).size).toBe(3);
  });

  it('keeps the assertion short: 60 seconds', () => {
    expect(LOGIN_ASSERTION_TTL_SECONDS).toBe(60);
  });

  it('hashes a nonce to lower-case SHA-256 hex', () => {
    const hash = nonceHashOf('abc');
    expect(hash).toBe(createHash('sha256').update('abc').digest('hex'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(nonceHashOf('abc')).toBe(hash);
    expect(nonceHashOf('abd')).not.toBe(hash);
  });

  it('accepts only a 64-character lower-case hex nonce hash', () => {
    expect(isNonceHash(nonceHashOf('x'))).toBe(true);
    for (const bad of ['', 'abc', nonceHashOf('x').toUpperCase(), nonceHashOf('x') + '0', nonceHashOf('x').slice(1), 42, null, undefined, {}]) {
      expect(isNonceHash(bad)).toBe(false);
    }
  });

  describe('isSafeReturnTo', () => {
    it.each(['/', '/tools', '/tools/compare?a=root&b=tool-gateway', '/tools/x#frag', '/a%2Fb'])('accepts %s', (path) => {
      expect(isSafeReturnTo(path)).toBe(true);
    });

    it.each([
      ['empty', ''],
      ['no leading slash', 'tools'],
      ['absolute URL', 'https://evil.example/'],
      ['protocol-relative', '//evil.example'],
      ['slash then backslash', '/\\evil.example'],
      ['backslash later', '/a\\b'],
      ['tab inside', '/a\tb'],
      ['newline inside', '/a\nb'],
      ['NUL', '/a\u0000b'],
      ['DEL', '/a\u007fb'],
      ['javascript scheme', 'javascript:alert(1)'],
      ['too long', '/' + 'a'.repeat(2048)],
      ['number', 5],
      ['null', null],
      ['undefined', undefined],
      ['object', { toString: () => '/x' }],
    ])('rejects %s', (_name, value) => {
      expect(isSafeReturnTo(value)).toBe(false);
    });

    it('accepts the longest allowed path and rejects one more character', () => {
      expect(isSafeReturnTo('/' + 'a'.repeat(2047))).toBe(true);
      expect(isSafeReturnTo('/' + 'a'.repeat(2048))).toBe(false);
    });
  });
});
