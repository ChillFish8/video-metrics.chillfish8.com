use crate::analytics::compute_summary;
use crate::expr::{
    FormulaEvalOutput,
    MAX_AGGREGATES,
    MAX_EVAL_FRAMES,
    MAX_EXPR_DEPTH,
    MAX_EXPR_LEN,
    MAX_EXPR_NODES,
    VariableBinding,
    VariableDef,
    compile_formula,
    eval_formula_slices,
};
use crate::expr_bridge::utf8_byte_to_utf16_offset;
use crate::types::MetricKind;

fn var_series(name: &str, idx: usize) -> VariableDef {
    VariableDef {
        name: String::from(name),
        binding: VariableBinding::Series(idx),
    }
}

fn var_error(name: &str, msg: &str) -> VariableDef {
    VariableDef {
        name: String::from(name),
        binding: VariableBinding::Error(String::from(msg)),
    }
}

fn butter_vars() -> Vec<VariableDef> {
    vec![
        var_series("norm3", 0),
        var_series("qnorm", 1),
        var_series("max", 2),
        var_series("d1", 0),
        var_series("d1.3norm", 0),
        var_series("d1.qnorm", 1),
        var_series("d1.inf", 2),
    ]
}

fn eval_ok(
    source: &str,
    frame_count: usize,
    frame_offset: usize,
    fps: Option<f64>,
    vars: &[VariableDef],
    series: &[&[f64]],
) -> FormulaEvalOutput {
    eval_formula_slices(source, frame_count, frame_offset, fps, vars, series)
        .expect("bridge invariants should hold")
        .expect("formula should compile")
}

#[test]
fn av1ate_score_expr_parity_valid_formulas() {
    let norm3 = [1.0, 1.2, 0.8];
    let qnorm = [1.4, 1.0, 1.6];
    let max_col = [1.2, 2.0, 1.5];
    let vars = butter_vars();
    let series: &[&[f64]] = &[&norm3, &qnorm, &max_col];

    let out = eval_ok("norm3", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![1.0, 1.2, 0.8]);

    let out = eval_ok("qnorm", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![1.4, 1.0, 1.6]);

    let out = eval_ok("max", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![1.2, 2.0, 1.5]);

    let out = eval_ok("max(norm3, qnorm * 0.85)", 3, 0, None, &vars, series);
    assert!((out.values[0] - 1.19).abs() < 1e-12);
    assert!((out.values[1] - 1.2).abs() < 1e-12);
    assert!((out.values[2] - 1.36).abs() < 1e-12);

    let out = eval_ok("min(max, norm3)", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![1.0, 1.2, 0.8]);

    let out = eval_ok("clamp(max, 0.5, 1.5)", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![1.2, 1.5, 1.5]);

    let out = eval_ok("pow(max, 3)", 3, 0, None, &vars, series);
    assert!((out.values[0] - 1.728).abs() < 1e-12);
    assert!((out.values[1] - 8.0).abs() < 1e-12);
    assert!((out.values[2] - 3.375).abs() < 1e-12);

    let out = eval_ok("sqrt(4.0)", 3, 0, None, &vars, series);
    assert_eq!(out.values, vec![2.0, 2.0, 2.0]);

    let out = eval_ok("abs(norm3 - max)", 3, 0, None, &vars, series);
    assert!((out.values[0] - 0.2).abs() < 1e-12);
    assert!((out.values[1] - 0.8).abs() < 1e-12);
    assert!((out.values[2] - 0.7).abs() < 1e-12);

    let out = eval_ok("abs(-norm3) + --0.2", 3, 0, None, &vars, series);
    assert!((out.values[0] - 1.2).abs() < 1e-12);
    assert!((out.values[1] - 1.4).abs() < 1e-12);
    assert!((out.values[2] - 1.0).abs() < 1e-12);

    let out = eval_ok("if(max > 1.5, max * 0.6, norm3)", 3, 0, None, &vars, series);
    assert!((out.values[0] - 1.0).abs() < 1e-12);
    assert!((out.values[1] - 1.2).abs() < 1e-12);
    assert!((out.values[2] - 0.8).abs() < 1e-12);

    let out = eval_ok("d1.3norm + d1.qnorm + d1.inf", 3, 0, None, &vars, series);
    assert!((out.values[0] - 3.6).abs() < 1e-12);
}

