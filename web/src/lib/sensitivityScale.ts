export type SensitivityLevelLabel = 'Low' | 'Medium' | 'High' | 'Extreme';

export interface SensitivityDetent {
  readonly label: SensitivityLevelLabel;
  readonly pos: number;
  readonly sigma: number;
}

export const SENSITIVITY_MIN_POS = 0;
export const SENSITIVITY_MAX_POS = 100;
export const SENSITIVITY_LOW_SIGMA = 5.0;
export const SENSITIVITY_EXTREME_SIGMA = 2.0;
export const SENSITIVITY_DEFAULT_POS = 50;
export const SENSITIVITY_SNAP_RADIUS = 4;

export const SENSITIVITY_DETENTS: readonly SensitivityDetent[] = [
  { label: 'Low', pos: 0, sigma: 5.0 },
  { label: 'Medium', pos: 50, sigma: 3.5 },
  { label: 'High', pos: 75, sigma: 2.75 },
  { label: 'Extreme', pos: 100, sigma: 2.0 },
] as const;

function clampSliderPos(rawPos: number): number {
  if (!Number.isFinite(rawPos)) {
    return SENSITIVITY_DEFAULT_POS;
  }

  return Math.max(SENSITIVITY_MIN_POS, Math.min(SENSITIVITY_MAX_POS, rawPos));
}

/** Snaps a slider position to a detent when within the magnetic snap radius. */
export function snapSliderPos(rawPos: number): number {
  const clamped = clampSliderPos(rawPos);
  let snapped = clamped;
  let bestDistance = SENSITIVITY_SNAP_RADIUS;

  for (const detent of SENSITIVITY_DETENTS) {
    const distance = Math.abs(clamped - detent.pos);
    if (distance <= bestDistance) {
      bestDistance = distance;
      snapped = detent.pos;
    }
  }

  return snapped;
}

/** Maps a slider position between 0 and 100 linearly to a sigma threshold between 5.0 and 2.0. */
export function sliderPosToSigma(pos: number): number {
  const clamped = clampSliderPos(pos);
  const ratio = clamped / SENSITIVITY_MAX_POS;
  const span = SENSITIVITY_LOW_SIGMA - SENSITIVITY_EXTREME_SIGMA;
  const rawSigma = SENSITIVITY_LOW_SIGMA - span * ratio;
  return Math.round(rawSigma * 100) / 100;
}

/** Maps any outlier sigma threshold back to a clamped integer slider position between 0 and 100. */
export function sigmaToSliderPos(sigma: number): number {
  if (!Number.isFinite(sigma)) {
    return SENSITIVITY_DEFAULT_POS;
  }

  const span = SENSITIVITY_LOW_SIGMA - SENSITIVITY_EXTREME_SIGMA;
  const ratio = (SENSITIVITY_LOW_SIGMA - sigma) / span;
  const rawPos = ratio * SENSITIVITY_MAX_POS;
  const clamped = clampSliderPos(rawPos);
  return Math.round(clamped);
}

/** Resolves the nearest human-readable sensitivity label for a sigma threshold. */
export function sensitivityLabelForSigma(sigma: number): SensitivityLevelLabel {
  const pos = sigmaToSliderPos(sigma);
  let nearest: SensitivityDetent = SENSITIVITY_DETENTS[1];
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const detent of SENSITIVITY_DETENTS) {
    const distance = Math.abs(pos - detent.pos);
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = detent;
    }
  }

  return nearest.label;
}
