use crate::types::{CadenceDetector, CadenceResult, MetricKind};

pub fn detect_cadence(signal: &[f64], metric: MetricKind) -> CadenceResult {
    let _ = (signal, metric);

    CadenceResult {
        detected: false,
        detector: CadenceDetector::None,
        period: None,
        confidence: 0.0,
        r2_adj: 0.0,
        acf: 0.0,
        peak_z: 0.0,
        amplitude: 0.0,
        gop_share: 0.0,
        consistency: 0.0,
        worst_phase: None,
        best_phase: None,
        phase_profile: Vec::new(),
        secondary: None,
        summary: String::from("No periodic cadence detected."),
    }
}