#[test]
fn dotted_dataset_identifiers_with_leading_digit_suffix() {
    let norm3 = [1.0, 1.2, 0.8];
    let qnorm = [1.4, 1.0, 1.6];
    let inf_norm = [2.0, 3.5, 2.5];
    let vars = vec![
        var_series("butter.3norm", 0),
        var_series("butter.qnorm", 1),
        var_series("butter.inf", 2),
        var_series("_123clip.3norm", 0),
    ];
    let series: &[&[f64]] = &[&norm3, &qnorm, &inf_norm];

    let out = eval_ok(
        "butter.3norm + 0.25 * max(0, butter.inf - 2.5)",
        3,
        0,
        None,
        &vars,
        series,
    );
    assert!((out.values[0] - 1.0).abs() < 1e-12);
    assert!((out.values[1] - 1.45).abs() < 1e-12);
    assert!((out.values[2] - 0.8).abs() < 1e-12);
    assert!(out.warning.is_none());

    let qnorm_out = eval_ok(
        "max(butter.3norm, butter.qnorm * 0.85)",
        3,
        0,
        None,
        &vars,
        series,
    );
    assert!((qnorm_out.values[0] - 1.19).abs() < 1e-12);
    assert!((qnorm_out.values[1] - 1.2).abs() < 1e-12);
    assert!((qnorm_out.values[2] - 1.36).abs() < 1e-12);

    let prefixed = eval_ok("_123clip.3norm + 1.5", 3, 0, None, &vars, series);
    assert!((prefixed.values[0] - 2.5).abs() < 1e-12);
}

