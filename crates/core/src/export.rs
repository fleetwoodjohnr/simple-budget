//! Tables out to CSV, Excel and JSON. Every page that exports hands over the same shape: columns with
//! a type, and rows of text, numbers or blanks. Money arrives as integer cents and is written exactly.
//!
//! Spreadsheet formula injection: a text cell starting with `=`, `+`, `-`, `@`, tab or carriage
//! return could run as a formula when the file is opened, so it is prefixed with `'` (OWASP's
//! advice). Numbers are written as numbers. Nothing here can see a secret: it only gets the table.

use rust_xlsxwriter::{Format, Workbook};
use serde::Deserialize;

use crate::{Error, Result};

fn bad(e: impl std::fmt::Display) -> Error {
    Error::Invalid(e.to_string())
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ColType {
    Text,
    Date,
    /// Integer cents.
    Money,
    Number,
    /// A fraction: 0.25 is 25%.
    Percent,
}

#[derive(Debug, Deserialize)]
pub struct Column {
    pub label: String,
    #[serde(rename = "type")]
    pub kind: ColType,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum Cell {
    Num(f64),
    Text(String),
    Bool(bool),
    Null,
}

#[derive(Debug, Deserialize)]
pub struct Table {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Cell>>,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Csv,
    Xlsx,
    Json,
}

pub const MAX_ROWS: usize = 1_000_000;
pub const MAX_COLS: usize = 200;

/// Text that a spreadsheet won't read as a formula.
pub fn guard(s: &str) -> String {
    match s.chars().next() {
        Some('=' | '+' | '-' | '@' | '\t' | '\r') => format!("'{s}"),
        _ => s.to_string(),
    }
}

/// Cents as an exact decimal: -1234 → "-12.34".
fn cents(c: i64) -> String {
    let sign = if c < 0 { "-" } else { "" };
    let a = c.unsigned_abs();
    format!("{sign}{}.{:02}", a / 100, a % 100)
}

fn as_cents(v: f64) -> Option<i64> {
    (v.is_finite() && v.fract() == 0.0 && v.abs() < 9.0e15).then_some(v as i64)
}

fn check(t: &Table) -> Result<()> {
    if t.columns.is_empty() || t.columns.len() > MAX_COLS {
        return Err(Error::Invalid("Nothing to export.".into()));
    }
    if t.rows.len() > MAX_ROWS {
        return Err(Error::Invalid("This is more than a million rows. Narrow it down first.".into()));
    }
    if t.rows.iter().any(|r| r.len() != t.columns.len()) {
        return Err(Error::Invalid("The table's rows don't match its columns.".into()));
    }
    Ok(())
}

/// The text written for a cell in CSV (and the fallback in JSON).
fn text(c: &Cell, kind: ColType) -> String {
    match c {
        Cell::Null => String::new(),
        Cell::Bool(b) => if *b { "Yes" } else { "No" }.into(),
        Cell::Text(s) => guard(s),
        Cell::Num(v) => match kind {
            ColType::Money => as_cents(*v).map(cents).unwrap_or_default(),
            ColType::Percent => format!("{}%", (v * 1000.0).round() / 10.0),
            _ if v.is_finite() => v.to_string(),
            _ => String::new(),
        },
    }
}

pub fn write(t: &Table, f: ExportFormat) -> Result<Vec<u8>> {
    check(t)?;
    match f {
        ExportFormat::Csv => {
            let mut w = csv::Writer::from_writer(Vec::new());
            w.write_record(t.columns.iter().map(|c| guard(&c.label))).map_err(bad)?;
            for r in &t.rows {
                w.write_record(r.iter().zip(&t.columns).map(|(c, col)| text(c, col.kind))).map_err(bad)?;
            }
            // A byte-order mark so Excel reads the file as UTF-8.
            let mut out = b"\xEF\xBB\xBF".to_vec();
            out.extend(w.into_inner().map_err(bad)?);
            Ok(out)
        }
        ExportFormat::Json => {
            let rows: Vec<serde_json::Map<String, serde_json::Value>> = t
                .rows
                .iter()
                .map(|r| {
                    r.iter()
                        .zip(&t.columns)
                        .map(|(c, col)| {
                            let v = match c {
                                Cell::Null => serde_json::Value::Null,
                                Cell::Bool(b) => (*b).into(),
                                // JSON isn't opened by spreadsheets; text goes out as it is.
                                Cell::Text(s) => s.clone().into(),
                                Cell::Num(v) if col.kind == ColType::Money => match as_cents(*v) {
                                    Some(c) => serde_json::Value::String(cents(c)),
                                    None => serde_json::Value::Null,
                                },
                                Cell::Num(v) => {
                                    serde_json::Number::from_f64(*v).map(serde_json::Value::Number).unwrap_or(serde_json::Value::Null)
                                }
                            };
                            (col.label.clone(), v)
                        })
                        .collect()
                })
                .collect();
            serde_json::to_vec_pretty(&rows).map_err(bad)
        }
        ExportFormat::Xlsx => {
            let mut wb = Workbook::new();
            let ws = wb.add_worksheet();
            let bold = Format::new().set_bold();
            let money = Format::new().set_num_format("#,##0.00;[Red]-#,##0.00");
            let pct = Format::new().set_num_format("0.0%");
            for (j, c) in t.columns.iter().enumerate() {
                ws.write_string_with_format(0, j as u16, guard(&c.label), &bold).map_err(bad)?;
            }
            for (i, r) in t.rows.iter().enumerate() {
                let row = i as u32 + 1;
                for (j, (c, col)) in r.iter().zip(&t.columns).enumerate() {
                    let j = j as u16;
                    match c {
                        Cell::Null => {}
                        Cell::Bool(b) => _ = ws.write_boolean(row, j, *b).map_err(bad)?,
                        Cell::Text(s) => _ = ws.write_string(row, j, guard(s)).map_err(bad)?,
                        Cell::Num(v) if !v.is_finite() => {}
                        Cell::Num(v) => {
                            _ = match col.kind {
                                ColType::Money => ws.write_number_with_format(row, j, v / 100.0, &money),
                                ColType::Percent => ws.write_number_with_format(row, j, *v, &pct),
                                _ => ws.write_number(row, j, *v),
                            }
                            .map_err(bad)?
                        }
                    }
                }
            }
            ws.set_freeze_panes(1, 0).map_err(bad)?;
            ws.autofit();
            wb.save_to_buffer().map_err(bad)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Table {
        serde_json::from_value(serde_json::json!({
            "columns": [{"label": "Merchant", "type": "text"}, {"label": "Amount", "type": "money"}, {"label": "Share", "type": "percent"}],
            "rows": [["=HYPERLINK(\"http://x\")", -1234, 0.25], ["@SUM(A1)", 5, null], ["Costco", 100000005, 1], ["-2+3", -1, 0]]
        }))
        .unwrap()
    }

    #[test]
    fn csv_guards_formulas_and_writes_exact_money() {
        let out = String::from_utf8(write(&table(), ExportFormat::Csv).unwrap()).unwrap();
        let lines: Vec<&str> = out.trim_start_matches('\u{feff}').lines().collect();
        assert_eq!(lines[0], "Merchant,Amount,Share");
        assert_eq!(lines[1], "\"'=HYPERLINK(\"\"http://x\"\")\",-12.34,25%");
        assert_eq!(lines[2], "'@SUM(A1),0.05,");
        assert_eq!(lines[3], "Costco,1000000.05,100%");
        assert_eq!(lines[4], "'-2+3,-0.01,0%");
    }

    #[test]
    fn json_keeps_text_and_money_is_a_decimal_string() {
        let v: serde_json::Value = serde_json::from_slice(&write(&table(), ExportFormat::Json).unwrap()).unwrap();
        assert_eq!(v[0]["Merchant"], "=HYPERLINK(\"http://x\")");
        assert_eq!(v[0]["Amount"], "-12.34");
        assert_eq!(v[1]["Share"], serde_json::Value::Null);
    }

    #[test]
    fn xlsx_is_a_workbook_with_guarded_strings() {
        let bytes = write(&table(), ExportFormat::Xlsx).unwrap();
        assert_eq!(&bytes[..2], b"PK");
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut s = String::new();
        std::io::Read::read_to_string(&mut z.by_name("xl/sharedStrings.xml").unwrap(), &mut s).unwrap();
        assert!(s.contains("&apos;=HYPERLINK") || s.contains("'=HYPERLINK"), "{s}");
        assert!(!s.contains(">=HYPERLINK"));
    }

    #[test]
    fn refuses_ragged_rows() {
        let t: Table =
            serde_json::from_value(serde_json::json!({"columns": [{"label": "A", "type": "text"}], "rows": [["a", "b"]]})).unwrap();
        assert!(write(&t, ExportFormat::Csv).is_err());
    }
}
