//! Merchant normalization: bank descriptions such as `AMZN MKTP US*2K4`, `AMAZON MKTPLACE PMTS` and
//! `Amazon.com` resolve to one merchant ("Amazon"). The original description is never changed.

use rusqlite::{Connection, OptionalExtension, params};

use crate::Result;

/// Built-in aliases: (prefix of the normalized key, display name, default category system key).
/// A prefix matches at a word boundary; the longest match wins.
pub const ALIASES: &[(&str, &str, Option<&str>)] = &[
    ("AMZN", "Amazon", Some("shopping")),
    ("AMAZON PRIME", "Amazon Prime", Some("subscriptions")),
    ("PRIME VIDEO", "Amazon Prime", Some("subscriptions")),
    ("AMAZON", "Amazon", Some("shopping")),
    ("AMAZON COM", "Amazon", Some("shopping")),
    ("AMAZON MKTPLACE", "Amazon", Some("shopping")),
    ("AMAZON MKTPL", "Amazon", Some("shopping")),
    ("WHOLEFDS", "Whole Foods", Some("groceries")),
    ("WHOLE FOODS", "Whole Foods", Some("groceries")),
    ("WAL MART", "Walmart", Some("groceries")),
    ("WALMART", "Walmart", Some("groceries")),
    ("WM SUPERCENTER", "Walmart", Some("groceries")),
    ("TARGET", "Target", Some("shopping")),
    ("COSTCO", "Costco", Some("groceries")),
    ("KROGER", "Kroger", Some("groceries")),
    ("PUBLIX", "Publix", Some("groceries")),
    ("SAFEWAY", "Safeway", Some("groceries")),
    ("TRADER JOE", "Trader Joe's", Some("groceries")),
    ("ALDI", "Aldi", Some("groceries")),
    ("HARRIS TEETER", "Harris Teeter", Some("groceries")),
    ("FOOD LION", "Food Lion", Some("groceries")),
    ("WEGMANS", "Wegmans", Some("groceries")),
    ("H E B", "H-E-B", Some("groceries")),
    ("HEB", "H-E-B", Some("groceries")),
    ("SPROUTS", "Sprouts", Some("groceries")),
    ("INSTACART", "Instacart", Some("groceries")),
    ("STARBUCKS", "Starbucks", Some("coffee")),
    ("SBUX", "Starbucks", Some("coffee")),
    ("DUNKIN", "Dunkin'", Some("coffee")),
    ("DUTCH BROS", "Dutch Bros", Some("coffee")),
    ("MCDONALD", "McDonald's", Some("fast_food")),
    ("MCDONALDS", "McDonald's", Some("fast_food")),
    ("CHICK FIL A", "Chick-fil-A", Some("fast_food")),
    ("CHICKFILA", "Chick-fil-A", Some("fast_food")),
    ("TACO BELL", "Taco Bell", Some("fast_food")),
    ("WENDYS", "Wendy's", Some("fast_food")),
    ("BURGER KING", "Burger King", Some("fast_food")),
    ("CHIPOTLE", "Chipotle", Some("fast_food")),
    ("SUBWAY", "Subway", Some("fast_food")),
    ("PANERA", "Panera Bread", Some("restaurants")),
    ("DOMINO", "Domino's", Some("fast_food")),
    ("PIZZA HUT", "Pizza Hut", Some("fast_food")),
    ("DOORDASH", "DoorDash", Some("restaurants")),
    ("DD DOORDASH", "DoorDash", Some("restaurants")),
    ("UBER EATS", "Uber Eats", Some("restaurants")),
    ("UBER EATS PENDING", "Uber Eats", Some("restaurants")),
    ("GRUBHUB", "Grubhub", Some("restaurants")),
    ("UBER", "Uber", Some("public_transit")),
    ("LYFT", "Lyft", Some("public_transit")),
    ("SHELL", "Shell", Some("gas")),
    ("SHELL OIL", "Shell", Some("gas")),
    ("EXXON", "Exxon", Some("gas")),
    ("EXXONMOBIL", "ExxonMobil", Some("gas")),
    ("MOBIL", "Mobil", Some("gas")),
    ("CHEVRON", "Chevron", Some("gas")),
    ("BP", "BP", Some("gas")),
    ("SUNOCO", "Sunoco", Some("gas")),
    ("SHEETZ", "Sheetz", Some("gas")),
    ("WAWA", "Wawa", Some("gas")),
    ("QT", "QuikTrip", Some("gas")),
    ("QUIKTRIP", "QuikTrip", Some("gas")),
    ("CIRCLE K", "Circle K", Some("gas")),
    ("SPEEDWAY", "Speedway", Some("gas")),
    ("NETFLIX", "Netflix", Some("subscriptions")),
    ("SPOTIFY", "Spotify", Some("subscriptions")),
    ("HULU", "Hulu", Some("subscriptions")),
    ("DISNEY PLUS", "Disney+", Some("subscriptions")),
    ("DISNEYPLUS", "Disney+", Some("subscriptions")),
    ("HBO MAX", "Max", Some("subscriptions")),
    ("MAX COM", "Max", Some("subscriptions")),
    ("YOUTUBE PREMIUM", "YouTube Premium", Some("subscriptions")),
    ("GOOGLE YOUTUBE", "YouTube Premium", Some("subscriptions")),
    ("APPLE COM BILL", "Apple", Some("subscriptions")),
    ("APPLE COM", "Apple", Some("shopping")),
    ("APPLE", "Apple", Some("shopping")),
    ("GOOGLE STORAGE", "Google One", Some("subscriptions")),
    ("GOOGLE ONE", "Google One", Some("subscriptions")),
    ("GOOGLE", "Google", Some("subscriptions")),
    ("MICROSOFT", "Microsoft", Some("subscriptions")),
    ("MSFT", "Microsoft", Some("subscriptions")),
    ("ADOBE", "Adobe", Some("subscriptions")),
    ("DROPBOX", "Dropbox", Some("subscriptions")),
    ("PARAMOUNT", "Paramount+", Some("subscriptions")),
    ("PEACOCK", "Peacock", Some("subscriptions")),
    ("AUDIBLE", "Audible", Some("subscriptions")),
    ("PLANET FITNESS", "Planet Fitness", Some("personal_care")),
    ("PELOTON", "Peloton", Some("subscriptions")),
    ("CHATGPT", "OpenAI", Some("subscriptions")),
    ("OPENAI", "OpenAI", Some("subscriptions")),
    ("VERIZON", "Verizon", Some("internet_phone")),
    ("VZWRLSS", "Verizon", Some("internet_phone")),
    ("AT T", "AT&T", Some("internet_phone")),
    ("ATT", "AT&T", Some("internet_phone")),
    ("T MOBILE", "T-Mobile", Some("internet_phone")),
    ("TMOBILE", "T-Mobile", Some("internet_phone")),
    ("COMCAST", "Xfinity", Some("internet_phone")),
    ("XFINITY", "Xfinity", Some("internet_phone")),
    ("SPECTRUM", "Spectrum", Some("internet_phone")),
    ("GOOGLE FIBER", "Google Fiber", Some("internet_phone")),
    ("DUKE ENERGY", "Duke Energy", Some("utilities")),
    ("DOMINION ENERGY", "Dominion Energy", Some("utilities")),
    ("DOMINION", "Dominion Energy", Some("utilities")),
    ("PG E", "PG&E", Some("utilities")),
    ("CON ED", "Con Edison", Some("utilities")),
    ("GEICO", "GEICO", Some("insurance")),
    ("PROGRESSIVE", "Progressive", Some("insurance")),
    ("STATE FARM", "State Farm", Some("insurance")),
    ("ALLSTATE", "Allstate", Some("insurance")),
    ("LEMONADE", "Lemonade", Some("insurance")),
    ("CVS", "CVS", Some("healthcare")),
    ("WALGREENS", "Walgreens", Some("healthcare")),
    ("HOME DEPOT", "The Home Depot", Some("home_improvement")),
    ("THE HOME DEPOT", "The Home Depot", Some("home_improvement")),
    ("LOWES", "Lowe's", Some("home_improvement")),
    ("IKEA", "IKEA", Some("household")),
    ("BEST BUY", "Best Buy", Some("shopping")),
    ("EBAY", "eBay", Some("shopping")),
    ("ETSY", "Etsy", Some("shopping")),
    ("CHEWY", "Chewy", Some("pets")),
    ("PETSMART", "PetSmart", Some("pets")),
    ("PETCO", "Petco", Some("pets")),
    ("DELTA AIR", "Delta", Some("travel")),
    ("AMERICAN AIR", "American Airlines", Some("travel")),
    ("UNITED AIRLINES", "United", Some("travel")),
    ("SOUTHWEST", "Southwest", Some("travel")),
    ("AIRBNB", "Airbnb", Some("travel")),
    ("MARRIOTT", "Marriott", Some("travel")),
    ("HILTON", "Hilton", Some("travel")),
    ("EXPEDIA", "Expedia", Some("travel")),
    ("VENMO", "Venmo", None),
    ("ZELLE", "Zelle", None),
    ("PAYPAL", "PayPal", Some("shopping")),
    ("CASH APP", "Cash App", None),
    ("IRS", "IRS", Some("taxes")),
    ("IRS USATAXPYMT", "IRS", Some("taxes")),
];

