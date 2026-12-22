//! Live stock prices (Finnhub, the user's own key). The window asks only "prices for my holdings":
//! the symbols come from the database, and the key never leaves the backend.

use std::time::Instant;

use secrecy::SecretString;
use serde::Serialize;
use simple_budget_core::quotes::{self, Cached, Finnhub, QuoteError, Quotes};
use simple_budget_core::{Profile, db};
use tauri::State;

use super::{CmdError, CmdResult};
use crate::state::AppState;

fn quote_err(e: QuoteError) -> CmdError {
    CmdError::new(e.code(), e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotesStatus {
    configured: bool,
    /// How many holdings would be priced.
    symbols: usize,
}

#[tauri::command]
pub async fn quotes_status(state: State<'_, AppState>) -> CmdResult<QuotesStatus> {
    state.with(|s| Ok(QuotesStatus { configured: quotes::key(&s.conn)?.is_some(), symbols: quotes::tickers(&s.conn)?.0.len() }))
}

/// Checks the key with one quote, then stores it inside the encrypted database. Never returned.
#[tauri::command]
pub async fn quotes_save_key(state: State<'_, AppState>, key: String) -> CmdResult<()> {
    let key = key.trim().to_string();
    if !(10..=64).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(CmdError::invalid("That doesn’t look like a Finnhub API key (letters and digits only)."));
    }
    let key = SecretString::from(key);
    let profile = state.with(|s| Ok(s.profile))?;
    Finnhub::new(key.clone()).map_err(quote_err)?.quote("AAPL").await.map_err(quote_err)?;
    state.with(|s| {
        if s.profile != profile {
            return Err(CmdError::new("locked", "The profile changed while the key was checked. Try again."));
        }
        db::set_secret(&s.conn, quotes::KEY, &key)?;
        s.quotes = None;
        Ok(())
    })
}

#[tauri::command]
pub async fn quotes_forget_key(state: State<'_, AppState>) -> CmdResult<()> {
    state.with(|s| {
        db::delete_secret(&s.conn, quotes::KEY)?;
        s.quotes = None;
        Ok(())
    })
}

/// Prices for the open profile's holdings, or None without a key. Answers from memory within 30 s.
#[tauri::command]
pub async fn get_quotes(state: State<'_, AppState>) -> CmdResult<Option<Quotes>> {
    enum Next {
        Done(Option<Quotes>),
        Fetch(Profile, SecretString, Vec<String>, usize),
    }
    let next = state.with(|s| {
        if let Some(c) = s.quotes.as_ref().filter(|c| c.at.elapsed() < quotes::CACHE_FOR) {
            return Ok(Next::Done(Some(c.quotes.clone())));
        }
        let Some(key) = quotes::key(&s.conn)? else { return Ok(Next::Done(None)) };
        let (tickers, skipped) = quotes::tickers(&s.conn)?;
        Ok(Next::Fetch(s.profile, key, tickers, skipped))
    })?;
    let (profile, key, tickers, skipped) = match next {
        Next::Done(q) => return Ok(q),
        Next::Fetch(p, k, t, n) => (p, k, t, n),
    };
    let mut q = Finnhub::new(key).map_err(quote_err)?.quotes(&tickers).await.map_err(quote_err)?;
    q.skipped = skipped;
    state.with(|s| {
        if s.profile == profile {
            quotes::record(&s.conn, &mut q)?;
            s.quotes = Some(Cached { at: Instant::now(), quotes: q.clone() });
        }
        Ok(())
    })?;
    Ok(Some(q))
}
