//! Plaid's JSON → [`IngestBatch`]. Amounts are read from the JSON text itself (never through f64)
//! and converted to integer minor units. Plaid's transaction sign is inverted here, in one place:
//! Plaid says positive = money out; Simple Budget says positive = money in.

use secrecy::SecretString;
use serde::Deserialize;
use serde_json::value::RawValue;

use super::{LinkResult, PlaidError};
use crate::ingest::{IngestAccount, IngestDebt, IngestHolding, IngestInvTxn, IngestSecurity, IngestTxn};
use crate::money::{exponent, parse_minor};

/// A JSON number kept as its exact text.
pub type Num = Box<RawValue>;

fn minor(n: &RawValue, currency: &str) -> Result<i64, PlaidError> {
    parse_minor(n.get(), exponent(currency))
        .ok_or_else(|| PlaidError::Refused(format!("Plaid sent an amount Simple Budget can’t read: {}", n.get())))
}

fn opt_minor(n: &Option<Num>, currency: &str) -> Result<Option<i64>, PlaidError> {
    n.as_deref().map(|n| minor(n, currency)).transpose()
}

/// A percentage such as 24.99 → 2499 basis points.
fn basis_points(n: &Option<Num>) -> Result<Option<i64>, PlaidError> {
    opt_minor(n, "USD")
}

/// Decimal text for quantities and prices (kept exact, never rounded).
fn decimal(n: &Option<Num>) -> Option<String> {
    n.as_deref().map(|n| n.get().to_string())
}

