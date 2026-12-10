//! Plaid's free Trial plan allows 10 Production bank connections ("Items") in total, and removing
//! one doesn't give the slot back. This counts the ones created from this computer, outside any
//! profile's database, so deleting and recreating a profile doesn't reset it. Plaid's dashboard is
//! the authority: keys used elsewhere aren't counted here.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::paths::{AppPaths, write_private};

pub const TRIAL_ITEMS: u32 = 10;
pub const WARN_AT: u32 = 8;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// Production Items ever created here. Only goes up.
    pub production_items: u32,
    /// Institutions connected in Production (to warn about creating a duplicate).
    #[serde(default)]
    pub institutions: Vec<String>,
}

fn file(paths: &AppPaths) -> PathBuf {
    paths.data.join("plaid-usage.json")
}

fn read(p: &Path) -> Usage {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn load(paths: &AppPaths) -> Usage {
    read(&file(paths))
}

/// Counts a new Production Item.
pub fn record(paths: &AppPaths, institution_id: Option<&str>) -> crate::Result<Usage> {
    let mut u = load(paths);
    u.production_items += 1;
    if let Some(i) = institution_id
        && !u.institutions.iter().any(|x| x == i)
    {
        u.institutions.push(i.to_string());
    }
    write_private(&file(paths), &serde_json::to_vec_pretty(&u).map_err(|e| crate::Error::Invalid(e.to_string()))?)?;
    Ok(u)
}

/// Refuses a new Production Item once the Trial allowance is used up.
pub fn check(paths: &AppPaths) -> crate::Result<Usage> {
    let u = load(paths);
    if u.production_items >= TRIAL_ITEMS {
        return Err(crate::Error::Invalid(format!(
            "{TRIAL_ITEMS} bank connections have already been created with Plaid’s Trial plan from this computer, and Plaid doesn’t give removed ones back. Reconnect an existing bank, or check your plan on dashboard.plaid.com."
        )));
    }
    Ok(u)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_up_and_stops_at_the_limit() {
        let d = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(d.path());
        paths.ensure().unwrap();
        for i in 0..TRIAL_ITEMS {
            check(&paths).unwrap();
            record(&paths, Some(if i % 2 == 0 { "ins_1" } else { "ins_2" })).unwrap();
        }
        assert!(check(&paths).is_err(), "the 11th is refused");
        let u = load(&paths);
        assert_eq!((u.production_items, u.institutions.len()), (TRIAL_ITEMS, 2));
    }
}
