import { describe, expect, it } from 'vitest';
import { loginPath, safeReturnTo } from './return-to';

describe('safeReturnTo', () => {
  it.each([
    '/tools/compare?a=root&b=ns:utility&sel=tool:mcp:alpha',
    '/tools/catalog?q=a%20b#row-3',
    '/tools',
  ])('keeps the application path %s', (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['a scheme-relative URL', '//evil.example/x'],
    ['a backslash URL', '/\\evil.example'],
    ['an absolute URL', 'https://evil.example/'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a relative path', 'tools/catalog'],
    ['a tab hiding a second slash', '/\t/evil.example'],
    ['a line break', '/tools\r\nSet-Cookie: x=1'],
    ['a too long value', `/${'a'.repeat(2000)}`],
    ['the login page', '/login'],
    ['the login page with a query', '/login?return_to=%2Ftools'],
    ['a path below the login page', '/login/x'],
  ])('falls back for %s', (_name, raw) => {
    expect(safeReturnTo(raw as string | null | undefined, '/home')).toBe('/home');
  });

  it('uses "/" as the default fallback', () => {
    expect(safeReturnTo('//evil.example')).toBe('/');
  });

  it('does not treat a path that merely starts with "/login" as the login page', () => {
    expect(safeReturnTo('/loginx')).toBe('/loginx');
  });
});

describe('loginPath', () => {
  it('carries the whole address, encoded', () => {
    expect(loginPath({ pathname: '/tools/compare', search: '?a=root&b=ns:utility', hash: '#x' })).toBe(
      `/login?return_to=${encodeURIComponent('/tools/compare?a=root&b=ns:utility#x')}`,
    );
  });

  it('is the bare login page for "/"', () => {
    expect(loginPath({ pathname: '/', search: '' })).toBe('/login');
  });

  it('round-trips through safeReturnTo', () => {
    const loc = { pathname: '/tools/catalog', search: '?q=a b&ns=x/y' };
    const url = new URL(loginPath(loc), 'http://h');
    expect(safeReturnTo(url.searchParams.get('return_to'))).toBe('/tools/catalog?q=a b&ns=x/y'.replace(' ', '%20'));
  });
});
