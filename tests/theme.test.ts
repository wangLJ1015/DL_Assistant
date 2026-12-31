// §2 F7 外觀：theme.css 的顏色在淺色、深色下都要看得清楚（WCAG AA：文字 4.5:1、圖形 3:1）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(resolve(import.meta.dirname, '../src/components/theme.css'), 'utf8');
const [lightBlock = '', darkBlock = ''] = CSS.slice(CSS.indexOf('@theme static')).split(/\n:root \{/);
const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--color-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
const MODES = { light: tokens(lightBlock), dark: tokens(darkBlock) };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** 文字顏色 → 會放在哪些底色上。 */
const TEXT_ON: Record<string, string[]> = {
  ink: ['page', 'surface', 'raised', 'accent-soft', 'good-soft'],
  'ink-soft': ['page', 'surface', 'raised', 'accent-soft', 'line', 'placeholder'],
  'ink-muted': ['page', 'surface', 'raised', 'accent-soft', 'good-soft'],
  accent: ['page', 'surface', 'raised', 'warn-soft', 'accent-soft'],
  sale: ['page', 'surface', 'raised', 'accent-soft', 'sale-soft'],
  warn: ['page', 'surface', 'raised', 'accent-soft', 'warn-soft'],
  good: ['surface', 'raised', 'good-soft'],
};

describe('theme.css', () => {
  it('defines the same colors for both modes, all as #rrggbb', () => {
    expect(Object.keys(MODES.light).length).toBeGreaterThan(15);
    expect(Object.keys(MODES.dark).sort()).toEqual(Object.keys(MODES.light).sort());
    for (const mode of Object.values(MODES)) for (const v of Object.values(mode)) expect(v).toMatch(/^#[0-9a-f]{6}$/);
  });

  describe.each(Object.entries(MODES))('%s', (_, c) => {
    it.each(Object.entries(TEXT_ON).flatMap(([text, on]) => on.map((bg) => [text, bg] as const)))('%s on %s is readable', (text, bg) => {
      expect(contrast(c[text]!, c[bg]!)).toBeGreaterThanOrEqual(4.5);
    });

    it('white text on the primary button, chart lines on the card', () => {
      expect(contrast('#ffffff', c['accent-solid']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c['chart-dlwatcher']!, c.surface!)).toBeGreaterThanOrEqual(3);
      expect(contrast(c['chart-own']!, c.surface!)).toBeGreaterThanOrEqual(3);
    });
  });
});
