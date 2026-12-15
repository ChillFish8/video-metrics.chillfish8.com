mod stats;

use std::collections::HashMap;

use self::stats::{compute_formula_stats, empty_formula_stats, reduce_aggregate, rescale_series};

pub const MAX_EXPR_LEN: usize = 4096;
pub const MAX_EXPR_DEPTH: usize = 64;
pub const MAX_EXPR_NODES: usize = 512;
pub const MAX_AGGREGATES: usize = 16;
pub const MAX_VARIABLES: usize = 128;
pub const MAX_EVAL_FRAMES: usize = 500_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormulaError {
    pub message: String,
    pub start: usize,
    pub end: usize,
}

fn formula_err(message: impl Into<String>, start: usize, end: usize) -> FormulaError {
    FormulaError {
        message: message.into(),
        start,
        end: end.max(start),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VariableBinding {
    Series(usize),
    Error(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VariableDef {
    pub name: String,
    pub binding: VariableBinding,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FormulaStats {
    pub frame_count: usize,
    pub finite_count: usize,
    pub missing_count: usize,
    pub mean: f64,
    pub std: f64,
    pub min: f64,
    pub max: f64,
    pub p1: f64,
    pub p5: f64,
    pub median: f64,
    pub p95: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FormulaEvalOutput {
    pub values: Vec<f64>,
    pub stats: FormulaStats,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CmpOp {
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
}

impl CmpOp {
    fn eval(self, lhs: f64, rhs: f64) -> bool {
        match self {
            Self::Lt => lhs < rhs,
            Self::Le => lhs <= rhs,
            Self::Gt => lhs > rhs,
            Self::Ge => lhs >= rhs,
            Self::Eq => lhs == rhs,
            Self::Ne => lhs != rhs,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Min,
    Max,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnaryMathFn {
    Abs,
    Sqrt,
    Ln,
    Log10,
    Log2,
    Exp,
    Floor,
    Ceil,
    Round,
    Trunc,
    Sin,
    Cos,
    Tan,
    Sign,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AggregateKind {
    Mean,
    Median,
    Std,
    MinAll,
    MaxAll,
    P1,
    P5,
    P95,
    P99,
}

#[derive(Debug, Clone)]
enum Expr {
    Number(f64),
    Frame,
    LocalIndex,
    Time,
    Series(u16),
    Neg(Box<Expr>),
    Binary(BinaryOp, Box<Expr>, Box<Expr>),
    UnaryFn(UnaryMathFn, Box<Expr>),
    Clamp(Box<Expr>, Box<Expr>, Box<Expr>),
    RescaleAuto(Box<Expr>),
    RescaleBounds(Box<Expr>, Box<Expr>, Box<Expr>),
    If {
        lhs: Box<Expr>,
        cmp: CmpOp,
        rhs: Box<Expr>,
        then_expr: Box<Expr>,
        else_expr: Box<Expr>,
    },
    Aggregate(AggregateKind, Box<Expr>),
}

#[derive(Debug, Clone, Copy)]
enum Op {
    PushConst(f64),
    PushFrame,
    PushLocalIndex,
    PushTime,
    PushSeries(u16),
    PushAux(u16),
    Neg,
    Binary(BinaryOp),
    UnaryFn(UnaryMathFn),
    Clamp,
    RescaleBounds,
    BranchCmp { cmp: CmpOp, else_pc: u32, end_pc: u32 },
    Jump(u32),
}

/// A validated expression AST along with the deduplicated series indices it references.
#[derive(Debug, Clone)]
pub struct CompiledFormula {
    ast: Expr,
    referenced_series: Vec<usize>,
}

impl CompiledFormula {
    pub fn referenced_series(&self) -> &[usize] {
        &self.referenced_series
    }

    /// Evaluates the compiled formula over `frame_count` frames using the bound series slices.
    pub fn evaluate(
        &self,
        frame_count: usize,
        frame_offset: usize,
        fps: Option<f64>,
        series_slices: &[&[f64]],
    ) -> Result<FormulaEvalOutput, String> {
        if frame_count > MAX_EVAL_FRAMES {
            return Err(format!(
                "frame count {frame_count} exceeds maximum supported {MAX_EVAL_FRAMES}"
            ));
        }

        if series_slices.len() != self.referenced_series.len() {
            return Err(format!(
                "expected {} bound series slices, got {}",
                self.referenced_series.len(),
                series_slices.len()
            ));
        }

        for (slot, slice) in series_slices.iter().enumerate() {
            if slice.len() != frame_count {
                return Err(format!(
                    "bound series slot {slot} length {} does not match frame count {frame_count}",
                    slice.len()
                ));
            }
        }

        if frame_count == 0 {
            return Ok(FormulaEvalOutput {
                values: Vec::new(),
                stats: empty_formula_stats(0),
                warning: None,
            });
        }

        let ctx = EvalContext {
            frame_count,
            frame_offset,
            fps: fps.unwrap_or(1.0),
            series: series_slices,
        };

        let mut warning: Option<String> = None;
        let mut ops = Vec::new();
        let mut aux_series: Vec<Vec<f64>> = Vec::new();
        compile_expr_to_ops(&self.ast, &ctx, &mut aux_series, &mut warning, &mut ops);

        let values = execute_program(&ops, &ctx, &aux_series, &mut warning);
        let stats = compute_formula_stats(&values);

        Ok(FormulaEvalOutput {
            values,
            stats,
            warning,
        })
    }
}

/// Parses and validates a formula string against the available variable definitions and FPS.
pub fn compile_formula(
    source: &str,
    variables: &[VariableDef],
    fps: Option<f64>,
) -> Result<CompiledFormula, FormulaError> {
    if source.len() > MAX_EXPR_LEN {
        let message = format!("expression exceeds maximum length of {MAX_EXPR_LEN} bytes");
        return Err(formula_err(message, 0, source.len()));
    }

    let mut var_map: HashMap<&str, &VariableBinding> = HashMap::with_capacity(variables.len());
    for def in variables {
        var_map.entry(def.name.as_str()).or_insert(&def.binding);
    }

    let mut parser = Parser {
        source,
        bytes: source.as_bytes(),
        pos: 0,
        depth: 0,
        node_count: 0,
        aggregate_count: 0,
        fps,
        variables: var_map,
        referenced_series: Vec::new(),
        series_slots: HashMap::new(),
    };

    parser.skip_whitespace();
    if parser.is_eof() {
        return Err(formula_err("expression cannot be empty", 0, source.len()));
    }

    let ast = parser.parse_add()?;
    parser.skip_whitespace();

    if !parser.is_eof() {
        let start = parser.pos;
        let ch = parser.peek_char().unwrap_or('?');
        let end = start + ch.len_utf8();
        let message = if matches!(ch, '<' | '>' | '=' | '!') {
            format!("unexpected token '{ch}' (comparisons are only valid inside if(...))")
        } else {
            format!("unexpected token '{ch}'")
        };
        return Err(formula_err(message, start, end));
    }

    Ok(CompiledFormula {
        ast,
        referenced_series: parser.referenced_series,
    })
}

/// Convenience helper for native callers and tests that already hold all series slices.
pub fn eval_formula_slices(
    source: &str,
    frame_count: usize,
    frame_offset: usize,
    fps: Option<f64>,
    variables: &[VariableDef],
    all_series: &[&[f64]],
) -> Result<Result<FormulaEvalOutput, FormulaError>, String> {
    let compiled = match compile_formula(source, variables, fps) {
        Ok(formula) => formula,
        Err(err) => return Ok(Err(err)),
    };

    let mut bound = Vec::with_capacity(compiled.referenced_series.len());
    for &series_idx in &compiled.referenced_series {
        let Some(&slice) = all_series.get(series_idx) else {
            return Err(format!("series index {series_idx} out of bounds"));
        };
        bound.push(slice);
    }

    let output = compiled.evaluate(frame_count, frame_offset, fps, &bound)?;
    Ok(Ok(output))
}

struct Parser<'a> {
    source: &'a str,
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
    node_count: usize,
    aggregate_count: usize,
    fps: Option<f64>,
    variables: HashMap<&'a str, &'a VariableBinding>,
    referenced_series: Vec<usize>,
    series_slots: HashMap<usize, u16>,
}

impl<'a> Parser<'a> {
    fn is_eof(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    fn peek_byte(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn peek_char(&self) -> Option<char> {
        self.source[self.pos..].chars().next()
    }

    fn skip_whitespace(&mut self) {
        while self.peek_byte().is_some_and(|byte| byte.is_ascii_whitespace()) {
            self.pos += 1;
        }
    }

    fn with_depth<T>(
        &mut self,
        span_start: usize,
        parse_fn: impl FnOnce(&mut Self) -> Result<T, FormulaError>,
    ) -> Result<T, FormulaError> {
        self.depth += 1;
        if self.depth > MAX_EXPR_DEPTH {
            self.depth -= 1;
            let message = format!("expression nesting exceeds maximum depth of {MAX_EXPR_DEPTH}");
            return Err(formula_err(message, span_start, self.pos));
        }

        let result = parse_fn(self);
        self.depth -= 1;
        result
    }

    fn alloc_node(&mut self, start: usize, end: usize) -> Result<(), FormulaError> {
        self.node_count += 1;
        if self.node_count > MAX_EXPR_NODES {
            let message = format!("expression exceeds maximum complexity of {MAX_EXPR_NODES} nodes");
            return Err(formula_err(message, start, end));
        }
        Ok(())
    }

    fn bind_series_slot(&mut self, series_index: usize) -> u16 {
        if let Some(&slot) = self.series_slots.get(&series_index) {
            return slot;
        }

        let slot = self.referenced_series.len() as u16;
        self.referenced_series.push(series_index);
        self.series_slots.insert(series_index, slot);
        slot
    }

    fn parse_add(&mut self) -> Result<Expr, FormulaError> {
        let mut lhs = self.parse_mul()?;
        loop {
            self.skip_whitespace();
            let op_start = self.pos;
            let op = match self.peek_byte() {
                Some(b'+') => BinaryOp::Add,
                Some(b'-') => BinaryOp::Sub,
                _ => break,
            };
            self.pos += 1;
            let rhs = self.parse_mul()?;
            self.alloc_node(op_start, self.pos)?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<Expr, FormulaError> {
        let mut lhs = self.parse_unary()?;
        loop {
            self.skip_whitespace();
            let op_start = self.pos;
            let op = match self.peek_byte() {
                Some(b'*') => BinaryOp::Mul,
                Some(b'/') => BinaryOp::Div,
                _ => break,
            };
            self.pos += 1;
            let rhs = self.parse_unary()?;
            self.alloc_node(op_start, self.pos)?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<Expr, FormulaError> {
        self.skip_whitespace();
        let start = self.pos;
        match self.peek_byte() {
            Some(b'-') => {
                self.pos += 1;
                let inner = self.with_depth(start, Self::parse_unary)?;
                self.alloc_node(start, self.pos)?;
                Ok(Expr::Neg(Box::new(inner)))
            },
            Some(b'+') => {
                self.pos += 1;
                self.with_depth(start, Self::parse_unary)
            },
            _ => self.parse_power(),
        }
    }

    fn parse_power(&mut self) -> Result<Expr, FormulaError> {
        let base = self.parse_primary()?;
        self.skip_whitespace();
        if self.peek_byte() == Some(b'^') {
            let op_start = self.pos;
            self.pos += 1;
            let exp = self.with_depth(op_start, Self::parse_unary)?;
            self.alloc_node(op_start, self.pos)?;
            return Ok(Expr::Binary(BinaryOp::Pow, Box::new(base), Box::new(exp)));
        }
        Ok(base)
    }

    fn parse_primary(&mut self) -> Result<Expr, FormulaError> {
        self.skip_whitespace();
        let start = self.pos;
        let Some(byte) = self.peek_byte() else {
            return Err(formula_err("unexpected end of expression", start, start));
        };

        if byte == b'(' {
            self.pos += 1;
            let inner = self.with_depth(start, Self::parse_add)?;
            self.skip_whitespace();
            if self.peek_byte() != Some(b')') {
                return Err(formula_err("expected ')'", self.pos, self.pos));
            }
            self.pos += 1;
            return Ok(inner);
        }

        if byte.is_ascii_digit() {
            return self.parse_number();
        }

        if byte.is_ascii_alphabetic() || byte == b'_' {
            return self.parse_identifier();
        }

        let ch = self.peek_char().unwrap_or('?');
        let message = format!("unexpected character '{ch}'");
        Err(formula_err(message, start, start + ch.len_utf8()))
    }

    fn parse_number(&mut self) -> Result<Expr, FormulaError> {
        let start = self.pos;
        while self.peek_byte().is_some_and(|byte| byte.is_ascii_digit()) {
            self.pos += 1;
        }

        if self.peek_byte() == Some(b'.') {
            self.pos += 1;
            let frac_start = self.pos;
            while self.peek_byte().is_some_and(|byte| byte.is_ascii_digit()) {
                self.pos += 1;
            }
            if self.pos == frac_start {
                return Err(formula_err(
                    "expected digits after decimal point",
                    start,
                    self.pos,
                ));
            }
        }

        if self.peek_byte() == Some(b'.') {
            self.pos += 1;
            while self
                .peek_byte()
                .is_some_and(|byte| byte.is_ascii_digit() || byte == b'.')
            {
                self.pos += 1;
            }
            return Err(formula_err("invalid number literal", start, self.pos));
        }

        if matches!(self.peek_byte(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek_byte(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            let exp_start = self.pos;
            while self.peek_byte().is_some_and(|byte| byte.is_ascii_digit()) {
                self.pos += 1;
            }
            if self.pos == exp_start {
                return Err(formula_err(
                    "expected exponent digits in number literal",
                    start,
                    self.pos,
                ));
            }
        }

        let end = self.pos;
        let literal = &self.source[start..end];
        let parsed = literal
            .parse::<f64>()
            .map_err(|_| formula_err(format!("invalid number literal '{literal}'"), start, end))?;
        if !parsed.is_finite() {
            let message = format!("number literal '{literal}' is not finite");
            return Err(formula_err(message, start, end));
        }

        self.alloc_node(start, end)?;
        Ok(Expr::Number(parsed))
    }

    fn parse_identifier(&mut self) -> Result<Expr, FormulaError> {
        let start = self.pos;
        while self
            .peek_byte()
            .is_some_and(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            self.pos += 1;
        }

        if self.peek_byte() == Some(b'.') {
            let dot_pos = self.pos;
            self.pos += 1;
            let suffix_start = self.pos;
            while self
                .peek_byte()
                .is_some_and(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                self.pos += 1;
            }
            if self.pos == suffix_start {
                return Err(formula_err("expected column name after '.'", dot_pos, self.pos));
            }

            let end = self.pos;
            let full_name = &self.source[start..end];
            self.skip_whitespace();
            if self.peek_byte() == Some(b'(') {
                return Err(formula_err(
                    "dotted identifier cannot be called as a function",
                    start,
                    end,
                ));
            }
            return self.resolve_variable(full_name, start, end);
        }

        let end = self.pos;
        let name = &self.source[start..end];
        self.skip_whitespace();
        if self.peek_byte() == Some(b'(') {
            return self.parse_call(name, start, end);
        }

        let builtin = match name {
            "pi" => Some(Expr::Number(std::f64::consts::PI)),
            "e" => Some(Expr::Number(std::f64::consts::E)),
            "tau" => Some(Expr::Number(std::f64::consts::TAU)),
            "frame" => Some(Expr::Frame),
            "i" => Some(Expr::LocalIndex),
            "t" => {
                let valid_fps = self.fps.is_some_and(|val| val.is_finite() && val > 0.0);
                if !valid_fps {
                    return Err(formula_err("variable 't' requires FPS to be set", start, end));
                }
                Some(Expr::Time)
            },
            _ => None,
        };

        if let Some(expr) = builtin {
            self.alloc_node(start, end)?;
            return Ok(expr);
        }

        self.resolve_variable(name, start, end)
    }

    fn resolve_variable(&mut self, name: &str, start: usize, end: usize) -> Result<Expr, FormulaError> {
        let Some(&binding) = self.variables.get(name) else {
            return Err(formula_err(format!("unknown variable '{name}'"), start, end));
        };

        match binding {
            VariableBinding::Series(series_index) => {
                let slot = self.bind_series_slot(*series_index);
                self.alloc_node(start, end)?;
                Ok(Expr::Series(slot))
            },
            VariableBinding::Error(message) => Err(formula_err(message.clone(), start, end)),
        }
    }

    fn parse_call(&mut self, name: &str, name_start: usize, name_end: usize) -> Result<Expr, FormulaError> {
        self.pos += 1;
        if name == "if" {
            return self.with_depth(name_start, |parser| parser.parse_if_body(name_start));
        }

        let mut args = self.with_depth(name_start, Self::parse_arg_list)?;
        let call_end = self.pos;

        if let Some(unary_fn) = lookup_unary_fn(name) {
            expect_arity(name, 1, args.len(), name_start, name_end)?;
            self.alloc_node(name_start, call_end)?;
            return Ok(Expr::UnaryFn(unary_fn, Box::new(args.remove(0))));
        }

        if let Some(agg_kind) = lookup_aggregate(name) {
            expect_arity(name, 1, args.len(), name_start, name_end)?;
            self.aggregate_count += 1;
            if self.aggregate_count > MAX_AGGREGATES {
                let message = format!("expression exceeds maximum of {MAX_AGGREGATES} aggregate calls");
                return Err(formula_err(message, name_start, call_end));
            }
            self.alloc_node(name_start, call_end)?;
            return Ok(Expr::Aggregate(agg_kind, Box::new(args.remove(0))));
        }

        match name {
            "min" | "max" | "pow" => {
                expect_arity(name, 2, args.len(), name_start, name_end)?;
                self.alloc_node(name_start, call_end)?;
                let second = Box::new(args.remove(1));
                let first = Box::new(args.remove(0));
                let op = match name {
                    "min" => BinaryOp::Min,
                    "max" => BinaryOp::Max,
                    _ => BinaryOp::Pow,
                };
                Ok(Expr::Binary(op, first, second))
            },
            "clamp" => {
                expect_arity(name, 3, args.len(), name_start, name_end)?;
                self.alloc_node(name_start, call_end)?;
                let hi = Box::new(args.remove(2));
                let lo = Box::new(args.remove(1));
                let value = Box::new(args.remove(0));
                Ok(Expr::Clamp(value, lo, hi))
            },
            "rescale" => match args.len() {
                1 => {
                    self.aggregate_count += 1;
                    if self.aggregate_count > MAX_AGGREGATES {
                        let message =
                            format!("expression exceeds maximum of {MAX_AGGREGATES} aggregate calls");
                        return Err(formula_err(message, name_start, call_end));
                    }
                    self.alloc_node(name_start, call_end)?;
                    Ok(Expr::RescaleAuto(Box::new(args.remove(0))))
                },
                3 => {
                    self.alloc_node(name_start, call_end)?;
                    let hi = Box::new(args.remove(2));
                    let lo = Box::new(args.remove(1));
                    let value = Box::new(args.remove(0));
                    Ok(Expr::RescaleBounds(value, lo, hi))
                },
                actual => {
                    let message = format!("function 'rescale' expects 1 or 3 arguments, got {actual}");
                    Err(formula_err(message, name_start, name_end))
                },
            },
            _ => Err(formula_err(
                format!("unknown function '{name}'"),
                name_start,
                name_end,
            )),
        }
    }

    fn parse_arg_list(&mut self) -> Result<Vec<Expr>, FormulaError> {
        let mut args = Vec::new();
        self.skip_whitespace();
        if self.peek_byte() == Some(b')') {
            self.pos += 1;
            return Ok(args);
        }

        loop {
            args.push(self.parse_add()?);
            self.skip_whitespace();
            match self.peek_byte() {
                Some(b',') => self.pos += 1,
                Some(b')') => {
                    self.pos += 1;
                    break;
                },
                _ => {
                    return Err(formula_err(
                        "expected ',' or ')' in function arguments",
                        self.pos,
                        self.pos,
                    ));
                },
            }
        }
        Ok(args)
    }

    fn parse_if_body(&mut self, name_start: usize) -> Result<Expr, FormulaError> {
        let lhs = self.parse_add()?;
        self.skip_whitespace();
        let cmp = self.parse_cmp_op()?;
        let rhs = self.parse_add()?;

        self.expect_byte(b',', "expected ',' after if() condition")?;
        let then_expr = self.parse_add()?;
        self.expect_byte(b',', "expected ',' after if() then-branch")?;
        let else_expr = self.parse_add()?;
        self.expect_byte(b')', "expected ')' at end of if()")?;

        self.alloc_node(name_start, self.pos)?;
        Ok(Expr::If {
            lhs: Box::new(lhs),
            cmp,
            rhs: Box::new(rhs),
            then_expr: Box::new(then_expr),
            else_expr: Box::new(else_expr),
        })
    }

    fn expect_byte(&mut self, expected: u8, message: &str) -> Result<(), FormulaError> {
        self.skip_whitespace();
        if self.peek_byte() != Some(expected) {
            return Err(formula_err(message, self.pos, self.pos));
        }
        self.pos += 1;
        Ok(())
    }

    fn parse_cmp_op(&mut self) -> Result<CmpOp, FormulaError> {
        let rest = &self.bytes[self.pos..];
        let matched = if rest.starts_with(b"<=") {
            Some((CmpOp::Le, 2))
        } else if rest.starts_with(b">=") {
            Some((CmpOp::Ge, 2))
        } else if rest.starts_with(b"==") {
            Some((CmpOp::Eq, 2))
        } else if rest.starts_with(b"!=") {
            Some((CmpOp::Ne, 2))
        } else if rest.starts_with(b"<") {
            Some((CmpOp::Lt, 1))
        } else if rest.starts_with(b">") {
            Some((CmpOp::Gt, 1))
        } else {
            None
        };

        if let Some((op, len)) = matched {
            self.pos += len;
            return Ok(op);
        }

        Err(formula_err(
            "expected comparison operator (<, <=, >, >=, ==, !=) in if() condition",
            self.pos,
            self.pos,
        ))
    }
}

fn lookup_unary_fn(name: &str) -> Option<UnaryMathFn> {
    match name {
        "abs" => Some(UnaryMathFn::Abs),
        "sqrt" => Some(UnaryMathFn::Sqrt),
        "ln" | "log" => Some(UnaryMathFn::Ln),
        "log10" => Some(UnaryMathFn::Log10),
        "log2" => Some(UnaryMathFn::Log2),
        "exp" => Some(UnaryMathFn::Exp),
        "floor" => Some(UnaryMathFn::Floor),
        "ceil" => Some(UnaryMathFn::Ceil),
        "round" => Some(UnaryMathFn::Round),
        "trunc" => Some(UnaryMathFn::Trunc),
        "sin" => Some(UnaryMathFn::Sin),
        "cos" => Some(UnaryMathFn::Cos),
        "tan" => Some(UnaryMathFn::Tan),
        "sign" => Some(UnaryMathFn::Sign),
        _ => None,
    }
}

fn lookup_aggregate(name: &str) -> Option<AggregateKind> {
    match name {
        "mean" => Some(AggregateKind::Mean),
        "median" => Some(AggregateKind::Median),
        "std" => Some(AggregateKind::Std),
        "min_all" => Some(AggregateKind::MinAll),
        "max_all" => Some(AggregateKind::MaxAll),
        "p1" => Some(AggregateKind::P1),
        "p5" => Some(AggregateKind::P5),
        "p95" => Some(AggregateKind::P95),
        "p99" => Some(AggregateKind::P99),
        _ => None,
    }
}

fn expect_arity(
    name: &str,
    expected: usize,
    actual: usize,
    start: usize,
    end: usize,
) -> Result<(), FormulaError> {
    if actual != expected {
        let message = format!("function '{name}' expects {expected} argument(s), got {actual}");
        return Err(formula_err(message, start, end));
    }
    Ok(())
}

struct EvalContext<'a> {
    frame_count: usize,
    frame_offset: usize,
    fps: f64,
    series: &'a [&'a [f64]],
}

fn compile_expr_to_ops(
    expr: &Expr,
    ctx: &EvalContext<'_>,
    aux_series: &mut Vec<Vec<f64>>,
    warning: &mut Option<String>,
    ops: &mut Vec<Op>,
) {
    match expr {
        Expr::Number(value) => ops.push(Op::PushConst(*value)),
        Expr::Frame => ops.push(Op::PushFrame),
        Expr::LocalIndex => ops.push(Op::PushLocalIndex),
        Expr::Time => ops.push(Op::PushTime),
        Expr::Series(slot) => ops.push(Op::PushSeries(*slot)),
        Expr::Neg(inner) => {
            compile_expr_to_ops(inner, ctx, aux_series, warning, ops);
            ops.push(Op::Neg);
        },
        Expr::Binary(op, lhs, rhs) => {
            compile_expr_to_ops(lhs, ctx, aux_series, warning, ops);
            compile_expr_to_ops(rhs, ctx, aux_series, warning, ops);
            ops.push(Op::Binary(*op));
        },
        Expr::UnaryFn(func, arg) => {
            compile_expr_to_ops(arg, ctx, aux_series, warning, ops);
            ops.push(Op::UnaryFn(*func));
        },
        Expr::Clamp(value, lo, hi) => {
            compile_expr_to_ops(value, ctx, aux_series, warning, ops);
            compile_expr_to_ops(lo, ctx, aux_series, warning, ops);
            compile_expr_to_ops(hi, ctx, aux_series, warning, ops);
            ops.push(Op::Clamp);
        },
        Expr::RescaleAuto(inner) => {
            let mut sub_ops = Vec::new();
            compile_expr_to_ops(inner, ctx, aux_series, warning, &mut sub_ops);
            let sub_values = execute_program(&sub_ops, ctx, aux_series, warning);
            let rescaled = rescale_series(&sub_values);
            let aux_slot = aux_series.len() as u16;
            aux_series.push(rescaled);
            ops.push(Op::PushAux(aux_slot));
        },
        Expr::RescaleBounds(value, lo, hi) => {
            compile_expr_to_ops(value, ctx, aux_series, warning, ops);
            compile_expr_to_ops(lo, ctx, aux_series, warning, ops);
            compile_expr_to_ops(hi, ctx, aux_series, warning, ops);
            ops.push(Op::RescaleBounds);
        },
        Expr::If {
            lhs,
            cmp,
            rhs,
            then_expr,
            else_expr,
        } => {
            compile_expr_to_ops(lhs, ctx, aux_series, warning, ops);
            compile_expr_to_ops(rhs, ctx, aux_series, warning, ops);
            let branch_idx = ops.len();
            ops.push(Op::BranchCmp {
                cmp: *cmp,
                else_pc: 0,
                end_pc: 0,
            });
            compile_expr_to_ops(then_expr, ctx, aux_series, warning, ops);
            let jump_idx = ops.len();
            ops.push(Op::Jump(0));
            let else_pc = ops.len() as u32;
            compile_expr_to_ops(else_expr, ctx, aux_series, warning, ops);
            let end_pc = ops.len() as u32;
            ops[branch_idx] = Op::BranchCmp {
                cmp: *cmp,
                else_pc,
                end_pc,
            };
            ops[jump_idx] = Op::Jump(end_pc);
        },
        Expr::Aggregate(kind, inner) => {
            let mut sub_ops = Vec::new();
            compile_expr_to_ops(inner, ctx, aux_series, warning, &mut sub_ops);
            let sub_values = execute_program(&sub_ops, ctx, aux_series, warning);
            let scalar = reduce_aggregate(*kind, &sub_values);
            ops.push(Op::PushConst(scalar));
        },
    }
}

fn record_warning(warning: &mut Option<String>, message: &'static str) {
    if warning.is_none() {
        *warning = Some(String::from(message));
    }
}

fn pop_f64(stack: &mut Vec<f64>) -> f64 {
    stack.pop().unwrap_or(f64::NAN)
}

fn execute_program(
    ops: &[Op],
    ctx: &EvalContext<'_>,
    aux_series: &[Vec<f64>],
    warning: &mut Option<String>,
) -> Vec<f64> {
    let mut output = vec![f64::NAN; ctx.frame_count];
    let mut stack = Vec::with_capacity(32);

    for (frame_idx, out_slot) in output.iter_mut().enumerate() {
        stack.clear();
        let mut pc = 0usize;

        while pc < ops.len() {
            match ops[pc] {
                Op::PushConst(val) => stack.push(val),
                Op::PushFrame => stack.push((ctx.frame_offset + frame_idx) as f64),
                Op::PushLocalIndex => stack.push(frame_idx as f64),
                Op::PushTime => stack.push((ctx.frame_offset + frame_idx) as f64 / ctx.fps),
                Op::PushSeries(slot) => stack.push(ctx.series[usize::from(slot)][frame_idx]),
                Op::PushAux(slot) => stack.push(aux_series[usize::from(slot)][frame_idx]),
                Op::Neg => {
                    let val = pop_f64(&mut stack);
                    stack.push(-val);
                },
                Op::Binary(op) => {
                    let rhs = pop_f64(&mut stack);
                    let lhs = pop_f64(&mut stack);
                    let out = eval_binary_op(op, lhs, rhs, warning);
                    stack.push(out);
                },
                Op::UnaryFn(func) => {
                    let val = pop_f64(&mut stack);
                    stack.push(eval_unary_fn(func, val, warning));
                },
                Op::Clamp => {
                    let hi = pop_f64(&mut stack);
                    let lo = pop_f64(&mut stack);
                    let val = pop_f64(&mut stack);
                    if !lo.is_finite() || !hi.is_finite() {
                        record_warning(warning, "clamp() bounds must be finite");
                        stack.push(f64::NAN);
                    } else if lo > hi {
                        record_warning(warning, "clamp() lower bound exceeds upper bound");
                        stack.push(f64::NAN);
                    } else if !val.is_finite() {
                        stack.push(f64::NAN);
                    } else {
                        stack.push(val.clamp(lo, hi));
                    }
                },
                Op::RescaleBounds => {
                    let hi = pop_f64(&mut stack);
                    let lo = pop_f64(&mut stack);
                    let val = pop_f64(&mut stack);
                    let span = hi - lo;
                    if !lo.is_finite() || !hi.is_finite() {
                        record_warning(warning, "rescale() bounds must be finite");
                        stack.push(f64::NAN);
                    } else if !span.is_finite() || span.abs() <= 1e-12 {
                        record_warning(warning, "rescale() bounds must not be equal");
                        stack.push(f64::NAN);
                    } else if !val.is_finite() {
                        stack.push(f64::NAN);
                    } else {
                        let scaled = ((val - lo) / span).clamp(0.0, 1.0);
                        let normalized = if scaled == 0.0 { 0.0 } else { scaled };
                        stack.push(normalized);
                    }
                },
                Op::BranchCmp { cmp, else_pc, end_pc } => {
                    let rhs = pop_f64(&mut stack);
                    let lhs = pop_f64(&mut stack);
                    if lhs.is_nan() || rhs.is_nan() {
                        stack.push(f64::NAN);
                        pc = end_pc as usize;
                    } else if cmp.eval(lhs, rhs) {
                        pc += 1;
                    } else {
                        pc = else_pc as usize;
                    }
                    continue;
                },
                Op::Jump(target) => {
                    pc = target as usize;
                    continue;
                },
            }
            pc += 1;
        }

        let result = pop_f64(&mut stack);
        if result.is_finite() {
            *out_slot = result;
        } else {
            *out_slot = f64::NAN;
            if warning.is_none() && all_inputs_finite(ctx.series, frame_idx) {
                record_warning(warning, "non-finite overflow");
            }
        }
    }

    output
}

fn all_inputs_finite(series: &[&[f64]], frame_idx: usize) -> bool {
    series.iter().all(|slice| slice[frame_idx].is_finite())
}

fn eval_binary_op(op: BinaryOp, lhs: f64, rhs: f64, warning: &mut Option<String>) -> f64 {
    match op {
        BinaryOp::Add => lhs + rhs,
        BinaryOp::Sub => lhs - rhs,
        BinaryOp::Mul => lhs * rhs,
        BinaryOp::Div => {
            if rhs == 0.0 {
                record_warning(warning, "division by zero");
                f64::NAN
            } else {
                lhs / rhs
            }
        },
        BinaryOp::Pow => {
            if lhs.is_nan() || rhs.is_nan() {
                f64::NAN
            } else {
                let out = lhs.powf(rhs);
                if !out.is_finite() {
                    record_warning(warning, "non-finite power result");
                    f64::NAN
                } else {
                    out
                }
            }
        },
        BinaryOp::Min => {
            if lhs.is_nan() || rhs.is_nan() {
                f64::NAN
            } else {
                lhs.min(rhs)
            }
        },
        BinaryOp::Max => {
            if lhs.is_nan() || rhs.is_nan() {
                f64::NAN
            } else {
                lhs.max(rhs)
            }
        },
    }
}

fn eval_unary_fn(func: UnaryMathFn, val: f64, warning: &mut Option<String>) -> f64 {
    if val.is_nan() {
        return f64::NAN;
    }

    match func {
        UnaryMathFn::Abs => val.abs(),
        UnaryMathFn::Sqrt => {
            if val < 0.0 {
                record_warning(warning, "sqrt() of negative value");
                f64::NAN
            } else {
                val.sqrt()
            }
        },
        UnaryMathFn::Ln | UnaryMathFn::Log10 | UnaryMathFn::Log2 => {
            if val <= 0.0 {
                record_warning(warning, "logarithm of non-positive value");
                f64::NAN
            } else {
                match func {
                    UnaryMathFn::Ln => val.ln(),
                    UnaryMathFn::Log10 => val.log10(),
                    _ => val.log2(),
                }
            }
        },
        UnaryMathFn::Exp => val.exp(),
        UnaryMathFn::Floor => val.floor(),
        UnaryMathFn::Ceil => val.ceil(),
        UnaryMathFn::Round => val.round(),
        UnaryMathFn::Trunc => val.trunc(),
        UnaryMathFn::Sin => val.sin(),
        UnaryMathFn::Cos => val.cos(),
        UnaryMathFn::Tan => val.tan(),
        UnaryMathFn::Sign => {
            if val > 0.0 {
                1.0
            } else if val < 0.0 {
                -1.0
            } else {
                0.0
            }
        },
    }
}
