use crate::types::{
    OutlierDisplayMode,
    ShareEditorTab,
    ShareFormulaExpression,
    ShareGraphSettings,
    ShareLayoutNode,
    ShareLayoutPane,
    SharePaneOrientation,
    ShareWorkspaceLayout,
};

pub const MAX_PANES: usize = 8;
pub const MAX_TABS_PER_PANE: usize = 16;
pub const MAX_TOTAL_TABS: usize = 32;
pub const MAX_TREE_DEPTH: usize = 16;
pub const MAX_FORMULA_EXPRESSIONS_PER_TAB: usize = 16;
pub const MAX_TOTAL_FORMULA_EXPRESSIONS: usize = 32;

const MAX_TITLE_BYTES: usize = 32;
const MAX_TILE_DATASETS: usize = 8;
const MAX_V1_TABS: usize = 16;
const MAX_V1_TILES_PER_TAB: usize = 16;
const MIN_OUTLIER_SIGMA_TENTHS: u8 = 10;
const MAX_OUTLIER_SIGMA_TENTHS: u8 = 100;

const LAYOUT_FLAG_VERTICAL: u8 = 0x01;
const LAYOUT_FLAG_HAS_TREE: u8 = 0x02;
const LAYOUT_FLAG_RESERVED_MASK: u8 = 0xFC;

const TREE_NODE_LEAF: u8 = 0x00;
const TREE_NODE_SPLIT_HORIZONTAL: u8 = 0x01;
const TREE_NODE_SPLIT_VERTICAL: u8 = 0x02;
const MIN_TREE_RATIO_U8: u8 = 1;
const MAX_TREE_RATIO_U8: u8 = 254;

const TAB_KIND_GRAPH: u8 = 0;
const TAB_KIND_ANALYTICS: u8 = 1;
const TAB_KIND_GRAPH_WITH_SETTINGS: u8 = 2;
const TAB_KIND_FORMULA: u8 = 3;

const FORMULA_FLAG_INVERT_Y: u8 = 0x01;
const FORMULA_FLAG_RESERVED_MASK: u8 = 0xFE;

const EXPR_FLAG_VISIBLE: u8 = 0x01;
const EXPR_FLAG_HAS_COLOR: u8 = 0x02;
const EXPR_FLAG_HAS_LABEL: u8 = 0x04;
const EXPR_FLAG_RESERVED_MASK: u8 = 0xF8;

#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub(crate) struct FormulaCodecLimits {
    pub max_expr_bytes: usize,
    pub max_total_bytes: usize,
}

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

fn encode_tree_node(
    node: &ShareLayoutNode,
    pane_count: usize,
    depth: usize,
    seen_panes: &mut [bool],
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if depth > MAX_TREE_DEPTH {
        return Err(format!("layout tree depth exceeds {MAX_TREE_DEPTH}"));
    }

    match node {
        ShareLayoutNode::Leaf { pane_index } => {
            if *pane_index >= pane_count {
                return Err(format!("layout tree leaf pane_index {pane_index} out of bounds"));
            }

            if seen_panes[*pane_index] {
                return Err(format!("duplicate layout tree leaf pane_index {pane_index}"));
            }

            seen_panes[*pane_index] = true;
            out.push(TREE_NODE_LEAF);
            out.push(*pane_index as u8);
            Ok(())
        },
        ShareLayoutNode::Split {
            orientation,
            ratio,
            first,
            second,
        } => {
            if !ratio.is_finite() || *ratio <= 0.0 || *ratio >= 1.0 {
                return Err(String::from(
                    "layout tree split ratio must be strictly between 0 and 1",
                ));
            }

            let ratio_quantized = (ratio * 255.0)
                .round()
                .clamp(f64::from(MIN_TREE_RATIO_U8), f64::from(MAX_TREE_RATIO_U8))
                as u8;
            let tag = match orientation {
                SharePaneOrientation::Horizontal => TREE_NODE_SPLIT_HORIZONTAL,
                SharePaneOrientation::Vertical => TREE_NODE_SPLIT_VERTICAL,
            };

            out.push(tag);
            out.push(ratio_quantized);
            encode_tree_node(first, pane_count, depth + 1, seen_panes, out)?;
            encode_tree_node(second, pane_count, depth + 1, seen_panes, out)
        },
    }
}

