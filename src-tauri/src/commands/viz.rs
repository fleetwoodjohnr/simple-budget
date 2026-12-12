//! Dashboards from Simple Viz: editing one in Simple Viz, and opening the links in them.

use simple_budget_core::vizdash;
use tauri::State;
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
    use super::safe_link;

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
