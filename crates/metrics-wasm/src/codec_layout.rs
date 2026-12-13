use crate::types::{
    OutlierDisplayMode,
    ShareEditorTab,
    ShareGraphSettings,
    ShareLayoutPane,
    SharePaneOrientation,
    ShareWorkspaceLayout,
};

pub const MAX_PANES: usize = 8;
pub const MAX_TABS_PER_PANE: usize = 16;
pub const MAX_TOTAL_TABS: usize = 32;

const MAX_TITLE_BYTES: usize = 32;
const MAX_TILE_DATASETS: usize = 8;
const MAX_V1_TABS: usize = 16;
const MAX_V1_TILES_PER_TAB: usize = 16;
const MIN_OUTLIER_SIGMA_TENTHS: u8 = 10;
const MAX_OUTLIER_SIGMA_TENTHS: u8 = 100;

const TAB_KIND_GRAPH: u8 = 0;
const TAB_KIND_ANALYTICS: u8 = 1;
const TAB_KIND_GRAPH_WITH_SETTINGS: u8 = 2;

const SETTINGS_INVERT_Y: u16 = 0x0001;
const SETTINGS_ROLLING_BASELINE: u16 = 0x0002;
const SETTINGS_SHIFTS: u16 = 0x0004;
const SETTINGS_REFERENCE_BANDS: u16 = 0x0008;
const SETTINGS_THREE_NORM: u16 = 0x0040;
const SETTINGS_QNORM: u16 = 0x0080;
const SETTINGS_INF_NORM: u16 = 0x0100;
const SETTINGS_RESERVED_MASK: u16 = 0xFE00;

pub(crate) struct ByteReader<'a> {
    pub(crate) bytes: &'a [u8],
    pub(crate) cursor: usize,
}

impl<'a> ByteReader<'a> {
    pub(crate) fn read_u8(&mut self) -> Result<u8, String> {
        let byte = *self
            .bytes
            .get(self.cursor)
            .ok_or("unexpected end of share payload")?;
        self.cursor += 1;
        Ok(byte)
    }

    pub(crate) fn read_slice(&mut self, len: usize) -> Result<&'a [u8], String> {
        let end = self.cursor.checked_add(len).ok_or("cursor overflow")?;
        if end > self.bytes.len() {
            return Err(String::from("truncated share payload"));
        }
        let slice = &self.bytes[self.cursor..end];
        self.cursor = end;
        Ok(slice)
    }

    pub(crate) fn read_utf8(&mut self, max_len: usize) -> Result<String, String> {
        let len = usize::from(self.read_u8()?);
        if len > max_len {
            return Err(format!("string length {len} exceeds {max_len}"));
        }
        let bytes = self.read_slice(len)?;
        std::str::from_utf8(bytes)
            .map(str::to_string)
            .map_err(|err| format!("invalid UTF-8 string: {err}"))
    }
}

pub(crate) fn truncate_utf8(input: &str, max_bytes: usize) -> &[u8] {
    if input.len() <= max_bytes {
        return input.as_bytes();
    }

    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }

    &input.as_bytes()[..end]
}

fn encode_graph_settings(settings: ShareGraphSettings, out: &mut Vec<u8>) -> Result<(), String> {
    if !settings.outlier_sigma.is_finite() {
        return Err(String::from("outlier_sigma must be finite"));
    }

    let sigma_tenths_f64 = (settings.outlier_sigma * 10.0).round();
    if sigma_tenths_f64 < f64::from(MIN_OUTLIER_SIGMA_TENTHS)
        || sigma_tenths_f64 > f64::from(MAX_OUTLIER_SIGMA_TENTHS)
    {
        return Err(format!(
            "outlier_sigma tenths must be {MIN_OUTLIER_SIGMA_TENTHS}..={MAX_OUTLIER_SIGMA_TENTHS}"
        ));
    }

    let mode_bits = match settings.outlier_mode {
        OutlierDisplayMode::Markers => 0u16,
        OutlierDisplayMode::Raw => 1u16,
        OutlierDisplayMode::Prune => 2u16,
    };

    let mut flags = mode_bits << 4;
    if settings.invert_y {
        flags |= SETTINGS_INVERT_Y;
    }
    if settings.show_rolling_baseline {
        flags |= SETTINGS_ROLLING_BASELINE;
    }
    if settings.show_shifts {
        flags |= SETTINGS_SHIFTS;
    }
    if settings.show_reference_bands {
        flags |= SETTINGS_REFERENCE_BANDS;
    }
    if settings.show_three_norm {
        flags |= SETTINGS_THREE_NORM;
    }
    if settings.show_qnorm {
        flags |= SETTINGS_QNORM;
    }
    if settings.show_inf_norm {
        flags |= SETTINGS_INF_NORM;
    }

    out.extend_from_slice(&flags.to_le_bytes());
    out.push(sigma_tenths_f64 as u8);
    Ok(())
}

