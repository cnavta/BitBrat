import { INQUIRY_URL_KEYS, type Inquiry } from '@contracts';
import { describe, expect, it } from 'vitest';
import { inquiryApiPath, inquiryLink, inquirySearch, parseInquiry, type InquiryKey } from './inquiry';

/** The parameters of technical-architecture.md 4.8, written out so a change to the contract cannot go unnoticed. */
const TA_PARAMETERS = ['env', 'q', 'ns', 'source', 'status', 'a', 'b', 'diff', 'sel', 'refresh'] as const;

/** One awkward but valid value for every parameter that can be in a link. */
const VALUES: Record<InquiryKey, Inquiry[InquiryKey]> = {
  env: 'staging',
  q: 'a&b=c #d+e%f é 日本',
  ns: 'admin/tools',
  source: 'composition',
  status: 'active',
  a: 'ns:admin,domain/tools',
  b: 'consumer:llm-bot',
  diff: true,
  sel: 'adv:ns:admin/tools|echo,tool',
};

const withKeys = (keys: readonly InquiryKey[]): Inquiry => Object.fromEntries(keys.map((k) => [k, VALUES[k]])) as Inquiry;

describe('the inquiry parameters', () => {
  it('are the ones of technical-architecture.md 4.8: those in a link plus the one-off refresh', () => {
    expect([...INQUIRY_URL_KEYS, 'refresh'].sort()).toEqual([...TA_PARAMETERS].sort());
  });
});

describe('inquirySearch and parseInquiry', () => {
  it.each(INQUIRY_URL_KEYS.filter((k) => k !== 'env'))('round-trips %s on its own', (key) => {
    const inquiry = withKeys([key]);
    expect(parseInquiry(inquirySearch(inquiry, 'staging'))).toEqual({ inquiry: { env: 'staging', ...inquiry }, rejected: [] });
  });

  it('round-trips all nine parameters together, in the contract order, env first', () => {
    const full = withKeys(INQUIRY_URL_KEYS);
    const search = inquirySearch(full, 'staging');
    expect([...new URLSearchParams(search).keys()]).toEqual([...INQUIRY_URL_KEYS]);
    expect(parseInquiry(search)).toEqual({ inquiry: full, rejected: [] });
  });

  it('round-trips every combination of the eight optional parameters (256 links)', () => {
    const optional = INQUIRY_URL_KEYS.filter((k) => k !== 'env');
    let checked = 0;
    for (let mask = 0; mask < 1 << optional.length; mask++) {
      const inquiry = withKeys(optional.filter((_, i) => (mask & (1 << i)) !== 0));
      expect(parseInquiry(inquirySearch(inquiry, 'staging'))).toEqual({ inquiry: { env: 'staging', ...inquiry }, rejected: [] });
      checked++;
    }
    expect(checked).toBe(256);
  });

  it('writes the environment it is given, whatever the inquiry carries', () => {
    expect(inquirySearch({ env: 'production', q: 'x' }, 'staging')).toBe('?env=staging&q=x');
  });

  it('refuses to write a link without an environment', () => {
    expect(() => inquirySearch({}, '')).toThrow('environment');
    expect(() => inquiryLink('/tools/catalog', {}, '')).toThrow('environment');
    expect(() => inquiryApiPath('/api/v1/catalog', {}, '')).toThrow('environment');
  });

  it('leaves out what is empty, absent or a flag that is off', () => {
    expect(inquirySearch({ q: '', ns: undefined, diff: false }, 'staging')).toBe('?env=staging');
  });

  it('writes a flag that is on as 1', () => {
    expect(inquirySearch({ diff: true }, 'staging')).toBe('?env=staging&diff=1');
  });

  it('keeps a flag that is off off: the read of the written link has no diff', () => {
    expect(parseInquiry(inquirySearch({ diff: false }, 'staging')).inquiry).toEqual({ env: 'staging' });
  });

  it('never writes refresh into a link, however the inquiry came by it', () => {
    const search = inquirySearch({ ...withKeys(INQUIRY_URL_KEYS), refresh: true }, 'staging');
    expect(search).not.toContain('refresh');
    expect(inquiryLink('/tools/catalog', { refresh: true }, 'staging')).toBe('/tools/catalog?env=staging');
  });

  it('does not read refresh from a link either: a pasted link must not bypass caches on every visit', () => {
    expect(parseInquiry('?env=staging&refresh=1')).toEqual({ inquiry: { env: 'staging' }, rejected: [] });
  });

  it('reads from a URLSearchParams and from a query string with or without the question mark', () => {
    const expected = { inquiry: { env: 'staging', q: 'ping' }, rejected: [] };
    expect(parseInquiry('?env=staging&q=ping')).toEqual(expected);
    expect(parseInquiry('env=staging&q=ping')).toEqual(expected);
    expect(parseInquiry(new URLSearchParams('env=staging&q=ping'))).toEqual(expected);
  });

  it('treats an empty value as absent, not as a rejected one', () => {
    expect(parseInquiry('?env=&q=&source=&diff=')).toEqual({ inquiry: {}, rejected: [] });
  });

  it('uses the first value of a repeated parameter and ignores unknown parameters', () => {
    expect(parseInquiry('?q=first&q=second&utm_source=mail&tab=2')).toEqual({ inquiry: { q: 'first' }, rejected: [] });
  });

  it('reads the flag spellings of the contract and nothing else', () => {
    expect(parseInquiry('?diff=1').inquiry.diff).toBe(true);
    expect(parseInquiry('?diff=0').inquiry.diff).toBe(false);
    expect(parseInquiry('?diff=yes')).toEqual({ inquiry: {}, rejected: ['diff'] });
    expect(parseInquiry('?diff=true')).toEqual({ inquiry: {}, rejected: ['diff'] });
  });

  it('reads 1 and 0 as the text they are for the text parameters, and only a flag turns them into a boolean', () => {
    expect(parseInquiry('?q=1&ns=0&status=1')).toEqual({ inquiry: { q: '1', ns: '0', status: '1' }, rejected: [] });
    expect(parseInquiry(inquirySearch({ q: '1', status: '0' }, 'staging')).inquiry).toEqual({ env: 'staging', q: '1', status: '0' });
  });

  it('drops a value the contract rejects, reports its key, and keeps the valid rest', () => {
    const result = parseInquiry(`?env=staging&source=database&q=ping&a=nonsense&sel=${'x'.repeat(3)}&status=${'s'.repeat(41)}&ns=${'n'.repeat(201)}`);
    expect(result.inquiry).toEqual({ env: 'staging', q: 'ping' });
    expect(result.rejected).toEqual(['ns', 'source', 'status', 'a', 'sel']);
  });

  it('accepts a value exactly at the contract limit', () => {
    expect(parseInquiry(`?q=${'q'.repeat(200)}&status=${'s'.repeat(40)}`)).toEqual({
      inquiry: { q: 'q'.repeat(200), status: 's'.repeat(40) },
      rejected: [],
    });
    expect(parseInquiry(`?q=${'q'.repeat(201)}`).rejected).toEqual(['q']);
  });

  it('reads a reference as the contract does: grammar is the server’s business, shape is checked here', () => {
    expect(parseInquiry('?a=root&b=ns%3Aadmin%2Cdomain').rejected).toEqual([]);
    expect(parseInquiry('?sel=tool%3Amcp%3Atavily-search&a=consumer%3Allm-bot').rejected).toEqual([]);
    expect(parseInquiry('?b=consumer%3Aother').rejected).toEqual(['b']);
  });
});

