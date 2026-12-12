//! The Simple Suite link's frames (docs/SIMPLE_SUITE_LINK.md): the length prefix, the request decoder and its
//! argument readers, and the check on tables before they leave. A bad frame must be an error, never a panic.
#![no_main]
use libfuzzer_sys::fuzz_target;
use simple_budget_core::suite;

fuzz_target!(|data: &[u8]| {
    if let Some(prefix) = data.get(..4) {
        let _ = suite::frame_len(prefix.try_into().unwrap());
    }
    if let Ok(r) = suite::decode(data) {
        let _ = suite::arg_str(&r.args, "dataset", 60);
        let _ = suite::arg_u64(&r.args, "offset", 0, 100_000_000);
        let _ = suite::encode(&serde_json::Value::Object(r.args.clone()));
    }
    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(data) {
        let _ = suite::check_table(&v);
    }
});
