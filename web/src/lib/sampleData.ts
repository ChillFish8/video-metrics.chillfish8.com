export interface SampleDatasetFile {
  filename: string;
  raw: string;
}

const DEMO_FRAME_COUNT = 480;
const MINI_GOP_PERIOD = 16;
const SCENE_SHIFT_FRAME = 240;

const BAD_OUTLIER_FRAMES: ReadonlyMap<number, number> = new Map([
  [73, 1.0],
  [195, 1.25],
  [362, 1.1],
]);

const GOOD_SPIKE_FRAME = 310;

// Deterministic 16-frame hierarchical mini-GOP quality modulation.
const PHASE_SHAPE: readonly number[] = [
  1.65, -0.35, 0.25, -0.55, 0.5, -0.45, 0.1, -0.75, -1.15, -0.6, 0.15, -0.5, 0.45, -0.4, 0.2, -0.65,
];

function createPrng(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000 - 0.5;
  };
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function buildSsimu2Rows(): number[][] {
  const nextNoise = createPrng(0x53534932);
  const rows: number[][] = [];

  for (let frame = 0; frame < DEMO_FRAME_COUNT; frame += 1) {
    const baseScore = frame < SCENE_SHIFT_FRAME ? 84.6 : 78.4;
    const phase = frame % MINI_GOP_PERIOD;
    const cadenceOffset = PHASE_SHAPE[phase];
    const noise = nextNoise() * 0.55;

    let score = baseScore + cadenceOffset + noise;

    const badScale = BAD_OUTLIER_FRAMES.get(frame);
    if (badScale !== undefined) {
      score -= 8.8 * badScale;
    }

    if (frame === GOOD_SPIKE_FRAME) {
      score += 5.6;
    }

    rows.push([roundTo(score, 2)]);
  }

  return rows;
}

function buildButteraugliRows(): number[][] {
  const nextNoise = createPrng(0x42555454);
  const rows: number[][] = [];

  for (let frame = 0; frame < DEMO_FRAME_COUNT; frame += 1) {
    const baseThreeNorm = frame < SCENE_SHIFT_FRAME ? 0.94 : 1.48;
    const phase = frame % MINI_GOP_PERIOD;
    // Lower Butteraugli is better, so invert the quality phase shape.
    const cadenceOffset = -PHASE_SHAPE[phase] * 0.11;
    const noise = nextNoise() * 0.05;

    let threeNorm = Math.max(0.2, baseThreeNorm + cadenceOffset + noise);

    const badScale = BAD_OUTLIER_FRAMES.get(frame);
    if (badScale !== undefined) {
      threeNorm += 1.35 * badScale;
    }

    if (frame === GOOD_SPIKE_FRAME) {
      threeNorm = Math.max(0.25, threeNorm - 0.52);
    }

    const qnorm = Math.max(threeNorm, threeNorm * 1.18 + Math.abs(nextNoise()) * 0.09);
    const infNorm = Math.max(qnorm, threeNorm * 2.35 + (badScale !== undefined ? 1.8 * badScale : 0.25));

    rows.push([roundTo(qnorm, 3), roundTo(threeNorm, 3), roundTo(infNorm, 3)]);
  }

  return rows;
}

/** Generates deterministic synthetic FFVship JSON datasets with 16-frame cadence, outliers, and a scene shift. */
export function generateSampleDatasets(): SampleDatasetFile[] {
  const ssimu2Rows = buildSsimu2Rows();
  const butteraugliRows = buildButteraugliRows();

  return [
    {
      filename: 'demo-ssimu2.json',
      raw: JSON.stringify(ssimu2Rows),
    },
    {
      filename: 'demo-butteraugli.json',
      raw: JSON.stringify(butteraugliRows),
    },
  ];
}

export function generateSampleFiles(): File[] {
  const samples = generateSampleDatasets();
  return samples.map((sample) => new File([sample.raw], sample.filename, { type: 'application/json' }));
}
