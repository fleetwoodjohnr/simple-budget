//! Dashboards from Simple Viz: editing one in Simple Viz, and opening the links in them.

use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Mutex;

use simple_budget_core::{views, vizdash};
use tauri::{Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use super::{CmdError, CmdResult};
use crate::state::AppState;

/// Opens a kept dashboard in Simple Viz. The id must name one (it's never an arbitrary argument), and it's passed
/// as one `--budget-dashboard=<id>` token, so it can't be read as an option of its own.
#[tauri::command]
pub async fn viz_edit(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.with(|s| Ok(vizdash::get(&s.conn, &id)?))?;
    let arg = format!("--budget-dashboard={id}");
    crate::apps::launch(&crate::apps::VIZ, &[arg.as_ref()]).map_err(CmdError::invalid)
}

/// Adds one of Simple Budget's own dashboards to the project open in Simple Viz (starting Simple Viz if it isn't
/// running): Simple Viz fetches it with `dashboards.convert`. The id must name a dashboard here.
#[tauri::command]
pub async fn viz_add(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let found = state.with(|s| Ok(views::docs(&s.conn, "dashboard")?.iter().any(|d| d.id == id)))?;
    let arg = add_arg(&id).filter(|_| found).ok_or_else(|| CmdError::invalid("That dashboard isn’t here any more."))?;
    crate::apps::launch(&crate::apps::VIZ, &[arg.as_ref()]).map_err(CmdError::invalid)
}

/// `--budget-add=<id>`, one token, for an id Simple Viz accepts (letters, digits and dashes, as a UUID or `overview`).
fn add_arg(id: &str) -> Option<String> {
    let ok = (8..=64).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    ok.then(|| format!("--budget-add={id}"))
}

/// A `.simpleviz` file the system opened Simple Budget with (double-click, Open With), waiting for the window to
/// ask for it once unlocked. Only the system puts a path here; the window can't name one.
#[derive(Default)]
pub struct Opened(Mutex<Option<PathBuf>>);

/// The `.simpleviz` file in a command line: a path, or a `file://` URL as some file managers pass it.
pub fn simpleviz_arg(args: impl IntoIterator<Item = OsString>) -> Option<PathBuf> {
    args.into_iter().skip(1).find_map(|a| {
        let s = a.to_str()?;
        let path = if s.starts_with("file://") { tauri::Url::parse(s).ok()?.to_file_path().ok()? } else { PathBuf::from(&a) };
        let ext = path.extension()?.to_str()?;
        (!s.starts_with('-') && ext.eq_ignore_ascii_case("simpleviz")).then_some(path)
    })
}

/// Keeps a file the system opened, brings the window forward, and tells it (it asks when it's unlocked).
pub fn opened(app: &tauri::AppHandle, path: PathBuf) {
    *app.state::<Opened>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let _ = app.emit_to("main", "simpleviz:open", ());
}

#[derive(serde::Serialize)]
pub struct OpenedFile {
    name: String,
    text: String,
}

/// The `.simpleviz` file the system opened, if any (once). The window shows it in New dashboard, checks it, and
/// adds it only when the person chooses Create.
#[tauri::command]
pub async fn viz_opened(opened: State<'_, Opened>) -> CmdResult<Option<OpenedFile>> {
    let Some(path) = opened.0.lock().unwrap_or_else(|e| e.into_inner()).take() else { return Ok(None) };
    let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let size = std::fs::metadata(&path).map_err(|e| CmdError::invalid(format!("Couldn’t open {name}: {e}")))?.len();
    if size > vizdash::MAX_BODY as u64 {
        return Err(CmdError::invalid(format!("{name} is larger than 20 MB, so it isn’t a Simple Viz dashboard.")));
    }
    let bytes = std::fs::read(&path).map_err(|e| CmdError::invalid(format!("Couldn’t open {name}: {e}")))?;
    let text = String::from_utf8(bytes).map_err(|_| CmdError::invalid(format!("{name} isn’t a Simple Viz dashboard file.")))?;
    Ok(Some(OpenedFile { name, text }))
}

/// Whether a dashboard link may open: a web (http, https) or email address, nothing that runs or reads files.
fn safe_link(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let rest = ["https://", "http://", "mailto:"].iter().find_map(|p| lower.strip_prefix(p));
    url.len() <= 2000
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
        && rest.is_some_and(|r| !r.is_empty() && !r.starts_with('/'))
}

/// Opens a link from a dashboard in the browser or mail app, after the person agreed to in the window.
#[tauri::command]
pub async fn open_link(app: tauri::AppHandle, url: String) -> CmdResult<()> {
    if !safe_link(&url) {
        return Err(CmdError::invalid("Only web and email addresses can be opened."));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| CmdError::new("io", format!("Couldn’t open the link: {e}")))
}

#[cfg(test)]
mod tests {
    use super::{add_arg, safe_link, simpleviz_arg};

    #[test]
    fn adds_by_an_id_simple_viz_accepts() {
        assert_eq!(add_arg("overview").as_deref(), Some("--budget-add=overview"));
        assert_eq!(add_arg("0b7c7a3e-5d1f-4b8e-9c55-2f1f2b3c4d5e").as_deref(), Some("--budget-add=0b7c7a3e-5d1f-4b8e-9c55-2f1f2b3c4d5e"));
        for bad in ["short", "-overview", "a b c d e f", "x".repeat(65).as_str(), "../../etc/x", "abc=defgh"] {
            assert_eq!(add_arg(bad), None, "{bad}");
        }
    }

    #[test]
    fn finds_the_opened_file_in_a_command_line() {
        let args = |a: &[&str]| simpleviz_arg(a.iter().map(std::ffi::OsString::from).collect::<Vec<_>>());
        assert_eq!(args(&["simple-budget", "/home/me/Spending.simpleviz"]), Some("/home/me/Spending.simpleviz".into()));
        assert_eq!(args(&["simple-budget", "/home/me/A.SimpleViz"]), Some("/home/me/A.SimpleViz".into()));
        #[cfg(not(windows))]
        assert_eq!(args(&["simple-budget", "file:///home/me/My%20board.simpleviz"]), Some("/home/me/My board.simpleviz".into()));
        #[cfg(windows)]
        assert_eq!(args(&["simple-budget", "file:///C:/Users/me/My%20board.simpleviz"]), Some(r"C:\Users\me\My board.simpleviz".into()));
        assert_eq!(args(&["/home/me/x.simpleviz"]), None, "the program itself");
        assert_eq!(args(&["simple-budget", "--x=a.simpleviz", "/home/me/notes.txt"]), None);
        assert_eq!(args(&["simple-budget"]), None);
    }

    #[test]
    fn only_web_and_email_addresses() {
        for ok in ["https://example.com/search?q=Caf%C3%A9", "http://example.com", "mailto:me@example.com", "HTTPS://EXAMPLE.COM"] {
            assert!(safe_link(ok), "{ok}");
        }
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://",
            "https:///etc",
            "smb://host/share",
            "https://a b",
            "https://a\nb",
            "/usr/bin/x",
            "vbscript:x",
            "data:text/html,x",
        ] {
            assert!(!safe_link(bad), "{bad}");
        }
    }
}
