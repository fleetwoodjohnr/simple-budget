//! Built-in categories. Each has a stable `system` key so the categorizer and the Plaid mapping can
//! refer to it even after the user renames it.

use rusqlite::{Connection, params};

use crate::Result;

/// (system key, parent key, name, kind, essential)
pub const DEFAULTS: &[(&str, Option<&str>, &str, &str, bool)] = &[
    ("housing", None, "Housing", "expense", true),
    ("rent_mortgage", Some("housing"), "Rent and Mortgage", "expense", true),
    ("household", Some("housing"), "Household Supplies", "expense", false),
    ("home_improvement", Some("housing"), "Home Improvement", "expense", false),
    ("groceries", None, "Groceries", "expense", true),
    ("restaurants", None, "Restaurants", "expense", false),
    ("fast_food", Some("restaurants"), "Fast Food", "expense", false),
    ("coffee", Some("restaurants"), "Coffee", "expense", false),
    ("transportation", None, "Transportation", "expense", true),
    ("gas", Some("transportation"), "Gas", "expense", true),
    ("automotive", Some("transportation"), "Automotive", "expense", false),
    ("public_transit", Some("transportation"), "Public Transit and Rideshare", "expense", false),
    ("utilities", None, "Utilities", "expense", true),
    ("internet_phone", Some("utilities"), "Internet and Phone", "expense", true),
    ("insurance", None, "Insurance", "expense", true),
    ("healthcare", None, "Healthcare", "expense", true),
    ("shopping", None, "Shopping", "expense", false),
    ("entertainment", None, "Entertainment", "expense", false),
    ("subscriptions", None, "Subscriptions", "expense", false),
    ("travel", None, "Travel", "expense", false),
    ("education", None, "Education", "expense", false),
    ("childcare", None, "Childcare", "expense", true),
    ("pets", None, "Pets", "expense", false),
    ("personal_care", None, "Personal Care", "expense", false),
    ("gifts", None, "Gifts and Donations", "expense", false),
    ("fees", None, "Fees and Charges", "expense", false),
    ("taxes", None, "Taxes", "expense", true),
    ("debt_payments", None, "Debt Payments", "expense", true),
    ("savings", None, "Savings", "transfer", false),
    ("investments", None, "Investments", "transfer", false),
    ("income", None, "Income", "income", false),
    ("paycheck", Some("income"), "Paycheck", "income", false),
    ("interest_income", Some("income"), "Interest and Dividends", "income", false),
    ("other_income", Some("income"), "Other Income", "income", false),
    ("transfers", None, "Transfers", "transfer", false),
    ("credit_card_payment", Some("transfers"), "Credit Card Payment", "transfer", false),
    ("uncategorized", None, "Uncategorized", "expense", false),
];

pub fn seed(conn: &Connection) -> Result<()> {
    for (i, (key, parent, name, kind, essential)) in DEFAULTS.iter().enumerate() {
        conn.execute(
            "INSERT INTO category(parent_id, name, kind, essential, system, sort)
             VALUES ((SELECT id FROM category WHERE system = ?1), ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(system) DO NOTHING",
            params![parent, name, kind, essential, key, i as i64],
        )?;
    }
    Ok(())
}

/// The id of a built-in category (it may have been renamed, but not deleted: built-ins can only be hidden).
pub fn system_id(conn: &Connection, key: &str) -> Result<i64> {
    Ok(conn.query_row("SELECT id FROM category WHERE system = ?1", [key], |r| r.get(0))?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn parents_come_first() {
        for (i, (_, parent, ..)) in super::DEFAULTS.iter().enumerate() {
            if let Some(p) = parent {
                assert!(super::DEFAULTS[..i].iter().any(|d| d.0 == *p), "{p} must precede its children");
            }
        }
    }
}
