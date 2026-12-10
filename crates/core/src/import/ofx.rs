//! OFX 1.x (SGML: leaf tags have no closing tag) and 2.x (XML) bank and card statements. QFX is OFX
//! with extra Quicken tags, which are ignored. One flat scan over `<TAG>value` pairs: aggregates
//! (`STMTRS`, `STMTTRN`, …) open and close, leaves are read wherever they appear inside them.

use serde::Serialize;

use crate::money::{exponent, parse_minor};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Statement {
    pub acct_id: String,
    /// CHECKING | SAVINGS | MONEYMRKT | CREDITLINE | CD | CREDITCARD
    pub acct_type: String,
    pub currency: String,
    #[serde(skip)]
    pub txns: Vec<OfxTxn>,
    /// Ledger balance and its date.
    pub balance: Option<(i64, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct OfxTxn {
    pub fitid: String,
    pub date: String,
    pub amount: i64,
    pub name: String,
    pub memo: String,
    pub line: usize,
}

#[derive(Default)]
struct Raw {
    fitid: String,
    date: String,
    amount: String,
    name: String,
    memo: String,
}

fn decode(v: &str) -> String {
    v.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&nbsp;", " ").replace("&amp;", "&")
}

/// `20240105120000.000[-5:EST]` → `2024-01-05`.
fn date(v: &str) -> Option<String> {
    let d = v.get(..8)?;
    chrono::NaiveDate::parse_from_str(d, "%Y%m%d").ok().map(|d| d.to_string())
}

fn amount(v: &str, currency: &str) -> Option<i64> {
    // A few banks write a decimal comma.
    let v = if v.contains('.') { v.to_string() } else { v.replace(',', ".") };
    parse_minor(&v, exponent(currency))
}

pub fn parse(text: &str, max_txns: usize) -> Result<Vec<Statement>, String> {
    let mut out: Vec<Statement> = Vec::new();
    let mut cur: Option<Statement> = None;
    let mut txn: Option<Raw> = None;
    let mut in_ledger = false;
    let mut ledger = (String::new(), String::new());
    let mut count = 0usize;
    let mut bad = 0usize;
    let mut rest = text;
    while let Some(i) = rest.find('<') {
        rest = &rest[i + 1..];
        let Some(end) = rest.find('>') else { break };
        let tag = rest[..end].trim().to_ascii_uppercase();
        rest = &rest[end + 1..];
        let value = decode(rest[..rest.find('<').unwrap_or(rest.len())].trim());
        let value: String = value.chars().take(512).collect();
        if tag.starts_with('?') || tag.starts_with('!') {
            continue;
        }
        match tag.as_str() {
            "STMTRS" | "CCSTMTRS" => {
                cur = Some(Statement {
                    acct_type: if tag == "CCSTMTRS" { "CREDITCARD".into() } else { String::new() },
                    currency: "USD".into(),
                    ..Default::default()
                })
            }
            "/STMTRS" | "/CCSTMTRS" => {
                if let Some(s) = cur.take() {
                    out.push(s);
                }
            }
            "STMTTRN" if cur.is_some() => txn = Some(Raw::default()),
            "/STMTTRN" => {
                if let (Some(t), Some(s)) = (txn.take(), cur.as_mut()) {
                    count += 1;
                    if count > max_txns {
                        return Err(format!("This file has more than {max_txns} transactions. Split it into smaller files."));
                    }
                    match (date(&t.date), amount(&t.amount, &s.currency)) {
                        (Some(date), Some(amount)) if !t.fitid.is_empty() => {
                            s.txns.push(OfxTxn { fitid: t.fitid, date, amount, name: t.name, memo: t.memo, line: count })
                        }
                        _ => bad += 1,
                    }
                }
            }
            "LEDGERBAL" => in_ledger = true,
            "/LEDGERBAL" => {
                in_ledger = false;
                if let (Some(s), Some(d)) = (cur.as_mut(), date(&ledger.1)) {
                    s.balance = amount(&ledger.0, &s.currency).map(|b| (b, d));
                }
            }
            _ => {
                if let Some(t) = txn.as_mut() {
                    match tag.as_str() {
                        "FITID" => t.fitid = value,
                        "DTPOSTED" => t.date = value,
                        "TRNAMT" => t.amount = value,
                        "NAME" | "PAYEE" if t.name.is_empty() => t.name = value,
                        "MEMO" => t.memo = value,
                        _ => {}
                    }
                } else if in_ledger {
                    match tag.as_str() {
                        "BALAMT" => ledger.0 = value,
                        "DTASOF" => ledger.1 = value,
                        _ => {}
                    }
                } else if let Some(s) = cur.as_mut() {
                    match tag.as_str() {
                        "CURDEF" if value.len() == 3 => s.currency = value.to_ascii_uppercase(),
                        "ACCTID" => s.acct_id = value,
                        "ACCTTYPE" => s.acct_type = value.to_ascii_uppercase(),
                        _ => {}
                    }
                }
            }
        }
        if out.len() > 50 {
            return Err("This file has more than 50 statements.".into());
        }
    }
    if out.iter().all(|s| s.txns.is_empty()) {
        return Err(if bad > 0 {
            format!("None of the {bad} transactions in this file could be read (missing date, amount or ID).")
        } else {
            "No bank or card transactions were found in this file. (Investment statements aren’t imported yet.)".into()
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SGML: &str = "OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
<BANKACCTFROM><BANKID>123<ACCTID>00001234<ACCTTYPE>checking</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20240101
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20240105120000.000[-5:EST]<TRNAMT>-12.34<FITID>A1<NAME>AT&amp;T BILL<MEMO>web</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20240110<TRNAMT>1500.00<FITID>A2<NAME>PAYROLL</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>garbage<TRNAMT>-1<FITID>A3<NAME>BAD</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>2000.50<DTASOF>20240131</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>";

    #[test]
    fn sgml_bank_statement() {
        let s = parse(SGML, 100).unwrap();
        assert_eq!(s.len(), 1);
        let s = &s[0];
        assert_eq!((s.acct_id.as_str(), s.acct_type.as_str(), s.currency.as_str()), ("00001234", "CHECKING", "USD"));
        assert_eq!(s.txns.len(), 2, "the row with a bad date is skipped");
        assert_eq!((s.txns[0].date.as_str(), s.txns[0].amount, s.txns[0].name.as_str()), ("2024-01-05", -1234, "AT&T BILL"));
        assert_eq!(s.txns[1].amount, 150_000);
        assert_eq!(s.balance, Some((200_050, "2024-01-31".into())));
    }

    #[test]
    fn xml_card_statement() {
        let x = r#"<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD</CURDEF>
<CCACCTFROM><ACCTID>4111</ACCTID></CCACCTFROM><BANKTRANLIST>
<STMTTRN><DTPOSTED>20240201</DTPOSTED><TRNAMT>-5,25</TRNAMT><FITID>C1</FITID><NAME>Coffee</NAME></STMTTRN>
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>"#;
        let s = parse(x, 100).unwrap();
        assert_eq!(s[0].acct_type, "CREDITCARD");
        assert_eq!(s[0].txns[0].amount, -525);
    }

    #[test]
    fn hostile_input_is_refused_cleanly() {
        assert!(parse("", 10).is_err());
        assert!(parse("<<<<>>>><STMTRS><STMTTRN><FITID>", 10).is_err(), "unclosed tags");
        assert!(parse(&"<a>".repeat(100_000), 10).is_err());
        let many = format!("<STMTRS>{}</STMTRS>", "<STMTTRN><DTPOSTED>20240101<TRNAMT>1<FITID>x</STMTTRN>".repeat(11));
        assert!(parse(&many, 10).unwrap_err().contains("more than 10"));
        let long = format!("<STMTRS><STMTTRN><DTPOSTED>20240101<TRNAMT>1<FITID>x<NAME>{}</STMTTRN></STMTRS>", "A".repeat(100_000));
        assert_eq!(parse(&long, 10).unwrap()[0].txns[0].name.len(), 512, "long fields are cut");
    }
}
