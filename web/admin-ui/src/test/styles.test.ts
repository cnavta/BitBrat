import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// jsdom replaces the global URL, which readFileSync does not accept: resolve a plain path instead.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../styles.css'), 'utf8');

const variablesOf = (block: string): Record<string, string> =>
  Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1] as string, (m[2] as string).toLowerCase()]));

const lightBlock = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
const darkBlock = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

const channel = (v: number): number => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
/** WCAG 2.x contrast ratio. */
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** Foreground and background pairs the stylesheet uses for text (technical-architecture.md 8.4: at least 4.5:1). */
const PAIRS: Array<[string, string]> = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['link', 'bg'],
  ['link', 'surface'],
  ['danger', 'surface'],
  ['danger', 'bg'],
  ['accent-text', 'accent'],
];

describe.each([
  ['light', lightBlock],
  ['dark', darkBlock],
])('%s theme', (_name, block) => {
  const vars = variablesOf(block);

  it('defines every colour the text pairs need', () => {
    for (const [fg, bg] of PAIRS) {
      expect(vars[fg], `--${fg}`).toBeDefined();
      expect(vars[bg], `--${bg}`).toBeDefined();
    }
  });

  it.each(PAIRS)('%s on %s has a contrast of at least 4.5:1', (fg, bg) => {
    expect(contrast(vars[fg] as string, vars[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the focus colour visible against the page (at least 3:1)', () => {
    expect(contrast(vars.focus as string, vars.bg as string)).toBeGreaterThanOrEqual(3);
  });
});

describe('the contrast check itself', () => {
  it('knows the extremes and a failing pair', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#888888')).toBeLessThan(4.5);
  });
});