const NOISE_PREFIXES: &[&str] = &[
    "POS DEBIT",
    "POS PURCHASE",
    "POS",
    "DEBIT CARD PURCHASE",
    "DEBIT CARD",
    "DBT CRD",
    "CHECKCARD",
    "CHECK CARD",
    "PURCHASE AUTHORIZED ON",
    "PURCHASE",
    "RECURRING PAYMENT",
    "RECURRING",
    "ACH DEBIT",
    "ACH CREDIT",
    "ACH",
    "ONLINE PAYMENT",
    "PREAUTHORIZED DEBIT",
    "VISA",
    "SQ",
    "TST",
    "SP",
    "PY",
    "IN",
];

/// Uppercase words, punctuation to spaces, numbers and noise prefixes removed:
/// `"POS PURCHASE AMZN Mktp US*2K4 SEATTLE WA 12/03"` → `"AMZN MKTP US"`.
pub fn normalize_key(desc: &str) -> String {
    let upper: String = desc
        .to_uppercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '&' { c } else { ' ' })
        .collect::<String>()
        .replace('&', " ");
    let mut words: Vec<&str> = upper.split_whitespace().filter(|w| !w.bytes().any(|b| b.is_ascii_digit()) || w.len() <= 2).collect();
    // Drop standalone digits left over (e.g. store numbers split from letters).
    words.retain(|w| !w.bytes().all(|b| b.is_ascii_digit()));
    // Strip any number of leading noise words (e.g. "POS DEBIT", "SQ").
    loop {
        let joined = words.join(" ");
        let Some(p) = NOISE_PREFIXES.iter().find(|p| joined == **p || joined.starts_with(&format!("{p} "))) else { break };
        let n = p.split(' ').count();
        if words.len() <= n {
            break;
        }
        words.drain(..n);
        // "PURCHASE AUTHORIZED ON 12/01" leaves "ON"-less date words; dates were already removed.
    }
    // A trailing US state code after a city name is location noise: "… SEATTLE WA".
    if words.len() > 3 && words.last().is_some_and(|w| w.len() == 2 && US_STATES.contains(w)) {
        words.truncate(words.len() - 2);
    }
    words.truncate(4);
    words.join(" ")
}