describe('inquiryLink', () => {
  it.each([
    [{}],
    [{ q: 'x' }],
    [withKeys(INQUIRY_URL_KEYS)],
    [{ diff: true, refresh: true }],
    [{ env: 'production' }],
  ] as Array<[Inquiry]>)('carries env: %j', (inquiry) => {
    const link = inquiryLink('/tools/compare', inquiry, 'staging');
    expect(link.startsWith('/tools/compare?env=staging')).toBe(true);
    expect(new URL(link, 'http://x.invalid').searchParams.getAll('env')).toEqual(['staging']);
  });

  it('accepts only a path of this application, without its own query or fragment', () => {
    expect(() => inquiryLink('tools/compare', {}, 'staging')).toThrow('path');
    expect(() => inquiryLink('/tools?x=1', {}, 'staging')).toThrow('path');
    expect(() => inquiryLink('/tools#top', {}, 'staging')).toThrow('path');
  });
});

describe('inquiryApiPath', () => {
  it('carries env and the inquiry, and no refresh unless asked', () => {
    expect(inquiryApiPath('/api/v1/catalog', { q: 'ping', source: 'mcp' }, 'staging')).toBe('/api/v1/catalog?env=staging&q=ping&source=mcp');
    expect(inquiryApiPath('/api/v1/catalog', { q: 'ping', refresh: true }, 'staging')).not.toContain('refresh');
  });

  it('adds refresh=1 only when the caller asks for it', () => {
    expect(inquiryApiPath('/api/v1/catalog', { q: 'ping' }, 'staging', { refresh: true })).toBe('/api/v1/catalog?env=staging&q=ping&refresh=1');
    expect(inquiryApiPath('/api/v1/catalog', {}, 'staging', { refresh: false })).toBe('/api/v1/catalog?env=staging');
  });

  it('writes only the parameters a route reads, and always env', () => {
    const full = withKeys(INQUIRY_URL_KEYS);
    expect(inquiryApiPath('/api/v1/comparison', full, 'staging', { keys: ['a', 'b', 'diff'] })).toBe(
      `/api/v1/comparison?env=staging&${new URLSearchParams({ a: VALUES.a as string, b: VALUES.b as string, diff: '1' }).toString()}`,
    );
    expect(inquiryApiPath('/api/v1/configurations', full, 'staging', { keys: [] })).toBe('/api/v1/configurations?env=staging');
  });

  it('accepts only a path, like a link does', () => {
    expect(() => inquiryApiPath('api/v1/catalog', {}, 'staging')).toThrow('path');
    expect(() => inquiryApiPath('/api/v1/catalog?x=1', {}, 'staging')).toThrow('path');
  });
});
