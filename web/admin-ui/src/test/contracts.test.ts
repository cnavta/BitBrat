import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { apiErrorSchema, sessionSchema } from '@contracts';
import { sessionFixture } from './helpers';

const readJson = (relative: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } =>
  JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), relative), 'utf8')) as never;

const major = (range: string | undefined): number => {
  const m = /(\d+)\./.exec(range ?? '');
  if (!m) throw new Error(`no version in ${String(range)}`);
  return Number(m[1]);
};

describe('the contracts shared with the server', () => {
  it("uses the same Zod major version as the root package (technical-architecture.md 8.1)", () => {
    const root = readJson('../../../../package.json');
    const web = readJson('../../package.json');
    expect(major(web.dependencies?.zod)).toBe(major(root.dependencies?.zod));
  });

  it('are the server file itself: a session the server could send parses here', () => {
    expect(sessionSchema.safeParse(sessionFixture()).success).toBe(true);
    expect(sessionSchema.safeParse({ ...sessionFixture(), loginMethods: ['ldap'] }).success).toBe(false);
  });

  it('include the error envelope with its closed list of codes', () => {
    expect(apiErrorSchema.safeParse({ error: { code: 'forbidden', message: 'x' } }).success).toBe(true);
    expect(apiErrorSchema.safeParse({ error: { code: 'teapot', message: 'x' } }).success).toBe(false);
  });
});
