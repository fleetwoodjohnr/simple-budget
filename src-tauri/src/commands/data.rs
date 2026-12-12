//! Commands on the open profile's data. Each is a thin wrapper over `simple_budget_core::{views, edit}`,
//! which validate their input.

use std::collections::HashMap;

use simple_budget_core::edit::{self, AccountPatch, CategoryPatch, ManualTxn, NewAccount, RecurringEdit, RuleView, Scope, SplitLine};
use simple_budget_core::views::{self, DebtTermsView, Doc, TxnQuery};
use simple_budget_core::{backup, categorize, db, export, recurring, transfers, vizdash};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::{CmdError, CmdResult};
use crate::state::AppState;

macro_rules! commands {
    ($( $name:ident ( $($arg:ident : $ty:ty),* ) -> $ret:ty = |$c:ident| $body:expr; )*) => {$(
        #[tauri::command]
        pub async fn $name(state: State<'_, AppState>, $($arg: $ty),*) -> CmdResult<$ret> {
            state.with(|s| {
                let $c = &mut s.conn;
                Ok($body?)
            })
        }
    )*};
}

commands! {
    get_accounts() -> Vec<views::AccountView> = |c| views::accounts(c);
    get_categories() -> Vec<views::CategoryView> = |c| views::categories(c);
    get_merchants() -> Vec<views::MerchantView> = |c| views::merchants(c);
    get_facts() -> views::Facts = |c| views::facts(c);
    get_balances() -> views::Balances = |c| views::balances(c);
    get_transactions(query: TxnQuery) -> views::TxnPage = |c| views::transactions(c, &query);
    get_tags() -> Vec<views::TagView> = |c| views::tags(c);
    get_recurring() -> Vec<views::RecurringView> = |c| views::recurring(c);
    get_holdings() -> Vec<views::HoldingView> = |c| views::holdings(c);
    get_inv_txns() -> Vec<views::InvTxnView> = |c| views::inv_txns(c);
    get_debt_terms() -> Vec<DebtTermsView> = |c| views::debt_terms(c);
    get_notifications() -> Vec<views::NotificationView> = |c| views::notifications(c);
    get_docs(kind: String) -> Vec<Doc> = |c| views::docs(c, &kind);
    get_rules() -> Vec<RuleView> = |c| edit::rules(c);
    get_splits(id: i64) -> Vec<edit::SplitRow> = |c| edit::splits(c, id);
    get_attachments(txn_id: i64) -> Vec<(i64, String, String, i64)> = |c| edit::attachments(c, txn_id);

    save_doc(doc: Doc) -> Doc = |c| edit::save_doc(c, &doc);
    delete_doc(id: String) -> () = |c| edit::delete_doc(c, &id);

    // Dashboards from Simple Viz. The window checks a package with the shared core before saving it.
    viz_list() -> Vec<vizdash::Summary> = |c| vizdash::list(c);
    viz_get(id: String) -> vizdash::Dashboard = |c| vizdash::get(c, &id);
    viz_save(body: String, base: Option<i64>) -> vizdash::Saved = |c| vizdash::put(c, &body, base, "Simple Budget", false);
    viz_delete(id: String) -> () = |c| vizdash::delete(c, &id);
    viz_history(id: String) -> Vec<vizdash::Revision> = |c| vizdash::history(c, &id);
    viz_revision(id: String, revision: i64) -> String = |c| vizdash::revision(c, &id, revision);
    viz_restore(id: String, revision: i64) -> vizdash::Saved = |c| vizdash::restore(c, &id, revision, "Simple Budget");
    viz_state(id: String, state: serde_json::Value) -> () = |c| vizdash::set_state(c, &id, &state);
    viz_home(id: Option<String>) -> () = |c| vizdash::set_home(c, id.as_deref());

    set_category(ids: Vec<i64>, category: i64, scope: Scope) -> usize = |c| edit::set_category(c, &ids, category, scope);
    reset_category(ids: Vec<i64>) -> () = |c| edit::reset_category(c, &ids);
    set_kind(ids: Vec<i64>, kind: Option<String>) -> () = |c| edit::set_kind(c, &ids, kind.as_deref());
    set_merchant(ids: Vec<i64>, name: Option<String>) -> () = |c| edit::set_merchant(c, &ids, name.as_deref());
    set_notes(id: i64, notes: String) -> () = |c| edit::set_notes(c, id, &notes);
    set_excluded(ids: Vec<i64>, excluded: bool) -> () = |c| edit::set_excluded(c, &ids, excluded);
    set_hold_excluded(ids: Vec<i64>, hold: bool) -> () = |c| edit::set_hold_excluded(c, &ids, hold);
    set_tags(ids: Vec<i64>, add: Vec<i64>, remove: Vec<i64>) -> () = |c| edit::set_tags(c, &ids, &add, &remove);
    create_tag(name: String, color: Option<String>) -> i64 = |c| edit::create_tag(c, &name, color.as_deref());
    delete_tag(id: i64) -> () = |c| edit::delete_tag(c, id);
    set_splits(id: i64, lines: Vec<SplitLine>) -> () = |c| edit::set_splits(c, id, &lines);
    create_txn(txn: ManualTxn) -> i64 = |c| edit::create_txn(c, &txn);
    edit_txn(id: i64, txn: ManualTxn) -> () = |c| edit::edit_manual(c, id, &txn);
    delete_txn(id: i64) -> () = |c| edit::delete_manual(c, id);
    dismiss_review(ids: Vec<i64>, flag: String) -> () = |c| edit::dismiss_review(c, &ids, &flag);
    decide_transfer(id: i64, confirm: bool) -> () = |c| transfers::decide(c, id, confirm);
    link_transfer(a: i64, b: i64) -> () = |c| transfers::link(c, a, b);
    delete_attachment(id: i64) -> () = |c| edit::delete_attachment(c, id);

    create_account(account: NewAccount) -> String = |c| edit::create_account(c, &account);
    update_account(id: String, patch: AccountPatch) -> () = |c| edit::update_account(c, &id, &patch);
    set_balance(id: String, date: String, balance: i64) -> () = |c| edit::set_balance(c, &id, &date, balance);
    delete_account(id: String) -> () = |c| edit::delete_account(c, &id);
    save_debt_terms(terms: DebtTermsView) -> () = |c| edit::save_debt_terms(c, &terms);

    create_category(name: String, parent: Option<i64>, kind: String) -> i64 = |c| edit::create_category(c, &name, parent, &kind);
    update_category(id: i64, patch: CategoryPatch) -> () = |c| edit::update_category(c, id, &patch);
    delete_category(id: i64, move_to: i64) -> () = |c| edit::delete_category(c, id, move_to);
    rename_merchant(id: i64, name: String) -> () = |c| edit::rename_merchant(c, id, &name);
    merge_merchants(from: i64, into: i64) -> () = |c| categorize::merchant::merge(c, from, into);
    set_merchant_category(id: i64, category: Option<i64>) -> () = |c| edit::set_merchant_category(c, id, category);

    save_rule(rule: RuleView) -> i64 = |c| edit::save_rule(c, &rule);
    delete_rule(id: i64) -> () = |c| edit::delete_rule(c, id);
    preview_rule(conditions: serde_json::Value) -> (usize, Vec<edit::Sample>) = |c| edit::preview_rule(c, &conditions, 20);
    apply_rules() -> () = |c| edit::apply_rules_to_history(c);

    save_recurring(item: RecurringEdit) -> i64 = |c| edit::save_recurring(c, &item);
    delete_recurring(id: i64) -> () = |c| edit::delete_recurring(c, id);
    detect_recurring() -> usize = |c| recurring::detect(c, simple_budget_core::today());
    mark_read(ids: Option<Vec<i64>>) -> () = |c| edit::mark_notifications_read(c, ids.as_deref());
    notify(kind: String, dedupe: String, title: String, body: String) -> () = |c| edit::add_notification(c, &kind, &dedupe, &title, &body);
}

