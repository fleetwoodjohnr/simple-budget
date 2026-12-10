# Development

## Layout

- `crates/core` — everything that touches money or secrets: the encrypted database (SQLCipher), key
  hierarchy, ingest, categorization, transfers, recurring detection, read models (`views.rs`) and
  validated edits (`edit.rs`). Tested with `cargo test -p simple-budget-core`.
- `src-tauri` — thin IPC adapters. `build.rs` holds the command allow-list (`COMMANDS`); a command
  not listed there is rejected at the IPC boundary. `src/lib/ipc.test.ts` checks the frontend wraps
  exactly those commands.
- `src` — React UI. `src/lib/finance.ts` is the one place totals are calculated.

## Setup

```sh
npm ci
npm run tauri dev
```

Linux needs `webkit2gtk-4.1` development files. The database uses SQLCipher with OpenSSL built from
source (`bundled-sqlcipher-vendored-openssl`), which needs Perl with `FindBin` and `IPC::Cmd`. On
Fedora, where those modules aren't installed by default, either install `perl-FindBin perl-IPC-Cmd`
or build against the system OpenSSL:

```sh
OPENSSL_NO_VENDOR=1 npm run tauri dev
```

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
npm test && npm run build
e2e/run.sh   # the real app under Xvfb via tauri-driver, with a throwaway home and D-Bus session
```

`e2e/run.sh` needs `tauri-driver` (`cargo install tauri-driver`), `WebKitWebDriver`, `Xvfb` and
`dbus-run-session`. It never touches your real data or keychain.

## Versions

The `@tauri-apps/api` npm package must match the `tauri` crate's minor version (the CLI refuses to
build otherwise). The crate is resolved for `rust-version` 1.90, so bump both together.
