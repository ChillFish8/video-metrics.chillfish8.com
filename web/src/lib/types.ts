export type MetricKind = 'ssimu2' | 'cvvdp' | 'butteraugli';
export type SharePrecision = 'high' | 'balanced' | 'compact';
export type ShareBundleQuality = 'lossless' | SharePrecision;
export type AnomalySignalKind = 'frame' | 'jod_delta';

export interface HighlightRange {
  id?: string;
  start: number;
  end: number;
  label?: string;
  color?: string;
  datasetIds?: string[] | null;
  originDatasetId?: string;
}
export type ShiftUnit = 'score' | 'jod_per_frame';
export type OutlierDisplayMode = 'markers' | 'raw' | 'prune';
export type PaneOrientation = 'horizontal' | 'vertical';
export type DropZoneDirection = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type EditorTabKind = 'graph' | 'analytics' | 'formula' | 'formula-editor';
export type SharePaneOrientation = PaneOrientation;

export interface LayoutLeafNode {
  kind: 'leaf';
  paneId: string;
}

export interface LayoutSplitNode {
  kind: 'split';
  id: string;
  orientation: PaneOrientation;
  /** Fraction of space allocated to `first` child (between 0.15 and 0.85). */
  ratio: number;
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = LayoutLeafNode | LayoutSplitNode;

export interface MetricErrorBounds {
  ssimu2: number;
  cvvdp: number;
  butteraugli: number;
}

export interface ParsedDataset {
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  frameCount: number;
  columnCount: number;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
  qnormExp: number;
}

export interface SummaryStats {
  frameCount: number;
  finiteCount: number;
  missingCount: number;
  pooledScore: number;
  mean: number;
  std: number;
  min: number;
  max: number;
  p1: number;
  p5: number;
  p25: number;
  median: number;
  p75: number;
  p95: number;
  p99: number;
  iqr: number;
  mad: number;
  tailSpread: number;
  diffStd: number;
  meanAbsDiff: number;
  maxAbsDiff: number;
  windowStd: number;
  qnormPooled: number | null;
  infMax: number | null;
}

export interface OutlierPoint {
  frame: number;
  /** Always in plotted primary coordinate space so markers align with the chart line. */
  value: number;
  localBaseline: number;
  /** Residual in detection space (frame delta vs median, or JOD step delta for CVVDP). */
  localDelta: number;
  robustZ: number;
  kind: 'bad' | 'good';
}

export interface WorstSpan {
  startFrame: number;
  endFrame: number;
  peakFrame: number;
  peakValue: number;
  localDelta: number;
  robustZ: number;
}

export interface SecondaryCadence {
  period: number;
  detector: 'dense' | 'sparse';
  r2Adj: number;
  peakZ: number;
  amplitude: number;
  worstPhase: number;
  bestPhase: number;
}

export interface CadenceResult {
  detected: boolean;
  detector: 'none' | 'dense' | 'sparse';
  period: number | null;
  confidence: number;
  r2Adj: number;
  acf: number;
  peakZ: number;
  amplitude: number;
  gopShare: number;
  consistency: number;
  worstPhase: number | null;
  bestPhase: number | null;
  phaseProfile: number[];
  secondary: SecondaryCadence | null;
  summary: string;
}

export interface SceneShift {
  frame: number;
  beforeMedian: number;
  afterMedian: number;
  delta: number;
  strength: number;
  unit: ShiftUnit;
}

export interface AnalyticsReport {
  metric: MetricKind;
  anomalySignal: AnomalySignalKind;
  summary: SummaryStats;
  /** Always rolling median of plotted `primary` (same length as input, NaN where missing). */
  rollingBaseline: Float64Array;
  badOutlierCount: number;
  goodOutlierCount: number;
  outliers: OutlierPoint[];
  worstSpans: WorstSpan[];
  cadence: CadenceResult;
  sceneShifts: SceneShift[];
}

export interface ShareGraphSettings {
  invertY: boolean;
  showRollingBaseline: boolean;
  showShifts: boolean;
  showReferenceBands: boolean;
  outlierMode: OutlierDisplayMode;
  outlierSigma: number;
  showThreeNorm: boolean;
  showQnorm: boolean;
  showInfNorm: boolean;
}

export interface ShareFormulaExpression {
  expression: string;
  label?: string | null;
  color?: string | null;
  visible: boolean;
}

export type ShareEditorTab =
  | { kind: 'graph'; title: string; datasetIndices: number[]; settings?: ShareGraphSettings | null }
  | { kind: 'analytics'; title: string; datasetIndex: number }
  | { kind: 'formula'; title: string; invertY: boolean; expressions: ShareFormulaExpression[] };

export interface ShareLayoutPane {
  activeTabIndex: number;
  tabs: ShareEditorTab[];
}

export type ShareLayoutNode =
  | { kind: 'leaf'; paneIndex: number }
  | {
      kind: 'split';
      orientation: SharePaneOrientation;
      ratio: number;
      first: ShareLayoutNode;
      second: ShareLayoutNode;
    };

export interface ShareWorkspaceLayout {
  orientation: SharePaneOrientation;
  panes: ShareLayoutPane[];
  tree?: ShareLayoutNode | null;
}

export interface WorkspaceDataset {
  id: string;
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  frameCount: number;
  columnCount: number;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
  qnormExp: number;
  color: string;
  report: AnalyticsReport;
  outlierSigma: number;
}

export interface GraphTab {
  id: string;
  kind: 'graph';
  title: string;
  datasetIds: string[];
  invertY: boolean;
  showThreeNorm: boolean;
  showQnorm: boolean;
  showInfNorm: boolean;
  outlierMode: OutlierDisplayMode;
  showShifts: boolean;
  showRollingBaseline: boolean;
  showReferenceBands: boolean;
  outlierSigma: number;
}

export interface AnalyticsTab {
  id: string;
  kind: 'analytics';
  title: string;
  datasetId: string;
}

export interface FormulaExpression {
  id: string;
  expression: string;
  label: string;
  color: string;
  visible: boolean;
}

export interface FormulaTab {
  id: string;
  kind: 'formula';
  title: string;
  expressions: FormulaExpression[];
  invertY: boolean;
}

export interface FormulaEditorTab {
  id: string;
  kind: 'formula-editor';
  title: string;
  formulaTabId: string;
}

export type EditorTab = GraphTab | AnalyticsTab | FormulaTab | FormulaEditorTab;

export interface ShareBannerInfo {
  precision: ShareBundleQuality;
  datasetCount: number;
  startFrameOffset: number;
  frameCount: number;
}

export interface IngestError {
  filename: string;
  message: string;
}

export interface IngestResult {
  added: WorkspaceDataset[];
  errors: IngestError[];
}

export interface EditorPaneState {
  id: string;
  tabs: EditorTab[];
  activeTabId: string | null;
}

export interface ShareEncodeDatasetInput {
  name: string;
  metric: MetricKind;
  qnormExp: number;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
}

export interface ShareEncodeRequest {
  precision?: SharePrecision;
  startFrameOffset?: number;
  fps?: number | null;
  windowStart?: number | null;
  windowEnd?: number | null;
  highlightRanges?: HighlightRange[];
  datasets: ShareEncodeDatasetInput[];
  layout?: ShareWorkspaceLayout;
}

export interface ShareEncodeResult {
  allowed: boolean;
  precision: SharePrecision;
  encoded: string | null;
  /** Full `#d=<encoded>` length in bytes (`3 + encodedBytes`). Must be `< 4096` when allowed. */
  fragmentBytes: number;
  encodedBytes: number;
  compressedBytes: number;
  limitBytes: number;
  maxErrorByMetric: MetricErrorBounds;
  reason: string | null;
}

export interface ShareDecodeResult {
  precision: SharePrecision;
  startFrameOffset: number;
  fps: number | null;
  windowStart: number | null;
  windowEnd: number | null;
  highlightRanges: HighlightRange[];
  datasets: ParsedDataset[];
  layout: ShareWorkspaceLayout | null;
}

export interface ChartSeriesInput {
  id: string;
  label: string;
  color: string;
  values: Float64Array;
  dashed?: boolean;
  /** Local 0-based frame indices to omit when outlier pruning is enabled. */
  prunedLocalFrames?: ReadonlySet<number>;
}

export interface PhaseOverlay {
  datasetId: string;
  period: number;
  phase: number;
  color: string;
}