#[test]
fn if_comparison_operators() {
    let values = [1.0, 2.0, 3.0];
    let vars = vec![var_series("x", 0)];
    let series: &[&[f64]] = &[&values];

    assert_eq!(
        eval_ok("if(x < 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![1.0, 0.0, 0.0]
    );
    assert_eq!(
        eval_ok("if(x <= 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![1.0, 1.0, 0.0]
    );
    assert_eq!(
        eval_ok("if(x > 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![0.0, 0.0, 1.0]
    );
    assert_eq!(
        eval_ok("if(x >= 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![0.0, 1.0, 1.0]
    );
    assert_eq!(
        eval_ok("if(x == 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![0.0, 1.0, 0.0]
    );
    assert_eq!(
        eval_ok("if(x != 2, 1, 0)", 3, 0, None, &vars, series).values,
        vec![1.0, 0.0, 1.0]
    );
}

#[test]
fn rejects_invalid_syntax_and_literals() {
    let vars = butter_vars();
    let invalid_cases = [
        "",
        "   ",
        "norm3 1",
        "foo",
        "foo(1)",
        "min(1)",
        "min(1,2,3)",
        "if(norm3,1,2)",
        "norm3 > 1",
        "norm3 == 1",
        "1.",
        "1.2.3",
        "1e400",
        "1e",
        "1e+",
        "d1.",
        "d1.qnorm(1)",
        "clamp(1, 2)",
        "(1 + 2",
    ];

    for case in invalid_cases {
        let result = compile_formula(case, &vars, None);
        assert!(result.is_err(), "expected '{case}' to fail compilation");
    }
}

#[test]
fn precedence_and_associativity() {
    let cases = [
        ("-2^2", -4.0),
        ("(-2)^2", 4.0),
        ("2^3^2", 512.0),
        ("2^-3", 0.125),
        ("-2^-3", -0.125),
        ("2^-3^2", 2.0_f64.powf(-9.0)),
        ("2^+3", 8.0),
        ("10 - 3 - 2", 5.0),
        ("24 / 6 / 2", 2.0),
        ("2 + 3 * 4", 14.0),
        ("1.5e2", 150.0),
        ("2.5E-1", 0.25),
    ];

    for (expr, expected) in cases {
        let out = eval_ok(expr, 1, 0, None, &[], &[]);
        assert!(
            (out.values[0] - expected).abs() < 1e-12,
            "expr '{expr}': got {}, expected {expected}",
            out.values[0]
        );
    }
}

#[test]
fn constants_builtins_and_unary_math_functions() {
    let out = eval_ok("pi + e + tau", 1, 0, None, &[], &[]);
    let expected = std::f64::consts::PI + std::f64::consts::E + std::f64::consts::TAU;
    assert!((out.values[0] - expected).abs() < 1e-12);

    let out = eval_ok("frame + i * 10 + t * 24", 3, 100, Some(24.0), &[], &[]);
    assert!((out.values[0] - 200.0).abs() < 1e-12);
    assert!((out.values[1] - 212.0).abs() < 1e-12);
    assert!((out.values[2] - 224.0).abs() < 1e-12);

    let out = eval_ok(
        "ln(e) + log(e) + log10(100) + log2(8) + exp(0)",
        1,
        0,
        None,
        &[],
        &[],
    );
    assert!((out.values[0] - 8.0).abs() < 1e-12);

    let out = eval_ok(
        "floor(1.9) + ceil(1.1) + round(1.6) + trunc(-1.9)",
        1,
        0,
        None,
        &[],
        &[],
    );
    assert!((out.values[0] - 4.0).abs() < 1e-12);

    let out = eval_ok("sin(0) + cos(0) + tan(0)", 1, 0, None, &[], &[]);
    assert!((out.values[0] - 1.0).abs() < 1e-12);

    let sign_inputs = [0.0, -0.0, 3.0, -3.0, f64::NAN];
    let vars = vec![var_series("x", 0)];
    let out = eval_ok("sign(x)", 5, 0, None, &vars, &[&sign_inputs]);
    assert_eq!(out.values[0], 0.0);
    assert_eq!(out.values[1], 0.0);
    assert_eq!(out.values[2], 1.0);
    assert_eq!(out.values[3], -1.0);
    assert!(out.values[4].is_nan());
    assert!(out.warning.is_none());
}

#[test]
fn aggregates_and_nested_aggregates_match_analytics() {
    let data = [
        10.0,
        20.0,
        30.0,
        f64::NAN,
        40.0,
        50.0,
        60.0,
        70.0,
        80.0,
        90.0,
        100.0,
    ];
    let vars = vec![var_series("d1", 0)];
    let series: &[&[f64]] = &[&data];

    let summary = compute_summary(&data, None, None, MetricKind::Ssimu2, 0);

    let check = |expr: &str, expected: f64| {
        let out = eval_ok(expr, data.len(), 0, None, &vars, series);
        assert!(
            (out.values[0] - expected).abs() < 1e-12,
            "aggregate '{expr}': got {}, expected {expected}",
            out.values[0]
        );
    };

    check("mean(d1)", summary.mean);
    check("median(d1)", summary.median);
    check("std(d1)", summary.std);
    check("min_all(d1)", summary.min);
    check("max_all(d1)", summary.max);
    check("p1(d1)", summary.p1);
    check("p5(d1)", summary.p5);
    check("p95(d1)", summary.p95);
    check("p99(d1)", summary.p99);

    let mad_out = eval_ok("mean(abs(d1 - mean(d1)))", data.len(), 0, None, &vars, series);
    let expected_mad = data
        .iter()
        .copied()
        .filter(|val| val.is_finite())
        .map(|val| (val - summary.mean).abs())
        .sum::<f64>()
        / 10.0;
    assert!((mad_out.values[0] - expected_mad).abs() < 1e-12);
}

#[test]
fn domain_nan_and_short_circuit_safety() {
    let x = [0.0, 2.0, -1.0, f64::NAN];
    let vars = vec![var_series("x", 0)];
    let series: &[&[f64]] = &[&x];

    let div_out = eval_ok("1 / x", 4, 0, None, &vars, series);
    assert!(div_out.values[0].is_nan());
    assert!((div_out.values[1] - 0.5).abs() < 1e-12);
    assert!((div_out.values[2] - (-1.0)).abs() < 1e-12);
    assert!(div_out.values[3].is_nan());
    assert_eq!(div_out.warning.as_deref(), Some("division by zero"));

    let zero_div = eval_ok("0 / 0", 1, 0, None, &[], &[]);
    assert!(zero_div.values[0].is_nan());
    assert_eq!(zero_div.warning.as_deref(), Some("division by zero"));

    let sqrt_neg = eval_ok("sqrt(-1)", 1, 0, None, &[], &[]);
    assert!(sqrt_neg.values[0].is_nan());
    assert_eq!(sqrt_neg.warning.as_deref(), Some("sqrt() of negative value"));

    let ln_zero = eval_ok("ln(0)", 1, 0, None, &[], &[]);
    assert!(ln_zero.values[0].is_nan());
    assert_eq!(
        ln_zero.warning.as_deref(),
        Some("logarithm of non-positive value")
    );

    let ln_neg = eval_ok("ln(-1)", 1, 0, None, &[], &[]);
    assert!(ln_neg.values[0].is_nan());
    assert_eq!(ln_neg.warning.as_deref(), Some("logarithm of non-positive value"));

    let pow_neg = eval_ok("(-2)^0.5", 1, 0, None, &[], &[]);
    assert!(pow_neg.values[0].is_nan());
    assert_eq!(pow_neg.warning.as_deref(), Some("non-finite power result"));

    let pow_ovf = eval_ok("10^400", 1, 0, None, &[], &[]);
    assert!(pow_ovf.values[0].is_nan());
    assert_eq!(pow_ovf.warning.as_deref(), Some("non-finite power result"));

    let exp_ovf = eval_ok("exp(1000)", 1, 0, None, &[], &[]);
    assert!(exp_ovf.values[0].is_nan());
    assert_eq!(exp_ovf.warning.as_deref(), Some("non-finite overflow"));

    let clamp_inv = eval_ok("clamp(x, 2, 1)", 4, 0, None, &vars, series);
    assert!(clamp_inv.values.iter().all(|val| val.is_nan()));
    assert_eq!(
        clamp_inv.warning.as_deref(),
        Some("clamp() lower bound exceeds upper bound")
    );

    let nan_only = [f64::NAN];
    let clamp_nan_bound = eval_ok("clamp(1, x, 2)", 1, 0, None, &vars, &[&nan_only]);
    assert!(clamp_nan_bound.values[0].is_nan());
    assert_eq!(
        clamp_nan_bound.warning.as_deref(),
        Some("clamp() bounds must be finite")
    );

    let inf_only = [f64::INFINITY];
    let clamp_inf_bound = eval_ok("clamp(1, 0, x)", 1, 0, None, &vars, &[&inf_only]);
    assert!(clamp_inf_bound.values[0].is_nan());
    assert_eq!(
        clamp_inf_bound.warning.as_deref(),
        Some("clamp() bounds must be finite")
    );

    let clamp_nan_val = eval_ok("clamp(x, 0, 1)", 1, 0, None, &vars, &[&nan_only]);
    assert!(clamp_nan_val.values[0].is_nan());
    assert!(clamp_nan_val.warning.is_none());

    let short_circuit = eval_ok("if(x > 0, 1 / x, 0)", 3, 0, None, &vars, &[&[0.0, 2.0, -1.0]]);
    assert_eq!(short_circuit.values, vec![0.0, 0.5, 0.0]);
    assert!(short_circuit.warning.is_none());

    let nan_cond = eval_ok("if(x > 0, 1, 2)", 1, 0, None, &vars, &[&nan_only]);
    assert!(nan_cond.values[0].is_nan());
    assert!(nan_cond.warning.is_none());

    let min_nan = eval_ok("min(1, x)", 1, 0, None, &vars, &[&nan_only]);
    assert!(min_nan.values[0].is_nan());
    assert!(min_nan.warning.is_none());

    let max_nan = eval_ok("max(1, x)", 1, 0, None, &vars, &[&nan_only]);
    assert!(max_nan.values[0].is_nan());
    assert!(max_nan.warning.is_none());
}

#[test]
fn zero_frames_and_time_variable_fps_checks() {
    let vars = vec![var_series("x", 0)];
    let empty: [f64; 0] = [];

    let out = eval_ok("x + 1", 0, 0, None, &vars, &[&empty]);
    assert!(out.values.is_empty());
    assert_eq!(out.stats.frame_count, 0);
    assert_eq!(out.stats.finite_count, 0);
    assert_eq!(out.stats.missing_count, 0);
    assert!(out.stats.mean.is_nan());
    assert!(out.warning.is_none());

    let err = compile_formula("unknown_var + 1", &vars, None).expect_err("should fail at 0 frames");
    assert!(err.message.contains("unknown variable"));

    for bad_fps in [None, Some(0.0), Some(-24.0), Some(f64::NAN), Some(f64::INFINITY)] {
        let err = compile_formula("1 + t", &[], bad_fps).expect_err("t without valid fps must fail");
        assert_eq!(err.message, "variable 't' requires FPS to be set");
        assert_eq!((err.start, err.end), (4, 5));
    }
}

#[test]
fn variable_binding_errors_and_utf16_spans() {
    let vars = vec![var_error("ssimu2", "variable 'ssimu2' is ambiguous")];
    let err = compile_formula("ssimu2 + 1", &vars, None).expect_err("ambiguous var should fail");
    assert_eq!(err.message, "variable 'ssimu2' is ambiguous");
    assert_eq!((err.start, err.end), (0, 6));

    let source = "1 + 😀 + foo";
    let err = compile_formula(source, &[], None).expect_err("emoji char should fail with exact span");
    assert_eq!((err.start, err.end), (4, 8));
    assert_eq!(utf8_byte_to_utf16_offset(source, err.start), 4);
    assert_eq!(utf8_byte_to_utf16_offset(source, err.end), 6);
    assert_eq!(utf8_byte_to_utf16_offset(source, 11), 9);
    assert_eq!(utf8_byte_to_utf16_offset(source, 14), 12);
}

#[test]
fn enforces_slice_bounds_and_dos_caps() {
    let vars = vec![var_series("x", 0)];
    let compiled = compile_formula("x + 1", &vars, None).expect("valid formula");

    let short = [1.0, 2.0];
    let err = compiled
        .evaluate(3, 0, None, &[&short])
        .expect_err("mismatched slice len must return Err");
    assert!(err.contains("does not match frame count"));

    let over_frames = compiled
        .evaluate(MAX_EVAL_FRAMES + 1, 0, None, &[&short])
        .expect_err("over max frames must return Err");
    assert!(over_frames.contains("exceeds maximum supported"));

    let too_long = format!("1{}", " + 1".repeat(MAX_EXPR_LEN / 4 + 1));
    assert!(compile_formula(&too_long, &[], None).is_err());

    let ok_parens = format!("{}1{}", "(".repeat(MAX_EXPR_DEPTH), ")".repeat(MAX_EXPR_DEPTH));
    assert!(compile_formula(&ok_parens, &[], None).is_ok());
    let bad_parens = format!(
        "{}1{}",
        "(".repeat(MAX_EXPR_DEPTH + 1),
        ")".repeat(MAX_EXPR_DEPTH + 1)
    );
    assert!(compile_formula(&bad_parens, &[], None).is_err());

    let ok_unary = format!("{}1", "-".repeat(MAX_EXPR_DEPTH));
    assert!(compile_formula(&ok_unary, &[], None).is_ok());
    let bad_unary = format!("{}1", "-".repeat(MAX_EXPR_DEPTH + 1));
    assert!(compile_formula(&bad_unary, &[], None).is_err());

    let ok_pow = format!("{}2", "2^".repeat(MAX_EXPR_DEPTH));
    assert!(compile_formula(&ok_pow, &[], None).is_ok());
    let bad_pow = format!("{}2", "2^".repeat(MAX_EXPR_DEPTH + 1));
    assert!(compile_formula(&bad_pow, &[], None).is_err());

    let ok_calls = format!("{}1{}", "abs(".repeat(MAX_EXPR_DEPTH), ")".repeat(MAX_EXPR_DEPTH));
    assert!(compile_formula(&ok_calls, &[], None).is_ok());
    let bad_calls = format!(
        "{}1{}",
        "abs(".repeat(MAX_EXPR_DEPTH + 1),
        ")".repeat(MAX_EXPR_DEPTH + 1)
    );
    assert!(compile_formula(&bad_calls, &[], None).is_err());

    let ok_aggs = vec!["mean(x)"; MAX_AGGREGATES].join(" + ");
    assert!(compile_formula(&ok_aggs, &vars, None).is_ok());
    let bad_aggs = vec!["mean(x)"; MAX_AGGREGATES + 1].join(" + ");
    assert!(compile_formula(&bad_aggs, &vars, None).is_err());

    let too_many_nodes = vec!["1"; MAX_EXPR_NODES].join(" + ");
    assert!(compile_formula(&too_many_nodes, &[], None).is_err());
}

#[test]
fn scale_34526_frames_evaluates_accurately() {
    let frame_count = 34_526usize;
    let norm3: Vec<f64> = (0..frame_count)
        .map(|idx| 0.5 + (idx % 100) as f64 * 0.01)
        .collect();
    let qnorm: Vec<f64> = (0..frame_count)
        .map(|idx| 0.6 + (idx % 50) as f64 * 0.02)
        .collect();
    let vars = vec![var_series("norm3", 0), var_series("qnorm", 1)];

    let out = eval_ok(
        "max(norm3, qnorm * 0.85)",
        frame_count,
        0,
        None,
        &vars,
        &[&norm3, &qnorm],
    );

    assert_eq!(out.values.len(), frame_count);
    assert_eq!(out.stats.frame_count, frame_count);
    assert_eq!(out.stats.finite_count, frame_count);
    assert_eq!(out.stats.missing_count, 0);
    assert!(out.warning.is_none());

    for idx in [0, 17, 1024, 15_000, frame_count - 1] {
        let expected = norm3[idx].max(qnorm[idx] * 0.85);
        assert!((out.values[idx] - expected).abs() < 1e-12);
    }
}

#[test]
fn rescale_auto_normalizes_constant_nan_and_enforces_aggregate_cap() {
    let vars = vec![var_series("x", 0)];

    let varying = [10.0, 20.0, 30.0, 50.0];
    let out = eval_ok("rescale(x)", 4, 0, None, &vars, &[&varying]);
    assert!(out.warning.is_none());
    assert!((out.values[0] - 0.0).abs() < 1e-12);
    assert!((out.values[1] - 0.25).abs() < 1e-12);
    assert!((out.values[2] - 0.5).abs() < 1e-12);
    assert!((out.values[3] - 1.0).abs() < 1e-12);

    let with_nan = [10.0, f64::NAN, 30.0, 50.0];
    let nan_out = eval_ok("rescale(x)", 4, 0, None, &vars, &[&with_nan]);
    assert!(nan_out.warning.is_none());
    assert!((nan_out.values[0] - 0.0).abs() < 1e-12);
    assert!(nan_out.values[1].is_nan());
    assert!((nan_out.values[2] - 0.5).abs() < 1e-12);
    assert!((nan_out.values[3] - 1.0).abs() < 1e-12);

    let constant = [42.0, 42.0, f64::NAN, 42.0];
    let const_out = eval_ok("rescale(x)", 4, 0, None, &vars, &[&constant]);
    assert!(const_out.warning.is_none());
    assert!((const_out.values[0] - 0.5).abs() < 1e-12);
    assert!((const_out.values[1] - 0.5).abs() < 1e-12);
    assert!(const_out.values[2].is_nan());
    assert!((const_out.values[3] - 0.5).abs() < 1e-12);

    let all_nan = [f64::NAN, f64::NAN];
    let all_nan_out = eval_ok("rescale(x)", 2, 0, None, &vars, &[&all_nan]);
    assert!(all_nan_out.warning.is_none());
    assert!(all_nan_out.values.iter().all(|val| val.is_nan()));

    let nested = eval_ok("rescale(rescale(x * 2 + 1))", 4, 0, None, &vars, &[&varying]);
    assert!(nested.warning.is_none());
    assert!((nested.values[0] - 0.0).abs() < 1e-12);
    assert!((nested.values[3] - 1.0).abs() < 1e-12);

    let ok_rescales = vec!["rescale(x)"; MAX_AGGREGATES].join(" + ");
    assert!(compile_formula(&ok_rescales, &vars, None).is_ok());

    let over_rescales = vec!["rescale(x)"; MAX_AGGREGATES + 1].join(" + ");
    assert!(compile_formula(&over_rescales, &vars, None).is_err());

    let mixed_over = format!("mean(x) + {}", vec!["rescale(x)"; MAX_AGGREGATES].join(" + "));
    assert!(compile_formula(&mixed_over, &vars, None).is_err());
}

#[test]
fn rescale_bounds_supports_ascending_inverted_clamping_warnings_and_arity_errors() {
    let vars = vec![var_series("x", 0)];

    let asc_vals = [-5.0, 0.0, 50.0, 100.0, 150.0, f64::NAN];
    let asc = eval_ok("rescale(x, 0, 100)", 6, 0, None, &vars, &[&asc_vals]);
    assert!(asc.warning.is_none());
    assert_eq!(asc.values[0], 0.0);
    assert_eq!(asc.values[1], 0.0);
    assert!((asc.values[2] - 0.5).abs() < 1e-12);
    assert_eq!(asc.values[3], 1.0);
    assert_eq!(asc.values[4], 1.0);
    assert!(asc.values[5].is_nan());

    let inv_vals = [0.0, 2.5, 5.0, 10.0, -1.0];
    let inv = eval_ok("rescale(x, 5, 0)", 5, 0, None, &vars, &[&inv_vals]);
    assert!(inv.warning.is_none());
    assert_eq!(inv.values[0], 1.0);
    assert!((inv.values[1] - 0.5).abs() < 1e-12);
    assert_eq!(inv.values[2], 0.0);
    assert_eq!(inv.values[3], 0.0);
    assert_eq!(inv.values[4], 1.0);

    let eq_bounds = eval_ok("rescale(x, 5, 5)", 5, 0, None, &vars, &[&inv_vals]);
    assert!(eq_bounds.values.iter().all(|val| val.is_nan()));
    assert_eq!(
        eq_bounds.warning.as_deref(),
        Some("rescale() bounds must not be equal")
    );

    let nan_bound = [f64::NAN];
    let non_finite_lo = eval_ok("rescale(1, x, 5)", 1, 0, None, &vars, &[&nan_bound]);
    assert!(non_finite_lo.values[0].is_nan());
    assert_eq!(
        non_finite_lo.warning.as_deref(),
        Some("rescale() bounds must be finite")
    );

    let inf_bound = [f64::INFINITY];
    let non_finite_hi = eval_ok("rescale(1, 0, x)", 1, 0, None, &vars, &[&inf_bound]);
    assert!(non_finite_hi.values[0].is_nan());
    assert_eq!(
        non_finite_hi.warning.as_deref(),
        Some("rescale() bounds must be finite")
    );

    for invalid in ["rescale()", "rescale(x, 0)", "rescale(x, 0, 1, 2)"] {
        let err = compile_formula(invalid, &vars, None).expect_err("invalid rescale arity must fail");
        assert!(
            err.message.contains("expects 1 or 3 arguments"),
            "unexpected error for '{invalid}': {}",
            err.message
        );
    }
}
