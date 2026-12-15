import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import '../lib/zod-config';

const here = dirname(fileURLToPath(import.meta.url));

describe('Zod under the Bit\'s content security policy', () => {
  it('runs without the eval probe (jitless), which a strict policy reports as a violation', () => {
    expect(z.config().jitless).toBe(true);
  });

  it('is the first import of main.tsx, so it runs before any schema is created', () => {
    const imports = readFileSync(resolve(here, '../main.tsx'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('import '));
    expect(imports[0]).toContain("'./lib/zod-config'");
  });

  it('still parses (the non-compiled path works)', () => {
    expect(z.object({ a: z.number() }).parse({ a: 1 })).toEqual({ a: 1 });
  });
});
