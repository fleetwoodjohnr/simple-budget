//! Automatic categorization. For each field the user hasn't overridden, the precedence is:
//!
//! 1. user rules (highest priority first),
//! 2. merchant memory (the category the user chose "for future transactions" of this merchant),
//! 3. the provider's category (Plaid personal finance category, mapped to ours),
//! 4. the built-in merchant hint (e.g. Netflix → Subscriptions),
//! 5. Uncategorized, which puts the transaction in the review queue.
//!
//! A manual choice (`*_source = 'manual'`) is never changed by any of these.

pub mod merchant;
pub mod rules;

use std::collections::HashMap;

use rusqlite::{Connection, params};

use crate::Result;

/// Transaction kinds and how they count (see docs/CALCULATIONS.md).
pub const KINDS: &[&str] = &[
    "income",
    "expense",
    "refund",
    "reimbursement",
    "transfer",
    "cc_payment",
    "inv_contribution",
    "inv_withdrawal",
    "debt_principal",
    "interest",
    "asset_purchase",
    "adjustment",
];

/// Maps a Plaid personal finance category (detailed, or primary) to a built-in category key.
pub fn pfc_to_system(pfc: &str) -> Option<&'static str> {
    let p = pfc.to_ascii_uppercase();
    let has = |s: &str| p.starts_with(s);
    Some(match () {
        _ if has("INCOME_WAGES") => "paycheck",
        _ if has("INCOME_DIVIDENDS") || has("INCOME_INTEREST") => "interest_income",
        _ if has("INCOME") => "other_income",
        _ if p.contains("SAVINGS") && has("TRANSFER") => "savings",
        _ if p.contains("INVESTMENT") && has("TRANSFER") => "investments",
        _ if has("TRANSFER") => "transfers",
        _ if has("LOAN_PAYMENTS_CREDIT_CARD") => "credit_card_payment",
        _ if has("LOAN_PAYMENTS_MORTGAGE") => "rent_mortgage",
        _ if has("LOAN_PAYMENTS") => "debt_payments",
        _ if has("BANK_FEES") => "fees",
        _ if has("ENTERTAINMENT") => "entertainment",
        _ if has("FOOD_AND_DRINK_GROCERIES") => "groceries",
        _ if has("FOOD_AND_DRINK_COFFEE") => "coffee",
        _ if has("FOOD_AND_DRINK_FAST_FOOD") => "fast_food",
        _ if has("FOOD_AND_DRINK") => "restaurants",
        _ if has("GENERAL_MERCHANDISE_PET") => "pets",
        _ if has("GENERAL_MERCHANDISE_GIFTS") => "gifts",
        _ if has("GENERAL_MERCHANDISE_SUPERSTORES") => "shopping",
        _ if has("GENERAL_MERCHANDISE") => "shopping",
        _ if has("HOME_IMPROVEMENT") => "home_improvement",
        _ if has("MEDICAL_VETERINARY") => "pets",
        _ if has("MEDICAL") => "healthcare",
        _ if has("PERSONAL_CARE") => "personal_care",
        _ if has("GENERAL_SERVICES_EDUCATION") => "education",
        _ if has("GENERAL_SERVICES_INSURANCE") => "insurance",
        _ if has("GENERAL_SERVICES_CHILDCARE") => "childcare",
        _ if has("GENERAL_SERVICES_AUTOMOTIVE") => "automotive",
        _ if has("GENERAL_SERVICES_POSTAGE") => "shopping",
        _ if has("GOVERNMENT_AND_NON_PROFIT_TAX") => "taxes",
        _ if has("GOVERNMENT_AND_NON_PROFIT_DONATIONS") => "gifts",
        _ if has("GOVERNMENT_AND_NON_PROFIT") => "fees",
        _ if has("TRANSPORTATION_GAS") => "gas",
        _ if has("TRANSPORTATION_PUBLIC_TRANSIT") || has("TRANSPORTATION_TAXIS") => "public_transit",
        _ if has("TRANSPORTATION") => "transportation",
        _ if has("TRAVEL") => "travel",
        _ if has("RENT_AND_UTILITIES_RENT") => "rent_mortgage",
        _ if has("RENT_AND_UTILITIES_TELEPHONE") || has("RENT_AND_UTILITIES_INTERNET") => "internet_phone",
        _ if has("RENT_AND_UTILITIES") => "utilities",
        _ => return None,
    })
}

#[derive(Clone)]
struct Cat {
    kind: String,
    system: Option<String>,
}

