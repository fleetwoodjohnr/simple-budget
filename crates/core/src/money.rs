//! Money is an `i64` count of minor units (cents for USD) everywhere. Floating point never touches an
//! amount: provider amounts are parsed from their decimal text.

/// Number of minor-unit digits of an ISO 4217 currency (2 unless listed).
pub fn exponent(currency: &str) -> u32 {
    match currency {
        "JPY" | "KRW" | "VND" | "CLP" | "ISK" | "UGX" | "XAF" | "XOF" | "PYG" => 0,
        "BHD" | "KWD" | "OMR" | "JOD" | "TND" | "LYD" | "IQD" => 3,
        _ => 2,
    }
}

/// Parses a decimal string (`"-12.3"`, `"1e2"` is rejected) into minor units, rounding half away
/// from zero past the currency's precision. Returns `None` for anything that isn't a plain decimal.
pub fn parse_minor(text: &str, exp: u32) -> Option<i64> {
    let t = text.trim();
    let (neg, t) = match t.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, t.strip_prefix('+').unwrap_or(t)),
    };
    let (int, frac) = t.split_once('.').unwrap_or((t, ""));
    if int.is_empty() && frac.is_empty() || !int.bytes().all(|b| b.is_ascii_digit()) || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut v: i64 = 0;
    for b in int.bytes() {
        v = v.checked_mul(10)?.checked_add((b - b'0') as i64)?;
    }
    let fb = frac.as_bytes();
    for i in 0..exp as usize {
        v = v.checked_mul(10)?.checked_add(fb.get(i).map_or(0, |b| (b - b'0') as i64))?;
    }
    if fb.get(exp as usize).is_some_and(|b| *b >= b'5') {
        v = v.checked_add(1)?;
    }
    Some(if neg { -v } else { v })
}

/// Formats minor units as a plain decimal string (`-1234.50`), for exports.
pub fn to_decimal(minor: i64, exp: u32) -> String {
    if exp == 0 {
        return minor.to_string();
    }
    let p = 10i64.pow(exp);
    let sign = if minor < 0 { "-" } else { "" };
    let a = minor.unsigned_abs();
    format!("{sign}{}.{:0w$}", a / p as u64, a % p as u64, w = exp as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exactly() {
        assert_eq!(parse_minor("12.34", 2), Some(1234));
        assert_eq!(parse_minor("-0.1", 2), Some(-10));
        assert_eq!(parse_minor("100", 2), Some(10000));
        assert_eq!(parse_minor("0.005", 2), Some(1), "half rounds away from zero");
        assert_eq!(parse_minor("-0.005", 2), Some(-1));
        assert_eq!(parse_minor("0.0049", 2), Some(0));
        assert_eq!(parse_minor("1234.5", 0), Some(1235));
        assert_eq!(parse_minor("0.1", 3), Some(100));
        assert_eq!(parse_minor(".5", 2), Some(50));
        // 0.1 + 0.2 style drift cannot happen: the text is never a float.
        assert_eq!(parse_minor("19999999.99", 2), Some(1_999_999_999));
        for bad in ["", "-", "1e2", "1,000", "abc", "1.2.3", "99999999999999999999"] {
            assert_eq!(parse_minor(bad, 2), None, "{bad}");
        }
    }

    #[test]
    fn formats() {
        assert_eq!(to_decimal(-123450, 2), "-1234.50");
        assert_eq!(to_decimal(5, 2), "0.05");
        assert_eq!(to_decimal(7, 0), "7");
        assert_eq!(to_decimal(-1, 3), "-0.001");
    }
}
