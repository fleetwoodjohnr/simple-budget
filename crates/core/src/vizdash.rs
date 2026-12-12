//! Dashboards published from Simple Viz, kept with their revisions and shown by Simple Budget itself. A package is
//! checked deeply by the window, with the core it shares with Simple Viz, before it reaches this module; here are the
//! checks that need nothing else (size, format, id, name) and the revision rules: a save names the revision it was
//! made from, and a stale one is refused as a conflict instead of overwriting someone else's change.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::{Error, Result};

pub const FORMAT: &str = "simple-viz-dashboard";
pub const MAX_BODY: usize = 20 * 1024 * 1024;
const MAX_STATE: usize = 256 * 1024;
const KEEP_REVISIONS: i64 = 50;

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub name: String,
    pub revision: i64,
    pub updated_at: String,
    pub saved_by: String,
    pub section: Option<String>,
    pub home: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dashboard {
    #[serde(flatten)]
    pub summary: Summary,
    /// The package, as JSON text.
    pub body: String,
    pub user_state: Option<Value>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub revision: i64,
    pub name: String,
    pub saved_at: String,
    pub saved_by: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Saved {
    /// Kept as this revision.
    Saved(Summary),
    /// Someone saved since the revision this was made from (0: the dashboard is gone).
    Conflict { revision: i64, updated_at: String, saved_by: String },
}

fn invalid<T>(msg: &str) -> Result<T> {
    Err(Error::Invalid(msg.into()))
}

fn check_id(id: &str) -> Result<()> {
    // Starting with a letter or digit: an id is passed to Simple Viz on its command line, never as an option.
    if (8..=64).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        Ok(())
    } else {
        invalid("This dashboard package has an invalid id.")
    }
}

/// What can be checked of a package without the shared core: returns it parsed.
pub fn check_body(body: &str) -> Result<serde_json::Map<String, Value>> {
    if body.len() > MAX_BODY {
        return invalid("This dashboard package is larger than 20 MB.");
    }
    let Ok(Value::Object(p)) = serde_json::from_str::<Value>(body) else { return invalid("This dashboard package is damaged.") };
    if p.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return invalid("This isn't a Simple Viz dashboard package.");
    }
    if !p.get("schemaVersion").and_then(Value::as_i64).is_some_and(|v| v >= 1) {
        return invalid("This dashboard package is damaged (unknown version).");
    }
    check_id(p.get("id").and_then(Value::as_str).unwrap_or_default())?;
    let name = p.get("name").and_then(Value::as_str).unwrap_or_default().trim();
    if name.is_empty() || name.chars().count() > 120 {
        return invalid("A dashboard needs a name of at most 120 characters.");
    }
    Ok(p)
}

const COLS: &str = "id, name, revision, updated_at, saved_by, section, home";
fn summary(r: &rusqlite::Row) -> rusqlite::Result<Summary> {
    Ok(Summary {
        id: r.get(0)?,
        name: r.get(1)?,
        revision: r.get(2)?,
        updated_at: r.get(3)?,
        saved_by: r.get(4)?,
        section: r.get(5)?,
        home: r.get(6)?,
    })
}

