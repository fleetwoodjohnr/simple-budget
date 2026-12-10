//! Its own process, so the connections below race SQLite's first start-up: every one of them must
//! have `sqlcipher_export`, which backups need. Opening them directly, about 1 run in 40 had a
//! connection without it (1 in 200 even with SQLITE_EXTRA_INIT_MUTEXED); `db::connect` waits.
//! Reported upstream: https://github.com/sqlcipher/sqlcipher/issues/642

use std::sync::{Arc, Barrier};

#[test]
fn every_connection_opened_during_start_up_can_export() {
    // Staggered starts: the gap only catches a connection that arrives just after start-up began.
    let n = 64;
    let gate = Arc::new(Barrier::new(n));
    let threads: Vec<_> = (0..n)
        .map(|i| {
            let gate = gate.clone();
            std::thread::spawn(move || {
                gate.wait();
                std::thread::sleep(std::time::Duration::from_micros(i as u64 * 15));
                let c = simple_budget_core::db::connect(None).unwrap();
                c.query_row("SELECT count(*) FROM pragma_function_list WHERE name = 'sqlcipher_export'", [], |r| r.get::<_, i64>(0))
                    .unwrap()
            })
        })
        .collect();
    let missing = threads.into_iter().map(|t| t.join().unwrap()).filter(|&found| found == 0).count();
    assert_eq!(missing, 0, "{missing} of {n} connections can't run sqlcipher_export");
}

#[test]
fn built_with_mutexed_start_up() {
    let c = simple_budget_core::db::connect(None).unwrap();
    let mut st = c.prepare("PRAGMA compile_options").unwrap();
    let opts: Vec<String> = st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(opts.iter().any(|o| o == "EXTRA_INIT_MUTEXED=sqlcipher_extra_init"), "{opts:?}");
}
