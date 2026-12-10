use std::io::Write;

use super::*;
use crate::db::test_db;
use crate::edit::{NewAccount, create_account};

fn account(conn: &Connection, name: &str, kind: &str) -> String {
    create_account(conn, &NewAccount { name: name.into(), kind: kind.into(), balance: 0, liquid: true, ..Default::default() }).unwrap()
}

fn to(id: &str) -> Vec<Target> {
    vec![Target { account_id: Some(id.into()), new_account: None }]
}

fn csv(text: &str) -> Pending {
    parse("statement.csv", text.as_bytes()).unwrap()
}

fn table(p: &Pending) -> &Table {
    match &p.parsed {
        Parsed::Tables(t) => &t[0],
        Parsed::Ofx(_) => panic!("not a table"),
    }
}

fn mapping(p: &Pending) -> Mapping {
    suggest(table(p), 0).unwrap().mapping
}

fn import(conn: &mut Connection, p: &Pending, acc: &str) -> Imported {
    let m = mapping(p);
    commit(conn, p, Some(&m), &to(acc), false).unwrap()
}

const BANK: &str = "Account: Checking ****1234\nExported 2024-02-01\n\nDate,Description,Amount,Balance
01/05/2024,COFFEE SHOP,-4.50,995.50
01/05/2024,COFFEE SHOP,-4.50,991.00
01/16/2024,\"PAYROLL, ACME\",\"1,500.00\",2491.00
01/07/2024,=cmd|' /C calc'!A0,-1.00,2490.00
TOTAL,,,
";

#[test]
fn suggests_columns_after_a_preamble() {
    let p = csv(BANK);
    let s = suggest(table(&p), 0).unwrap();
    assert_eq!(s.mapping.header_row, Some(2));
    assert_eq!((s.mapping.date, s.mapping.description, s.mapping.amount), (0, 1, Some(2)));
    assert_eq!(s.date_formats, ["%m/%d/%Y"]);
    assert!(!s.mapping.decimal_comma && !s.mostly_positive);
}

#[test]
fn reimport_adds_nothing_and_overlap_adds_only_new_rows() {
    let (_d, mut conn) = test_db();
    let acc = account(&conn, "Checking", "depository");
    let p = csv(BANK);
    let pre = preview(&conn, &p, Some(&mapping(&p)), &to(&acc)).unwrap();
    assert_eq!((pre.new, pre.invalid, pre.money_in, pre.money_out), (4, 1, 150_000, 1000));
    let first = import(&mut conn, &p, &acc);
    assert_eq!((first.report.added, first.invalid), (4, 1), "both identical coffees are kept");

    let again = import(&mut conn, &p, &acc);
    assert_eq!((again.report.added, again.report.duplicates), (0, 4));

    let overlap = csv("Date,Description,Amount\n01/07/2024,=cmd|' /C calc'!A0,-1.00\n01/08/2024,GROCER,-20.00\n");
    let r = import(&mut conn, &overlap, &acc);
    assert_eq!((r.report.added, r.report.duplicates), (1, 1));

    let stored: String = conn.query_row("SELECT description FROM txn WHERE amount = -100", [], |r| r.get(0)).unwrap();
    assert_eq!(stored, "=cmd|' /C calc'!A0", "cell text is stored verbatim, never evaluated");
}

#[test]
fn the_same_rows_go_into_two_accounts() {
    let (_d, mut conn) = test_db();
    let a = account(&conn, "Card A", "credit");
    let b = account(&conn, "Card B", "credit");
    let p = csv("Date,Description,Amount\n2024-03-01,NETFLIX,-15.49\n");
    assert_eq!(import(&mut conn, &p, &a).report.added, 1);
    assert_eq!(import(&mut conn, &p, &b).report.added, 1);
}

