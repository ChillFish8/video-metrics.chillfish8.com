import { describe, expect, it } from 'vitest';

import {
  buildOklchHueGradient,
  DEFAULT_HIGHLIGHT_OKLCH_C,
  DEFAULT_HIGHLIGHT_OKLCH_L,
  hexToOklchHue,
  highlightColorFromHue,
  normalizeHue,
  oklchToHex,
} from './oklchColor';

const HEX_PATTERN = /^#[0-9a-f]{6}$/;

function circularHueDelta(a: number, b: number): number {
  const diff = Math.abs(normalizeHue(a) - normalizeHue(b));
  return Math.min(diff, 360 - diff);
}

describe('oklchColor', () => {
  it('produces valid 6-digit hex strings across the full 0..360 hue circle', () => {
    for (let hue = 0; hue <= 360; hue += 10) {
      const hex = highlightColorFromHue(hue);
      expect(hex).toMatch(HEX_PATTERN);
    }

    expect(highlightColorFromHue(0)).toBe(highlightColorFromHue(360));
    expect(highlightColorFromHue(-30)).toBe(highlightColorFromHue(330));
    expect(highlightColorFromHue(420)).toBe(highlightColorFromHue(60));
  });

  it('round-trips OKLCH hue through sRGB hex within a tight tolerance', () => {
    for (let hue = 0; hue < 360; hue += 15) {
      const hex = oklchToHex(DEFAULT_HIGHLIGHT_OKLCH_L, DEFAULT_HIGHLIGHT_OKLCH_C, hue);
      const recovered = hexToOklchHue(hex);
      expect(circularHueDelta(hue, recovered)).toBeLessThan(3);
    }
  });

  it('clamps extreme lightness and out-of-gamut chroma safely without invalid hex output', () => {
    expect(oklchToHex(0, 0, 120)).toBe('#000000');
    expect(oklchToHex(1, 0, 120)).toBe('#ffffff');
    expect(oklchToHex(-0.5, 0.4, 210)).toBe('#000000');
    expect(oklchToHex(1.5, 0.4, 210)).toBe('#ffffff');

    const gamutClamped = oklchToHex(0.75, 0.45, 145);
    expect(gamutClamped).toMatch(HEX_PATTERN);
    expect(circularHueDelta(145, hexToOklchHue(gamutClamped))).toBeLessThan(5);
  });

  it('handles shorthand hex, neutral greys, and invalid inputs in hexToOklchHue', () => {
    expect(hexToOklchHue('#ffffff')).toBe(0);
    expect(hexToOklchHue('#000000')).toBe(0);
    expect(hexToOklchHue('#808080')).toBe(0);
    expect(hexToOklchHue('not-a-color')).toBe(0);
    expect(hexToOklchHue('#f80')).toBeCloseTo(hexToOklchHue('#ff8800'), 4);
  });

  it('builds a valid CSS linear-gradient with gamut-mapped hex stops', () => {
    const gradient = buildOklchHueGradient();
    expect(gradient.startsWith('linear-gradient(to right, #')).toBe(true);
    expect(gradient).toContain('0%');
    expect(gradient).toContain('100%');
  });
});
