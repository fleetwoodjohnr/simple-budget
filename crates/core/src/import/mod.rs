//! File imports: CSV/TSV, XLSX, OFX/QFX and JSON.
//!
//! The file is parsed once into [`Pending`] (kept on the unlocked session, never on disk). The user
//! maps columns ([`Mapping`], suggested by [`suggest`]) and picks target accounts; [`preview`] and
//! [`commit`] both rebuild the rows from the parsed file, so nothing the webview sends back is
//! trusted as transaction data. Rows go through [`ingest::apply`] like every other provider.
//!
//! Duplicates:
//! * **Exact**: OFX rows are keyed by the bank's FITID; other files by a fingerprint of account,
//!   date, amount, description and the row's occurrence number within the file (two identical
//!   coffees on one day stay two). Re-importing a file adds nothing.
//! * **Likely**: same account, same amount, date within 2 days of an existing transaction from any
//!   source (a bank connection, a manual entry, another file). Skipped unless the user includes them.
//!
//! Cell text is stored as text: nothing is evaluated (exports guard against formula injection).

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

use chrono::NaiveDate;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::edit::NewAccount;
use crate::ingest::{self, IngestBatch, IngestReport, IngestTxn};
use crate::money::{exponent, parse_minor};
use crate::{Error, Result};

pub mod ofx;

pub const MAX_FILE: u64 = 50 << 20;
pub const MAX_ROWS: usize = 200_000;
const MAX_COLS: usize = 100;
const MAX_CELL: usize = 1024;
const MAX_UNZIPPED: u64 = 128 << 20;
/// Days apart a bank and a file may date the same transaction.
const LIKELY_DAYS: i64 = 2;

fn invalid<T>(m: impl Into<String>) -> Result<T> {
    Err(Error::Invalid(m.into()))
}

#[derive(Debug, Clone, Serialize)]
pub struct Table {
    pub name: String,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug)]
pub enum Parsed {
    Tables(Vec<Table>),
    Ofx(Vec<ofx::Statement>),
}

#[derive(Debug)]
pub struct Pending {
    pub file: String,
    pub parsed: Parsed,
}

// ---------- reading files ----------

pub fn parse(file: &str, bytes: &[u8]) -> Result<Pending> {
    if bytes.len() as u64 > MAX_FILE {
        return invalid("This file is larger than 50 MB. Split it into smaller files.");
    }
    let ext = file.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let head = text(&bytes[..bytes.len().min(1024)]).to_ascii_uppercase();
    let parsed = if matches!(ext.as_str(), "ofx" | "qfx") || head.contains("OFXHEADER") || head.contains("<OFX>") {
        Parsed::Ofx(ofx::parse(&text(bytes), MAX_ROWS).map_err(Error::Invalid)?)
    } else if matches!(ext.as_str(), "xlsx" | "xlsm") || bytes.starts_with(b"PK\x03\x04") {
        Parsed::Tables(xlsx(bytes)?)
    } else if matches!(ext.as_str(), "xls" | "ods" | "numbers") {
        return invalid("Save this spreadsheet as .xlsx or .csv first.");
    } else if ext == "json" || head.trim_start().starts_with(['[', '{']) {
        Parsed::Tables(vec![json(bytes)?])
    } else {
        Parsed::Tables(vec![delimited(&text(bytes))?])
    };
    Ok(Pending { file: file.chars().take(200).collect(), parsed })
}

/// UTF-8 (with or without a BOM), UTF-16 with a BOM, otherwise Latin-1.
fn text(b: &[u8]) -> String {
    if let Some(r) = b.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(r).into_owned();
    }
    let utf16 = |le: bool| {
        let units = b[2..].as_chunks::<2>().0.iter().map(|&c| if le { u16::from_le_bytes(c) } else { u16::from_be_bytes(c) });
        char::decode_utf16(units).map(|c| c.unwrap_or('\u{FFFD}')).collect()
    };
    if b.starts_with(&[0xFF, 0xFE]) {
        return utf16(true);
    }
    if b.starts_with(&[0xFE, 0xFF]) {
        return utf16(false);
    }
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        // ponytail: Latin-1, not Windows-1252: bytes 0x80–0x9F (€, curly quotes) become control characters; use encoding_rs if real exports need them.
        Err(_) => b.iter().map(|&c| c as char).collect(),
    }
}

