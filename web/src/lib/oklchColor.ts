export const DEFAULT_HIGHLIGHT_OKLCH_L = 0.75;
export const DEFAULT_HIGHLIGHT_OKLCH_C = 0.14;

interface LinearRgb {
  r: number;
  g: number;
  b: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, value));
}

export function normalizeHue(hue: number): number {
  if (!Number.isFinite(hue)) {
    return 0;
  }

  const wrapped = ((hue % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

function oklchToLinearRgb(lightness: number, chroma: number, hueDegrees: number): LinearRgb {
  const hueRad = (normalizeHue(hueDegrees) * Math.PI) / 180;
  const a = chroma * Math.cos(hueRad);
  const b = chroma * Math.sin(hueRad);

  const lPrime = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = lightness - 0.0894841775 * a - 1.291485548 * b;

  const l = lPrime * lPrime * lPrime;
  const m = mPrime * mPrime * mPrime;
  const s = sPrime * sPrime * sPrime;

  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

function isInLinearSrgbGamut(rgb: LinearRgb): boolean {
  return rgb.r >= 0 && rgb.r <= 1 && rgb.g >= 0 && rgb.g <= 1 && rgb.b >= 0 && rgb.b <= 1;
}

function linearToSrgbByte(linear: number): number {
  const clamped = clamp01(linear);
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(clamp01(encoded) * 255);
}

function srgbByteToLinear(byteValue: number): number {
  const normalized = clamp01(byteValue / 255);
  return normalized <= 0.04045 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
}

function byteToHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0');
}

/**
 * Converts an OKLCH color to a gamut-mapped `#rrggbb` sRGB hex string.
 *
 * When a requested chroma lies outside sRGB, chroma is reduced by binary search
 * to preserve lightness and hue before channel clamping.
 */
export function oklchToHex(lightness: number, chroma: number, hueDegrees: number): string {
  const safeL = clamp01(lightness);
  if (safeL <= 0) {
    return '#000000';
  }
  if (safeL >= 1) {
    return '#ffffff';
  }

  const safeC = Number.isFinite(chroma) ? Math.max(0, chroma) : 0;
  const safeH = normalizeHue(hueDegrees);

  let rgb = oklchToLinearRgb(safeL, safeC, safeH);
  if (!isInLinearSrgbGamut(rgb) && safeC > 0) {
    let low = 0;
    let high = safeC;

    for (let i = 0; i < 16; i += 1) {
      const mid = (low + high) / 2;
      const candidate = oklchToLinearRgb(safeL, mid, safeH);
      if (isInLinearSrgbGamut(candidate)) {
        low = mid;
      } else {
        high = mid;
      }
    }

    rgb = oklchToLinearRgb(safeL, low, safeH);
  }

  const red = linearToSrgbByte(rgb.r);
  const green = linearToSrgbByte(rgb.g);
  const blue = linearToSrgbByte(rgb.b);

  return `#${byteToHex(red)}${byteToHex(green)}${byteToHex(blue)}`;
}

/** Returns a balanced dark-theme highlight `#rrggbb` color at the given OKLCH hue. */
export function highlightColorFromHue(hueDegrees: number): string {
  return oklchToHex(DEFAULT_HIGHLIGHT_OKLCH_L, DEFAULT_HIGHLIGHT_OKLCH_C, hueDegrees);
}

const DEFAULT_SEED_HUE = 85;

function parseChromaticOklchHue(hex: string): number | null {
  const cleaned = hex.trim().replace(/^#/, '');
  let expanded = cleaned;
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    expanded = `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`;
  }

  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return null;
  }

  const r = srgbByteToLinear(Number.parseInt(expanded.slice(0, 2), 16));
  const g = srgbByteToLinear(Number.parseInt(expanded.slice(2, 4), 16));
  const b = srgbByteToLinear(Number.parseInt(expanded.slice(4, 6), 16));

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const lPrime = Math.cbrt(l);
  const mPrime = Math.cbrt(m);
  const sPrime = Math.cbrt(s);

  const labA = 1.9779984951 * lPrime - 2.428592205 * mPrime + 0.4505937099 * sPrime;
  const labB = 0.0259040371 * lPrime + 0.7827717662 * mPrime - 0.808675766 * sPrime;

  if (labA * labA + labB * labB < 1e-10) {
    return null;
  }

  const degrees = (Math.atan2(labB, labA) * 180) / Math.PI;
  return normalizeHue(degrees);
}

/** Extracts the approximate OKLCH hue angle (0..360) from a `#rrggbb` or `#rgb` hex color. */
export function hexToOklchHue(hex: string): number {
  return parseChromaticOklchHue(hex) ?? 0;
}

/** Picks an OKLCH `#rrggbb` color whose hue maximizes minimum circular distance from `usedColors`. */
export function pickNonConflictingOklchColor(
  usedColors: readonly string[],
  lightness: number = DEFAULT_HIGHLIGHT_OKLCH_L,
  chroma: number = DEFAULT_HIGHLIGHT_OKLCH_C,
): string {
  const usedHues: number[] = [];
  for (const color of usedColors) {
    const hue = parseChromaticOklchHue(color);
    if (hue !== null) {
      usedHues.push(hue);
    }
  }

  if (usedHues.length === 0) {
    return oklchToHex(lightness, chroma, DEFAULT_SEED_HUE);
  }

  usedHues.sort((left, right) => left - right);

  let bestGap = -1;
  let bestHue = DEFAULT_SEED_HUE;

  for (let index = 0; index < usedHues.length; index += 1) {
    const current = usedHues[index];
    const next = index + 1 < usedHues.length ? usedHues[index + 1] : usedHues[0] + 360;
    const gap = next - current;

    if (gap > bestGap) {
      bestGap = gap;
      bestHue = normalizeHue(current + gap / 2);
    }
  }

  return oklchToHex(lightness, chroma, bestHue);
}

/** Builds a CSS `linear-gradient` across 0..360° using gamut-mapped OKLCH hex stops. */
export function buildOklchHueGradient(
  lightness: number = DEFAULT_HIGHLIGHT_OKLCH_L,
  chroma: number = DEFAULT_HIGHLIGHT_OKLCH_C,
  stopCount: number = 18,
): string {
  const safeStops = Math.max(2, Math.round(stopCount));
  const stops: string[] = [];

  for (let i = 0; i <= safeStops; i += 1) {
    const hue = (i / safeStops) * 360;
    const pct = Math.round((i / safeStops) * 100);
    stops.push(`${oklchToHex(lightness, chroma, hue)} ${pct}%`);
  }

  return `linear-gradient(to right, ${stops.join(', ')})`;
}