const US_STATES: &[&str] = &[
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI",
    "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT",
    "VT", "VA", "WA", "WV", "WI", "WY", "DC",
];

/// The longest built-in alias whose pattern is a word-prefix of `key`.
pub fn builtin_alias(key: &str) -> Option<&'static (&'static str, &'static str, Option<&'static str>)> {
    ALIASES.iter().filter(|(p, ..)| key == *p || key.starts_with(&format!("{p} "))).max_by_key(|(p, ..)| p.len())
}

/// A readable name for an unknown merchant: the first words of the key in title case.
fn display_name(key: &str) -> String {
    key.split(' ')
        .take(3)
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_string() + &c.as_str().to_lowercase()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Resolves a transaction to a merchant id, creating the merchant when needed.
/// Order: the user's aliases (exact key), then the provider's merchant name, then built-in aliases,
/// then a name derived from the description. Returns `None` for descriptions with no usable words.
pub fn resolve(conn: &Connection, description: &str, provider_merchant: Option<&str>) -> Result<Option<i64>> {
    let key = normalize_key(description);
    if !key.is_empty()
        && let Some(id) = conn.query_row("SELECT merchant_id FROM merchant_alias WHERE pattern = ?1", [&key], |r| r.get(0)).optional()?
    {
        return Ok(Some(id));
    }
    // The provider's merchant name is itself normalized through the aliases ("Amazon.com" → Amazon).
    let pkey = provider_merchant.map(normalize_key).filter(|k| !k.is_empty());
    let (name, default_cat) = match pkey.as_deref().and_then(builtin_alias).or_else(|| builtin_alias(&key)) {
        Some((_, name, cat)) => (name.to_string(), *cat),
        None => match provider_merchant.map(str::trim).filter(|m| !m.is_empty()) {
            Some(m) => (m.to_string(), None),
            None if !key.is_empty() => (display_name(&key), None),
            None => return Ok(None),
        },
    };
    let id = match conn.query_row("SELECT id FROM merchant WHERE name = ?1", [&name], |r| r.get::<_, i64>(0)).optional()? {
        Some(id) => id,
        None => {
            let cat: Option<i64> = match default_cat {
                Some(k) => conn.query_row("SELECT id FROM category WHERE system = ?1", [k], |r| r.get(0)).optional()?,
                None => None,
            };
            // Built-in default categories are a weak hint, not the user's "memory".
            conn.execute("INSERT INTO merchant(name, hint_category_id) VALUES (?1, ?2)", params![name, cat])?;
            conn.last_insert_rowid()
        }
    };
    Ok(Some(id))
}

/// Merges `from` into `into`: transactions, aliases and recurring series move, `from` is deleted, and
/// `from`'s name becomes an alias so future transactions resolve to `into`.
pub fn merge(conn: &Connection, from: i64, into: i64) -> Result<()> {
    if from == into {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute("UPDATE txn SET merchant_id = ?2 WHERE merchant_id = ?1", params![from, into])?;
    tx.execute("UPDATE merchant_alias SET merchant_id = ?2 WHERE merchant_id = ?1", params![from, into])?;
    tx.execute("DELETE FROM recurring WHERE merchant_id = ?1", [from])?;
    let name: String = tx.query_row("SELECT name FROM merchant WHERE id = ?1", [from], |r| r.get(0))?;
    // Every distinct description key of the moved transactions now points at `into`.
    let keys: Vec<String> = {
        let mut st = tx.prepare("SELECT DISTINCT description FROM txn WHERE merchant_id = ?1")?;
        let rows = st.query_map([into], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).map(|d| normalize_key(&d)).filter(|k| !k.is_empty()).collect()
    };
    for k in keys.iter().chain(std::iter::once(&normalize_key(&name))) {
        tx.execute("INSERT OR REPLACE INTO merchant_alias(pattern, merchant_id) VALUES (?1, ?2)", params![k, into])?;
    }
    tx.execute("DELETE FROM merchant WHERE id = ?1", [from])?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amazon_variants_resolve_to_one_merchant() {
        let (_d, conn) = crate::db::test_db();
        let a = resolve(&conn, "AMAZON MKTPLACE PMTS", None).unwrap();
        let b = resolve(&conn, "AMZN Mktp US*2K4AB1 Amzn.com/bill WA", None).unwrap();
        let c = resolve(&conn, "Amazon.com", None).unwrap();
        let d = resolve(&conn, "POS PURCHASE 4417 Something Odd", Some("Amazon.com")).unwrap();
        assert!(a.is_some());
        assert_eq!(a, b);
        assert_eq!(a, c);
        assert_eq!(a, d);
        let name: String = conn.query_row("SELECT name FROM merchant WHERE id = ?1", [a.unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(name, "Amazon");
        assert_ne!(resolve(&conn, "AMAZON PRIME*1A2B3C", None).unwrap(), a, "Prime is its own subscription merchant");
    }

    #[test]
    fn keys_drop_noise() {
        assert_eq!(normalize_key("POS DEBIT SQ *BLUE BOTTLE COFFEE 1234"), "BLUE BOTTLE COFFEE");
        assert_eq!(normalize_key("STARBUCKS STORE 12345 SEATTLE WA"), "STARBUCKS STORE");
        assert_eq!(normalize_key("WAL-MART #1234"), "WAL MART");
        assert_eq!(builtin_alias(&normalize_key("WAL-MART #1234")).map(|a| a.1), Some("Walmart"));
        assert_eq!(normalize_key("12/03"), "");
    }

    #[test]
    fn merge_moves_transactions_and_learns_alias() {
        let (_d, conn) = crate::db::test_db();
        let x = resolve(&conn, "JOES DINER 42", None).unwrap().unwrap();
        let y = resolve(&conn, "JOE S DINER", None).unwrap().unwrap();
        assert_ne!(x, y);
        merge(&conn, y, x).unwrap();
        assert_eq!(resolve(&conn, "JOE S DINER", None).unwrap(), Some(x));
    }
}
