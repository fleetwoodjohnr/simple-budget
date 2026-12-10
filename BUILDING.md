# Building and releasing

For day-to-day development (layout, checks, end-to-end tests) see [DEVELOPMENT.md](DEVELOPMENT.md).

## Prerequisites

* Rust (stable, at least 1.90) and Node.js 24 with npm.
* **Linux:** the WebKitGTK 4.1 and GTK 3 development packages (see Tauri's
  [Linux prerequisites](https://v2.tauri.app/start/prerequisites/)), plus `rpm` to build rpms.
* **Windows:** Visual Studio Build Tools (C++), WebView2 (included in Windows 11), and Perl for the
  OpenSSL build (GitHub's runners have Strawberry Perl).
* **macOS:** Xcode command line tools.

## Build

```sh
npm ci
npm run tauri dev                       # run from source
npm run tauri build                     # installers for this system, in target/release/bundle
npm run tauri build -- --bundles deb    # one kind only
```

Local builds don't include the updater: it's added only by the release workflow (below), which
holds the signing key.

### SQLCipher and OpenSSL

The database uses SQLCipher compiled into the app (`rusqlite` feature
`bundled-sqlcipher-vendored-openssl`), with OpenSSL built from source so encryption is identical on
every platform and doesn't depend on the system's OpenSSL. Two things follow:

* **Perl.** OpenSSL's build needs a full Perl. On Fedora, install the `perl` package: the minimal
  `perl-interpreter` lacks modules it uses, such as `FindBin`, `IPC::Cmd` and
  `ExtUtils::MM::Utils`. If you'd rather build against the system's OpenSSL while
  developing, set `OPENSSL_NO_VENDOR=1`. Releases always use the vendored build.
* **`.cargo/config.toml` sets `LIBSQLITE3_FLAGS=-DSQLITE_EXTRA_INIT_MUTEXED=sqlcipher_extra_init`.**
  SQLCipher 4.21 registers its `sqlcipher_export` function after SQLite marks itself initialized,
  so a connection opened by another thread at that moment could miss it (backups then fail with
  "no such function: sqlcipher_export"). This flag makes SQLite run SQLCipher's start-up under its
  lock; `db::connect` also opens one connection first. `crates/core/tests/sqlcipher_start.rs` checks
  both. Keep the flag if you build the core crate another way.

## Platform support

| System | Architecture | Release files | Built on | Checked so far |
|---|---|---|---|---|
| Linux | x86_64 | AppImage, deb, rpm, Arch package, Flatpak | `ubuntu-22.04` (deb/rpm/AppImage), Arch and Flatpak containers | Tests and end-to-end test on Fedora and in CI (Ubuntu 22.04); the released program checked against the live update feed |
| Linux | ARM64 | AppImage, deb, rpm | `ubuntu-22.04-arm` | Built and tested in CI; not run by a person yet |
| Windows 10/11 | x64 | NSIS installer; MSI (stable releases only) | `windows-2022` | Built and tested in CI; not run by a person yet |
| Windows 11 | ARM64 | NSIS installer | `windows-11-arm` | Built and tested in CI; not run by a person yet |
| macOS | Apple silicon and Intel (universal) | `.dmg`; `.app.tar.gz` for updates | `macos-15` | Built and tested in CI; not run by a person yet |

Linux packages need WebKitGTK 4.1; the deb and rpm declare it. The AppImage bundles most of the
rest. There is no portable Windows zip: the Tauri bundler writes the installer type into the
executable, so a copy taken from an installer build would try to update itself as that installer.
WiX (MSI) needs an all-numeric version, so beta releases ship NSIS only.

## Releasing

Releases are built, signed and published by `.github/workflows/release.yml` when a version tag is
pushed. Nothing is signed on a developer's computer. To check that everything still builds before tagging, run the
workflow by hand (Actions → Release → Run workflow, or `gh workflow run release.yml`): it builds
and packages every platform and runs the checks of the publish step (update signatures, feeds,
signed checksums, SBOMs), but publishes nothing.

### One-time setup: the release signing key

A minisign key signs every update and the `SHA256SUMS` file. The app trusts only this key, so keep
the private half offline and backed up; losing it means existing installs can't update.

1. Generate it, with a strong password:
   ```sh
   npx tauri signer generate -w ~/.config/simple-budget-dev/release.key
   ```
2. Commit the public half where the release workflow reads it:
   ```sh
   cp ~/.config/simple-budget-dev/release.key.pub src-tauri/updater.pub
   git add src-tauri/updater.pub && git commit -m "Add the release signing public key"
   ```
3. Store the private half and its password as repository secrets:
   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.config/simple-budget-dev/release.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   ```
4. Publish the minisign public key in the README, so people can check downloads:
   ```sh
   base64 -d src-tauri/updater.pub | sed -n 2p
   ```

Until `src-tauri/updater.pub` and both secrets exist, a release tag fails at
`scripts/release-config.mjs` before anything is built.

### Each release

1. Set the same version in `package.json`, `src-tauri/tauri.conf.json` and `Cargo.toml`
   (`[workspace.package]`), then `cargo update -w` and `npm install` to refresh the lockfiles.
2. Update `CHANGELOG.md`, and write the release page text in `RELEASE_NOTES.md`.
3. Commit, then tag and push:
   ```sh
   git tag v0.1.0 && git push origin v0.1.0          # stable
   git tag v0.2.0-beta.1 && git push origin v0.2.0-beta.1   # beta
   ```

`scripts/check-version.mjs` refuses tags that don't match the three files or aren't `vX.Y.Z` or
`vX.Y.Z-beta.N`. The workflow then:

1. builds every platform in the table, with tests first, and refuses a build that contains
   end-to-end test hooks;
2. builds the Arch package from the deb and the Flatpak;
3. checks every update signature (`scripts/release-manifest.mjs`), writes the update feeds
   `latest.json` (stable only) and `beta.json`, and `SHA256SUMS`, signed as `SHA256SUMS.minisig`;
4. adds CycloneDX SBOMs and a GitHub build provenance attestation;
5. publishes the release (betas as prereleases), and uploads `beta.json` to the fixed `channel-beta`
   prerelease that the app's beta channel reads. Stable releases update it too, so beta users also get
   stable versions.

The app's stable channel reads `releases/latest/download/latest.json`, so a stable release becomes
the update as soon as it's published.

### Checking a download

```sh
minisign -Vm SHA256SUMS -x SHA256SUMS.minisig -P <public key from the README>
sha256sum --ignore-missing -c SHA256SUMS
gh attestation verify <file> --repo fleetwoodjohnr/simple-budget
```

### Update rehearsal

`scripts/update-rehearsal.sh` makes a throwaway key, serves signed feeds from `127.0.0.1`, and checks
that the updater installs a correctly signed update and refuses a tampered file, a replayed older
version and a downgrade. CI runs it on Linux (it covers the AppImage path).
