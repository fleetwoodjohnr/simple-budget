Simple Viz and Simple Budget now work together live. See the
[CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

* **Dashboards from Simple Viz.** Publish a dashboard from Simple Viz 0.4.0 and it shows under
  Dashboards (or instead of the Overview dashboard), drawn here with your data as it changes, with
  its filters, cross-filtering and pages, also with Simple Viz closed. It keeps its history, and
  **Edit in Simple Viz** opens it there. A `.simpleviz` file shares one without any of your data.
* **Open in Simple Viz** makes a Simple Viz copy of one of your own dashboards, saying first what
  doesn't carry over.
* **Pending transactions** keep your edits when they post, also when the bank posts them in a later
  sync, and canceled holds stay on record. Settings → Pending transactions has the choices.
* **`.svisual` files are retired.** Charts already shared that way keep working and say what
  replaces them; no new ones can be made.
* Only one Simple Budget runs at a time. Opening a `.simpleviz` file while it runs brings it forward.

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
