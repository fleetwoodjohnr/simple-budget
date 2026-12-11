//! Simple Visual files (`.svisual`, docs/SIMPLE_VISUAL_FORMAT.md): a chart's finished rows, shared with
//! Simple Viz. Everything read is checked against the format's limits before the window sees it, and
//! everything the window asks to write is checked again here.

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, Result};

pub const MAX_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_COLUMNS: usize = 50;
pub const MAX_ROWS: usize = 10_000;
pub const MAX_TEXT: usize = 1_000;
pub const EXT: &str = "svisual";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Visual {
    pub format: String,
    pub version: u32,
    pub title: String,
    pub chart: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub app: String,
    #[serde(default)]
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Column {
    pub name: String,
    pub role: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
}

fn bad(m: impl Into<String>) -> Error {
    Error::Invalid(format!("This isn’t a Simple Visual file Simple Budget can show: {}.", m.into()))
}

fn text(s: &str, max: usize, what: &str) -> Result<()> {
    if s.chars().count() > max || s.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(bad(format!("{what} is too long or has control characters")));
    }
    Ok(())
}

fn is_date(s: &str) -> bool {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() && s.len() == 10
}

impl Visual {
    pub fn validate(&self) -> Result<()> {
        if self.format != "simple-visual" {
            return Err(bad("it isn’t marked as one"));
        }
        if self.version > 1 {
            return Err(Error::Invalid(
                "This chart file was made by a newer version of Simple Viz or Simple Budget. Update Simple Budget to show it.".into(),
            ));
        }
        if self.version != 1 {
            return Err(bad("its version is unknown"));
        }
        text(&self.title, 200, "the title")?;
        if self.chart.is_empty() || self.chart.len() > 40 || !self.chart.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') {
            return Err(bad("the chart type isn’t valid"));
        }
        if let Some(s) = &self.source {
            text(&s.app, 100, "the app name")?;
            text(&s.app_version, 40, "the app version")?;
        }
        if let Some(u) = &self.updated_at
            && chrono::DateTime::parse_from_rfc3339(u).is_err()
        {
            return Err(bad("the update time isn’t a valid time"));
        }
        if self.columns.is_empty() || self.columns.len() > MAX_COLUMNS {
            return Err(bad(format!("it has to have 1 to {MAX_COLUMNS} columns")));
        }
        let mut names = std::collections::HashSet::new();
        for c in &self.columns {
            if c.name.is_empty() {
                return Err(bad("a column has no name"));
            }
            // Case-insensitively, as databases (Simple Viz's DuckDB) compare column names.
            if !names.insert(c.name.to_lowercase()) {
                return Err(bad(format!("two columns are named {}", c.name)));
            }
            text(&c.name, 200, "a column name")?;
            if !["dimension", "measure"].contains(&c.role.as_str()) {
                return Err(bad(format!("column {} has an unknown role", c.name)));
            }
            if !["text", "number", "date", "datetime", "boolean"].contains(&c.kind.as_str()) || (c.role == "measure" && c.kind != "number")
            {
                return Err(bad(format!("column {} has an unknown or wrong type", c.name)));
            }
            if c.grain.as_deref().is_some_and(|g| c.kind != "date" || !["day", "week", "month", "quarter", "year"].contains(&g)) {
                return Err(bad(format!("column {} has an unknown date grain", c.name)));
            }
            if c.format.as_deref().is_some_and(|f| c.kind != "number" || !["number", "currency", "percent"].contains(&f)) {
                return Err(bad(format!("column {} has an unknown number format", c.name)));
            }
            if c.currency.as_deref().is_some_and(|x| x.len() != 3 || !x.bytes().all(|b| b.is_ascii_uppercase())) {
                return Err(bad(format!("column {} has an unknown currency", c.name)));
            }
        }
        if self.rows.len() > MAX_ROWS {
            return Err(bad(format!("it has more than {MAX_ROWS} rows")));
        }
        for row in &self.rows {
            if row.len() != self.columns.len() {
                return Err(bad("a row doesn’t have one value per column"));
            }
            for (v, c) in row.iter().zip(&self.columns) {
                let ok = match (v, c.kind.as_str()) {
                    (Value::Null, _) => true,
                    (Value::Number(n), "number") => n.as_f64().is_some_and(f64::is_finite),
                    (Value::Bool(_), "boolean") => true,
                    (Value::String(s), "text") => s.chars().count() <= MAX_TEXT,
                    (Value::String(s), "date") => is_date(s),
                    (Value::String(s), "datetime") => s.len() <= 40 && chrono::DateTime::parse_from_rfc3339(s).is_ok(),
                    _ => false,
                };
                if !ok {
                    return Err(bad(format!("a value in column {} doesn’t match its type", c.name)));
                }
            }
        }
        Ok(())
    }
}

/// Reads and checks a file, refusing anything over 5 MB before reading it.
pub fn read(path: &Path) -> Result<Visual> {
    let f = std::fs::File::open(path)?;
    if f.metadata()?.len() > MAX_BYTES {
        return Err(bad("it’s larger than 5 MB"));
    }
    let mut bytes = Vec::new();
    f.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    parse(&bytes)
}

pub fn parse(bytes: &[u8]) -> Result<Visual> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(bad("it’s larger than 5 MB"));
    }
    let v: Visual = serde_json::from_slice(bytes).map_err(|_| bad("it isn’t a valid chart file"))?;
    v.validate()?;
    Ok(v)
}

