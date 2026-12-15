import { timingSafeEqual } from 'crypto';
import { issueToken, nowSeconds, signToken, verifyToken } from '../signed-token';

jest.mock('crypto', () => {
  const actual = jest.requireActual('crypto');
  return { ...actual, timingSafeEqual: jest.fn(actual.timingSafeEqual) };
});
const compare = timingSafeEqual as unknown as jest.Mock;

const SECRET = 'unit-test-secret-not-a-real-one';
const NOW = 1_800_000_000;

describe('signed tokens', () => {
  it('round-trips a payload that has not expired', () => {
    const token = signToken({ uid: 'twitch:1', exp: NOW + 60 }, SECRET);
    expect(verifyToken(token, SECRET, NOW)).toEqual({ uid: 'twitch:1', exp: NOW + 60 });
  });

  it('issueToken adds iat and exp and honours the ttl', () => {
    const token = issueToken({ uid: 'x' }, SECRET, 60, NOW);
    expect(verifyToken(token, SECRET, NOW)).toEqual({ uid: 'x', iat: NOW, exp: NOW + 60 });
    expect(verifyToken(token, SECRET, NOW + 59)).not.toBeNull();
    expect(verifyToken(token, SECRET, NOW + 60)).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    expect(verifyToken(signToken({ exp: NOW + 60 }, 'other-secret'), SECRET, NOW)).toBeNull();
  });

  it('rejects a changed payload', () => {
    const [, sig] = signToken({ uid: 'twitch:1', exp: NOW + 60 }, SECRET).split('.');
    const forged = `${Buffer.from(JSON.stringify({ uid: 'twitch:2', exp: NOW + 60 })).toString('base64url')}.${sig}`;
    expect(verifyToken(forged, SECRET, NOW)).toBeNull();
  });

  it('rejects a signature of the wrong length without comparing it', () => {
    const [body, sig] = signToken({ exp: NOW + 60 }, SECRET).split('.');
    compare.mockClear();
    expect(verifyToken(`${body}.${sig.slice(0, -4)}`, SECRET, NOW)).toBeNull();
    expect(verifyToken(`${body}.${sig}AAAA`, SECRET, NOW)).toBeNull();
    expect(verifyToken(`${body}.`, SECRET, NOW)).toBeNull();
    expect(compare).not.toHaveBeenCalled();
    expect(verifyToken(`${body}.${sig}`, SECRET, NOW)).not.toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it('rejects a signature of the right length and the wrong value', () => {
    const [body] = signToken({ exp: NOW + 60 }, SECRET).split('.');
    expect(verifyToken(`${body}.${Buffer.alloc(32, 1).toString('base64url')}`, SECRET, NOW)).toBeNull();
  });

  it('rejects a payload without exp, with a non-numeric exp, or with an expired exp', () => {
    expect(verifyToken(signToken({ uid: 'x' }, SECRET), SECRET, NOW)).toBeNull();
    expect(verifyToken(signToken({ exp: '9999999999' }, SECRET), SECRET, NOW)).toBeNull();
    expect(verifyToken(signToken({ exp: NOW }, SECRET), SECRET, NOW)).toBeNull();
    expect(verifyToken(signToken({ exp: NOW - 1 }, SECRET), SECRET, NOW)).toBeNull();
  });

  it('rejects a payload that is not an object', () => {
    expect(verifyToken(signToken([1, 2] as unknown as object, SECRET), SECRET, NOW)).toBeNull();
    expect(verifyToken(signToken('text' as unknown as object, SECRET), SECRET, NOW)).toBeNull();
    expect(verifyToken(signToken(null as unknown as object, SECRET), SECRET, NOW)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['one part', 'abc'],
    ['three parts', 'a.b.c'],
    ['only a dot', '.'],
    ['no signature', 'a.'],
    ['no body', '.b'],
    ['characters outside base64url', 'not base64!.also not'],
    ['unsigned body with a plausible signature length', 'e30.' + 'A'.repeat(43)],
    ['longer than the limit', 'x'.repeat(9000)],
  ])('rejects the malformed token (%s)', (_label, token) => {
    expect(verifyToken(token, SECRET, NOW)).toBeNull();
  });

  it.each([undefined, null, 42, {}])('rejects a non-string token %p', (token) => {
    expect(verifyToken(token as unknown as string, SECRET, NOW)).toBeNull();
  });

  it('has no default secret', () => {
    expect(() => signToken({ exp: NOW + 1 }, '')).toThrow(/secret/);
    expect(() => verifyToken('a.b', '', NOW)).toThrow(/secret/);
    expect(() => issueToken({}, '', 10)).toThrow(/secret/);
    expect(() => issueToken({}, SECRET, 0)).toThrow(/ttl/);
  });

  it('uses epoch seconds by default', () => {
    expect(Math.abs(nowSeconds() - Date.now() / 1000)).toBeLessThan(2);
    expect(verifyToken(issueToken({ a: 1 }, SECRET, 30), SECRET)).toMatchObject({ a: 1 });
  });
});