fn cell(s: &str) -> String {
    let s = s.trim();
    if s.len() <= MAX_CELL { s.to_string() } else { s.chars().take(MAX_CELL).collect() }
}

fn push_row(rows: &mut Vec<Vec<String>>, row: Vec<String>) -> Result<()> {
    if row.iter().all(String::is_empty) {
        return Ok(());
    }
    if rows.len() > MAX_ROWS {
        return invalid(format!("This file has more than {MAX_ROWS} rows. Split it into smaller files."));
    }
    rows.push(row);
    Ok(())
}

fn delimited(t: &str) -> Result<Table> {
    let sample: Vec<&str> = t.lines().filter(|l| !l.trim().is_empty()).take(30).collect();
    // The delimiter that splits the most sample lines into the same number of fields.
    let delim = (*b",;\t|")
        .into_iter()
        .max_by_key(|&d| {
            let counts: Vec<usize> = sample.iter().map(|l| l.bytes().filter(|&b| b == d).count()).collect();
            let modal = mode(&counts);
            (if modal == 0 { 0 } else { counts.iter().filter(|&&c| c == modal).count() }, modal)
        })
        .unwrap_or(b',');
    let mut r = csv::ReaderBuilder::new().delimiter(delim).has_headers(false).flexible(true).from_reader(t.as_bytes());
    let mut rows = Vec::new();
    for rec in r.records() {
        let rec = rec.map_err(|e| Error::Invalid(format!("This file isn’t valid CSV: {e}")))?;
        if rec.len() > MAX_COLS {
            return invalid(format!("A row has more than {MAX_COLS} columns. Is this a bank export?"));
        }
        push_row(&mut rows, rec.iter().map(cell).collect())?;
    }
    if rows.is_empty() {
        return invalid("This file is empty.");
    }
    Ok(Table { name: String::new(), rows })
}

fn mode(v: &[usize]) -> usize {
    let mut n: HashMap<usize, usize> = HashMap::new();
    for &x in v {
        *n.entry(x).or_default() += 1;
    }
    n.into_iter().max_by_key(|&(x, c)| (c, x)).map_or(0, |(x, _)| x)
}

/// Decompresses every entry once, counting real bytes (headers can lie), before the spreadsheet
/// reader sees the file.
fn check_zip(bytes: &[u8]) -> Result<()> {
    let bad = |_| Error::Invalid("This spreadsheet is damaged or encrypted.".into());
    let mut z = zip::ZipArchive::new(Cursor::new(bytes)).map_err(bad)?;
    let mut total = 0u64;
    for i in 0..z.len() {
        let f = z.by_index(i).map_err(bad)?;
        total += std::io::copy(&mut f.take(MAX_UNZIPPED + 1 - total), &mut std::io::sink())?;
        if total > MAX_UNZIPPED {
            return invalid("This spreadsheet unpacks to more than 128 MB. Save it as .csv instead.");
        }
    }
    Ok(())
}