pub fn list(conn: &Connection) -> Result<Vec<Summary>> {
    let mut st = conn.prepare(&format!("SELECT {COLS} FROM viz_dashboard WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id"))?;
    Ok(st.query_map([], summary)?.collect::<rusqlite::Result<_>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Dashboard> {
    conn.query_row(&format!("SELECT {COLS}, body, user_state FROM viz_dashboard WHERE id = ?1 AND deleted_at IS NULL"), [id], |r| {
        let state: Option<String> = r.get(8)?;
        Ok(Dashboard { summary: summary(r)?, body: r.get(7)?, user_state: state.and_then(|s| serde_json::from_str(&s).ok()) })
    })
    .optional()?
    .ok_or(Error::NotFound)
}

/// Keeps a package as the dashboard's next revision. `base`: the revision it was made from, None for a new dashboard
/// (or one deleted here, which comes back). Placement comes from the package. The viewer's saved filters stay.
/// `reset_viewers` forgets what viewers chose (filters, page, parameters); otherwise they're kept.
pub fn put(conn: &mut Connection, body: &str, base: Option<i64>, saved_by: &str, reset_viewers: bool) -> Result<Saved> {
    let mut p = check_body(body)?;
    let id = p["id"].as_str().unwrap_or_default().to_string();
    let name = p["name"].as_str().unwrap_or_default().trim().to_string();
    let saved_by: String = saved_by.chars().take(60).collect();
    let placement = p.get("placement").and_then(Value::as_object);
    let section = placement
        .and_then(|x| x.get("section"))
        .and_then(Value::as_str)
        .filter(|s| (1..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
        .map(String::from);
    let home = placement.and_then(|x| x.get("home")).and_then(Value::as_bool).unwrap_or(false);
    let tx = conn.transaction()?;
    let current: Option<(i64, Option<String>, String, String)> = tx
        .query_row("SELECT revision, deleted_at, updated_at, saved_by FROM viz_dashboard WHERE id = ?1", [&id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()?;
    let revision = match (&current, base) {
        (None, None) => 1,
        (Some((rev, Some(_), _, _)), None) => rev + 1,
        (Some((rev, None, _, _)), Some(b)) if *rev == b => rev + 1,
        (Some((rev, deleted, at, by)), _) => {
            let gone = deleted.is_some();
            return Ok(Saved::Conflict { revision: if gone { 0 } else { *rev }, updated_at: at.clone(), saved_by: by.clone() });
        }
        (None, Some(_)) => return Ok(Saved::Conflict { revision: 0, updated_at: String::new(), saved_by: String::new() }),
    };
    p.insert("revision".into(), revision.into());
    p.insert("baseRevision".into(), base.map_or(Value::Null, Value::from));
    let body = Value::Object(p).to_string();
    let now = crate::now_iso();
    if home {
        tx.execute("UPDATE viz_dashboard SET home = 0 WHERE id <> ?1", [&id])?;
    }
    tx.execute(
        "INSERT INTO viz_dashboard(id, name, revision, body, section, home, created_at, updated_at, saved_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, revision = excluded.revision, body = excluded.body, section = excluded.section,
           home = excluded.home, updated_at = excluded.updated_at, saved_by = excluded.saved_by, deleted_at = NULL,
           user_state = CASE WHEN ?9 THEN NULL ELSE user_state END",
        params![id, name, revision, body, section, home, now, saved_by, reset_viewers],
    )?;
    tx.execute(
        "INSERT INTO viz_dashboard_rev(id, revision, name, body, saved_at, saved_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, revision, name, body, now, saved_by],
    )?;
    tx.execute("DELETE FROM viz_dashboard_rev WHERE id = ?1 AND revision <= ?2", params![id, revision - KEEP_REVISIONS])?;
    tx.commit()?;
    Ok(Saved::Saved(Summary { id, name, revision, updated_at: now, saved_by, section, home }))
}

/// Removes a dashboard from the list; its history stays, and publishing it again brings it back.
pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    if conn
        .execute("UPDATE viz_dashboard SET deleted_at = ?2, home = 0 WHERE id = ?1 AND deleted_at IS NULL", params![id, crate::now_iso()])?
        == 0
    {
        return Err(Error::NotFound);
    }
    Ok(())
}

pub fn history(conn: &Connection, id: &str) -> Result<Vec<Revision>> {
    let mut st = conn.prepare("SELECT revision, name, saved_at, saved_by FROM viz_dashboard_rev WHERE id = ?1 ORDER BY revision DESC")?;
    Ok(st
        .query_map([id], |r| Ok(Revision { revision: r.get(0)?, name: r.get(1)?, saved_at: r.get(2)?, saved_by: r.get(3)? }))?
        .collect::<rusqlite::Result<_>>()?)
}

/// One earlier revision's package.
pub fn revision(conn: &Connection, id: &str, revision: i64) -> Result<String> {
    conn.query_row("SELECT body FROM viz_dashboard_rev WHERE id = ?1 AND revision = ?2", params![id, revision], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)
}

/// Makes an earlier revision current again, as a new revision (nothing in between is lost).
pub fn restore(conn: &mut Connection, id: &str, rev: i64, saved_by: &str) -> Result<Saved> {
    let body = revision(conn, id, rev)?;
    let current = get(conn, id)?.summary.revision;
    put(conn, &body, Some(current), saved_by, false)
}

/// The viewer's filter choices (not a revision: republishing keeps them).
pub fn set_state(conn: &Connection, id: &str, state: &Value) -> Result<()> {
    let s = state.to_string();
    if s.len() > MAX_STATE {
        return invalid("These dashboard settings are too large to keep.");
    }
    if conn.execute("UPDATE viz_dashboard SET user_state = ?2 WHERE id = ?1 AND deleted_at IS NULL", params![id, s])? == 0 {
        return Err(Error::NotFound);
    }
    Ok(())
}

/// Shows dashboard `id` instead of the Overview dashboard (`None`: the Overview dashboard again). Not a revision.
pub fn set_home(conn: &Connection, id: Option<&str>) -> Result<()> {
    if let Some(id) = id
        && conn.execute("UPDATE viz_dashboard SET home = 1 WHERE id = ?1 AND deleted_at IS NULL", [id])? == 0
    {
        return Err(Error::NotFound);
    }
    conn.execute("UPDATE viz_dashboard SET home = 0 WHERE home = 1 AND id IS NOT ?1", [id])?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn pkg(id: &str, name: &str) -> String {
        serde_json::json!({ "format": FORMAT, "schemaVersion": 1, "id": id, "name": name, "revision": 7, "dashboards": [] }).to_string()
    }
    fn saved(s: Saved) -> Summary {
        match s {
            Saved::Saved(x) => x,
            c => panic!("expected a save, got {c:?}"),
        }
    }

    #[test]
    fn revisions_conflicts_history_restore() {
        let (_d, mut c) = crate::db::test_db();
        let id = "a1b2c3d4-0000";
        let s = saved(put(&mut c, &pkg(id, "Spending"), None, "Simple Viz", false).unwrap());
        assert_eq!((s.revision, s.name.as_str()), (1, "Spending"));
        // The stored package carries its revision, whatever the sender said.
        let body: Value = serde_json::from_str(&get(&c, id).unwrap().body).unwrap();
        assert_eq!((body["revision"].as_i64(), body["baseRevision"].is_null()), (Some(1), true));

        // Republishing from revision 1 makes 2; a second publisher still on 1 gets a conflict, and nothing changes.
        assert_eq!(saved(put(&mut c, &pkg(id, "Spending v2"), Some(1), "Simple Viz", false).unwrap()).revision, 2);
        let Saved::Conflict { revision, saved_by, .. } = put(&mut c, &pkg(id, "Stale"), Some(1), "Simple Budget", false).unwrap() else {
            panic!()
        };
        assert_eq!((revision, saved_by.as_str()), (2, "Simple Viz"));
        // Publishing as new over an existing dashboard is a conflict too (never a silent overwrite).
        assert!(matches!(put(&mut c, &pkg(id, "New?"), None, "Simple Viz", false).unwrap(), Saved::Conflict { revision: 2, .. }));
        assert_eq!(get(&c, id).unwrap().summary.name, "Spending v2");

        let h = history(&c, id).unwrap();
        assert_eq!(h.iter().map(|r| (r.revision, r.name.as_str())).collect::<Vec<_>>(), vec![(2, "Spending v2"), (1, "Spending")]);
        let r = saved(restore(&mut c, id, 1, "Simple Budget").unwrap());
        assert_eq!((r.revision, r.name.as_str(), r.saved_by.as_str()), (3, "Spending", "Simple Budget"));
        assert_eq!(history(&c, id).unwrap().len(), 3);
    }

    #[test]
    fn delete_keeps_history_and_comes_back() {
        let (_d, mut c) = crate::db::test_db();
        let id = "deleteme-1";
        saved(put(&mut c, &pkg(id, "Old"), None, "Simple Viz", false).unwrap());
        set_state(&c, id, &serde_json::json!({ "filters": { "f1": ["Food"] } })).unwrap();
        delete(&c, id).unwrap();
        assert!(list(&c).unwrap().is_empty());
        assert!(matches!(get(&c, id), Err(Error::NotFound)));
        // Republishing from the old revision: it's gone, so a conflict (0) the publisher can answer.
        assert!(matches!(put(&mut c, &pkg(id, "Old"), Some(1), "Simple Viz", false).unwrap(), Saved::Conflict { revision: 0, .. }));
        // Publishing it as new brings it back as the next revision, with its history and saved filters.
        let s = saved(put(&mut c, &pkg(id, "Back"), None, "Simple Viz", false).unwrap());
        assert_eq!(s.revision, 2);
        assert_eq!(get(&c, id).unwrap().user_state.unwrap()["filters"]["f1"][0], "Food");
        assert_eq!(history(&c, id).unwrap().len(), 2);
        // Published with "keep viewers' choices" off: they're forgotten.
        saved(put(&mut c, &pkg(id, "Fresh"), Some(2), "Simple Viz", true).unwrap());
        assert!(get(&c, id).unwrap().user_state.is_none());
    }

    #[test]
    fn keeps_fifty_revisions_and_one_home() {
        let (_d, mut c) = crate::db::test_db();
        let home = |id: &str, n: &str| {
            serde_json::json!({ "format": FORMAT, "schemaVersion": 1, "id": id, "name": n, "placement": { "home": true, "section": "cash-flow" } }).to_string()
        };
        saved(put(&mut c, &home("first-home", "A"), None, "Simple Viz", false).unwrap());
        for i in 1..=60 {
            saved(put(&mut c, &home("second-home", "B"), if i == 1 { None } else { Some(i - 1) }, "Simple Viz", false).unwrap());
        }
        let h = history(&c, "second-home").unwrap();
        assert_eq!((h.len(), h[0].revision, h[49].revision), (50, 60, 11));
        let l = list(&c).unwrap();
        assert_eq!(l.iter().map(|s| (s.id.as_str(), s.home)).collect::<Vec<_>>(), vec![("first-home", false), ("second-home", true)]);
        assert_eq!(l[1].section.as_deref(), Some("cash-flow"));
        // Chosen in Simple Budget: still one at most, and none shows the Overview dashboard again.
        set_home(&c, Some("first-home")).unwrap();
        assert_eq!(list(&c).unwrap().iter().filter(|s| s.home).map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["first-home"]);
        set_home(&c, None).unwrap();
        assert!(list(&c).unwrap().iter().all(|s| !s.home));
        assert!(matches!(set_home(&c, Some("missing-1")), Err(Error::NotFound)));
    }

    #[test]
    fn refuses_what_isnt_a_package() {
        let (_d, mut c) = crate::db::test_db();
        for bad in [
            "not json".to_string(),
            "[]".to_string(),
            serde_json::json!({ "format": "simple-budget-dashboard", "schemaVersion": 1, "id": "abcdefgh", "name": "x" }).to_string(),
            serde_json::json!({ "format": FORMAT, "schemaVersion": 0, "id": "abcdefgh", "name": "x" }).to_string(),
            serde_json::json!({ "format": FORMAT, "schemaVersion": 1, "id": "../../etc", "name": "x" }).to_string(),
            serde_json::json!({ "format": FORMAT, "schemaVersion": 1, "id": "--inspect-brk", "name": "x" }).to_string(),
            serde_json::json!({ "format": FORMAT, "schemaVersion": 1, "id": "abcdefgh", "name": " " }).to_string(),
            format!("{{\"format\":\"{FORMAT}\",\"schemaVersion\":1,\"id\":\"abcdefgh\",\"name\":\"{}\"}}", "x".repeat(MAX_BODY)),
        ] {
            assert!(
                matches!(put(&mut c, &bad, None, "Simple Viz", false), Err(Error::Invalid(_))),
                "accepted {}",
                &bad[..bad.len().min(80)]
            );
        }
        assert!(list(&c).unwrap().is_empty());
        assert!(set_state(&c, "nothere1", &serde_json::json!({})).is_err());
    }
}
