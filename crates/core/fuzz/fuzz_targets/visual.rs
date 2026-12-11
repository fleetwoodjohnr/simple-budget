//! Simple Visual files (docs/SIMPLE_VISUAL_FORMAT.md): refused or accepted, never a panic; and
//! anything accepted is written back as a file that is accepted again, unchanged.
#![no_main]
use libfuzzer_sys::fuzz_target;
use simple_budget_core::visual;

fuzz_target!(|data: &[u8]| {
    if let Ok(v) = visual::parse(data) {
        let again = visual::parse(&serde_json::to_vec(&v).unwrap()).expect("a file we accepted, written back, is accepted");
        assert_eq!(v, again);
    }
});