pub(crate) fn encode_layout_v2(
    layout: &ShareWorkspaceLayout,
    dataset_count: usize,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if layout.panes.is_empty() || layout.panes.len() > MAX_PANES {
        return Err(format!("pane count must be 1..={MAX_PANES}"));
    }

    let orientation_byte = match layout.orientation {
        SharePaneOrientation::Horizontal => 0u8,
        SharePaneOrientation::Vertical => 1u8,
    };
    out.push(orientation_byte);
    out.push(layout.panes.len() as u8);

    let mut total_tabs = 0usize;
    for pane in &layout.panes {
        if pane.tabs.is_empty() || pane.tabs.len() > MAX_TABS_PER_PANE {
            return Err(format!("pane tab count must be 1..={MAX_TABS_PER_PANE}"));
        }

        total_tabs += pane.tabs.len();
        if total_tabs > MAX_TOTAL_TABS {
            return Err(format!("total tab count exceeds {MAX_TOTAL_TABS}"));
        }

        if pane.active_tab_index >= pane.tabs.len() {
            return Err(String::from("pane active_tab_index out of range"));
        }

        out.push(pane.tabs.len() as u8);
        out.push(pane.active_tab_index as u8);

        for tab in &pane.tabs {
            match tab {
                ShareEditorTab::Graph {
                    title,
                    dataset_indices,
                    settings,
                } => {
                    if dataset_indices.is_empty() || dataset_indices.len() > MAX_TILE_DATASETS {
                        return Err(format!("graph tab dataset count must be 1..={MAX_TILE_DATASETS}"));
                    }

                    let kind_byte = if settings.is_some() {
                        TAB_KIND_GRAPH_WITH_SETTINGS
                    } else {
                        TAB_KIND_GRAPH
                    };
                    out.push(kind_byte);

                    let title_bytes = truncate_utf8(title, MAX_TITLE_BYTES);
                    out.push(title_bytes.len() as u8);
                    out.extend_from_slice(title_bytes);

                    out.push(dataset_indices.len() as u8);
                    for &ds_idx in dataset_indices {
                        if ds_idx >= dataset_count {
                            return Err(String::from("layout dataset index out of range"));
                        }
                        out.push(ds_idx as u8);
                    }

                    if let Some(graph_settings) = *settings {
                        encode_graph_settings(graph_settings, out)?;
                    }
                },
                ShareEditorTab::Analytics { title, dataset_index } => {
                    if *dataset_index >= dataset_count {
                        return Err(String::from("analytics tab dataset index out of range"));
                    }

                    out.push(TAB_KIND_ANALYTICS);

                    let title_bytes = truncate_utf8(title, MAX_TITLE_BYTES);
                    out.push(title_bytes.len() as u8);
                    out.extend_from_slice(title_bytes);
                    out.push(*dataset_index as u8);
                },
            }
        }
    }

    Ok(())
}

fn decode_graph_settings(reader: &mut ByteReader<'_>) -> Result<ShareGraphSettings, String> {
    let flag_bytes = reader.read_slice(2)?;
    let flags = u16::from_le_bytes([flag_bytes[0], flag_bytes[1]]);
    if (flags & SETTINGS_RESERVED_MASK) != 0 {
        return Err(format!("invalid graph settings flags: {flags:#06x}"));
    }

    let outlier_mode = match (flags >> 4) & 0x03 {
        0 => OutlierDisplayMode::Markers,
        1 => OutlierDisplayMode::Raw,
        2 => OutlierDisplayMode::Prune,
        other => return Err(format!("unknown outlier_mode id: {other}")),
    };

    let sigma_tenths = reader.read_u8()?;
    if !(MIN_OUTLIER_SIGMA_TENTHS..=MAX_OUTLIER_SIGMA_TENTHS).contains(&sigma_tenths) {
        return Err(format!(
            "invalid outlier_sigma tenths: {sigma_tenths} (must be {MIN_OUTLIER_SIGMA_TENTHS}..={MAX_OUTLIER_SIGMA_TENTHS})"
        ));
    }

    Ok(ShareGraphSettings {
        invert_y: (flags & SETTINGS_INVERT_Y) != 0,
        show_rolling_baseline: (flags & SETTINGS_ROLLING_BASELINE) != 0,
        show_shifts: (flags & SETTINGS_SHIFTS) != 0,
        show_reference_bands: (flags & SETTINGS_REFERENCE_BANDS) != 0,
        outlier_mode,
        outlier_sigma: f64::from(sigma_tenths) / 10.0,
        show_three_norm: (flags & SETTINGS_THREE_NORM) != 0,
        show_qnorm: (flags & SETTINGS_QNORM) != 0,
        show_inf_norm: (flags & SETTINGS_INF_NORM) != 0,
    })
}

