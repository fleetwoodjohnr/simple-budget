# Contributing

Bug reports and pull requests are welcome. For security problems, follow [SECURITY.md](SECURITY.md)
instead of opening an issue.

* **Never include real financial data or credentials** in issues, pull requests, tests, screenshots or
  logs. Use the demo profile or Plaid Sandbox. Tests must not need network access or keys; live
  Plaid tests are `#[ignore]` and read keys from the environment.
* Read [ARCHITECTURE.md](ARCHITECTURE.md) and, for anything that changes a total,
  [docs/CALCULATIONS.md](docs/CALCULATIONS.md). Money is integer cents everywhere; a change to how
  something is counted needs a test and a note in CALCULATIONS.md.
* A new backend command goes in `COMMANDS` in `src-tauri/build.rs`, in `generate_handler!` in
  `src-tauri/src/main.rs`, and in `src/lib/ipc.ts`. Its result must never contain a secret.
* Before opening a pull request, run the checks in [DEVELOPMENT.md](DEVELOPMENT.md): `cargo fmt`,
  Clippy with `-D warnings`, `cargo test`, `npm test`, `npm run build` and, for UI changes,
  `e2e/run.sh`.
* New dependencies need a reason: prefer the standard library and what's already in the tree.
* Unless you say otherwise, contributions are dual-licensed under MIT or Apache-2.0, like the project.