/// Checks and writes a file whole (temporary file, then rename), readable only by its owner.
pub fn write(path: &Path, v: &Visual) -> Result<()> {
    if path.extension().is_none_or(|e| e != EXT) {
        return Err(Error::Invalid("Simple Budget writes shared charts only to .svisual files.".into()));
    }
    v.validate()?;
    let bytes = serde_json::to_vec(v).map_err(|e| Error::Invalid(e.to_string()))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(Error::Invalid("This chart has too much data to share (5 MB at most).".into()));
    }
    Ok(crate::paths::write_private(path, &bytes)?)
}

/// Where linked files are: `visual.in.<id>` (a file shown on a dashboard) and `visual.out.<key>` (a file
/// a chart is published to). Kept in the settings table outside `pref.*`, so no path reaches the window
/// and the window can't name one.
pub const IN: &str = "visual.in.";
pub const OUT: &str = "visual.out.";

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A link's id or key from the window: printable, at most 200 characters.
pub fn check_key(k: &str) -> Result<()> {
    if k.is_empty() || k.chars().count() > 200 || k.chars().any(char::is_control) {
        return Err(Error::Invalid("Unknown chart link.".into()));
    }
    Ok(())
}

pub fn link(conn: &rusqlite::Connection, key: &str) -> Result<Option<std::path::PathBuf>> {
    Ok(crate::db::get_setting(conn, key)?.map(Into::into))
}

pub fn set_link(conn: &rusqlite::Connection, key: &str, path: &Path) -> Result<()> {
    let p = path.to_str().ok_or_else(|| Error::Invalid("That file’s name can’t be used.".into()))?;
    crate::db::set_setting(conn, key, p)
}

pub fn unlink(conn: &rusqlite::Connection, key: &str) -> Result<()> {
    conn.execute("DELETE FROM setting WHERE key = ?1", [key])?;
    Ok(())
}

/// Every link under a prefix: (key without the prefix, path).
pub fn links(conn: &rusqlite::Connection, prefix: &str) -> Result<Vec<(String, std::path::PathBuf)>> {
    let mut st = conn.prepare("SELECT key, value FROM setting WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key")?;
    let rows = st.query_map([prefix], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows.filter_map(|r| r.ok()).map(|(k, v)| (k[prefix.len()..].to_string(), v.into())).collect())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn fixtures() -> Vec<(String, Vec<u8>)> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/svisual");
        let mut out: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|e| e == EXT))
            .map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read(&p).unwrap()))
            .collect();
        out.sort();
        out
    }

    #[test]
    fn shared_fixtures() {
        let all = fixtures();
        assert!(all.len() >= 10, "fixtures missing");
        for (name, bytes) in all {
            let r = parse(&bytes);
            assert_eq!(r.is_ok(), name.starts_with("ok-"), "{name}: {r:?}");
        }
    }

    #[test]
    fn links() {
        let (_d, conn) = crate::db::test_db();
        set_link(&conn, &format!("{OUT}dash/t1"), Path::new("/x/a.svisual")).unwrap();
        set_link(&conn, &format!("{IN}abc"), Path::new("/x/b.svisual")).unwrap();
        assert_eq!(super::links(&conn, OUT).unwrap(), [("dash/t1".to_string(), std::path::PathBuf::from("/x/a.svisual"))]);
        unlink(&conn, &format!("{OUT}dash/t1")).unwrap();
        assert!(super::links(&conn, OUT).unwrap().is_empty());
        assert!(check_key("a\u{0}b").is_err() && check_key("").is_err() && check_key("dash/t1").is_ok());
    }

    #[test]
    fn long_numbers_survive_a_rewrite() {
        // Found by fuzzing: without serde_json's float_roundtrip, a 70-digit number read back one bit off.
        let f = br#"{"format":"simple-visual","version":1,"title":"","chart":"bar","columns":[{"name":"n","role":"measure","type":"number"}],"rows":[[-28800000000000000000000000000000000000000000000000005124095576030430810.0]]}"#;
        let v = parse(f).unwrap();
        assert_eq!(parse(&serde_json::to_vec(&v).unwrap()).unwrap(), v);
    }

    #[test]
    fn newer_versions_say_so() {
        let e = parse(br#"{"format":"simple-visual","version":2,"title":"","chart":"bar","columns":[],"rows":[]}"#).unwrap_err();
        assert!(e.to_string().contains("newer version"), "{e}");
    }

    #[test]
    fn writes_whole_private_files_and_refuses_bad_ones() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.svisual");
        let (_, ok) = fixtures().into_iter().find(|(n, _)| n == "ok-budget.svisual").unwrap();
        let v = parse(&ok).unwrap();
        write(&p, &v).unwrap();
        assert_eq!(read(&p).unwrap(), v);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let mut bad = v.clone();
        bad.rows[0][2] = Value::String("1".into());
        assert!(write(&p, &bad).is_err());
        assert!(write(&d.path().join("notes.txt"), &v).is_err(), "only .svisual files");
        assert_eq!(read(&p).unwrap(), v, "a refused write leaves the file as it was");

        std::fs::write(&p, vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(&p).unwrap_err().to_string().contains("5 MB"));
    }
}
