//! The import wizard. The file is picked in a native dialog and parsed here; the webview only ever
//! sees a sample of it, sends back a column mapping, and gets a preview.

use serde::Serialize;
use simple_budget_core::import::{self, Imported, Mapping, Parsed, Preview, Suggestion, Target};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use super::{CmdError, CmdResult};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    name: String,
    rows: usize,
    sample: Vec<Vec<String>>,
    suggestion: Option<Suggestion>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatementInfo {
    /// Last 4 characters only.
    account: String,
    acct_type: String,
    currency: String,
    count: usize,
    from: Option<String>,
    to: Option<String>,
    balance: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFile {
    name: String,
    tables: Vec<TableInfo>,
    statements: Vec<StatementInfo>,
}

fn describe(p: &import::Pending) -> ImportFile {
    let mut f = ImportFile { name: p.file.clone(), tables: vec![], statements: vec![] };
    match &p.parsed {
        Parsed::Tables(t) => {
            for (i, t) in t.iter().enumerate() {
                f.tables.push(TableInfo {
                    name: t.name.clone(),
                    rows: t.rows.len(),
                    sample: t.rows.iter().take(30).cloned().collect(),
                    suggestion: import::suggest(t, i),
                })
            }
        }
        Parsed::Ofx(s) => {
            for s in s {
                let chars: Vec<char> = s.acct_id.chars().collect();
                f.statements.push(StatementInfo {
                    account: chars[chars.len().saturating_sub(4)..].iter().collect(),
                    acct_type: s.acct_type.clone(),
                    currency: s.currency.clone(),
                    count: s.txns.len(),
                    from: s.txns.iter().map(|t| t.date.clone()).min(),
                    to: s.txns.iter().map(|t| t.date.clone()).max(),
                    balance: s.balance.as_ref().map(|b| b.0),
                })
            }
        }
    }
    f
}

#[tauri::command]
pub async fn import_open(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<ImportFile>> {
    let profile = state.with(|s| Ok(s.profile))?;
    // Debug builds only: the e2e test can't click through the native file dialog.
    #[cfg(debug_assertions)]
    let picked = std::env::var_os("SIMPLE_BUDGET_E2E_PICK").map(|p| tauri_plugin_dialog::FilePath::Path(p.into()));
    #[cfg(not(debug_assertions))]
    let picked = None;
    let Some(file) = picked.or_else(|| {
        app.dialog()
            .file()
            .set_title("Import transactions")
            .add_filter("Bank exports", &["csv", "tsv", "txt", "xlsx", "xlsm", "ofx", "qfx", "json"])
            .blocking_pick_file()
    }) else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| CmdError::invalid(e.to_string()))?;
    if std::fs::metadata(&path)?.len() > import::MAX_FILE {
        return Err(CmdError::invalid("This file is larger than 50 MB. Split it into smaller files."));
    }
    let bytes = std::fs::read(&path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let pending = tauri::async_runtime::spawn_blocking(move || import::parse(&name, &bytes))
        .await
        .map_err(|e| CmdError::new("io", e.to_string()))??;
    let info = describe(&pending);
    state.with(|s| {
        if s.profile != profile {
            return Err(CmdError::new("locked", "The profile changed while the file was being read. Try again."));
        }
        s.import = Some(pending);
        Ok(Some(info))
    })
}

fn pending(s: &simple_budget_core::session::Session) -> CmdResult<&import::Pending> {
    s.import.as_ref().ok_or_else(|| CmdError::invalid("Choose the file again."))
}

#[tauri::command]
pub async fn import_preview(state: State<'_, AppState>, mapping: Option<Mapping>, targets: Vec<Target>) -> CmdResult<Preview> {
    state.with(|s| Ok(import::preview(&s.conn, pending(s)?, mapping.as_ref(), &targets)?))
}

#[tauri::command]
pub async fn import_commit(
    state: State<'_, AppState>,
    mapping: Option<Mapping>,
    targets: Vec<Target>,
    include_likely: bool,
) -> CmdResult<Imported> {
    state.with(|s| {
        let p = s.import.take().ok_or_else(|| CmdError::invalid("Choose the file again."))?;
        let r = import::commit(&mut s.conn, &p, mapping.as_ref(), &targets, include_likely);
        if r.is_err() {
            s.import = Some(p);
        }
        Ok(r?)
    })
}

#[tauri::command]
pub async fn import_cancel(state: State<'_, AppState>) -> CmdResult<()> {
    state.with(|s| {
        s.import = None;
        Ok(())
    })
}
