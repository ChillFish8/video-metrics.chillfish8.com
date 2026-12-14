import { describe, expect, it } from 'vitest';

import {
  SENSITIVITY_DETENTS,
  SENSITIVITY_MAX_POS,
  SENSITIVITY_MIN_POS,
  SENSITIVITY_SNAP_RADIUS,
  sensitivityLabelForSigma,
  sigmaToSliderPos,
  sliderPosToSigma,
  snapSliderPos,
} from './sensitivityScale';

describe('sensitivityScale', () => {
  it('defines linear detents from Low (5.0) to Extreme (2.0)', () => {
    expect(SENSITIVITY_MIN_POS).toBe(0);
    expect(SENSITIVITY_MAX_POS).toBe(100);
    expect(SENSITIVITY_SNAP_RADIUS).toBe(4);
    expect(SENSITIVITY_DETENTS).toEqual([
      { label: 'Low', pos: 0, sigma: 5.0 },
      { label: 'Medium', pos: 50, sigma: 3.5 },
      { label: 'High', pos: 75, sigma: 2.75 },
      { label: 'Extreme', pos: 100, sigma: 2.0 },
    ]);
  });

  it('linearly interpolates slider positions 0..100 to sigma 5.0..2.0 rounded to 2 decimals', () => {
    expect(sliderPosToSigma(0)).toBe(5.0);
    expect(sliderPosToSigma(25)).toBe(4.25);
    expect(sliderPosToSigma(33)).toBe(4.01);
    expect(sliderPosToSigma(50)).toBe(3.5);
    expect(sliderPosToSigma(60)).toBe(3.2);
    expect(sliderPosToSigma(75)).toBe(2.75);
    expect(sliderPosToSigma(100)).toBe(2.0);

    // Clamps out-of-range and non-finite inputs cleanly.
    expect(sliderPosToSigma(-20)).toBe(5.0);
    expect(sliderPosToSigma(150)).toBe(2.0);
    expect(sliderPosToSigma(Number.NaN)).toBe(3.5);
  });

  it('magnetically snaps positions within +-4 units of any detent', () => {
    for (const pos of [0, 1, 4]) {
      expect(snapSliderPos(pos)).toBe(0);
    }

    for (const pos of [46, 48, 50, 52, 54]) {
      expect(snapSliderPos(pos)).toBe(50);
    }

    for (const pos of [71, 73, 75, 77, 79]) {
      expect(snapSliderPos(pos)).toBe(75);
    }

    for (const pos of [96, 98, 100]) {
      expect(snapSliderPos(pos)).toBe(100);
    }
  });

  it('preserves exact smooth interpolated positions outside +-4 of every detent', () => {
    const smoothCases: readonly [number, number][] = [
      [5, 4.85],
      [20, 4.4],
      [45, 3.65],
      [55, 3.35],
      [70, 2.9],
      [80, 2.6],
      [95, 2.15],
    ];

    for (const [rawPos, expectedSigma] of smoothCases) {
      expect(snapSliderPos(rawPos)).toBe(rawPos);
      expect(sliderPosToSigma(snapSliderPos(rawPos))).toBe(expectedSigma);
    }
  });

  it('maps sigma values back to clamped 0..100 slider positions', () => {
    expect(sigmaToSliderPos(5.0)).toBe(0);
    expect(sigmaToSliderPos(4.25)).toBe(25);
    expect(sigmaToSliderPos(3.5)).toBe(50);
    expect(sigmaToSliderPos(3.2)).toBe(60);
    expect(sigmaToSliderPos(2.75)).toBe(75);
    expect(sigmaToSliderPos(2.0)).toBe(100);

    expect(sigmaToSliderPos(8.0)).toBe(0);
    expect(sigmaToSliderPos(0.5)).toBe(100);
    expect(sigmaToSliderPos(Number.NaN)).toBe(50);
  });

  it('maps sigma to human-readable labels without raw sigma symbols', () => {
    expect(sensitivityLabelForSigma(5.0)).toBe('Low');
    expect(sensitivityLabelForSigma(4.3)).toBe('Low');
    expect(sensitivityLabelForSigma(3.5)).toBe('Medium');
    expect(sensitivityLabelForSigma(3.2)).toBe('Medium');
    expect(sensitivityLabelForSigma(2.75)).toBe('High');
    expect(sensitivityLabelForSigma(2.5)).toBe('High');
    expect(sensitivityLabelForSigma(2.0)).toBe('Extreme');
    expect(sensitivityLabelForSigma(2.2)).toBe('Extreme');

    for (let pos = 0; pos <= 100; pos += 5) {
      const label = sensitivityLabelForSigma(sliderPosToSigma(pos));
      expect(label).not.toContain('σ');
    }
  });
});
