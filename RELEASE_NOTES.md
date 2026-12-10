A fix for connecting banks. If Plaid's page doesn't open in your browser, the waiting window now has
**Open again** and **Copy link** (paste the link into your browser), and it no longer says the page
opened when the app can't know that. See the [CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

**Which file?** Windows: `…_x64-setup.exe` (or `…_arm64-setup.exe`). macOS: `…_universal.dmg`.
Linux: the `.AppImage`, or the `.deb`, `.rpm`, Arch `.pkg.tar.zst` or `.flatpak` for your system.
The AppImage, Windows and macOS versions offer this update in the app; for the `.deb`, `.rpm`, Arch
and Flatpak packages, install the new file over the old one.

**Before you run it:** check the download against the signed `SHA256SUMS` file (instructions in the
README). The installers aren't signed with OS code-signing certificates, so Windows SmartScreen and
macOS Gatekeeper will warn the first time.

**Not yet verified:** a live Plaid connection, Touch ID / Windows Hello on real hardware, and the
Windows, macOS, ARM and Flatpak builds beyond the automated build. Please report problems in the
issue tracker, and security problems privately (see SECURITY.md).
