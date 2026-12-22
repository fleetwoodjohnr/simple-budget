//! Live stock prices for the user's holdings, from Finnhub on the user's own free key. Off until a
//! key is saved. Only ticker symbols leave the computer, and only symbols read here from the
//! holdings table: the window can't make the app send anything else.
//!
//! Prices are for display next to the brokerage's own figures (never replacing them), so plain floats
//! are fine here, unlike account money. The one stored thing is a price per ticker per trading day.
// ponytail: one provider; add a trait when a second is needed.

use std::time::{Duration, Instant};

use futures_util::future::join_all;
use rusqlite::Connection;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::{Result, db};

/// Where the key is kept: the encrypted database's `secret` table (left out of backups by default).
pub const KEY: &str = "quotes.finnhub_key";
const BASE: &str = "https://finnhub.io/api/v1";
/// At most this many symbols per refresh (the largest holdings first).
pub const MAX_SYMBOLS: usize = 50;
const AT_ONCE: usize = 5;
const MAX_BODY: usize = 16 * 1024;
/// A refresh within this long of the last one is answered from memory.
pub const CACHE_FOR: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub price: f64,
    pub change: Option<f64>,
    pub change_pct: Option<f64>,
    pub prev_close: Option<f64>,
    /// Unix seconds of the last trade.
    pub time: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Quotes {
    /// Ticker → quote; tickers Finnhub has no price for are absent.
    pub quotes: std::collections::BTreeMap<String, Quote>,
    /// Holdings left out because there were more than MAX_SYMBOLS.
    pub skipped: usize,
    /// RFC 3339.
    pub fetched_at: String,
    /// Ticker → (date, price) recorded over the last year, oldest first.
    pub history: std::collections::BTreeMap<String, Vec<(String, f64)>>,
}

/// The last answer, kept in the session (so it's gone on lock).
pub struct Cached {
    pub at: Instant,
    pub quotes: Quotes,
}

#[derive(Debug, thiserror::Error)]
pub enum QuoteError {
    #[error("Finnhub didn’t accept the key (HTTP 401). Copy the API Key from finnhub.io → Dashboard, not the Secret.")]
    BadKey,
    #[error("Finnhub refused the request (HTTP 403). Your Finnhub plan may not include it.")]
    Forbidden,
    #[error("Finnhub is limiting requests for now. Prices update again in a few minutes.")]
    RateLimited,
    #[error("Couldn’t reach Finnhub. Check your internet connection. ({0})")]
    Network(String),
    #[error("Finnhub sent an unexpected answer ({0}).")]
    Bad(String),
}

impl QuoteError {
    pub fn code(&self) -> &'static str {
        match self {
            QuoteError::BadKey => "bad_key",
            QuoteError::Forbidden => "forbidden",
            QuoteError::RateLimited => "rate_limited",
            QuoteError::Network(_) => "network",
            QuoteError::Bad(_) => "bad_response",
        }
    }
}

/// A plain exchange ticker (`AAPL`, `BRK.B`, `RDS-A`). Anything else is never sent.
pub fn valid_ticker(t: &str) -> bool {
    let b = t.as_bytes();
    (1..=10).contains(&b.len())
        && (b[0].is_ascii_uppercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == b'.' || *c == b'-')
}

/// The symbols of the open profile's holdings worth a quote, largest holdings first, and how many
/// were left out over the limit. Only stocks, ETFs and funds: a crypto `BTC` or `ETH` is also a US ETF's
/// symbol, and would be valued at its price. Symbols that aren't plain tickers are skipped.
pub fn tickers(conn: &Connection) -> Result<(Vec<String>, usize)> {
    let mut st = conn.prepare(
        "SELECT s.ticker FROM holding h JOIN security s ON s.id = h.security_id
         WHERE s.ticker IS NOT NULL AND s.type IN ('equity', 'etf', 'mutual fund')
         GROUP BY s.ticker ORDER BY SUM(COALESCE(h.value, 0)) DESC",
    )?;
    let mut seen = std::collections::HashSet::new();
    let all: Vec<String> = st
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|t| t.ok())
        .map(|t| t.trim().to_ascii_uppercase())
        .filter(|t| valid_ticker(t) && seen.insert(t.clone()))
        .collect();
    let skipped = all.len().saturating_sub(MAX_SYMBOLS);
    Ok((all.into_iter().take(MAX_SYMBOLS).collect(), skipped))
}

pub fn key(conn: &Connection) -> Result<Option<SecretString>> {
    db::get_secret(conn, KEY)
}

