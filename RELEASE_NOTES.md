Add your dashboards and charts to what you're building in Simple Viz. See the
[CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

* **Add to the project open in Simple Viz.** Dashboards → More → **Open in Simple Viz…** can now
  add the dashboard as a new page of the project you have open in Simple Viz, instead of opening a
  new one.
* **Simple Viz 0.4.1 can add your dashboards and their charts.** Its **Add from Simple Budget…**
  lists the dashboards you made here. A chart can be added with its own accounts, categories and
  dates, and added again with others, to compare two accounts side by side.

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