/// Per-profile preferences the UI stores (`pref.*`). Nothing secret lives under that prefix.
#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> CmdResult<HashMap<String, String>> {
    state.with(|s| {
        let mut st = s.conn.prepare("SELECT key, value FROM setting WHERE key LIKE 'pref.%'")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    })
}

#[tauri::command]
pub async fn set_setting(state: State<'_, AppState>, key: String, value: String) -> CmdResult<()> {
    if !key.starts_with("pref.") || key.len() > 100 || value.len() > 256 * 1024 {
        return Err(CmdError::invalid("Invalid setting."));
    }
    state.with(|s| Ok(db::set_setting(&s.conn, &key, &value)?))
}

/// Attaches a receipt chosen in a native file dialog (the webview never names a path).
#[tauri::command]
pub async fn add_attachment(app: tauri::AppHandle, state: State<'_, AppState>, txn_id: i64) -> CmdResult<Option<i64>> {
    let Some(file) = app.dialog().file().add_filter("Receipts", &["png", "jpg", "jpeg", "webp", "gif", "pdf"]).blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| CmdError::invalid(e.to_string()))?;
    if std::fs::metadata(&path)?.len() > 15 * 1024 * 1024 {
        return Err(CmdError::invalid("Receipts can be at most 15 MB."));
    }
    let bytes = std::fs::read(&path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    state.with(|s| Ok(Some(edit::add_attachment(&s.conn, txn_id, &name, &bytes)?)))
}