fn xlsx(bytes: &[u8]) -> Result<Vec<Table>> {
    use calamine::{DataRef, Reader, Xlsx};
    check_zip(bytes)?;
    let bad = |e: calamine::XlsxError| Error::Invalid(format!("This spreadsheet can’t be read: {e}"));
    let mut wb: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).map_err(bad)?;
    let mut out = Vec::new();
    for name in wb.sheet_names().into_iter().take(20) {
        // The cell reader only yields cells that exist, so a sheet claiming a huge range costs nothing.
        let mut cells = wb.worksheet_cells_reader(&name).map_err(bad)?;
        let mut rows = Vec::new();
        let (mut at, mut row) = (None, Vec::new());
        while let Some(c) = cells.next_cell().map_err(bad)? {
            let (r, col) = c.get_position();
            if at != Some(r) {
                push_row(&mut rows, std::mem::take(&mut row))?;
                at = Some(r);
            }
            let col = col as usize;
            if col >= MAX_COLS {
                continue;
            }
            let v = match c.get_value() {
                DataRef::String(s) | DataRef::DateTimeIso(s) => cell(s),
                DataRef::SharedString(s) => cell(s),
                DataRef::Float(f) => f.to_string(),
                DataRef::Int(i) => i.to_string(),
                DataRef::Bool(b) => b.to_string(),
                DataRef::DateTime(d) => d.as_datetime().map(|d| d.date().to_string()).unwrap_or_default(),
                _ => String::new(),
            };
            if row.len() <= col {
                row.resize(col + 1, String::new());
            }
            row[col] = v;
        }
        push_row(&mut rows, row)?;
        if !rows.is_empty() {
            out.push(Table { name, rows });
        }
    }
    if out.is_empty() {
        return invalid("This spreadsheet has no data.");
    }
    Ok(out)
}

/// An array of objects (or an object holding one): keys become columns.
fn json(bytes: &[u8]) -> Result<Table> {
    use serde_json::Value;
    let v: Value = serde_json::from_str(&text(bytes)).map_err(|e| Error::Invalid(format!("This isn’t valid JSON: {e}")))?;
    let list = match v {
        Value::Array(a) => a,
        Value::Object(o) => match o.into_iter().find_map(|(_, v)| match v {
            Value::Array(a) if a.first().is_some_and(Value::is_object) => Some(a),
            _ => None,
        }) {
            Some(a) => a,
            None => return invalid("This JSON has no list of transactions."),
        },
        _ => return invalid("This JSON has no list of transactions."),
    };
    let mut headers: Vec<String> = Vec::new();
    for o in list.iter().take(1000).filter_map(Value::as_object) {
        for k in o.keys() {
            if !headers.contains(k) && headers.len() < MAX_COLS {
                headers.push(k.clone());
            }
        }
    }
    let mut rows = vec![headers.iter().map(|h| cell(h)).collect()];
    for o in list.iter().filter_map(Value::as_object) {
        let row = headers
            .iter()
            .map(|h| match o.get(h) {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(s)) => cell(s),
                Some(v) => cell(&v.to_string()),
            })
            .collect();
        push_row(&mut rows, row)?;
    }
    if rows.len() < 2 {
        return invalid("This JSON has no transactions.");
    }
    Ok(Table { name: String::new(), rows })
}

// ---------- reading values ----------

/// Date formats offered for the date column, as chrono patterns.
pub const DATE_FORMATS: &[&str] = &[
    "%Y-%m-%d",
    "%m/%d/%Y",
    "%d/%m/%Y",
    "%m/%d/%y",
    "%d/%m/%y",
    "%Y/%m/%d",
    "%d.%m.%Y",
    "%m-%d-%Y",
    "%d-%m-%Y",
    "%Y%m%d",
    "%d %b %Y",
    "%b %d, %Y",
    "%d-%b-%Y",
];

pub fn parse_date(s: &str, fmt: &str) -> Option<NaiveDate> {
    use chrono::Datelike;
    let s = s.trim();
    let d = NaiveDate::parse_from_str(s, fmt).ok().or_else(|| NaiveDate::parse_from_str(s.split([' ', 'T']).next()?, fmt).ok())?;
    (1900..=2200).contains(&d.year()).then_some(d)
}