#[test]
fn likely_duplicates_of_bank_rows_are_skipped_unless_included() {
    let (_d, mut conn) = test_db();
    let acc = account(&conn, "Checking", "depository");
    let bank = IngestBatch {
        source: "plaid".into(),
        accounts_are_internal: true,
        added: vec![IngestTxn {
            provider_id: "p1".into(),
            account_provider_id: acc.clone(),
            date: "2024-01-05".into(),
            amount: -2000,
            currency: "USD".into(),
            description: "SQ *BAKERY 1234".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    ingest::apply(&mut conn, &bank).unwrap();
    // The file dates it a day later and words it differently; a second, real $20 purchase is new.
    let p = csv("Date,Description,Amount\n2024-01-06,Bakery,-20.00\n2024-01-06,Bakery,-20.00\n");
    let m = mapping(&p);
    let pre = preview(&conn, &p, Some(&m), &to(&acc)).unwrap();
    assert_eq!((pre.new, pre.likely), (1, 1), "one existing row explains only one file row");
    let r = commit(&mut conn, &p, Some(&m), &to(&acc), false).unwrap();
    assert_eq!((r.report.added, r.likely_skipped), (1, 1));
    // Importing again: the row added last time is an exact duplicate, not a likely one.
    let r = commit(&mut conn, &p, Some(&m), &to(&acc), true).unwrap();
    assert_eq!((r.report.added, r.report.duplicates, r.likely_skipped), (1, 1, 0));
}

#[test]
fn split_columns_decimal_comma_and_ambiguous_dates() {
    let p = csv("Datum;Omschrijving;Debit;Credit\n03/04/2024;Huur;850,00;\n05/04/2024;Salaris;;2.100,50\n");
    let s = suggest(table(&p), 0).unwrap();
    assert!(s.mapping.decimal_comma);
    assert_eq!((s.mapping.debit, s.mapping.credit, s.mapping.amount), (Some(2), Some(3), None));
    assert!(
        s.date_formats.contains(&"%m/%d/%Y".into()) && s.date_formats.contains(&"%d/%m/%Y".into()),
        "03/04 is ambiguous: the user chooses"
    );
    let (_d, conn) = test_db();
    let acc = account(&conn, "Bank", "depository");
    let mut m = s.mapping;
    m.date_format = "%d/%m/%Y".into();
    let pre = preview(&conn, &p, Some(&m), &to(&acc)).unwrap();
    assert_eq!((pre.from.as_deref(), pre.money_out, pre.money_in), (Some("2024-04-03"), 85_000, 210_050));
}

#[test]
fn amounts_in_bank_styles() {
    for (s, v) in [
        ("$1,234.56", 123_456),
        ("(12.34)", -1234),
        ("12.34-", -1234),
        ("-€5", -500),
        ("12.34 CR", 1234),
        ("7.10 DR", -710),
        ("USD -3", -300),
    ] {
        assert_eq!(parse_amount(s, false, 2), Some(v), "{s}");
    }
    assert_eq!(parse_amount("1.234,56", true, 2), Some(123_456));
    for s in ["", "N/A", "1-2", "(5"] {
        assert_eq!(parse_amount(s, false, 2), None, "{s}");
    }
}

#[test]
fn encodings_and_limits() {
    let bom = [&[0xEF, 0xBB, 0xBF][..], b"Date,Description,Amount\n2024-01-01,Caf\xc3\xa9,-1\n"].concat();
    assert_eq!(table(&parse("a.csv", &bom).unwrap()).rows[0][0], "Date", "BOM stripped");
    let latin1 = b"Date,Description,Amount\n2024-01-01,Caf\xe9,-1\n";
    assert_eq!(table(&parse("a.csv", latin1).unwrap()).rows[1][1], "Caf\u{e9}");
    let wide = format!("{}\n", vec!["x"; MAX_COLS + 1].join(","));
    assert!(parse("a.csv", wide.as_bytes()).is_err());
    let tall = "2024-01-01,a,1\n".repeat(MAX_ROWS + 2);
    assert!(parse("a.csv", tall.as_bytes()).is_err());
    let long = format!("Date,Description,Amount\n2024-01-01,{},-1\n", "A".repeat(100_000));
    assert_eq!(table(&parse("a.csv", long.as_bytes()).unwrap()).rows[1][1].len(), MAX_CELL);
    assert!(parse("a.csv", b"").is_err());
    assert!(parse("a.xls", b"anything").is_err(), "old Excel formats are refused with advice");
}

#[test]
fn json_lists() {
    let p = parse("t.json", br#"{"transactions":[{"date":"2024-01-02","name":"Shop","amount":-12.5,"note":null}]}"#).unwrap();
    let t = table(&p);
    // Keys come out sorted (serde_json without preserve_order); the user maps them by name anyway.
    assert_eq!(t.rows[0], ["amount", "date", "name", "note"]);
    assert_eq!(t.rows[1], ["-12.5", "2024-01-02", "Shop", ""]);
    assert!(parse("t.json", b"{\"a\": 1}").is_err());
}

fn xlsx_bytes(sheet: &str) -> Vec<u8> {
    let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let o = zip::write::SimpleFileOptions::default();
    let files = [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
        ),
        (
            "xl/workbook.xml",
            r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="Activity" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#,
        ),
        (
            "xl/styles.xml",
            r#"<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>"#,
        ),
        ("xl/worksheets/sheet1.xml", sheet),
    ];
    for (name, body) in files {
        z.start_file(name, o).unwrap();
        z.write_all(body.as_bytes()).unwrap();
    }
    z.finish().unwrap().into_inner()
}

#[test]
fn xlsx_dates_numbers_and_a_huge_declared_range() {
    // 1904 date system: serial 43832 = 2024-01-03. A cell at the very last row and column costs nothing.
    let sheet = r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:XFD1048576"/><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Payee</t></is></c><c r="C1" t="inlineStr"><is><t>Amount</t></is></c></row>
<row r="2"><c r="A2" s="1"><v>43832</v></c><c r="B2" t="inlineStr"><is><t>=HYPERLINK("http://x")</t></is></c><c r="C2"><v>-12.34</v></c></row>
<row r="1048576"><c r="XFD1048576" t="inlineStr"><is><t>far away</t></is></c></row>
</sheetData></worksheet>"#;
    let p = parse("book.xlsx", &xlsx_bytes(sheet)).unwrap();
    let t = table(&p);
    assert_eq!(t.name, "Activity");
    assert_eq!(t.rows, [vec!["Date", "Payee", "Amount"], vec!["2024-01-03", "=HYPERLINK(\"http://x\")", "-12.34"]]);
    let (_d, mut conn) = test_db();
    let acc = account(&conn, "Card", "credit");
    assert_eq!(import(&mut conn, &p, &acc).report.added, 1);
    // The same statement as CSV is the same set of transactions.
    let as_csv = csv("Date,Payee,Amount\n2024-01-03,\"=HYPERLINK(\"\"http://x\"\")\",-12.34\n");
    assert_eq!(import(&mut conn, &as_csv, &acc).report.duplicates, 1);
}

#[test]
fn zip_bombs_are_refused() {
    let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
    z.start_file("xl/worksheets/sheet1.xml", zip::write::SimpleFileOptions::default().large_file(true)).unwrap();
    let zeros = vec![0u8; 1 << 20];
    for _ in 0..(MAX_UNZIPPED >> 20) + 1 {
        z.write_all(&zeros).unwrap();
    }
    let bytes = z.finish().unwrap().into_inner();
    assert!(bytes.len() < 1 << 20, "{} bytes", bytes.len());
    let e = parse("bomb.xlsx", &bytes).unwrap_err().to_string();
    assert!(e.contains("128 MB"), "{e}");
}

#[test]
fn ofx_import_keys_on_fitid_and_sets_manual_balances_only() {
    let (_d, mut conn) = test_db();
    let manual = account(&conn, "Checking", "depository");
    let ofx = "<OFX><STMTRS><CURDEF>USD<BANKACCTFROM><ACCTID>1</BANKACCTFROM>
<STMTTRN><DTPOSTED>20240105<TRNAMT>-12.34<FITID>A1<NAME>AT&amp;T<MEMO>BILL</STMTTRN>
<LEDGERBAL><BALAMT>500.00<DTASOF>20240131</LEDGERBAL></STMTRS></OFX>";
    let p = parse("x.qfx", ofx.as_bytes()).unwrap();
    let r = commit(&mut conn, &p, None, &to(&manual), false).unwrap();
    assert_eq!(r.report.added, 1);
    let desc: String = conn.query_row("SELECT description FROM txn", [], |r| r.get(0)).unwrap();
    assert_eq!(desc, "AT&T BILL");
    let snap = |conn: &Connection| -> Option<i64> {
        conn.query_row("SELECT balance FROM balance_snapshot WHERE date = '2024-01-31'", [], |r| r.get(0)).optional().unwrap()
    };
    assert_eq!(snap(&conn), Some(50_000), "the statement's closing balance is recorded on its date");
    assert_eq!(commit(&mut conn, &p, None, &to(&manual), false).unwrap().report.duplicates, 1);

    conn.execute("UPDATE account SET source = 'plaid', balance_current = 777 WHERE id = ?1", [&manual]).unwrap();
    conn.execute("DELETE FROM balance_snapshot", []).unwrap();
    conn.execute("DELETE FROM txn", []).unwrap();
    conn.execute("DELETE FROM txn_raw", []).unwrap();
    commit(&mut conn, &p, None, &to(&manual), false).unwrap();
    let bal: i64 = conn.query_row("SELECT balance_current FROM account", [], |r| r.get(0)).unwrap();
    assert_eq!((bal, snap(&conn)), (777, None), "a bank-fed balance is never overwritten by a file");
}

#[test]
fn new_account_is_created_with_its_rows() {
    let (_d, mut conn) = test_db();
    let p = csv("Date,Description,Amount\n2024-01-01,A,-1\n");
    let m = mapping(&p);
    let t = vec![Target {
        account_id: None,
        new_account: Some(NewAccount { name: "Old card".into(), kind: "credit".into(), ..Default::default() }),
    }];
    let r = commit(&mut conn, &p, Some(&m), &t, false).unwrap();
    assert_eq!((r.report.added, r.accounts.len()), (1, 1));
    // A skipped target imports nothing.
    let r = commit(&mut conn, &p, Some(&m), &[Target::default()], false).unwrap();
    assert_eq!(r.report.added, 0);
}