/// Saves a copy of a receipt where the user chooses (PDFs can't be shown inside the app).
#[tauri::command]
pub async fn save_attachment(app: tauri::AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<bool> {
    let (name, _, bytes) = state.with(|s| Ok(edit::attachment(&s.conn, id)?))?;
    let Some(file) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|e| CmdError::invalid(e.to_string()))?;
    std::fs::write(&path, bytes)?;
    *state.last_saved() = Some(path);
    Ok(true)
}

/// The receipt's bytes, for display as a blob URL.
#[tauri::command]
pub async fn get_attachment(state: State<'_, AppState>, id: i64) -> CmdResult<tauri::ipc::Response> {
    state.with(|s| Ok(tauri::ipc::Response::new(edit::attachment(&s.conn, id)?.2)))
}

// ---------- exports ----------

const EXPORT_EXTS: &[&str] = &["csv", "xlsx", "json", "png", "pdf", "simpleviz"];
const MAX_EXPORT: usize = 200 * 1024 * 1024;

/// Asks where to save and writes the file. `name` is a suggested file name; its extension must be
/// one the app exports.
fn save_bytes(app: &tauri::AppHandle, name: &str, bytes: &[u8]) -> CmdResult<bool> {
    let name = std::path::Path::new(name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = std::path::Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if name.len() > 200 || !EXPORT_EXTS.contains(&ext.as_str()) {
        return Err(CmdError::invalid("That isn't a file type the app exports."));
    }
    if bytes.len() > MAX_EXPORT {
        return Err(CmdError::invalid("This export is too large."));
    }
    let path = match e2e_dir() {
        Some(dir) => dir.join(&name),
        None => {
            let Some(file) = app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[ext.as_str()]).blocking_save_file()
            else {
                return Ok(false);
            };
            file.into_path().map_err(|e| CmdError::invalid(e.to_string()))?
        }
    };
    std::fs::write(&path, bytes)?;
    *app.state::<AppState>().last_saved() = Some(path);
    Ok(true)
}

/// Hands the file last saved (an export or a receipt) to Simple Vault. The path never comes from the window.
#[tauri::command]
pub async fn send_saved_to_vault(state: State<'_, AppState>) -> CmdResult<()> {
    let file = state.last_saved().clone().ok_or_else(|| CmdError::invalid("Save a file first."))?;
    crate::apps::launch(&crate::apps::VAULT, &["--to-vault".as_ref(), file.as_os_str()]).map_err(CmdError::invalid)
}

/// Writes a table as CSV, Excel or JSON (with the formula guard) and saves it where the user picks.
#[tauri::command]
pub async fn export_table(app: tauri::AppHandle, name: String, format: export::ExportFormat, table: export::Table) -> CmdResult<bool> {
    let bytes = tauri::async_runtime::spawn_blocking(move || export::write(&table, format))
        .await
        .map_err(|e| CmdError::new("io", e.to_string()))??;
    save_bytes(&app, &name, &bytes)
}

/// Saves bytes the window made (a dashboard image or PDF, a dashboard file). Sent raw, with the file
/// name in the `x-name` header.
#[tauri::command]
pub async fn save_export(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> CmdResult<bool> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CmdError::invalid("Expected the file's bytes."));
    };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("");
    save_bytes(&app, name, bytes)
}

/// Every transaction matching the filters (no paging), straight from the database to a file.
#[tauri::command]
pub async fn export_transactions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    name: String,
    format: export::ExportFormat,
    query: TxnQuery,
) -> CmdResult<bool> {
    let table = state.with(|s| Ok(export::transactions(&s.conn, &query)?))?;
    let bytes = tauri::async_runtime::spawn_blocking(move || export::write(&table, format))
        .await
        .map_err(|e| CmdError::new("io", e.to_string()))??;
    save_bytes(&app, &name, &bytes)
}

// ---------- backups ----------

/// Debug builds only: the e2e test can't click through native file dialogs.
#[cfg(debug_assertions)]
pub(super) fn e2e_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("SIMPLE_BUDGET_E2E_SAVE").map(std::path::PathBuf::from)
}
#[cfg(not(debug_assertions))]
pub(super) fn e2e_dir() -> Option<std::path::PathBuf> {
    None
}

/// Writes an encrypted backup of the open profile where the user picks.
#[tauri::command]
pub async fn backup_create(app: tauri::AppHandle, state: State<'_, AppState>, password: String, connections: bool) -> CmdResult<bool> {
    let password = secrecy::SecretString::from(password);
    let profile = state.with(|s| Ok(s.profile))?;
    let name = format!("simple-budget-{}-{}.{}", profile.as_str(), simple_budget_core::today(), backup::EXT);
    let dest = match e2e_dir() {
        Some(dir) => dir.join(&name),
        None => {
            let Some(file) =
                app.dialog().file().set_file_name(&name).add_filter("Simple Budget backup", &[backup::EXT]).blocking_save_file()
            else {
                return Ok(false);
            };
            file.into_path().map_err(|e| CmdError::invalid(e.to_string()))?
        }
    };
    state.with(|s| Ok(backup::create(&s.conn, s.profile, &dest, &password, connections)?))?;
    Ok(true)
}