/// The kind a transaction gets automatically, from its category, amount, provider category and account.
pub fn auto_kind(amount: i64, cat_kind: &str, cat_system: Option<&str>, pfc: Option<&str>, account_type: &str) -> &'static str {
    let pfc = pfc.unwrap_or_default();
    if cat_system == Some("credit_card_payment") || pfc.starts_with("LOAN_PAYMENTS_CREDIT_CARD") {
        return "cc_payment";
    }
    if cat_system == Some("investments") {
        return if amount < 0 { "inv_contribution" } else { "inv_withdrawal" };
    }
    if pfc.starts_with("BANK_FEES_INTEREST") && amount < 0 {
        return "interest";
    }
    match cat_kind {
        "income" => "income",
        "transfer" => "transfer",
        _ if amount > 0 && account_type == "credit" && pfc.starts_with("TRANSFER") => "cc_payment",
        // Money in with no known category is treated as income until reviewed, never as a refund.
        _ if amount > 0 && cat_system.is_none_or(|s| s == "uncategorized") => "income",
        _ if amount > 0 => "refund",
        _ => "expense",
    }
}

/// Re-runs automatic categorization for the given transactions (all when `ids` is `None`).
pub fn classify(conn: &Connection, ids: Option<&[i64]>) -> Result<()> {
    let cats: HashMap<i64, Cat> = {
        let mut st = conn.prepare("SELECT id, kind, system FROM category")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, Cat { kind: r.get(1)?, system: r.get(2)? })))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let by_system: HashMap<String, i64> = cats.iter().filter_map(|(id, c)| c.system.clone().map(|s| (s, *id))).collect();
    let uncategorized = by_system.get("uncategorized").copied();
    let rules: Vec<rules::Compiled> = {
        let mut st = conn.prepare("SELECT id, conditions, actions FROM rule WHERE enabled = 1 ORDER BY priority DESC, id")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        // A rule that no longer compiles is skipped rather than blocking every sync.
        rows.filter_map(|r| r.ok()).filter_map(|(id, c, a)| rules::compile(id, &c, &a).ok()).collect()
    };
    let recurring: HashMap<i64, String> = {
        let mut st =
            conn.prepare("SELECT merchant_id, frequency FROM recurring WHERE status != 'dismissed' AND merchant_id IS NOT NULL")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };

    let sql = "SELECT t.id, t.description, t.amount, t.date, t.account_id, a.type, a.institution,
                      t.merchant_id, t.merchant_source, t.category_id, t.category_source, t.kind, t.kind_source,
                      r.merchant_name, r.provider_category, r.provider_confidence, t.transfer_group, t.transfer_status, t.review
               FROM txn t JOIN account a ON a.id = t.account_id LEFT JOIN txn_raw r ON r.id = t.raw_id
               WHERE t.deleted = 0";
    type Row = (i64, String, i64, String, String, String, Option<String>, Option<i64>, String, Option<i64>, String, String, String);
    type Raw = (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
    let mut rows: Vec<(Row, Raw)> = Vec::new();
    {
        let mut push = |r: &rusqlite::Row| -> rusqlite::Result<()> {
            rows.push((
                (
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                ),
                (r.get(13)?, r.get(14)?, r.get(15)?, r.get(16)?, r.get(17)?, r.get(18)?),
            ));
            Ok(())
        };
        match ids {
            None => {
                let mut st = conn.prepare(sql)?;
                let mut q = st.query([])?;
                while let Some(r) = q.next()? {
                    push(r)?;
                }
            }
            Some(ids) => {
                let mut st = conn.prepare(&format!("{sql} AND t.id = ?1"))?;
                for id in ids {
                    let mut q = st.query([id])?;
                    while let Some(r) = q.next()? {
                        push(r)?;
                    }
                }
            }
        }
    }

    let mut merchants: HashMap<i64, (String, Option<i64>, Option<i64>)> = HashMap::new();
    let mut upd = conn.prepare_cached(
        "UPDATE txn SET merchant_id = ?2, category_id = ?3, category_source = ?4, kind = ?5, review = ?6, excluded = COALESCE(?7, excluded), updated_at = ?8 WHERE id = ?1",
    )?;
    let now = crate::now_iso();
    for (
        (
            id,
            desc,
            amount,
            date,
            account_id,
            account_type,
            institution,
            mut merchant_id,
            merchant_src,
            mut category_id,
            mut cat_src,
            mut kind,
            kind_src,
        ),
        (provider_merchant, pfc, confidence, transfer_group, transfer_status, review),
    ) in rows
    {
        if merchant_src != "manual" {
            merchant_id = merchant::resolve(conn, &desc, provider_merchant.as_deref())?;
        }
        let m = match merchant_id {
            Some(mid) => {
                if let std::collections::hash_map::Entry::Vacant(e) = merchants.entry(mid) {
                    let v = conn.query_row("SELECT name, category_id, hint_category_id FROM merchant WHERE id = ?1", [mid], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?))
                    })?;
                    e.insert(v);
                }
                merchants.get(&mid).cloned()
            }
            None => None,
        };
        let ctx = rules::Ctx {
            description: &desc,
            merchant: m.as_ref().map(|m| m.0.as_str()),
            amount,
            account_id: &account_id,
            institution: institution.as_deref(),
            kind: &kind,
            date: &date,
            category_id,
            recurring: merchant_id.and_then(|mid| recurring.get(&mid)).map(String::as_str),
        };
        let hits: Vec<&rules::Compiled> = rules.iter().filter(|r| r.matches(&ctx)).collect();
        let mut excluded = None;
        for r in &hits {
            if let Some(name) = &r.actions.merchant
                && merchant_src != "manual"
            {
                conn.execute("INSERT OR IGNORE INTO merchant(name) VALUES (?1)", [name])?;
                merchant_id = Some(conn.query_row("SELECT id FROM merchant WHERE name = ?1", [name], |r| r.get(0))?);
            }
            for tag in &r.actions.tags {
                conn.execute("INSERT OR IGNORE INTO txn_tag(txn_id, tag_id) SELECT ?1, id FROM tag WHERE id = ?2", params![id, tag])?;
            }
            if excluded.is_none() {
                excluded = r.actions.exclude;
            }
        }

        if cat_src != "manual" {
            let rule_cat = hits.iter().find_map(|r| r.actions.category.filter(|c| cats.contains_key(c)));
            let provider = pfc.as_deref().and_then(pfc_to_system).and_then(|k| by_system.get(k).copied());
            (category_id, cat_src) = if let Some(c) = rule_cat {
                (Some(c), "rule".into())
            } else if let Some(c) = m.as_ref().and_then(|m| m.1) {
                (Some(c), "merchant".into())
            } else if let Some(c) = provider {
                (Some(c), "provider".into())
            } else if let Some(c) = m.as_ref().and_then(|m| m.2) {
                (Some(c), "default".into())
            } else {
                (uncategorized, "none".into())
            };
        }

        let matched_transfer = transfer_group.is_some() && transfer_status.as_deref() != Some("rejected");
        if kind_src != "manual" && !matched_transfer {
            let rule_kind = hits.iter().find_map(|r| r.actions.kind.as_deref().filter(|k| KINDS.contains(k)));
            let cat = category_id.and_then(|c| cats.get(&c));
            kind = match rule_kind {
                Some(k) => k.to_string(),
                None => auto_kind(
                    amount,
                    cat.map_or("expense", |c| c.kind.as_str()),
                    cat.and_then(|c| c.system.as_deref()),
                    pfc.as_deref(),
                    &account_type,
                )
                .to_string(),
            };
        }

        // Recompute the flags this pass owns; keep the others (duplicate, transfer, split).
        let mut flags: Vec<&str> = review
            .as_deref()
            .unwrap_or_default()
            .split(',')
            .filter(|f| !f.is_empty() && *f != "uncategorized" && *f != "uncertain")
            .collect();
        if category_id.is_some() && category_id == uncategorized {
            flags.push("uncategorized");
        }
        if cat_src == "provider" && matches!(confidence.as_deref(), Some("LOW") | Some("UNKNOWN")) {
            flags.push("uncertain");
        }
        let review = if flags.is_empty() { None } else { Some(flags.join(",")) };
        // Only a rule that says so changes exclusion; otherwise the user's own setting stays.
        upd.execute(params![id, merchant_id, category_id, cat_src, kind, review, excluded, now])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plaid_categories_map() {
        assert_eq!(pfc_to_system("FOOD_AND_DRINK_GROCERIES"), Some("groceries"));
        assert_eq!(pfc_to_system("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"), Some("credit_card_payment"));
        assert_eq!(pfc_to_system("TRANSFER_OUT_SAVINGS"), Some("savings"));
        assert_eq!(pfc_to_system("INCOME_WAGES"), Some("paycheck"));
        assert_eq!(pfc_to_system("RENT_AND_UTILITIES_INTERNET_AND_CABLE"), Some("internet_phone"));
        assert_eq!(pfc_to_system("OTHER"), None);
    }

    #[test]
    fn kinds() {
        assert_eq!(auto_kind(-5000, "expense", Some("groceries"), None, "depository"), "expense");
        assert_eq!(auto_kind(5000, "expense", Some("groceries"), None, "credit"), "refund");
        assert_eq!(auto_kind(-10000, "transfer", Some("credit_card_payment"), None, "depository"), "cc_payment");
        assert_eq!(auto_kind(10000, "transfer", Some("transfers"), Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"), "credit"), "cc_payment");
        assert_eq!(auto_kind(-50000, "transfer", Some("investments"), None, "depository"), "inv_contribution");
        assert_eq!(auto_kind(-1500, "expense", Some("fees"), Some("BANK_FEES_INTEREST_CHARGE"), "credit"), "interest");
        assert_eq!(auto_kind(250000, "income", Some("paycheck"), None, "depository"), "income");
        assert_eq!(auto_kind(800, "expense", Some("uncategorized"), None, "depository"), "income");
    }
}