/// Bank-export amounts: `$1,234.56`, `(12.34)`, `12.34-`, `-€5`, `12.34 CR`, and `1.234,56` when
/// `decimal_comma`.
pub fn parse_amount(s: &str, decimal_comma: bool, exp: u32) -> Option<i64> {
    let up = s.trim().to_ascii_uppercase();
    let (body, mut neg) = match up.strip_suffix("DR") {
        Some(r) => (r, true),
        None => (up.strip_suffix("CR").unwrap_or(&up), false),
    };
    let mut t: String = body.chars().filter(|c| c.is_ascii_digit() || matches!(c, '.' | ',' | '-' | '(' | ')')).collect();
    if t.starts_with('(') && t.ends_with(')') {
        neg = !neg;
        t = t[1..t.len() - 1].to_string();
    }
    if let Some(r) = t.strip_suffix('-').or_else(|| t.strip_prefix('-')) {
        neg = !neg;
        t = r.to_string();
    }
    if t.is_empty() || t.contains(['-', '(', ')']) {
        return None;
    }
    let t = if decimal_comma { t.replace('.', "").replace(',', ".") } else { t.replace(',', "") };
    parse_minor(&t, exp).map(|v| if neg { -v } else { v })
}

fn looks_like_amount(s: &str) -> bool {
    s.chars().filter(|c| c.is_alphabetic()).count() <= 3 && parse_amount(s, false, 2).is_some()
}

// ---------- mapping ----------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mapping {
    pub table: usize,
    /// The row holding the column names; rows above it are skipped. None: the file has no header.
    pub header_row: Option<usize>,
    pub date: usize,
    pub date_format: String,
    /// One signed amount column…
    pub amount: Option<usize>,
    /// …or separate money-out / money-in columns.
    pub debit: Option<usize>,
    pub credit: Option<usize>,
    /// The file writes money out as positive (common in card exports).
    pub invert: bool,
    pub decimal_comma: bool,
    pub description: usize,
    pub merchant: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub mapping: Mapping,
    /// Formats that read every sampled date. More than one means the user must choose (e.g. 03/04).
    pub date_formats: Vec<String>,
    /// Most amounts are positive: maybe money out is written as positive.
    pub mostly_positive: bool,
}

fn find(headers: &[String], names: &[&str], taken: &[usize]) -> Option<usize> {
    names.iter().find_map(|n| headers.iter().enumerate().position(|(i, h)| !taken.contains(&i) && h.to_lowercase().contains(n)))
}