/// Saves each quote under its trade date (the latest fetch of a day wins), then fills `q.history`.
/// A quote with no trade time isn't recorded: its day is unknown.
pub fn record(conn: &Connection, q: &mut Quotes) -> Result<()> {
    let mut save = conn.prepare(
        "INSERT INTO price(ticker, date, price) VALUES (?1, date(?2, 'unixepoch'), ?3)
         ON CONFLICT(ticker, date) DO UPDATE SET price = excluded.price",
    )?;
    let mut past = conn.prepare("SELECT date, price FROM price WHERE ticker = ?1 AND date >= date('now', '-1 year') ORDER BY date")?;
    for (ticker, quote) in &q.quotes {
        if let Some(time) = quote.time {
            save.execute(rusqlite::params![ticker, time, quote.price])?;
        }
        let days = past.query_map([ticker], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if !days.is_empty() {
            q.history.insert(ticker.clone(), days);
        }
    }
    Ok(())
}

#[derive(Clone)]
pub struct Finnhub {
    http: reqwest::Client,
    base: String,
    key: SecretString,
}

#[derive(Deserialize)]
struct Raw {
    c: Option<f64>,
    d: Option<f64>,
    dp: Option<f64>,
    pc: Option<f64>,
    t: Option<i64>,
}

impl Finnhub {
    pub fn new(key: SecretString) -> std::result::Result<Self, QuoteError> {
        Self::with_base(BASE, key)
    }

    pub fn with_base(base: &str, key: SecretString) -> std::result::Result<Self, QuoteError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(10))
            .user_agent(concat!("SimpleBudget/", env!("CARGO_PKG_VERSION")))
            .https_only(!base.starts_with("http://127.0.0.1"))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| QuoteError::Network(e.to_string()))?;
        Ok(Self { http, base: base.trim_end_matches('/').to_string(), key })
    }

    /// One symbol's quote; None when Finnhub has no price for it.
    pub async fn quote(&self, ticker: &str) -> std::result::Result<Option<Quote>, QuoteError> {
        if !valid_ticker(ticker) {
            return Ok(None);
        }
        let mut r = self
            .http
            .get(format!("{}/quote", self.base))
            .query(&[("symbol", ticker)])
            .header("X-Finnhub-Token", self.key.expose_secret())
            .send()
            .await
            .map_err(|e| QuoteError::Network(e.without_url().to_string()))?;
        match r.status().as_u16() {
            200 => {}
            401 => return Err(QuoteError::BadKey),
            403 => return Err(QuoteError::Forbidden),
            429 => return Err(QuoteError::RateLimited),
            s => return Err(QuoteError::Bad(format!("HTTP {s}"))),
        }
        let mut body = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(|e| QuoteError::Network(e.without_url().to_string()))? {
            if body.len() + chunk.len() > MAX_BODY {
                return Err(QuoteError::Bad("too large".into()));
            }
            body.extend_from_slice(&chunk);
        }
        let raw: Raw = serde_json::from_slice(&body).map_err(|_| QuoteError::Bad("not a quote".into()))?;
        let fin = |v: Option<f64>| v.filter(|x| x.is_finite());
        Ok(fin(raw.c).filter(|c| *c > 0.0).map(|price| Quote {
            price,
            change: fin(raw.d),
            change_pct: fin(raw.dp),
            prev_close: fin(raw.pc).filter(|p| *p > 0.0),
            time: raw.t.filter(|t| *t > 0),
        }))
    }

    /// Quotes for these symbols, a few at a time. A bad key or a rate limit stops the whole refresh; a
    /// symbol the user's plan doesn't cover (403) is only left out.
    pub async fn quotes(&self, tickers: &[String]) -> std::result::Result<Quotes, QuoteError> {
        let mut out = Quotes { fetched_at: crate::now_iso(), ..Default::default() };
        for chunk in tickers.chunks(AT_ONCE) {
            for (t, q) in chunk.iter().zip(join_all(chunk.iter().map(|t| self.quote(t))).await) {
                match q {
                    Ok(Some(q)) => {
                        out.quotes.insert(t.clone(), q);
                    }
                    Ok(None) | Err(QuoteError::Forbidden) => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_tickers_are_sent() {
        for ok in ["AAPL", "BRK.B", "RDS-A", "VTI", "8306"] {
            assert!(valid_ticker(ok), "{ok}");
        }
        for bad in ["", "aapl", "CUR:USD", "AAPL&x=1", "TOOLONGTICKER", ".A", "A B", "ÄPL", "A/B"] {
            assert!(!valid_ticker(bad), "{bad}");
        }
    }

    #[test]
    fn tickers_come_from_holdings_largest_first() {
        let (_d, conn) = crate::db::test_db();
        conn.execute_batch(
            "INSERT INTO account(id, source, name, type, created_at) VALUES ('a', 'plaid', 'Brokerage', 'investment', 'x');
             INSERT INTO security(id, ticker, type) VALUES ('s1', 'VTI', 'etf'), ('s2', 'aapl', 'equity'), ('s3', 'CUR:USD', 'cash'),
               ('s4', 'X Y', 'equity'), ('s5', NULL, 'mutual fund'), ('s6', 'BTC', 'cryptocurrency'), ('s7', 'VFIAX', 'mutual fund');
             INSERT INTO holding(account_id, security_id, quantity, value, as_of) VALUES ('a', 's1', '1', 100, 'x'), ('a', 's2', '1', 900, 'x'),
               ('a', 's3', '1', 5000, 'x'), ('a', 's4', '1', 1, 'x'), ('a', 's5', '1', 1, 'x'), ('a', 's6', '1', 9000, 'x'),
               ('a', 's7', '1', 50, 'x');",
        )
        .unwrap();
        assert_eq!(tickers(&conn).unwrap(), (vec!["AAPL".to_string(), "VTI".to_string(), "VFIAX".to_string()], 0));
    }

    #[tokio::test]
    async fn prices_unknown_symbols_and_errors() {
        let (base, server) = crate::stub_server(&[
            ("/quote", 200, r#"{"c":261.74,"d":0.53,"dp":0.2025,"h":262,"l":259,"o":260,"pc":261.21,"t":1765400000}"#),
            ("/quote", 200, r#"{"c":0,"d":null,"dp":null,"h":0,"l":0,"o":0,"pc":0,"t":0}"#),
        ]);
        let f = Finnhub::with_base(&base, SecretString::from("k")).unwrap();
        let q = f.quote("AAPL").await.unwrap().unwrap();
        assert_eq!((q.price, q.change, q.prev_close, q.time), (261.74, Some(0.53), Some(261.21), Some(1_765_400_000)));
        assert_eq!(f.quote("ZZZZ").await.unwrap(), None, "no price for an unknown symbol");
        assert_eq!(f.quote("bad&x").await.unwrap(), None, "never sent");
        assert_eq!(server.join().unwrap(), ["/quote?symbol=AAPL", "/quote?symbol=ZZZZ"]);

        let (base, _s) = crate::stub_server(&[("/quote", 429, "{}")]);
        let f = Finnhub::with_base(&base, SecretString::from("k")).unwrap();
        assert!(matches!(f.quotes(&["AAPL".into()]).await, Err(QuoteError::RateLimited)));
        let (base, _s) = crate::stub_server(&[("/quote", 401, "{}")]);
        let f = Finnhub::with_base(&base, SecretString::from("k")).unwrap();
        assert!(matches!(f.quote("AAPL").await, Err(QuoteError::BadKey)));
    }

    #[tokio::test]
    async fn a_symbol_outside_the_plan_is_left_out() {
        let (base, _s) = crate::stub_server(&[("/quote", 403, "{}"), ("/quote", 403, "{}")]);
        let f = Finnhub::with_base(&base, SecretString::from("k")).unwrap();
        assert!(f.quotes(&["SWPPX".into()]).await.unwrap().quotes.is_empty());
        assert!(matches!(f.quote("SWPPX").await, Err(QuoteError::Forbidden)));
    }

    #[test]
    fn one_price_is_kept_per_trading_day() {
        let (_d, conn) = crate::db::test_db();
        let now = chrono::Utc::now().timestamp();
        let quotes = |price, time| {
            let q = Quote { price, change: None, change_pct: None, prev_close: None, time };
            Quotes { quotes: [("VTI".to_string(), q)].into(), ..Default::default() }
        };
        let mut old = quotes(1.0, Some(now - 800 * 86_400));
        record(&conn, &mut old).unwrap();
        assert!(old.history.is_empty(), "older than a year");
        record(&conn, &mut quotes(10.0, Some(now))).unwrap();
        record(&conn, &mut quotes(99.0, None)).unwrap();
        let mut q = quotes(11.0, Some(now));
        record(&conn, &mut q).unwrap();
        let days = &q.history["VTI"];
        assert_eq!((days.len(), days[0].1), (1, 11.0));
    }
}
