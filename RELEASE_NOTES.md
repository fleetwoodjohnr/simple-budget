Charts shared with Simple Viz, pending transactions you can see, balances that refresh, dashboard
filters that apply to every tile, and live stock prices. See the [CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

* **Simple Viz, both ways.** Edit a dashboard → **From Simple Viz** shows a chart Simple Viz
  published, and a tile's menu → **Publish for Simple Viz** keeps a chart file Simple Viz can show.
  Needs Simple Viz 0.3.0. A published file isn't encrypted: keep it somewhere private.
* **Pending transactions:** a Pending filter on Transactions, pending totals on Accounts, and a Status
  column on the Overview. An Overview you already have gets the column with **Reset to the standard
  layout**.
* **Refresh** now updates the balance of every account, including investment and trust accounts.
* **Dashboard filters:** filtering to an account now changes every tile, net worth and cash included.
* **Live stock prices** on Investments: add your own free Finnhub key in Settings → Connections. Only
  the ticker symbols you hold are sent to Finnhub.

**Security review in this release.** Fixed: the automatic-backup folder could be named by the app
window instead of only by the folder dialog; private file writes followed a link planted at their
temporary file's name. Added: fuzzing of the importers and the chart-file reader, and threat-model
entries for shared chart files and the stock-price service. No dependency has a known vulnerability.

**Which file?** Windows: `…_x64-setup.exe` (or `…_arm64-setup.exe`). macOS: `…_universal.dmg`.
Linux: the `.AppImage`, or the `.deb`, `.rpm`, Arch `.pkg.tar.zst` or `.flatpak` for your system.
The AppImage, Windows and macOS versions offer this update in the app; for the `.deb`, `.rpm`, Arch
and Flatpak packages, install the new file over the old one.

**Before you run it:** check the download against the signed `SHA256SUMS` file (instructions in the
README). The installers aren't signed with OS code-signing certificates, so Windows SmartScreen and
macOS Gatekeeper will warn the first time.

**Not yet verified:** a live Plaid connection and live Finnhub prices (both tested against recorded
replies), Touch ID / Windows Hello on real hardware, and the Windows, macOS, ARM and Flatpak builds
beyond the automated build. Please report problems in the issue tracker, and security problems
privately (see SECURITY.md).