/// Guesses the header row, columns, date format and number style from the first rows.
pub fn suggest(t: &Table, table: usize) -> Option<Suggestion> {
    let width = mode(&t.rows.iter().take(50).map(Vec::len).collect::<Vec<_>>());
    if width < 2 {
        return None;
    }
    let is_value = |c: &String| DATE_FORMATS.iter().any(|f| parse_date(c, f).is_some()) || looks_like_amount(c);
    let header_row =
        t.rows.iter().take(20).position(|r| r.len() == width && r.iter().filter(|c| !c.is_empty()).count() >= 2 && !r.iter().any(is_value));
    let headers: Vec<String> = header_row.map(|h| t.rows[h].clone()).unwrap_or_default();
    let data: Vec<&Vec<String>> = t.rows.iter().skip(header_row.map_or(0, |h| h + 1)).filter(|r| r.len() == width).take(200).collect();
    if data.is_empty() {
        return None;
    }
    let col = |i: usize| data.iter().map(move |r| r[i].as_str()).filter(|c| !c.is_empty());
    let share = |i: usize, ok: &dyn Fn(&str) -> bool| {
        let n = col(i).count();
        if n * 2 < data.len() { 0.0 } else { col(i).filter(|c| ok(c)).count() as f64 / n as f64 }
    };

    let date = find(&headers, &["posted", "transaction date", "date"], &[])
        .or_else(|| (0..width).find(|&i| share(i, &|c| DATE_FORMATS.iter().any(|f| parse_date(c, f).is_some())) >= 0.8))?;
    let debit = find(&headers, &["debit", "withdrawal", "money out", "paid out", "outflow"], &[date]);
    let credit = find(&headers, &["credit", "deposit", "money in", "paid in", "inflow"], &[date]);
    let split = debit.is_some() && credit.is_some();
    let amount = if split {
        None
    } else {
        Some(
            find(&headers, &["amount", "value"], &[date])
                .or_else(|| (0..width).find(|&i| i != date && share(i, &|c| looks_like_amount(c)) >= 0.8))?,
        )
    };
    let taken: Vec<usize> = [Some(date), amount, debit.filter(|_| split), credit.filter(|_| split)].into_iter().flatten().collect();
    let description = find(&headers, &["description", "payee", "details", "narrative", "name", "memo", "transaction"], &taken)
        .or_else(|| (0..width).filter(|i| !taken.contains(i)).max_by_key(|&i| col(i).map(str::len).sum::<usize>()))?;
    let merchant = find(&headers, &["merchant"], &[&taken[..], &[description]].concat());

    let dates: Vec<&str> = col(date).collect();
    let mut formats: Vec<String> =
        DATE_FORMATS.iter().filter(|f| dates.iter().all(|d| parse_date(d, f).is_some())).map(|f| f.to_string()).collect();
    if formats.is_empty() {
        formats = DATE_FORMATS
            .iter()
            .filter(|f| dates.iter().filter(|d| parse_date(d, f).is_some()).count() * 5 >= dates.len() * 4)
            .map(|f| f.to_string())
            .collect();
    }
    let amounts: Vec<&str> = [amount, debit, credit].into_iter().flatten().flat_map(col).collect();
    // `1.234,56` or `12,34`: a comma followed by exactly two digits at the end.
    let comma =
        amounts.iter().filter(|a| a.rsplit_once(',').is_some_and(|(_, d)| d.len() == 2 && d.bytes().all(|b| b.is_ascii_digit()))).count();
    let decimal_comma = comma * 2 > amounts.len();
    let signed: Vec<i64> =
        amount.map(|a| col(a).filter_map(|c| parse_amount(c, decimal_comma, 2)).filter(|v| *v != 0).collect()).unwrap_or_default();
    Some(Suggestion {
        mapping: Mapping {
            table,
            header_row,
            date,
            date_format: formats.first().cloned().unwrap_or_else(|| DATE_FORMATS[0].into()),
            amount,
            debit: debit.filter(|_| split),
            credit: credit.filter(|_| split),
            invert: false,
            decimal_comma,
            description,
            merchant,
        },
        date_formats: formats,
        mostly_positive: !signed.is_empty() && signed.iter().filter(|v| **v > 0).count() * 5 >= signed.len() * 4,
    })
}

// ---------- building rows ----------

/// Where one table (or one OFX statement) goes. Neither set: skip it.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub account_id: Option<String>,
    pub new_account: Option<NewAccount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRow {
    pub line: usize,
    pub date: Option<String>,
    pub amount: Option<i64>,
    pub description: String,
    /// new | duplicate | likely | invalid
    pub status: &'static str,
    pub reason: Option<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub total: usize,
    pub new: usize,
    pub duplicates: usize,
    pub likely: usize,
    pub invalid: usize,
    pub money_in: i64,
    pub money_out: i64,
    pub from: Option<String>,
    pub to: Option<String>,
    /// The first rows, then every problem row (both capped).
    pub rows: Vec<PreviewRow>,
}

struct Candidate {
    line: usize,
    target: usize,
    date: String,
    amount: i64,
    description: String,
    merchant: Option<String>,
    /// OFX: the FITID. Other files: date, amount and description (the occurrence number is added later).
    key: String,
}

fn norm(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).take(64).collect()
}

