use crate::types::{MetricKind, SceneShift};

pub fn detect_scene_shifts(signal: &[f64], metric: MetricKind) -> Vec<SceneShift> {
    let _ = (signal, metric);
    Vec::new()
}
