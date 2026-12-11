//! Every importer (CSV, OFX/QFX, JSON, XLSX), then the column guesses and the date and amount
//! readers on what came out. The first byte picks the file's extension.
#![no_main]
use libfuzzer_sys::fuzz_target;
use simple_budget_core::import::{self, Parsed};

const EXT: [&str; 5] = ["csv", "ofx", "json", "xlsx", "txt"];

fuzz_target!(|data: &[u8]| {
    let Some((&k, bytes)) = data.split_first() else { return };
    let Ok(p) = import::parse(&format!("statement.{}", EXT[k as usize % EXT.len()]), bytes) else { return };
    let Parsed::Tables(tables) = &p.parsed else { return };
    for (i, t) in tables.iter().enumerate() {
        let Some(s) = import::suggest(t, i) else { continue };
        for cell in t.rows.iter().take(50).flatten() {
            for f in &s.date_formats {
                import::parse_date(cell, f);
            }
            import::parse_amount(cell, false, 2);
            import::parse_amount(cell, true, 0);
        }
    }
});
