The first release of **Simple Budget**: private, local-first personal finance for Linux, Windows and
macOS. Your data stays in an encrypted database on your computer, and bank sync uses your own Plaid
keys. See the [README](https://github.com/fleetwoodjohnr/simple-budget#readme) for what it does.

**Which file?** Windows: `…_x64-setup.exe` (or `…_arm64-setup.exe`). macOS: `…_universal.dmg`.
Linux: the `.AppImage`, or the `.deb`, `.rpm`, Arch `.pkg.tar.zst` or `.flatpak` for your system.

**Before you run it:** check the download against the signed `SHA256SUMS` file (instructions in the
README). The installers aren't signed with OS code-signing certificates, so Windows SmartScreen and
macOS Gatekeeper will warn the first time.

**Not yet verified:** a live Plaid connection, Touch ID / Windows Hello on real hardware, and the
Windows, macOS, ARM and Flatpak builds beyond this automated build. Please report problems in the
issue tracker, and security problems privately (see SECURITY.md).
