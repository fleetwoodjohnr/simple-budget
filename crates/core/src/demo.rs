//! Synthetic demo data: two years of a believable household's finances. It goes through the same
//! ingest path as Plaid data, so every feature (categorization, transfers, recurring detection, budgets,
//! forecasts) can be explored without a bank connection. It is only ever written to the `demo` profile.

use chrono::{Datelike, Duration, Months, NaiveDate, Weekday};
use rusqlite::{Connection, params};

use crate::Result;
use crate::ingest::{IngestAccount, IngestBatch, IngestDebt, IngestHolding, IngestInvTxn, IngestSecurity, IngestTxn, apply};

/// Deterministic generator (SplitMix64), so the demo looks the same on every machine.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// Uniform minor units in [lo, hi] dollars.
    fn cents(&mut self, lo: f64, hi: f64) -> i64 {
        ((lo + (hi - lo) * self.f()) * 100.0).round() as i64
    }
    fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T {
        &v[(self.next() % v.len() as u64) as usize]
    }
    fn chance(&mut self, p: f64) -> bool {
        self.f() < p
    }
    /// Standard normal (Box–Muller).
    fn normal(&mut self) -> f64 {
        let u = self.f().max(1e-12);
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * self.f()).cos()
    }
}

struct Gen {
    rng: Rng,
    txns: Vec<IngestTxn>,
    n: u64,
}

impl Gen {
    fn add(&mut self, acc: &str, date: NaiveDate, amount: i64, desc: &str, pfc: Option<&str>) {
        self.n += 1;
        self.txns.push(IngestTxn {
            provider_id: format!("demo-{}", self.n),
            account_provider_id: acc.into(),
            date: date.to_string(),
            amount,
            currency: "USD".into(),
            description: desc.into(),
            provider_category: pfc.map(Into::into),
            provider_confidence: Some(if pfc.is_some() { "HIGH" } else { "UNKNOWN" }.into()),
            ..Default::default()
        });
    }
}

fn amortized_payment(principal: i64, apr_bp: i64, months: i64) -> i64 {
    let r = apr_bp as f64 / 10_000.0 / 12.0;
    (principal as f64 * r / (1.0 - (1.0 + r).powf(-(months as f64)))).round() as i64
}

