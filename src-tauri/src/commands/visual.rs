//! Charts shared with Simple Viz through `.svisual` files. Paths come only from native dialogs and stay
//! in the backend: the window names a link by its id or key, never by a path.

use std::path::{Path, PathBuf};

use serde::Serialize;
use simple_budget_core::visual::{self, IN, OUT, Visual};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use super::{CmdError, CmdResult};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Linked {
    id: String,
    file_name: String,
    visual: Visual,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    key: String,
    file_name: String,
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn read(id: String, path: &Path) -> CmdResult<Linked> {
    let visual = visual::read(path).map_err(|e| match e {
        simple_budget_core::Error::Io(io) if io.kind() == std::io::ErrorKind::NotFound => {
            CmdError::new("missing", format!("{} was moved or deleted. Relink the chart to show it again.", file_name(path)))
        }
        e => e.into(),
    })?;
    Ok(Linked { id, file_name: file_name(path), visual })
}

/// Picks a `.svisual` file to show on a dashboard: a new link, or a new file for link `id` (Relink).
#[tauri::command]
pub async fn visual_add(app: tauri::AppHandle, state: State<'_, AppState>, id: Option<String>) -> CmdResult<Option<Linked>> {
    if let Some(id) = &id {
        visual::check_key(id)?;
    }
    // Debug builds only: the e2e test can't click through native file dialogs.
    #[cfg(debug_assertions)]
    let picked = std::env::var_os("SIMPLE_BUDGET_E2E_VISUAL").map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let picked = None;
    let Some(path) = picked
        .or_else(|| app.dialog().file().add_filter("Simple Visual", &[visual::EXT]).blocking_pick_file().and_then(|f| f.into_path().ok()))
    else {
        return Ok(None);
    };
    let id = id.unwrap_or_else(visual::new_id);
    let linked = read(id.clone(), &path)?;
    state.with(|s| Ok(visual::set_link(&s.conn, &format!("{IN}{id}"), &path)?))?;
    Ok(Some(linked))
}

/// Reads a linked file again (it changes whenever Simple Viz refreshes the chart).
#[tauri::command]
pub async fn visual_read(state: State<'_, AppState>, id: String) -> CmdResult<Linked> {
    visual::check_key(&id)?;
    let path = state.with(|s| Ok(visual::link(&s.conn, &format!("{IN}{id}"))?))?;
    let path = path.ok_or_else(|| CmdError::new("missing", "This chart isn’t linked to a file any more. Relink it to show it again."))?;
    read(id, &path)
}

/// Asks where to publish a chart (`key` is dashboard/tile) and remembers it. Returns the file's name.
#[tauri::command]
pub async fn visual_publish(app: tauri::AppHandle, state: State<'_, AppState>, key: String, name: String) -> CmdResult<Option<String>> {
    visual::check_key(&key)?;
    let name: String = name.chars().map(|c| if c.is_alphanumeric() || " -_()".contains(c) { c } else { '-' }).take(100).collect();
    let name = format!("{}.{}", if name.trim().is_empty() { "Chart" } else { name.trim() }, visual::EXT);
    let Some(mut path) = super::data::e2e_dir().map(|d| d.join(&name)).or_else(|| {
        app.dialog()
            .file()
            .set_file_name(&name)
            .add_filter("Simple Visual", &[visual::EXT])
            .blocking_save_file()
            .and_then(|f| f.into_path().ok())
    }) else {
        return Ok(None);
    };
    // The dialog confirmed overwriting only the name it was given.
    if path.extension().is_none_or(|e| e != visual::EXT) {
        let mut p = path.into_os_string();
        p.push(format!(".{}", visual::EXT));
        path = PathBuf::from(p);
        if path.exists() {
            return Err(CmdError::invalid(format!("{} already exists. Choose another name.", file_name(&path))));
        }
    }
    state.with(|s| Ok(visual::set_link(&s.conn, &format!("{OUT}{key}"), &path)?))?;
    Ok(Some(file_name(&path)))
}

/// Writes a published chart's rows to the file picked for it, and nowhere else.
#[tauri::command]
pub async fn visual_write(state: State<'_, AppState>, key: String, visual: Visual) -> CmdResult<()> {
    visual::check_key(&key)?;
    let path = state.with(|s| Ok(visual::link(&s.conn, &format!("{OUT}{key}"))?))?;
    let path = path.ok_or_else(|| CmdError::new("not_found", "This chart isn’t published."))?;
    Ok(visual::write(&path, &visual)?)
}

#[tauri::command]
pub async fn visual_unpublish(state: State<'_, AppState>, key: String) -> CmdResult<()> {
    visual::check_key(&key)?;
    state.with(|s| Ok(visual::unlink(&s.conn, &format!("{OUT}{key}"))?))
}

/// The published charts: their keys and file names (no paths).
#[tauri::command]
pub async fn visual_outputs(state: State<'_, AppState>) -> CmdResult<Vec<Output>> {
    let all = state.with(|s| Ok(visual::links(&s.conn, OUT)?))?;
    Ok(all.into_iter().map(|(key, p)| Output { key, file_name: file_name(&p) }).collect())
}