/// Picks a backup file to restore; returns its name. The path stays in the backend.
#[tauri::command]
pub async fn backup_pick(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    let path = match e2e_dir() {
        Some(dir) => std::fs::read_dir(dir)?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == backup::EXT))
            .max(),
        None => {
            app.dialog().file().add_filter("Simple Budget backup", &[backup::EXT]).blocking_pick_file().and_then(|f| f.into_path().ok())
        }
    };
    let name = path.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
    *state.pending_restore() = path;
    Ok(name)
}

fn picked(state: &AppState) -> CmdResult<std::path::PathBuf> {
    state.pending_restore().clone().ok_or_else(|| CmdError::invalid("Choose a backup file first."))
}

/// Checks the picked backup's password and integrity, and says what it holds.
#[tauri::command]
pub async fn backup_inspect(state: State<'_, AppState>, password: String) -> CmdResult<backup::BackupInfo> {
    Ok(backup::inspect(&picked(&state)?, &secrecy::SecretString::from(password))?)
}

/// Replaces the open profile's data with the picked backup (a copy of the current data is kept first).
#[tauri::command]
pub async fn backup_restore(state: State<'_, AppState>, password: String) -> CmdResult<backup::BackupInfo> {
    let path = picked(&state)?;
    let mut g = state.session();
    let profile = g.as_ref().map(|s| s.profile).ok_or_else(|| CmdError::new("locked", "Simple Budget is locked."))?;
    let info = backup::restore(&state.paths.profile_dir(profile), &mut g, &path, &secrecy::SecretString::from(password))?;
    drop(g);
    *state.pending_restore() = None;
    Ok(info)
}

#[tauri::command]
pub async fn backup_schedule(state: State<'_, AppState>) -> CmdResult<backup::Schedule> {
    state.with(|s| Ok(backup::schedule(&s.conn)?))
}

#[tauri::command]
pub async fn set_backup_schedule(state: State<'_, AppState>, schedule: backup::Schedule, password: Option<String>) -> CmdResult<()> {
    let password = password.filter(|p| !p.is_empty()).map(secrecy::SecretString::from);
    let picked = state.backup_folder().clone();
    state.with(|s| {
        let stored = backup::schedule(&s.conn)?.dir;
        if !folder_allowed(schedule.dir.as_deref(), stored.as_deref(), picked.as_deref()) {
            return Err(CmdError::invalid("Choose the folder for automatic backups with Choose folder."));
        }
        Ok(backup::set_schedule(&s.conn, &schedule, password.as_ref())?)
    })
}

/// A schedule's folder comes from the folder dialog (or is the one already saved), never from the window.
fn folder_allowed(dir: Option<&str>, stored: Option<&str>, picked: Option<&std::path::Path>) -> bool {
    dir.is_none_or(|d| stored == Some(d) || picked.is_some_and(|p| p == std::path::Path::new(d)))
}

#[tauri::command]
pub async fn backup_pick_folder(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    let dir = match e2e_dir() {
        Some(dir) => Some(dir),
        None => app.dialog().file().blocking_pick_folder().and_then(|f| f.into_path().ok()),
    };
    let name = dir.as_ref().and_then(|p| p.to_str().map(String::from));
    if name.is_some() {
        *state.backup_folder() = dir;
    }
    Ok(name)
}

/// Makes an automatic backup if one is due. Returns the file name when it made one.
#[tauri::command]
pub async fn backup_run_due(state: State<'_, AppState>) -> CmdResult<Option<String>> {
    state.with(|s| {
        let made = backup::run_due(&s.conn, s.profile, simple_budget_core::chrono::Utc::now())?;
        Ok(made.and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())))
    })
}

#[cfg(test)]
mod tests {
    use super::folder_allowed;
    use std::path::Path;

    #[test]
    fn backup_folders_come_from_the_dialog() {
        assert!(folder_allowed(None, None, None), "no folder (backups off)");
        assert!(folder_allowed(Some("/kept"), Some("/kept"), None), "the folder already saved");
        assert!(folder_allowed(Some("/picked"), Some("/kept"), Some(Path::new("/picked"))));
        assert!(!folder_allowed(Some("/etc"), Some("/kept"), Some(Path::new("/picked"))), "named by the window");
        assert!(!folder_allowed(Some("/etc"), None, None));
    }
}