fn encode_layout_tree(tree: &ShareLayoutNode, pane_count: usize, out: &mut Vec<u8>) -> Result<(), String> {
    let mut seen_panes = vec![false; pane_count];
    encode_tree_node(tree, pane_count, 0, &mut seen_panes, out)?;

    if seen_panes.iter().any(|&seen| !seen) {
        return Err(String::from("layout tree is missing one or more pane leaves"));
    }

    Ok(())
}

fn encode_formula_tab(
    title: &str,
    invert_y: bool,
    expressions: &[ShareFormulaExpression],
    formula_limits: FormulaCodecLimits,
    total_formula_exprs: &mut usize,
    total_formula_bytes: &mut usize,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if expressions.len() > MAX_FORMULA_EXPRESSIONS_PER_TAB {
        return Err(format!(
            "formula tab expression count must be 0..={MAX_FORMULA_EXPRESSIONS_PER_TAB}"
        ));
    }

    *total_formula_exprs += expressions.len();
    if *total_formula_exprs > MAX_TOTAL_FORMULA_EXPRESSIONS {
        return Err(format!(
            "total formula expression count exceeds {MAX_TOTAL_FORMULA_EXPRESSIONS}"
        ));
    }

    out.push(TAB_KIND_FORMULA);

    let title_bytes = truncate_utf8(title, MAX_TITLE_BYTES);
    out.push(title_bytes.len() as u8);
    out.extend_from_slice(title_bytes);

    let formula_flags = if invert_y { FORMULA_FLAG_INVERT_Y } else { 0u8 };
    out.push(formula_flags);
    out.push(expressions.len() as u8);

    for expr in expressions {
        let label_bytes = expr
            .label
            .as_deref()
            .map(|raw| truncate_utf8(raw.trim(), MAX_TITLE_BYTES))
            .filter(|bytes| !bytes.is_empty());

        let expr_bytes = expr.expression.as_bytes();
        if expr_bytes.len() > formula_limits.max_expr_bytes || expr_bytes.len() > usize::from(u16::MAX) {
            return Err(format!(
                "formula expression length {} exceeds {}",
                expr_bytes.len(),
                formula_limits.max_expr_bytes
            ));
        }

        *total_formula_bytes = total_formula_bytes
            .checked_add(expr_bytes.len())
            .ok_or("formula byte count overflow")?;
        if *total_formula_bytes > formula_limits.max_total_bytes {
            return Err(format!(
                "total formula expression bytes exceed {}",
                formula_limits.max_total_bytes
            ));
        }

        let mut row_flags = 0u8;
        if expr.visible {
            row_flags |= EXPR_FLAG_VISIBLE;
        }
        if expr.color.is_some() {
            row_flags |= EXPR_FLAG_HAS_COLOR;
        }
        if label_bytes.is_some() {
            row_flags |= EXPR_FLAG_HAS_LABEL;
        }
        out.push(row_flags);

        if let Some(rgb) = expr.color {
            out.extend_from_slice(&rgb);
        }

        if let Some(bytes) = label_bytes {
            out.push(bytes.len() as u8);
            out.extend_from_slice(bytes);
        }

        let expr_len = expr_bytes.len() as u16;
        out.extend_from_slice(&expr_len.to_le_bytes());
        out.extend_from_slice(expr_bytes);
    }

    Ok(())
}