pub(crate) fn decode_layout_v2(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
) -> Result<ShareWorkspaceLayout, String> {
    let orientation = match reader.read_u8()? {
        0 => SharePaneOrientation::Horizontal,
        1 => SharePaneOrientation::Vertical,
        other => return Err(format!("invalid pane orientation: {other}")),
    };

    let pane_count = usize::from(reader.read_u8()?);
    if pane_count == 0 || pane_count > MAX_PANES {
        return Err(format!("invalid pane count: {pane_count}"));
    }

    let mut panes = Vec::with_capacity(pane_count);
    let mut total_tabs = 0usize;

    for _ in 0..pane_count {
        let tab_count = usize::from(reader.read_u8()?);
        if tab_count == 0 || tab_count > MAX_TABS_PER_PANE {
            return Err(format!("invalid pane tab count: {tab_count}"));
        }

        total_tabs += tab_count;
        if total_tabs > MAX_TOTAL_TABS {
            return Err(format!("total tab count exceeds {MAX_TOTAL_TABS}"));
        }

        let active_tab_index = usize::from(reader.read_u8()?);
        if active_tab_index >= tab_count {
            return Err(format!(
                "invalid active_tab_index {active_tab_index} for {tab_count} tabs"
            ));
        }

        let mut tabs = Vec::with_capacity(tab_count);
        for _ in 0..tab_count {
            let tab_kind = reader.read_u8()?;
            let title = reader.read_utf8(MAX_TITLE_BYTES)?;

            match tab_kind {
                TAB_KIND_GRAPH | TAB_KIND_GRAPH_WITH_SETTINGS => {
                    let ds_count = usize::from(reader.read_u8()?);
                    if ds_count == 0 || ds_count > MAX_TILE_DATASETS {
                        return Err(format!("invalid graph tab dataset count: {ds_count}"));
                    }

                    let indices = reader.read_slice(ds_count)?;
                    let mut dataset_indices = Vec::with_capacity(ds_count);
                    for &raw_idx in indices {
                        let ds_idx = usize::from(raw_idx);
                        if ds_idx >= dataset_count {
                            return Err(format!("layout dataset index {ds_idx} out of bounds"));
                        }
                        dataset_indices.push(ds_idx);
                    }

                    let settings = if tab_kind == TAB_KIND_GRAPH_WITH_SETTINGS {
                        Some(decode_graph_settings(reader)?)
                    } else {
                        None
                    };

                    tabs.push(ShareEditorTab::Graph {
                        title,
                        dataset_indices,
                        settings,
                    });
                },
                TAB_KIND_ANALYTICS => {
                    let dataset_index = usize::from(reader.read_u8()?);
                    if dataset_index >= dataset_count {
                        return Err(format!("analytics dataset index {dataset_index} out of bounds"));
                    }

                    tabs.push(ShareEditorTab::Analytics { title, dataset_index });
                },
                other => return Err(format!("invalid tab kind: {other}")),
            }
        }

        panes.push(ShareLayoutPane {
            active_tab_index,
            tabs,
        });
    }

    Ok(ShareWorkspaceLayout { orientation, panes })
}

pub(crate) fn decode_layout_v1_as_v2(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
) -> Result<Option<ShareWorkspaceLayout>, String> {
    let tab_count = usize::from(reader.read_u8()?);
    if tab_count == 0 || tab_count > MAX_V1_TABS {
        return Err(format!("invalid layout tab count: {tab_count}"));
    }

    let mut converted_tabs = Vec::new();
    for _ in 0..tab_count {
        let title = reader.read_utf8(MAX_TITLE_BYTES)?;
        let tile_count = usize::from(reader.read_u8()?);
        if tile_count > MAX_V1_TILES_PER_TAB {
            return Err(format!("invalid tile count: {tile_count}"));
        }

        for _ in 0..tile_count {
            let ds_count = usize::from(reader.read_u8()?);
            if ds_count == 0 || ds_count > MAX_TILE_DATASETS {
                return Err(format!("invalid tile dataset count: {ds_count}"));
            }

            let indices = reader.read_slice(ds_count)?;
            let mut dataset_indices = Vec::with_capacity(ds_count);
            for &raw_idx in indices {
                let ds_idx = usize::from(raw_idx);
                if ds_idx >= dataset_count {
                    return Err(format!("layout dataset index {ds_idx} out of bounds"));
                }
                dataset_indices.push(ds_idx);
            }

            if converted_tabs.len() < MAX_TOTAL_TABS {
                converted_tabs.push(ShareEditorTab::Graph {
                    title: title.clone(),
                    dataset_indices,
                    settings: None,
                });
            }
        }
    }

    if converted_tabs.is_empty() {
        return Ok(None);
    }

    Ok(Some(ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: converted_tabs,
        }],
    }))
}
