#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum MetricKind {
    Ssimu2,
    Cvvdp,
    Butteraugli,
}

impl MetricKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ssimu2 => "ssimu2",
            Self::Cvvdp => "cvvdp",
            Self::Butteraugli => "butteraugli",
        }
    }

    pub fn from_str_name(value: &str) -> Result<Self, String> {
        match value {
            "ssimu2" => Ok(Self::Ssimu2),
            "cvvdp" => Ok(Self::Cvvdp),
            "butteraugli" => Ok(Self::Butteraugli),
            other => Err(format!("unknown metric kind: {other}")),
        }
    }

    pub fn noise_floor(self) -> f64 {
        match self {
            Self::Ssimu2 => 0.25,
            Self::Cvvdp => 0.002,
            Self::Butteraugli => 0.015,
        }
    }

    pub fn quality_sign(self) -> f64 {
        match self {
            Self::Ssimu2 | Self::Cvvdp => 1.0,
            Self::Butteraugli => -1.0,
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum SharePrecision {
    High,
    Balanced,
    Compact,
}

impl SharePrecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Balanced => "balanced",
            Self::Compact => "compact",
        }
    }

    pub fn from_str_name(value: &str) -> Result<Self, String> {
        match value {
            "high" => Ok(Self::High),
            "balanced" => Ok(Self::Balanced),
            "compact" => Ok(Self::Compact),
            other => Err(format!("unknown share precision: {other}")),
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum AnomalySignalKind {
    Frame,
    JodDelta,
}

impl AnomalySignalKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Frame => "frame",
            Self::JodDelta => "jod_delta",
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum ShiftUnit {
    Score,
    JodPerFrame,
}

impl ShiftUnit {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Score => "score",
            Self::JodPerFrame => "jod_per_frame",
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum OutlierKind {
    Bad,
    Good,
}

impl OutlierKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bad => "bad",
            Self::Good => "good",
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum CadenceDetector {
    None,
    Dense,
    Sparse,
}

impl CadenceDetector {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Dense => "dense",
            Self::Sparse => "sparse",
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum SecondaryDetector {
    Dense,
    Sparse,
}

impl SecondaryDetector {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dense => "dense",
            Self::Sparse => "sparse",
        }
    }
}

#[derive(Debug, Copy, Clone, PartialEq)]
pub struct MetricErrorBounds {
    pub ssimu2: f64,
    pub cvvdp: f64,
    pub butteraugli: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedDatasetData {
    pub name: String,
    pub metric: MetricKind,
    pub metric_inferred: bool,
    pub frame_count: usize,
    pub column_count: usize,
    pub primary: Vec<f64>,
    pub qnorm: Option<Vec<f64>>,
    pub inf_norm: Option<Vec<f64>>,
    pub qnorm_exp: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SummaryStats {
    pub frame_count: usize,
    pub finite_count: usize,
    pub missing_count: usize,
    pub pooled_score: f64,
    pub mean: f64,
    pub std: f64,
    pub min: f64,
    pub max: f64,
    pub p1: f64,
    pub p5: f64,
    pub p25: f64,
    pub median: f64,
    pub p75: f64,
    pub p95: f64,
    pub p99: f64,
    pub iqr: f64,
    pub mad: f64,
    pub tail_spread: f64,
    pub diff_std: f64,
    pub mean_abs_diff: f64,
    pub max_abs_diff: f64,
    pub window_std: f64,
    pub qnorm_pooled: Option<f64>,
    pub inf_max: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OutlierPoint {
    pub frame: usize,
    pub value: f64,
    pub local_baseline: f64,
    pub local_delta: f64,
    pub robust_z: f64,
    pub kind: OutlierKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorstSpan {
    pub start_frame: usize,
    pub end_frame: usize,
    pub peak_frame: usize,
    pub peak_value: f64,
    pub local_delta: f64,
    pub robust_z: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OutlierAnalysis {
    pub bad_outlier_count: usize,
    pub good_outlier_count: usize,
    pub outliers: Vec<OutlierPoint>,
    pub worst_spans: Vec<WorstSpan>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SecondaryCadence {
    pub period: usize,
    pub detector: SecondaryDetector,
    pub r2_adj: f64,
    pub peak_z: f64,
    pub amplitude: f64,
    pub worst_phase: usize,
    pub best_phase: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CadenceResult {
    pub detected: bool,
    pub detector: CadenceDetector,
    pub period: Option<usize>,
    pub confidence: f64,
    pub r2_adj: f64,
    pub acf: f64,
    pub peak_z: f64,
    pub amplitude: f64,
    pub gop_share: f64,
    pub consistency: f64,
    pub worst_phase: Option<usize>,
    pub best_phase: Option<usize>,
    pub phase_profile: Vec<f64>,
    pub secondary: Option<SecondaryCadence>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SceneShift {
    pub frame: usize,
    pub before_median: f64,
    pub after_median: f64,
    pub delta: f64,
    pub strength: f64,
    pub unit: ShiftUnit,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AnalyticsReportData {
    pub metric: MetricKind,
    pub anomaly_signal: AnomalySignalKind,
    pub summary: SummaryStats,
    pub rolling_baseline: Vec<f64>,
    pub bad_outlier_count: usize,
    pub good_outlier_count: usize,
    pub outliers: Vec<OutlierPoint>,
    pub worst_spans: Vec<WorstSpan>,
    pub cadence: CadenceResult,
    pub scene_shifts: Vec<SceneShift>,
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum OutlierDisplayMode {
    Markers,
    Raw,
    Prune,
}

impl OutlierDisplayMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Markers => "markers",
            Self::Raw => "raw",
            Self::Prune => "prune",
        }
    }

    pub fn from_str_name(value: &str) -> Result<Self, String> {
        match value {
            "markers" => Ok(Self::Markers),
            "raw" => Ok(Self::Raw),
            "prune" => Ok(Self::Prune),
            other => Err(format!("unknown outlier display mode: {other}")),
        }
    }
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum SharePaneOrientation {
    Horizontal,
    Vertical,
}

impl SharePaneOrientation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Horizontal => "horizontal",
            Self::Vertical => "vertical",
        }
    }

    pub fn from_str_name(value: &str) -> Result<Self, String> {
        match value {
            "horizontal" => Ok(Self::Horizontal),
            "vertical" => Ok(Self::Vertical),
            other => Err(format!("unknown pane orientation: {other}")),
        }
    }
}

#[derive(Debug, Copy, Clone, PartialEq)]
pub struct ShareGraphSettings {
    pub invert_y: bool,
    pub show_rolling_baseline: bool,
    pub show_shifts: bool,
    pub show_reference_bands: bool,
    pub outlier_mode: OutlierDisplayMode,
    pub outlier_sigma: f64,
    pub show_three_norm: bool,
    pub show_qnorm: bool,
    pub show_inf_norm: bool,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct ShareFormulaExpression {
    pub expression: String,
    pub label: Option<String>,
    pub color: Option<[u8; 3]>,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ShareEditorTab {
    Graph {
        title: String,
        dataset_indices: Vec<usize>,
        settings: Option<ShareGraphSettings>,
    },
    Analytics {
        title: String,
        dataset_index: usize,
    },
    Formula {
        title: String,
        invert_y: bool,
        expressions: Vec<ShareFormulaExpression>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShareLayoutPane {
    pub active_tab_index: usize,
    pub tabs: Vec<ShareEditorTab>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ShareLayoutNode {
    Leaf {
        pane_index: usize,
    },
    Split {
        orientation: SharePaneOrientation,
        ratio: f64,
        first: Box<ShareLayoutNode>,
        second: Box<ShareLayoutNode>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShareWorkspaceLayout {
    pub orientation: SharePaneOrientation,
    pub panes: Vec<ShareLayoutPane>,
    pub tree: Option<ShareLayoutNode>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CodecDataset {
    pub name: String,
    pub metric: MetricKind,
    pub qnorm_exp: u8,
    pub primary: Vec<f64>,
    pub qnorm: Option<Vec<f64>>,
    pub inf_norm: Option<Vec<f64>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShareEncodeResult {
    pub allowed: bool,
    pub precision: SharePrecision,
    pub encoded: Option<String>,
    pub fragment_bytes: usize,
    pub encoded_bytes: usize,
    pub compressed_bytes: usize,
    pub limit_bytes: usize,
    pub max_error_by_metric: MetricErrorBounds,
    pub reason: Option<String>,
}

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub struct HighlightRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ShareViewState {
    pub start_frame_offset: usize,
    pub fps: Option<f64>,
    pub window_start: Option<usize>,
    pub window_end: Option<usize>,
    pub highlight_ranges: Vec<HighlightRange>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedShareData {
    pub precision: SharePrecision,
    pub start_frame_offset: usize,
    pub fps: Option<f64>,
    pub window_start: Option<usize>,
    pub window_end: Option<usize>,
    pub highlight_ranges: Vec<HighlightRange>,
    pub datasets: Vec<ParsedDatasetData>,
    pub layout: Option<ShareWorkspaceLayout>,
}