fn currency(conn: &Connection, t: &Target) -> Result<String> {
    Ok(match &t.account_id {
        Some(id) => conn.query_row("SELECT currency FROM account WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?,
        None => "USD".into(),
    })
}

/// Reads every row into candidates (or invalid preview rows).
fn read(conn: &Connection, p: &Pending, m: Option<&Mapping>, targets: &[Target]) -> Result<(Vec<Candidate>, Vec<PreviewRow>)> {
    let mut out = Vec::new();
    let mut bad = Vec::new();
    match (&p.parsed, m) {
        (Parsed::Ofx(statements), _) => {
            if targets.len() != statements.len() {
                return invalid("Choose an account for each statement.");
            }
            for (i, s) in statements.iter().enumerate() {
                for t in &s.txns {
                    let description =
                        if t.memo.is_empty() || t.name.contains(&t.memo) { t.name.clone() } else { format!("{} {}", t.name, t.memo) };
                    out.push(Candidate {
                        line: t.line,
                        target: i,
                        date: t.date.clone(),
                        amount: t.amount,
                        description,
                        merchant: None,
                        key: t.fitid.clone(),
                    });
                }
            }
        }
        (Parsed::Tables(tables), Some(m)) => {
            let Some(t) = tables.get(m.table) else { return invalid("Choose a sheet.") };
            if targets.len() != 1 {
                return invalid("Choose one account for this file.");
            }
            if !DATE_FORMATS.contains(&m.date_format.as_str()) {
                return invalid("Choose a date format.");
            }
            if m.amount.is_some() == (m.debit.is_some() || m.credit.is_some()) {
                return invalid("Choose either an amount column or money-out and money-in columns.");
            }
            let exp = exponent(&currency(conn, &targets[0])?);
            let start = m.header_row.map_or(0, |h| h + 1);
            for (i, r) in t.rows.iter().enumerate().skip(start) {
                let get = |c: Option<usize>| c.and_then(|c| r.get(c)).map(String::as_str).unwrap_or("");
                let description = get(Some(m.description)).to_string();
                let date = parse_date(get(Some(m.date)), &m.date_format);
                let amount = match m.amount {
                    Some(a) => parse_amount(get(Some(a)), m.decimal_comma, exp).map(|v| if m.invert { -v } else { v }),
                    None => {
                        let (d, c) = (get(m.debit), get(m.credit));
                        let read = |s: &str| if s.is_empty() { Some(0) } else { parse_amount(s, m.decimal_comma, exp).map(i64::abs) };
                        match (read(d), read(c)) {
                            _ if d.is_empty() && c.is_empty() => None,
                            (Some(d), Some(c)) => Some(c - d),
                            _ => None,
                        }
                    }
                };
                let line = i + 1;
                match (date, amount) {
                    (Some(d), Some(a)) => out.push(Candidate {
                        line,
                        target: 0,
                        date: d.to_string(),
                        amount: a,
                        key: format!("{}:{a}:{}", d, norm(&description)),
                        description,
                        merchant: Some(get(m.merchant).to_string()).filter(|s| !s.is_empty()),
                    }),
                    (d, a) => bad.push(PreviewRow {
                        line,
                        date: d.map(|d| d.to_string()),
                        amount: a,
                        reason: Some(if d.is_none() { "No date in the chosen format" } else { "No amount" }.into()),
                        description,
                        status: "invalid",
                    }),
                }
            }
        }
        (Parsed::Tables(_), None) => return invalid("Map the columns first."),
    }
    Ok((out, bad))
}

/// The provider id each candidate is stored under, given its account.
fn provider_ids(c: &[Candidate], accounts: &[Option<String>], ofx: bool) -> Vec<Option<String>> {
    let mut seen: HashMap<(usize, &str), usize> = HashMap::new();
    c.iter()
        .map(|c| {
            let acc = accounts[c.target].as_ref()?;
            if ofx {
                return Some(format!("{acc}:{}", c.key));
            }
            let n = seen.entry((c.target, c.key.as_str())).or_default();
            *n += 1;
            Some(format!("{acc}:{}:{n}", c.key))
        })
        .collect()
}

/// new | duplicate | likely for each candidate.
fn classify(
    conn: &Connection,
    c: &[Candidate],
    ids: &[Option<String>],
    accounts: &[Option<String>],
    source: &str,
) -> Result<Vec<&'static str>> {
    let mut status = vec!["new"; c.len()];
    let mut exists = conn.prepare_cached("SELECT 1 FROM txn_raw WHERE source = ?1 AND provider_id = ?2")?;
    for (i, id) in ids.iter().enumerate() {
        if let Some(id) = id
            && exists.exists(params![source, id])?
        {
            status[i] = "duplicate";
        }
    }
    let mine: HashSet<&str> = ids.iter().flatten().map(String::as_str).collect();
    for (t, acc) in accounts.iter().enumerate() {
        let Some(acc) = acc else { continue };
        let rows: Vec<usize> = (0..c.len()).filter(|&i| c[i].target == t && status[i] == "new").collect();
        let Some(from) = rows.iter().map(|&i| c[i].date.as_str()).min() else { continue };
        let to = rows.iter().map(|&i| c[i].date.as_str()).max().unwrap_or(from);
        let shift = |d: &str, n: i64| {
            NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|d| (d + chrono::Duration::days(n)).to_string()).unwrap_or_default()
        };
        // Existing transactions in this account that this file didn't itself create.
        let mut st = conn.prepare(
            "SELECT t.date, t.amount, r.source, r.provider_id FROM txn t LEFT JOIN txn_raw r ON r.id = t.raw_id
             WHERE t.account_id = ?1 AND t.deleted = 0 AND t.date BETWEEN ?2 AND ?3",
        )?;
        let mut pool: HashMap<i64, Vec<(NaiveDate, bool)>> = HashMap::new();
        for r in st.query_map(params![acc, shift(from, -LIKELY_DAYS), shift(to, LIKELY_DAYS)], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
        })? {
            let (date, amount, src, pid) = r?;
            if src.as_deref() == Some(source) && pid.as_deref().is_some_and(|p| mine.contains(p)) {
                continue;
            }
            if let Ok(d) = NaiveDate::parse_from_str(&date, "%Y-%m-%d") {
                pool.entry(amount).or_default().push((d, false));
            }
        }
        for i in rows {
            let Ok(d) = NaiveDate::parse_from_str(&c[i].date, "%Y-%m-%d") else { continue };
            let Some(cands) = pool.get_mut(&c[i].amount) else { continue };
            // The closest unused one, so each existing transaction explains at most one row.
            if let Some(m) = cands
                .iter_mut()
                .filter(|(e, used)| !used && (*e - d).num_days().abs() <= LIKELY_DAYS)
                .min_by_key(|(e, _)| (*e - d).num_days().abs())
            {
                m.1 = true;
                status[i] = "likely";
            }
        }
    }
    Ok(status)
}

