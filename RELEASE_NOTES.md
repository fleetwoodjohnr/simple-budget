The `.deb` and `.rpm` packages now update themselves, like the AppImage, Windows and macOS versions.
See the [CHANGELOG](https://github.com/fleetwoodjohnr/simple-budget/blob/main/CHANGELOG.md).

* **Updates for system packages.** Settings → Updates → **Install** downloads the new package, checks
  its signature, and your package manager installs it after asking for your password. Simple Budget
  then restarts. **Coming from 0.2.0 or earlier, install this version by hand once**: older copies
  can't install packages themselves.
* There is no Flatpak package any more.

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
