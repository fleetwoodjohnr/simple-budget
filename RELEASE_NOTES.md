See where your cash goes, and watch your investments with live charts. See the
[CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

* **Where your cash went**: a Sankey chart on Cash Flow and the Overview.
* **Charts around live prices** on Investments, and one for what each investment account holds.
* **Finnhub fix:** a symbol your plan doesn't cover no longer stops all live prices, and a rejected
  key says to use the API Key, not the Secret.

This version updates the database, so 0.4.x can't open it afterwards (a copy from before the update is
kept in the profile's `backups` folder).

**Which file?** Windows: `…_x64-setup.exe` (or `…_arm64-setup.exe`). macOS: `…_universal.dmg`.
Linux: the `.AppImage`, or the `.deb`, `.rpm` or Arch `.pkg.tar.zst` for your system. To install a
package by hand: `sudo dnf install ./<file>.rpm`, or `sudo apt install ./<file>.deb`.

**Before you run it:** check the download against the signed `SHA256SUMS` file (instructions in the
README). The installers aren't signed with OS code-signing certificates, so Windows SmartScreen and
macOS Gatekeeper will warn the first time.

**Not yet verified:** a live Plaid connection and live Finnhub prices (both tested against recorded
replies), Touch ID / Windows Hello on real hardware, and the Windows, macOS and ARM builds
beyond the automated build. Please report problems in the issue tracker, and security problems
privately (see SECURITY.md).