#[derive(Debug, Deserialize)]
pub struct Balances {
    pub current: Option<Num>,
    pub available: Option<Num>,
    pub limit: Option<Num>,
    pub iso_currency_code: Option<String>,
    pub unofficial_currency_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Account {
    pub account_id: String,
    pub balances: Balances,
    pub mask: Option<String>,
    pub name: String,
    pub official_name: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub subtype: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Pfc {
    pub detailed: Option<String>,
    pub confidence_level: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Transaction {
    pub transaction_id: String,
    pub account_id: String,
    pub amount: Num,
    pub iso_currency_code: Option<String>,
    pub unofficial_currency_code: Option<String>,
    pub date: String,
    pub authorized_date: Option<String>,
    pub name: Option<String>,
    pub merchant_name: Option<String>,
    pub original_description: Option<String>,
    #[serde(default)]
    pub pending: bool,
    pub pending_transaction_id: Option<String>,
    pub payment_channel: Option<String>,
    pub personal_finance_category: Option<Pfc>,
}

#[derive(Debug, Deserialize)]
pub struct Removed {
    pub transaction_id: String,
}

#[derive(Debug, Deserialize)]
pub struct SyncPage {
    #[serde(default)]
    pub added: Vec<Transaction>,
    #[serde(default)]
    pub modified: Vec<Transaction>,
    #[serde(default)]
    pub removed: Vec<Removed>,
    pub next_cursor: String,
    pub has_more: bool,
}

fn currency(iso: &Option<String>, unofficial: &Option<String>) -> String {
    iso.clone().or_else(|| unofficial.clone()).unwrap_or_else(|| "USD".into())
}

pub fn account(a: &Account, institution: Option<&str>) -> Result<IngestAccount, PlaidError> {
    let cur = currency(&a.balances.iso_currency_code, &a.balances.unofficial_currency_code);
    let kind = match a.kind.as_str() {
        "depository" | "credit" | "loan" | "investment" => a.kind.clone(),
        "brokerage" => "investment".into(),
        _ => "other".into(),
    };
    Ok(IngestAccount {
        provider_id: a.account_id.clone(),
        name: a.name.clone(),
        official_name: a.official_name.clone(),
        mask: a.mask.clone(),
        institution: institution.map(str::to_string),
        kind,
        subtype: a.subtype.clone(),
        balance_current: opt_minor(&a.balances.current, &cur)?,
        balance_available: opt_minor(&a.balances.available, &cur)?,
        credit_limit: opt_minor(&a.balances.limit, &cur)?,
        currency: cur,
    })
}

pub fn transaction(t: &Transaction) -> Result<IngestTxn, PlaidError> {
    let cur = currency(&t.iso_currency_code, &t.unofficial_currency_code);
    let description = t
        .original_description
        .clone()
        .filter(|d| !d.trim().is_empty())
        .or_else(|| t.name.clone())
        .or_else(|| t.merchant_name.clone())
        .unwrap_or_default();
    Ok(IngestTxn {
        provider_id: t.transaction_id.clone(),
        account_provider_id: t.account_id.clone(),
        date: t.date.clone(),
        authorized_date: t.authorized_date.clone(),
        // The one sign flip: Plaid's positive is money leaving the account.
        amount: -minor(&t.amount, &cur)?,
        currency: cur,
        description,
        merchant_name: t.merchant_name.clone(),
        provider_category: t.personal_finance_category.as_ref().and_then(|p| p.detailed.clone()),
        provider_confidence: t.personal_finance_category.as_ref().and_then(|p| p.confidence_level.clone()),
        payment_channel: t.payment_channel.clone(),
        pending: t.pending,
        pending_provider_id: t.pending_transaction_id.clone(),
    })
}

// ---------- Hosted Link ----------

#[derive(Debug, Deserialize)]
pub struct LinkTokenGet {
    #[serde(default)]
    pub link_sessions: Vec<LinkSession>,
}

#[derive(Debug, Deserialize)]
pub struct LinkSession {
    pub finished_at: Option<String>,
    pub results: Option<LinkResults>,
    pub exit: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct LinkResults {
    #[serde(default)]
    pub item_add_results: Vec<ItemAdd>,
}

#[derive(Debug, Deserialize)]
pub struct ItemAdd {
    pub public_token: String,
    pub institution: Option<LinkInstitution>,
}

#[derive(Debug, Deserialize)]
pub struct LinkInstitution {
    pub name: Option<String>,
    pub institution_id: Option<String>,
}

pub fn link_result(r: LinkTokenGet) -> LinkResult {
    for s in &r.link_sessions {
        if let Some(a) = s.results.as_ref().and_then(|x| x.item_add_results.first()) {
            return LinkResult::Added {
                public_token: SecretString::from(a.public_token.clone()),
                institution_id: a.institution.as_ref().and_then(|i| i.institution_id.clone()),
                institution_name: a.institution.as_ref().and_then(|i| i.name.clone()),
            };
        }
    }
    // The latest finished session decides: an exit means the user left (or it failed).
    match r.link_sessions.iter().rev().find(|s| s.finished_at.is_some()) {
        None => LinkResult::Pending,
        Some(s) => match &s.exit {
            Some(e) if !e.is_null() => {
                let msg = e
                    .pointer("/error/display_message")
                    .or_else(|| e.pointer("/error/error_message"))
                    .and_then(|m| m.as_str())
                    .map(str::to_string);
                LinkResult::Exited(msg)
            }
            _ => LinkResult::Updated,
        },
    }
}

// ---------- liabilities ----------

#[derive(Debug, Deserialize, Default)]
pub struct Liabilities {
    #[serde(default)]
    pub credit: Option<Vec<Credit>>,
    #[serde(default)]
    pub mortgage: Option<Vec<Mortgage>>,
    #[serde(default)]
    pub student: Option<Vec<Student>>,
}

#[derive(Debug, Deserialize)]
pub struct Apr {
    pub apr_percentage: Option<Num>,
    pub apr_type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Credit {
    pub account_id: Option<String>,
    #[serde(default)]
    pub aprs: Vec<Apr>,
    pub minimum_payment_amount: Option<Num>,
    pub next_payment_due_date: Option<String>,
    pub last_payment_amount: Option<Num>,
    pub last_payment_date: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Rate {
    pub percentage: Option<Num>,
}

#[derive(Debug, Deserialize)]
pub struct Mortgage {
    pub account_id: String,
    pub interest_rate: Option<Rate>,
    pub next_monthly_payment: Option<Num>,
    pub next_payment_due_date: Option<String>,
    pub last_payment_amount: Option<Num>,
    pub last_payment_date: Option<String>,
    pub origination_principal_amount: Option<Num>,
    pub maturity_date: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Student {
    pub account_id: Option<String>,
    pub interest_rate_percentage: Option<Num>,
    pub minimum_payment_amount: Option<Num>,
    pub next_payment_due_date: Option<String>,
    pub last_payment_amount: Option<Num>,
    pub last_payment_date: Option<String>,
    pub origination_principal_amount: Option<Num>,
    pub expected_payoff_date: Option<String>,
}

pub fn debts(l: &Liabilities) -> Result<Vec<IngestDebt>, PlaidError> {
    let mut out = Vec::new();
    for c in l.credit.iter().flatten() {
        let Some(id) = &c.account_id else { continue };
        let apr = c.aprs.iter().find(|a| a.apr_type.as_deref() == Some("purchase_apr")).or(c.aprs.first());
        out.push(IngestDebt {
            account_provider_id: id.clone(),
            apr_bp: apr.map(|a| basis_points(&a.apr_percentage)).transpose()?.flatten(),
            min_payment: opt_minor(&c.minimum_payment_amount, "USD")?,
            next_due: c.next_payment_due_date.clone(),
            last_payment: opt_minor(&c.last_payment_amount, "USD")?,
            last_payment_date: c.last_payment_date.clone(),
            original_principal: None,
            maturity_date: None,
        });
    }
    for m in l.mortgage.iter().flatten() {
        out.push(IngestDebt {
            account_provider_id: m.account_id.clone(),
            apr_bp: m.interest_rate.as_ref().map(|r| basis_points(&r.percentage)).transpose()?.flatten(),
            min_payment: opt_minor(&m.next_monthly_payment, "USD")?,
            next_due: m.next_payment_due_date.clone(),
            last_payment: opt_minor(&m.last_payment_amount, "USD")?,
            last_payment_date: m.last_payment_date.clone(),
            original_principal: opt_minor(&m.origination_principal_amount, "USD")?,
            maturity_date: m.maturity_date.clone(),
        });
    }
    for s in l.student.iter().flatten() {
        let Some(id) = &s.account_id else { continue };
        out.push(IngestDebt {
            account_provider_id: id.clone(),
            apr_bp: basis_points(&s.interest_rate_percentage)?,
            min_payment: opt_minor(&s.minimum_payment_amount, "USD")?,
            next_due: s.next_payment_due_date.clone(),
            last_payment: opt_minor(&s.last_payment_amount, "USD")?,
            last_payment_date: s.last_payment_date.clone(),
            original_principal: opt_minor(&s.origination_principal_amount, "USD")?,
            maturity_date: s.expected_payoff_date.clone(),
        });
    }
    Ok(out)
}

// ---------- investments ----------

#[derive(Debug, Deserialize)]
pub struct Security {
    pub security_id: String,
    pub name: Option<String>,
    pub ticker_symbol: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub close_price: Option<Num>,
    pub close_price_as_of: Option<String>,
    pub iso_currency_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Holding {
    pub account_id: String,
    pub security_id: String,
    pub quantity: Num,
    pub institution_price: Option<Num>,
    pub institution_value: Option<Num>,
    pub cost_basis: Option<Num>,
    pub iso_currency_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct InvTransaction {
    pub investment_transaction_id: String,
    pub account_id: String,
    pub security_id: Option<String>,
    pub date: String,
    pub name: String,
    pub quantity: Option<Num>,
    pub amount: Num,
    pub price: Option<Num>,
    pub fees: Option<Num>,
    #[serde(rename = "type")]
    pub kind: String,
    pub subtype: Option<String>,
    pub iso_currency_code: Option<String>,
}

pub fn security(s: &Security) -> IngestSecurity {
    IngestSecurity {
        id: s.security_id.clone(),
        name: s.name.clone(),
        ticker: s.ticker_symbol.clone(),
        kind: s.kind.clone(),
        close_price: decimal(&s.close_price),
        close_price_as_of: s.close_price_as_of.clone(),
        currency: s.iso_currency_code.clone(),
    }
}

pub fn holding(h: &Holding) -> Result<IngestHolding, PlaidError> {
    let cur = h.iso_currency_code.clone().unwrap_or_else(|| "USD".into());
    Ok(IngestHolding {
        account_provider_id: h.account_id.clone(),
        security_id: h.security_id.clone(),
        quantity: h.quantity.get().to_string(),
        price: decimal(&h.institution_price),
        value: opt_minor(&h.institution_value, &cur)?,
        cost_basis: opt_minor(&h.cost_basis, &cur)?,
    })
}

pub fn inv_txn(t: &InvTransaction) -> Result<IngestInvTxn, PlaidError> {
    let cur = t.iso_currency_code.clone().unwrap_or_else(|| "USD".into());
    Ok(IngestInvTxn {
        provider_id: t.investment_transaction_id.clone(),
        account_provider_id: t.account_id.clone(),
        security_id: t.security_id.clone(),
        date: t.date.clone(),
        name: t.name.clone(),
        kind: t.kind.clone(),
        subtype: t.subtype.clone(),
        quantity: decimal(&t.quantity),
        price: decimal(&t.price),
        // Plaid: positive = cash leaves the account (a purchase). Ours: positive = cash in.
        amount: -minor(&t.amount, &cur)?,
        fees: opt_minor(&t.fees, &cur)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_exact_amounts() {
        let page: SyncPage = serde_json::from_str(
            r#"{"added":[
                {"transaction_id":"t1","account_id":"a1","amount":89.4,"iso_currency_code":"USD","unofficial_currency_code":null,"date":"2026-11-02",
                 "authorized_date":"2026-11-01","name":"Uber 072515 SF**POOL**","merchant_name":"Uber","pending":false,"pending_transaction_id":null,
                 "payment_channel":"online","personal_finance_category":{"primary":"TRANSPORTATION","detailed":"TRANSPORTATION_TAXIS_AND_RIDE_SHARES","confidence_level":"VERY_HIGH"}},
                {"transaction_id":"t2","account_id":"a1","amount":-500,"iso_currency_code":"USD","date":"2026-11-03","name":"PAYROLL","merchant_name":null,"pending":true},
                {"transaction_id":"t3","account_id":"a1","amount":0.1,"iso_currency_code":"JPY","date":"2026-11-03","name":"x","pending":false}
             ],"modified":[],"removed":[{"transaction_id":"gone","account_id":"a1"}],
             "accounts":[{"account_id":"a1","balances":{"available":100,"current":110.1,"limit":null,"iso_currency_code":"USD"},"mask":"0000","name":"Plaid Checking","official_name":"Plaid Gold Standard 0% Interest Checking","type":"depository","subtype":"checking"}],
             "next_cursor":"c1","has_more":false}"#,
        )
        .unwrap();
        let t1 = transaction(&page.added[0]).unwrap();
        assert_eq!(t1.amount, -8_940, "a purchase is money out");
        assert_eq!(t1.provider_category.as_deref(), Some("TRANSPORTATION_TAXIS_AND_RIDE_SHARES"));
        assert_eq!(transaction(&page.added[1]).unwrap().amount, 50_000, "a deposit is money in");
        assert_eq!(transaction(&page.added[2]).unwrap().amount, 0, "yen have no minor unit");
        let acct: Account = serde_json::from_str(
            r#"{"account_id":"a1","balances":{"available":100,"current":110.1,"limit":null,"iso_currency_code":"USD"},"mask":"0000","name":"Plaid Checking","official_name":"Plaid Gold Standard 0% Interest Checking","type":"depository","subtype":"checking"}"#,
        )
        .unwrap();
        let a = account(&acct, Some("First Platypus Bank")).unwrap();
        assert_eq!((a.balance_current, a.balance_available, a.credit_limit), (Some(11_010), Some(10_000), None));
    }

    #[test]
    fn link_states() {
        let get = |j: &str| link_result(serde_json::from_str(j).unwrap());
        assert!(matches!(get(r#"{"link_sessions":[]}"#), LinkResult::Pending));
        assert!(matches!(get(r#"{"link_sessions":[{"finished_at":null,"results":null,"exit":null}]}"#), LinkResult::Pending));
        assert!(matches!(
            get(r#"{"link_sessions":[{"finished_at":"x","results":{"item_add_results":[{"public_token":"public-sandbox-1","institution":{"name":"Chase","institution_id":"ins_56"}}]},"exit":null}]}"#),
            LinkResult::Added { institution_id: Some(ref i), .. } if i == "ins_56"
        ));
        assert!(matches!(
            get(r#"{"link_sessions":[{"finished_at":"x","results":null,"exit":{"error":{"display_message":"Bank unavailable"}}}]}"#),
            LinkResult::Exited(Some(ref m)) if m == "Bank unavailable"
        ));
        assert!(matches!(
            get(r#"{"link_sessions":[{"finished_at":"x","results":{"item_add_results":[]},"exit":null}]}"#),
            LinkResult::Updated
        ));
    }

    #[test]
    fn liabilities_and_investments() {
        let l: Liabilities = serde_json::from_str(
            r#"{"credit":[{"account_id":"c1","aprs":[{"apr_percentage":15.24,"apr_type":"balance_transfer_apr"},{"apr_percentage":27.95,"apr_type":"purchase_apr"}],
                "minimum_payment_amount":20,"next_payment_due_date":"2026-12-15","last_payment_amount":168.25,"last_payment_date":"2026-11-16"}],
               "mortgage":[{"account_id":"m1","interest_rate":{"percentage":3.99,"type":"fixed"},"next_monthly_payment":3141.54,"origination_principal_amount":425000,"maturity_date":"2045-07-31"}],
               "student":null}"#,
        )
        .unwrap();
        let d = debts(&l).unwrap();
        assert_eq!((d[0].apr_bp, d[0].min_payment, d[0].last_payment), (Some(2795), Some(2_000), Some(16_825)));
        assert_eq!((d[1].apr_bp, d[1].min_payment, d[1].original_principal), (Some(399), Some(314_154), Some(42_500_000)));
        let t: InvTransaction = serde_json::from_str(
            r#"{"investment_transaction_id":"i1","account_id":"b1","security_id":"s1","date":"2026-11-01","name":"BUY VTI","quantity":1.5,"amount":367.215,"price":244.81,"fees":0,"type":"buy","subtype":"buy","iso_currency_code":"USD"}"#,
        )
        .unwrap();
        let i = inv_txn(&t).unwrap();
        assert_eq!((i.amount, i.quantity.as_deref(), i.price.as_deref()), (-36_722, Some("1.5"), Some("244.81")));
    }
}