fn source(p: &Pending) -> &'static str {
    match p.parsed {
        Parsed::Ofx(_) => "ofx",
        // One source for every tabular format, so a CSV and an XLSX of the same statement are duplicates.
        Parsed::Tables(_) => "file",
    }
}

pub fn preview(conn: &Connection, p: &Pending, m: Option<&Mapping>, targets: &[Target]) -> Result<Preview> {
    let (c, bad) = read(conn, p, m, targets)?;
    let accounts: Vec<Option<String>> = targets.iter().map(|t| t.account_id.clone()).collect();
    let skip: Vec<bool> = targets.iter().map(|t| t.account_id.is_none() && t.new_account.is_none()).collect();
    let ids = provider_ids(&c, &accounts, source(p) == "ofx");
    let status = classify(conn, &c, &ids, &accounts, source(p))?;
    let mut out = Preview { total: c.len() + bad.len(), invalid: bad.len(), ..Default::default() };
    let mut problems = Vec::new();
    for (i, c) in c.iter().enumerate() {
        if skip[c.target] {
            out.total -= 1;
            continue;
        }
        match status[i] {
            "duplicate" => out.duplicates += 1,
            "likely" => out.likely += 1,
            _ => {
                out.new += 1;
                if c.amount > 0 {
                    out.money_in += c.amount
                } else {
                    out.money_out -= c.amount
                }
                if out.from.as_ref().is_none_or(|f| c.date < *f) {
                    out.from = Some(c.date.clone());
                }
                if out.to.as_ref().is_none_or(|t| c.date > *t) {
                    out.to = Some(c.date.clone());
                }
            }
        }
        let row = PreviewRow {
            line: c.line,
            date: Some(c.date.clone()),
            amount: Some(c.amount),
            description: c.description.clone(),
            status: status[i],
            reason: match status[i] {
                "duplicate" => Some("Already imported".into()),
                "likely" => Some("Same amount within 2 days of a transaction already in this account".into()),
                _ => None,
            },
        };
        if out.rows.len() < 200 {
            out.rows.push(row);
        } else if row.status != "new" && problems.len() < 300 {
            problems.push(row);
        }
    }
    out.rows.extend(problems);
    out.rows.extend(bad.into_iter().take(300));
    Ok(out)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub report: IngestReport,
    pub likely_skipped: usize,
    pub invalid: usize,
    pub accounts: Vec<String>,
}