/// Builds the demo batch plus daily balance history `(account provider id, date, balance)`.
/// `scale` multiplies everyday purchases (1 = a normal household; 120 gives about 100k transactions).
pub fn generate(today: NaiveDate, months: u32, scale: u32) -> (IngestBatch, Vec<(String, NaiveDate, i64)>) {
    let start = today.checked_sub_months(Months::new(months)).unwrap_or(today);
    let mut g = Gen { rng: Rng(0x005E_EDB0_D6E7), txns: Vec::new(), n: 0 };
    let card_spend_by_month = |txns: &[IngestTxn], y: i32, m: u32| -> i64 {
        let prefix = format!("{y:04}-{m:02}");
        // Purchases and refunds; not the previous statement's payment.
        let payment = |t: &IngestTxn| t.provider_category.as_deref() == Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT");
        -txns
            .iter()
            .filter(|t| t.account_provider_id == "demo-card" && t.date.starts_with(&prefix) && !payment(t))
            .map(|t| t.amount)
            .sum::<i64>()
    };

    let groceries = [("HARRIS TEETER #0412", 55.0, 165.0), ("TRADER JOE S #712", 38.0, 110.0), ("FOOD LION 1123", 30.0, 95.0)];
    let restaurants = [
        ("CHIPOTLE 2241", "FOOD_AND_DRINK_FAST_FOOD", 11.0, 28.0),
        ("PANERA BREAD #601", "FOOD_AND_DRINK_RESTAURANT", 12.0, 34.0),
        ("MI COCINA RALEIGH NC", "FOOD_AND_DRINK_RESTAURANT", 28.0, 85.0),
        ("THE PIT AUTHENTIC BBQ", "FOOD_AND_DRINK_RESTAURANT", 35.0, 92.0),
        ("DD DOORDASH THAIPLACE", "FOOD_AND_DRINK_RESTAURANT", 24.0, 58.0),
        ("CHICK-FIL-A #01822", "FOOD_AND_DRINK_FAST_FOOD", 9.0, 26.0),
    ];
    let coffee = ["STARBUCKS STORE 08812", "DUNKIN #350112", "JUBALA COFFEE"];
    let gas = ["SHELL OIL 57444123", "EXXONMOBIL 4721", "SHEETZ 0631"];

    let mut d = start;
    let mut month_seen = (0, 0);
    while d <= today {
        let (y, m, day) = (d.year(), d.month(), d.day());
        let raise = if d >= start + Duration::days(365) { 1.03 } else { 1.0 };
        // Paychecks every other Friday.
        if d.weekday() == Weekday::Fri && (d - start).num_days() % 14 < 7 {
            g.add("demo-chk", d, (284_615.0 * raise) as i64, "ACME CORP PAYROLL PPD", Some("INCOME_WAGES"));
        }
        if (y, m) != month_seen {
            month_seen = (y, m);
            let first = d;
            let on = |dd: u32| NaiveDate::from_ymd_opt(y, m, dd).filter(|x| *x >= first && *x <= today);
            let elapsed = (d - start).num_days();
            if let Some(x) = on(1) {
                g.add("demo-chk", x, -184_715, "ROCKET MORTGAGE PAYMENT", Some("LOAN_PAYMENTS_MORTGAGE_PAYMENT"));
                g.add("demo-card", x, -2_499, "PLANET FITNESS CLUB FEES", Some("PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS"));
            }
            if let Some(x) = on(3) {
                g.add(
                    "demo-chk",
                    x,
                    if elapsed > 365 { -15_640 } else { -14_210 },
                    "GEICO AUTO INSURANCE",
                    Some("GENERAL_SERVICES_INSURANCE"),
                );
            }
            if let Some(x) = on(5) {
                g.add("demo-chk", x, -50_000, "SCHWAB BROKERAGE TRANSFER", Some("TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS"));
                g.add("demo-card", x, -299, "APPLE.COM/BILL", Some("GENERAL_MERCHANDISE_ELECTRONICS"));
            }
            if let Some(x) = on(8) {
                g.add("demo-card", x, -9_217, "VERIZON WIRELESS PAYMENTS", Some("RENT_AND_UTILITIES_TELEPHONE"));
            }
            if let Some(x) = on(11)
                && elapsed < 540
            {
                // A subscription the household later cancelled.
                g.add("demo-card", x, -2_299, "ADOBE *CREATIVE CLD", Some("GENERAL_SERVICES_OTHER_GENERAL_SERVICES"));
            }
            if let Some(x) = on(12) {
                g.add(
                    "demo-chk",
                    x,
                    if elapsed > 365 { -8_499 } else { -7_999 },
                    "COMCAST XFINITY",
                    Some("RENT_AND_UTILITIES_INTERNET_AND_CABLE"),
                );
            }
            if let Some(x) = on(15) {
                g.add("demo-chk", x, -47_410, "TOYOTA FINANCIAL SVCS PAYMENT", Some("LOAN_PAYMENTS_CAR_PAYMENT"));
            }
            if let Some(x) = on(17) {
                g.add("demo-card", x, if elapsed > 420 { -1_799 } else { -1_549 }, "NETFLIX.COM", Some("ENTERTAINMENT_TV_AND_MOVIES"));
            }
            if let Some(x) = on(20) {
                let season = (m as f64 - 1.0) * std::f64::consts::PI / 6.0;
                let base = 140.0 + 55.0 * season.cos().abs();
                let amt = g.rng.cents(base - 20.0, base + 20.0);
                g.add("demo-chk", x, -amt, "DUKE ENERGY PROGRESS", Some("RENT_AND_UTILITIES_GAS_AND_ELECTRICITY"));
                let w = g.rng.cents(42.0, 71.0);
                g.add("demo-chk", x, -w, "CITY OF RALEIGH UTILITIES", Some("RENT_AND_UTILITIES_WATER"));
            }
            if let Some(x) = on(22) {
                g.add("demo-card", x, -1_199, "SPOTIFY USA", Some("ENTERTAINMENT_MUSIC_AND_AUDIO"));
                g.add("demo-card", x, -4_899, "CHEWY.COM", Some("GENERAL_MERCHANDISE_PET_SUPPLIES"));
            }
            if let Some(x) = on(10)
                && m == 3
            {
                g.add("demo-card", x, -13_900, "AMAZON PRIME*2K4LM9", Some("GENERAL_MERCHANDISE_ONLINE_MARKETPLACES"));
            }
            if let Some(x) = on(18)
                && m == 4
            {
                g.add("demo-chk", x, 124_000, "IRS TREAS 310 TAX REF", Some("INCOME_TAX_REFUND"));
            }
            // Pay last month's card statement in full.
            if let Some(x) = on(25) {
                let (py, pm) = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
                let due = card_spend_by_month(&g.txns, py, pm);
                if due > 0 {
                    g.add("demo-chk", x, -due, "CHASE CREDIT CRD AUTOPAY", Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"));
                    g.add(
                        "demo-card",
                        x + Duration::days(1),
                        due,
                        "AUTOMATIC PAYMENT - THANK YOU",
                        Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"),
                    );
                }
            }
            if let Some(x) = on(2) {
                g.add("demo-chk", x, -40_000, "ONLINE TRANSFER TO SAVINGS XXXXXX4471", Some("TRANSFER_OUT_SAVINGS"));
                g.add("demo-sav", x, 40_000, "ONLINE TRANSFER FROM CHECKING XXXXXX2210", Some("TRANSFER_IN_SAVINGS"));
            }
        }
        // Everyday spending.
        for _ in 0..scale {
            if d.weekday() == Weekday::Sat {
                let (name, lo, hi) = *g.rng.pick(&groceries);
                let a = g.rng.cents(lo, hi);
                g.add("demo-card", d, -a, name, Some("FOOD_AND_DRINK_GROCERIES"));
                if day <= 7 {
                    let a = g.rng.cents(120.0, 260.0);
                    g.add("demo-card", d, -a, "COSTCO WHSE #0249", Some("GENERAL_MERCHANDISE_SUPERSTORES"));
                }
            }
            if g.rng.chance(0.27) {
                let (name, pfc, lo, hi) = *g.rng.pick(&restaurants);
                let a = g.rng.cents(lo, hi);
                g.add("demo-card", d, -a, name, Some(pfc));
            }
            if g.rng.chance(0.17) {
                let name = *g.rng.pick(&coffee);
                let a = g.rng.cents(4.5, 9.75);
                g.add("demo-card", d, -a, name, Some("FOOD_AND_DRINK_COFFEE"));
            }
            if g.rng.chance(0.11) {
                let name = *g.rng.pick(&gas);
                let a = g.rng.cents(34.0, 62.0);
                g.add("demo-card", d, -a, name, Some("TRANSPORTATION_GAS"));
            }
            if g.rng.chance(if m == 12 { 0.45 } else { 0.2 }) {
                let a = g.rng.cents(9.0, 140.0);
                g.add("demo-card", d, -a, "AMZN Mktp US*2K4AB1", Some("GENERAL_MERCHANDISE_ONLINE_MARKETPLACES"));
            }
            if g.rng.chance(0.06) {
                let a = g.rng.cents(18.0, 95.0);
                g.add("demo-card", d, -a, "TARGET 00012345", Some("GENERAL_MERCHANDISE_SUPERSTORES"));
            }
            if g.rng.chance(0.035) {
                let a = g.rng.cents(20.0, 260.0);
                g.add("demo-card", d, -a, "THE HOME DEPOT #3619", Some("HOME_IMPROVEMENT_HARDWARE"));
            }
            if g.rng.chance(0.03) {
                let a = g.rng.cents(8.0, 45.0);
                g.add("demo-card", d, -a, "CVS/PHARMACY #07311", Some("MEDICAL_PHARMACIES_AND_SUPPLEMENTS"));
            }
            if g.rng.chance(0.04) {
                let a = g.rng.cents(24.0, 42.0);
                g.add("demo-card", d, -a, "AMC THEATRES 0512", Some("ENTERTAINMENT_TV_AND_MOVIES"));
            }
            if g.rng.chance(0.011) {
                let a = g.rng.cents(15.0, 80.0);
                g.add("demo-card", d, a, "AMAZON.COM REFUND", Some("GENERAL_MERCHANDISE_ONLINE_MARKETPLACES"));
            }
            if g.rng.chance(0.008) {
                let a = g.rng.cents(15.0, 60.0);
                g.add("demo-chk", d, a, "VENMO CASHOUT", None);
            }
        }
        if day == 14 {
            g.add("demo-card", d, -2_400, "GREAT CLIPS #8851", Some("PERSONAL_CARE_HAIR_AND_BEAUTY"));
        }
        if (m == 6 || m == 11) && day == 9 {
            let a = g.rng.cents(280.0, 640.0);
            g.add("demo-card", d, -a, "DELTA AIR LINES", Some("TRAVEL_FLIGHTS"));
            let b = g.rng.cents(320.0, 780.0);
            g.add("demo-card", d + Duration::days(20), -b, "MARRIOTT HOTELS", Some("TRAVEL_LODGING"));
        }
        d += Duration::days(1);
    }
    g.txns.retain(|t| t.date.as_str() <= today.to_string().as_str());
    g.txns.sort_by(|a, b| a.date.cmp(&b.date));
    // The last two days' card charges haven't posted yet.
    let pend_from = (today - Duration::days(1)).to_string();
    for t in g.txns.iter_mut() {
        if t.account_provider_id == "demo-card" && t.date >= pend_from && t.amount < 0 {
            t.pending = true;
        }
    }

    // Interest on savings, then daily balances for the cash and card accounts.
    let mut bal = [("demo-chk", 250_000i64), ("demo-sav", 1_200_000), ("demo-card", 0)];
    let mut history: Vec<(String, NaiveDate, i64)> = Vec::new();
    let mut interest = Vec::new();
    let mut i = 0;
    let mut day = start;
    let txns = g.txns.clone();
    while day <= today {
        while i < txns.len() && txns[i].date == day.to_string() {
            if let Some(b) = bal.iter_mut().find(|b| b.0 == txns[i].account_provider_id) {
                b.1 += txns[i].amount;
            }
            i += 1;
        }
        if day.succ_opt().is_some_and(|n| n.month() != day.month()) {
            let int = bal[1].1 * 4 / 100 / 12;
            bal[1].1 += int;
            interest.push((day, int));
        }
        for (acc, b) in &bal {
            // Card balances are stored the provider's way: positive = owed.
            history.push((acc.to_string(), day, if *acc == "demo-card" { -b } else { *b }));
        }
        day += Duration::days(1);
    }
    for (day, int) in interest {
        g.add("demo-sav", day, int, "INTEREST PAYMENT", Some("INCOME_INTEREST_EARNED"));
    }

    // Investments: monthly contributions plus a random walk (7%/yr drift, 15%/yr volatility).
    let mut brokerage = 1_800_000f64;
    let mut k401 = 4_200_000f64;
    let mut inv_txns = Vec::new();
    let mut day = start;
    let (mu, sigma) = (0.07 / 252.0, 0.15 / 252f64.sqrt());
    while day <= today {
        if day.weekday().num_days_from_monday() < 5 {
            let r = mu + sigma * g.rng.normal();
            brokerage *= 1.0 + r;
            k401 *= 1.0 + r * 0.9;
        }
        if day.day() == 5 {
            brokerage += 50_000.0;
            inv_txns.push(IngestInvTxn {
                provider_id: format!("demo-inv-{day}-c"),
                account_provider_id: "demo-brk".into(),
                date: day.to_string(),
                name: "Electronic deposit".into(),
                kind: "cash".into(),
                subtype: Some("contribution".into()),
                amount: 50_000,
                ..Default::default()
            });
            inv_txns.push(IngestInvTxn {
                provider_id: format!("demo-inv-{day}-b"),
                account_provider_id: "demo-brk".into(),
                security_id: Some("demo-vti".into()),
                date: day.to_string(),
                name: "Buy Vanguard Total Stock Market ETF".into(),
                kind: "buy".into(),
                subtype: Some("buy".into()),
                amount: -50_000,
                ..Default::default()
            });
        }
        if day.weekday() == Weekday::Fri && (day - start).num_days() % 14 < 7 {
            k401 += 60_000.0; // payroll deferral + match, not visible in checking
            inv_txns.push(IngestInvTxn {
                provider_id: format!("demo-inv-{day}-k"),
                account_provider_id: "demo-401k".into(),
                date: day.to_string(),
                name: "Payroll contribution".into(),
                kind: "cash".into(),
                subtype: Some("contribution".into()),
                amount: 60_000,
                ..Default::default()
            });
        }
        history.push(("demo-brk".into(), day, brokerage.round() as i64));
        history.push(("demo-401k".into(), day, k401.round() as i64));
        day += Duration::days(1);
    }

    // Loans amortize monthly; the house appreciates 3.5% a year.
    let mut auto = 1_620_000i64;
    let mut mortgage = 28_900_000i64;
    let mut home = 38_500_000f64;
    let mut day = start;
    while day <= today {
        if day.day() == 1 {
            mortgage -= 184_715 - mortgage * 625 / 10_000 / 12;
            home *= 1.0 + 0.035 / 12.0;
        }
        if day.day() == 15 {
            auto -= 47_410 - auto * 690 / 10_000 / 12;
        }
        history.push(("demo-auto".into(), day, auto.max(0)));
        history.push(("demo-mort".into(), day, mortgage));
        history.push(("demo-home".into(), day, home.round() as i64));
        day += Duration::days(1);
    }

    let last = |acc: &str| history.iter().rev().find(|h| h.0 == acc).map(|h| h.2);
    let account = |pid: &str, name: &str, kind: &str, sub: &str, mask: &str, inst: &str| IngestAccount {
        provider_id: pid.into(),
        name: name.into(),
        mask: Some(mask.into()),
        institution: Some(inst.into()),
        kind: kind.into(),
        subtype: Some(sub.into()),
        currency: "USD".into(),
        balance_current: last(pid),
        balance_available: if kind == "depository" { last(pid) } else { None },
        credit_limit: if kind == "credit" { Some(1_200_000) } else { None },
        ..Default::default()
    };
    let brk = last("demo-brk").unwrap_or(0);
    let card = last("demo-card").unwrap_or(0).abs();
    let k = last("demo-401k").unwrap_or(0);
    let holding = |acc: &str, sec: &str, value: i64, price_cents: i64| IngestHolding {
        account_provider_id: acc.into(),
        security_id: sec.into(),
        quantity: format!("{:.4}", value as f64 / price_cents as f64),
        price: Some(crate::money::to_decimal(price_cents, 2)),
        value: Some(value),
        cost_basis: Some(value * 85 / 100),
    };
    let security = |id: &str, name: &str, ticker: &str, kind: &str, price: i64| IngestSecurity {
        id: id.into(),
        name: Some(name.into()),
        ticker: Some(ticker.into()),
        kind: Some(kind.into()),
        close_price: Some(crate::money::to_decimal(price, 2)),
        close_price_as_of: Some(today.to_string()),
        currency: Some("USD".into()),
    };
    let next_month = |dd: u32| {
        let n = today.checked_add_months(Months::new(1)).unwrap_or(today);
        NaiveDate::from_ymd_opt(n.year(), n.month(), dd).map(|x| x.to_string())
    };
    let batch = IngestBatch {
        source: "demo".into(),
        accounts: vec![
            account("demo-chk", "Everyday Checking", "depository", "checking", "2210", "Demo Bank"),
            account("demo-sav", "High-Yield Savings", "depository", "savings", "4471", "Demo Bank"),
            account("demo-card", "Rewards Visa", "credit", "credit card", "8812", "Demo Card Co."),
            account("demo-brk", "Brokerage", "investment", "brokerage", "5530", "Demo Investments"),
            account("demo-401k", "Employer 401(k)", "investment", "401k", "0091", "Demo Investments"),
            account("demo-auto", "Auto Loan", "loan", "auto", "7310", "Demo Auto Finance"),
            account("demo-mort", "Home Mortgage", "loan", "mortgage", "1185", "Demo Mortgage"),
            account("demo-home", "Home (estimated value)", "property", "real estate", "", "Manual"),
        ],
        added: g.txns,
        securities: vec![
            security("demo-vti", "Vanguard Total Stock Market ETF", "VTI", "etf", 28_745),
            security("demo-vxus", "Vanguard Total International Stock ETF", "VXUS", "etf", 6_410),
            security("demo-bnd", "Vanguard Total Bond Market ETF", "BND", "etf", 7_230),
            security("demo-tdf", "Vanguard Target Retirement 2055 Fund", "VFFVX", "mutual fund", 5_820),
        ],
        holdings: vec![
            holding("demo-brk", "demo-vti", brk * 60 / 100, 28_745),
            holding("demo-brk", "demo-vxus", brk * 25 / 100, 6_410),
            holding("demo-brk", "demo-bnd", brk - brk * 60 / 100 - brk * 25 / 100, 7_230),
            holding("demo-401k", "demo-tdf", k, 5_820),
        ],
        inv_txns,
        debts: vec![
            IngestDebt {
                account_provider_id: "demo-card".into(),
                apr_bp: Some(2_499),
                // Like most issuers: 1% of the balance plus the month's interest, at least $35.
                min_payment: Some((card / 100 + card * 2_499 / 10_000 / 12).max(3_500)),
                next_due: next_month(25),
                ..Default::default()
            },
            IngestDebt {
                account_provider_id: "demo-auto".into(),
                apr_bp: Some(690),
                min_payment: Some(47_410),
                next_due: next_month(15),
                original_principal: Some(2_400_000),
                ..Default::default()
            },
            IngestDebt {
                account_provider_id: "demo-mort".into(),
                apr_bp: Some(625),
                min_payment: Some(184_715),
                next_due: next_month(1),
                original_principal: Some(30_000_000),
                ..Default::default()
            },
        ],
        balance_date: Some(today.to_string()),
        ..Default::default()
    };
    debug_assert_eq!(amortized_payment(2_400_000, 690, 60), 47_410);
    (batch, history)
}

/// Fills an empty demo database.
pub fn install(conn: &mut Connection, today: NaiveDate, scale: u32) -> Result<()> {
    let (batch, history) = generate(today, 24, scale);
    apply(conn, &batch)?;
    let tx = conn.transaction()?;
    {
        let mut st = tx.prepare_cached(
            "INSERT INTO balance_snapshot(account_id, date, balance) SELECT id, ?2, ?3 FROM account WHERE provider_id = ?1
             ON CONFLICT(account_id, date) DO UPDATE SET balance = excluded.balance",
        )?;
        for (acc, date, bal) in &history {
            st.execute(params![acc, date.to_string(), bal])?;
        }
    }
    tx.execute("UPDATE account SET balance_source = 'manual', liquid = 0 WHERE provider_id = 'demo-home'", [])?;
    tx.execute("UPDATE account SET liquid = 0 WHERE type IN ('investment', 'loan', 'property')", [])?;
    crate::recurring::detect(&tx, today)?;
    // Someone who has used the app a while has confirmed most series; two newer ones are left to review.
    tx.execute("UPDATE recurring SET status = 'confirmed' WHERE id NOT IN (SELECT id FROM recurring WHERE kind = 'subscription' ORDER BY id DESC LIMIT 2)", [])?;
    // A monthly budget in the shape the Budgets page stores (src/lib/budget.ts), started 6 months back
    // so rollover and averages have history.
    let line = |key: &str, amount: i64, fixed: bool, rollover: bool| -> Result<serde_json::Value> {
        let id = crate::db::categories::system_id(&tx, key)?;
        Ok(serde_json::json!({ "id": key, "target": { "category": id }, "amount": amount, "fixed": fixed, "rollover": rollover }))
    };
    let start = (today - Months::new(6)).with_day(1).expect("day 1 exists");
    let budget = serde_json::json!({
        "period": "monthly", "start": start.to_string(), "method": "standard", "income": 0, "moves": {}, "alerts": [80, 100], "rejected": [],
        "lines": [line("groceries", 40_000, false, false)?, line("restaurants", 37_500, false, true)?, line("transportation", 17_500, false, false)?,
                  line("utilities", 42_500, true, false)?, line("shopping", 70_000, false, true)?],
    });
    tx.execute(
        "INSERT INTO doc(id, kind, name, body, sort, updated_at) VALUES ('demo-budget', 'budget', 'Household', ?1, 0, ?2)",
        params![budget.to_string(), crate::now_iso()],
    )?;
    // Two savings goals in the shape the Goals page stores (src/lib/goals.ts), set aside from savings.
    let (sav, sav_bal): (String, i64) =
        tx.query_row("SELECT id, balance_current FROM account WHERE provider_id = 'demo-sav'", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let history = |total: i64, months: u32| -> Vec<serde_json::Value> {
        (0..months)
            .rev()
            .map(|m| serde_json::json!([(today - Months::new(m)).with_day(1).expect("day 1 exists").to_string(), total / months as i64]))
            .collect()
    };
    let (emergency, trip) = (sav_bal * 60 / 100 / 100 * 100, sav_bal * 15 / 100 / 100 * 100);
    let goals = [
        (
            "demo-goal-emergency",
            "Emergency fund",
            serde_json::json!({ "kind": "emergency", "target": 2_400_000, "targetDate": null, "allocations": [{ "accountId": sav, "amount": emergency }], "plan": { "amount": 50_000, "frequency": "monthly" }, "history": history(emergency, 12) }),
        ),
        (
            "demo-goal-trip",
            "Summer trip",
            serde_json::json!({ "kind": "vacation", "target": 450_000, "targetDate": (today + Months::new(7)).to_string(), "allocations": [{ "accountId": sav, "amount": trip }], "plan": { "amount": 25_000, "frequency": "monthly" }, "history": history(trip, 6) }),
        ),
    ];
    for (i, (id, name, body)) in goals.iter().enumerate() {
        tx.execute(
            "INSERT INTO doc(id, kind, name, body, sort, updated_at) VALUES (?1, 'goal', ?2, ?3, ?4, ?5)",
            params![id, name, body.to_string(), i as i64, crate::now_iso()],
        )?;
    }
    crate::db::set_setting(&tx, "demo.installed", &crate::now_iso())?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_is_realistic_and_consistent() {
        let (_d, mut conn) = crate::db::test_db();
        let today = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        install(&mut conn, today, 1).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM txn", [], |r| r.get(0)).unwrap();
        assert!((1000..4000).contains(&n), "{n} transactions");
        // Card payments are matched transfers, so spending is counted once.
        let unmatched: i64 = conn
            .query_row("SELECT count(*) FROM txn WHERE description LIKE '%AUTOPAY%' AND transfer_group IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(unmatched, 0);
        let subs: Vec<String> = conn
            .prepare("SELECT name FROM recurring WHERE kind = 'subscription' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        for s in ["Netflix", "Spotify", "Planet Fitness"] {
            assert!(subs.iter().any(|x| x == s), "{s} detected in {subs:?}");
        }
        assert!(!subs.iter().any(|x| x == "Adobe"), "the cancelled subscription is history");
        let uncategorized: i64 = conn.query_row("SELECT count(*) FROM txn WHERE review LIKE '%uncategorized%'", [], |r| r.get(0)).unwrap();
        assert!(uncategorized > 0 && uncategorized < 60, "a small review queue: {uncategorized}");
        let card: i64 = conn.query_row("SELECT balance_current FROM account WHERE provider_id = 'demo-card'", [], |r| r.get(0)).unwrap();
        assert!((0..800_000).contains(&card), "the card is paid in full each month, so it owes about one statement: {card}");
        let checking: i64 = conn.query_row("SELECT balance_current FROM account WHERE provider_id = 'demo-chk'", [], |r| r.get(0)).unwrap();
        assert!(checking > 0, "checking stays positive: {checking}");
    }

    /// Timings at ~100k transactions. Run: `cargo test --release -p simple-budget-core perf_100k -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn perf_100k() {
        use std::time::Instant;
        let (dir, mut conn) = crate::db::test_db();
        let today = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        let t = Instant::now();
        install(&mut conn, today, 120).unwrap();
        let install_ms = t.elapsed().as_millis();
        let n: i64 = conn.query_row("SELECT count(*) FROM txn", [], |r| r.get(0)).unwrap();
        let mut report =
            vec![format!("transactions: {n}"), format!("install (generate, ingest, transfers, recurring, snapshots): {install_ms} ms")];
        let mut time = |label: &str, f: &mut dyn FnMut() -> String| {
            let t = Instant::now();
            let extra = f();
            report.push(format!("{label}: {} ms {extra}", t.elapsed().as_millis()));
        };
        time("recurring::detect", &mut || {
            crate::recurring::detect(&conn, today).unwrap();
            String::new()
        });
        let mut facts = None;
        time("views::facts (query)", &mut || {
            facts = Some(crate::views::facts(&conn).unwrap());
            String::new()
        });
        time("facts → JSON (IPC payload)", &mut || {
            format!("({} MB)", serde_json::to_vec(facts.as_ref().unwrap()).unwrap().len() / 1_000_000)
        });
        time("views::balances", &mut || format!("({} rows)", crate::views::balances(&conn).unwrap().date.len()));
        time("views::merchants", &mut || format!("({} merchants)", crate::views::merchants(&conn).unwrap().len()));
        let q = |f: &dyn Fn(&mut crate::views::TxnQuery)| {
            let mut q = crate::views::TxnQuery { limit: 100, desc: true, ..Default::default() };
            f(&mut q);
            q
        };
        time("transactions page (newest 100)", &mut || format!("(of {})", crate::views::transactions(&conn, &q(&|_| {})).unwrap().total));
        time("transactions search 'coffee'", &mut || {
            format!("({} matches)", crate::views::transactions(&conn, &q(&|q| q.search = Some("coffee".into()))).unwrap().total)
        });
        time("transactions sorted by amount", &mut || {
            crate::views::transactions(&conn, &q(&|q| q.sort = Some("amount".into()))).unwrap();
            String::new()
        });
        time("transactions review queue", &mut || {
            format!("({})", crate::views::transactions(&conn, &q(&|q| q.review = Some("any".into()))).unwrap().total)
        });
        let id: i64 = conn.query_row("SELECT id FROM txn WHERE description LIKE '%STARBUCKS%' LIMIT 1", [], |r| r.get(0)).unwrap();
        let cat = crate::db::categories::system_id(&conn, "restaurants").unwrap();
        time("set_category (one transaction)", &mut || {
            format!("({} changed)", crate::edit::set_category(&conn, &[id], cat, crate::edit::Scope::This).unwrap())
        });
        time("set_category (all of a merchant, retroactive)", &mut || {
            format!("({} changed)", crate::edit::set_category(&conn, &[id], cat, crate::edit::Scope::Retroactive).unwrap())
        });
        time("export all transactions (CSV)", &mut || {
            let t = crate::export::transactions(&conn, &Default::default()).unwrap();
            format!("({} MB)", crate::export::write(&t, crate::export::ExportFormat::Csv).unwrap().len() / 1_000_000)
        });
        time("export all transactions (XLSX)", &mut || {
            let t = crate::export::transactions(&conn, &Default::default()).unwrap();
            format!("({} MB)", crate::export::write(&t, crate::export::ExportFormat::Xlsx).unwrap().len() / 1_000_000)
        });
        let file = dir.path().join("perf.sbbackup");
        time("encrypted backup", &mut || {
            crate::backup::create(&conn, crate::Profile::Demo, &file, &secrecy::SecretString::from("perf password"), false).unwrap();
            format!("({} MB)", std::fs::metadata(&file).unwrap().len() / 1_000_000)
        });
        println!("\n{}", report.join("\n"));
        assert!(n > 90_000, "{n}");
    }
}