pub(crate) fn encode_layout_v2(
    layout: &ShareWorkspaceLayout,
    dataset_count: usize,
    formula_limits: FormulaCodecLimits,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if layout.panes.is_empty() || layout.panes.len() > MAX_PANES {
        return Err(format!("pane count must be 1..={MAX_PANES}"));
    }

    let mut layout_flags = match layout.orientation {
        SharePaneOrientation::Horizontal => 0u8,
        SharePaneOrientation::Vertical => LAYOUT_FLAG_VERTICAL,
    };
    if layout.tree.is_some() {
        layout_flags |= LAYOUT_FLAG_HAS_TREE;
    }

    out.push(layout_flags);
    out.push(layout.panes.len() as u8);

    let mut total_tabs = 0usize;
    let mut total_formula_exprs = 0usize;
    let mut total_formula_bytes = 0usize;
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
                ShareEditorTab::Formula {
                    title,
                    invert_y,
                    expressions,
                } => {
                    encode_formula_tab(
                        title,
                        *invert_y,
                        expressions,
                        formula_limits,
                        &mut total_formula_exprs,
                        &mut total_formula_bytes,
                        out,
                    )?;
                },
            }
        }
    }

    if let Some(tree) = &layout.tree {
        encode_layout_tree(tree, layout.panes.len(), out)?;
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

fn decode_tree_node(
    reader: &mut ByteReader<'_>,
    pane_count: usize,
    depth: usize,
    seen_panes: &mut [bool],
) -> Result<ShareLayoutNode, String> {
    if depth > MAX_TREE_DEPTH {
        return Err(format!("layout tree depth exceeds {MAX_TREE_DEPTH}"));
    }

    let tag = reader.read_u8()?;
    match tag {
        TREE_NODE_LEAF => {
            let pane_index = usize::from(reader.read_u8()?);
            if pane_index >= pane_count {
                return Err(format!("layout tree leaf pane_index {pane_index} out of bounds"));
            }

            if seen_panes[pane_index] {
                return Err(format!("duplicate layout tree leaf pane_index {pane_index}"));
            }

            seen_panes[pane_index] = true;
            Ok(ShareLayoutNode::Leaf { pane_index })
        },
        TREE_NODE_SPLIT_HORIZONTAL | TREE_NODE_SPLIT_VERTICAL => {
            let ratio_u8 = reader.read_u8()?;
            if !(MIN_TREE_RATIO_U8..=MAX_TREE_RATIO_U8).contains(&ratio_u8) {
                return Err(format!(
                    "invalid layout tree split ratio byte: {ratio_u8} (must be {MIN_TREE_RATIO_U8}..={MAX_TREE_RATIO_U8})"
                ));
            }

            let orientation = if tag == TREE_NODE_SPLIT_HORIZONTAL {
                SharePaneOrientation::Horizontal
            } else {
                SharePaneOrientation::Vertical
            };
            let ratio = f64::from(ratio_u8) / 255.0;
            let first = decode_tree_node(reader, pane_count, depth + 1, seen_panes)?;
            let second = decode_tree_node(reader, pane_count, depth + 1, seen_panes)?;

            Ok(ShareLayoutNode::Split {
                orientation,
                ratio,
                first: Box::new(first),
                second: Box::new(second),
            })
        },
        other => Err(format!("invalid layout tree node tag: {other}")),
    }
}

fn decode_layout_tree(reader: &mut ByteReader<'_>, pane_count: usize) -> Result<ShareLayoutNode, String> {
    let mut seen_panes = vec![false; pane_count];
    let root = decode_tree_node(reader, pane_count, 0, &mut seen_panes)?;

    if seen_panes.iter().any(|&seen| !seen) {
        return Err(String::from("layout tree is missing one or more pane leaves"));
    }

    Ok(root)
}

fn decode_formula_tab(
    reader: &mut ByteReader<'_>,
    title: String,
    formula_limits: FormulaCodecLimits,
    total_formula_exprs: &mut usize,
    total_formula_bytes: &mut usize,
) -> Result<ShareEditorTab, String> {
    let formula_flags = reader.read_u8()?;
    if (formula_flags & FORMULA_FLAG_RESERVED_MASK) != 0 {
        return Err(format!("invalid formula tab flags: {formula_flags:#04x}"));
    }

    let invert_y = (formula_flags & FORMULA_FLAG_INVERT_Y) != 0;
    let expr_count = usize::from(reader.read_u8()?);
    if expr_count > MAX_FORMULA_EXPRESSIONS_PER_TAB {
        return Err(format!("invalid formula expression count: {expr_count}"));
    }

    *total_formula_exprs += expr_count;
    if *total_formula_exprs > MAX_TOTAL_FORMULA_EXPRESSIONS {
        return Err(format!(
            "total formula expression count exceeds {MAX_TOTAL_FORMULA_EXPRESSIONS}"
        ));
    }

    let mut expressions = Vec::with_capacity(expr_count);
    for _ in 0..expr_count {
        let row_flags = reader.read_u8()?;
        if (row_flags & EXPR_FLAG_RESERVED_MASK) != 0 {
            return Err(format!("invalid formula row flags: {row_flags:#04x}"));
        }

        let visible = (row_flags & EXPR_FLAG_VISIBLE) != 0;
        let has_color = (row_flags & EXPR_FLAG_HAS_COLOR) != 0;
        let has_label = (row_flags & EXPR_FLAG_HAS_LABEL) != 0;

        let color = if has_color {
            let rgb = reader.read_slice(3)?;
            Some([rgb[0], rgb[1], rgb[2]])
        } else {
            None
        };

        let label = if has_label {
            let raw_label = reader.read_utf8(MAX_TITLE_BYTES)?;
            (!raw_label.is_empty()).then_some(raw_label)
        } else {
            None
        };

        let len_bytes = reader.read_slice(2)?;
        let expr_len = usize::from(u16::from_le_bytes([len_bytes[0], len_bytes[1]]));
        if expr_len > formula_limits.max_expr_bytes {
            return Err(format!(
                "formula expression length {expr_len} exceeds {}",
                formula_limits.max_expr_bytes
            ));
        }

        *total_formula_bytes = total_formula_bytes
            .checked_add(expr_len)
            .ok_or("formula byte count overflow")?;
        if *total_formula_bytes > formula_limits.max_total_bytes {
            return Err(format!(
                "total formula expression bytes exceed {}",
                formula_limits.max_total_bytes
            ));
        }

        let expr_slice = reader.read_slice(expr_len)?;
        let expression = std::str::from_utf8(expr_slice)
            .map(str::to_string)
            .map_err(|err| format!("invalid UTF-8 formula expression: {err}"))?;

        expressions.push(ShareFormulaExpression {
            expression,
            label,
            color,
            visible,
        });
    }

    Ok(ShareEditorTab::Formula {
        title,
        invert_y,
        expressions,
    })
}

pub(crate) fn decode_layout_v2(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
    formula_limits: FormulaCodecLimits,
) -> Result<ShareWorkspaceLayout, String> {
    let layout_flags = reader.read_u8()?;
    if (layout_flags & LAYOUT_FLAG_RESERVED_MASK) != 0 {
        return Err(format!("invalid layout flags: {layout_flags:#04x}"));
    }

    let orientation = if (layout_flags & LAYOUT_FLAG_VERTICAL) != 0 {
        SharePaneOrientation::Vertical
    } else {
        SharePaneOrientation::Horizontal
    };
    let has_tree = (layout_flags & LAYOUT_FLAG_HAS_TREE) != 0;

    let pane_count = usize::from(reader.read_u8()?);
    if pane_count == 0 || pane_count > MAX_PANES {
        return Err(format!("invalid pane count: {pane_count}"));
    }

    let mut panes = Vec::with_capacity(pane_count);
    let mut total_tabs = 0usize;
    let mut total_formula_exprs = 0usize;
    let mut total_formula_bytes = 0usize;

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
                TAB_KIND_FORMULA => {
                    let tab = decode_formula_tab(
                        reader,
                        title,
                        formula_limits,
                        &mut total_formula_exprs,
                        &mut total_formula_bytes,
                    )?;
                    tabs.push(tab);
                },
                other => return Err(format!("invalid tab kind: {other}")),
            }
        }

        panes.push(ShareLayoutPane {
            active_tab_index,
            tabs,
        });
    }

    let tree = if has_tree {
        let decoded_tree = decode_layout_tree(reader, panes.len())?;
        Some(decoded_tree)
    } else {
        None
    };

    Ok(ShareWorkspaceLayout {
        orientation,
        panes,
        tree,
    })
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
        tree: None,
    }))
}