/// Creates any new accounts and imports the rows, in one database transaction.
pub fn commit(conn: &mut Connection, p: &Pending, m: Option<&Mapping>, targets: &[Target], include_likely: bool) -> Result<Imported> {
    let tx = conn.transaction()?;
    let mut accounts = Vec::new();
    for t in targets {
        accounts.push(match (&t.account_id, &t.new_account) {
            (Some(id), _) => {
                tx.query_row("SELECT 1 FROM account WHERE id = ?1", [id], |_| Ok(())).optional()?.ok_or(Error::NotFound)?;
                Some(id.clone())
            }
            (None, Some(a)) => Some(crate::edit::create_account(&tx, a)?),
            (None, None) => None,
        });
    }
    let resolved: Vec<Target> = accounts.iter().map(|a| Target { account_id: a.clone(), new_account: None }).collect();
    let (c, bad) = read(&tx, p, m, &resolved)?;
    let ids = provider_ids(&c, &accounts, source(p) == "ofx");
    let status = classify(&tx, &c, &ids, &accounts, source(p))?;
    let mut batch = IngestBatch { source: source(p).into(), accounts_are_internal: true, skip_existing: true, ..Default::default() };
    let mut likely_skipped = 0;
    for (i, c) in c.iter().enumerate() {
        let (Some(acc), Some(id)) = (&accounts[c.target], &ids[i]) else { continue };
        if status[i] == "likely" && !include_likely {
            likely_skipped += 1;
            continue;
        }
        batch.added.push(IngestTxn {
            provider_id: id.clone(),
            account_provider_id: acc.clone(),
            date: c.date.clone(),
            amount: c.amount,
            currency: currency(&tx, &Target { account_id: Some(acc.clone()), new_account: None })?,
            description: c.description.clone(),
            merchant_name: c.merchant.clone(),
            ..Default::default()
        });
    }
    let report = ingest::apply_in(&tx, &batch)?;
    // A statement's closing balance updates accounts kept by hand, never one a bank connection feeds.
    if let Parsed::Ofx(statements) = &p.parsed {
        for (s, acc) in statements.iter().zip(&accounts) {
            if let (Some((bal, date)), Some(acc)) = (&s.balance, acc) {
                let src: String = tx.query_row("SELECT source FROM account WHERE id = ?1", [acc], |r| r.get(0))?;
                if src != "plaid" {
                    crate::edit::set_balance(&tx, acc, date, *bal)?;
                }
            }
        }
    }
    // New history can reveal (or update) bills and subscriptions, as after a bank sync.
    crate::recurring::detect(&tx, crate::today())?;
    tx.commit()?;
    Ok(Imported { report, likely_skipped, invalid: bad.len(), accounts: accounts.into_iter().flatten().collect() })
}

#[cfg(test)]
mod tests;
