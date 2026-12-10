#!/bin/sh
# Rehearses an update on Linux with a throwaway signing key and a local server (no network):
# a signed update installs; a tampered file, a signature from another version and an older
# version are refused. The key is made for this run and deleted with it; it is not the release key.
# Needs: Xvfb, python3, `npm ci`.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/simple-budget-rehearsal.XXXXXX")
server= xvfb=
trap '[ -z "$server" ] || kill "$server"; [ -z "$xvfb" ] || kill "$xvfb"; rm -rf "$tmp"' EXIT
mkdir "$tmp/www"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=throwaway
npx tauri signer generate --ci -p "$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" -w "$tmp/throwaway.key" >/dev/null
cp /bin/true "$tmp/www/new.AppImage"      # any ELF file stands in for the new AppImage
printf 'x' | cat "$tmp/www/new.AppImage" - > "$tmp/www/tampered.AppImage"
npx tauri signer sign -f "$tmp/throwaway.key" --app-version 0.1.0 "$tmp/www/new.AppImage" >/dev/null
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
python3 - "$tmp/www" "$port" <<'PY'
import json, sys
www, port = sys.argv[1], sys.argv[2]
sig = open(f"{www}/new.AppImage.sig").read()
def feed(name, version, file):
    plat = {"linux-x86_64": {"url": f"http://127.0.0.1:{port}/{file}", "signature": sig}}
    json.dump({"version": version, "notes": "Rehearsal", "pub_date": "2026-01-01T00:00:00Z", "platforms": plat}, open(f"{www}/{name}.json", "w"))
feed("install", "0.1.0", "new.AppImage")
feed("reject-tamper", "0.1.0", "tampered.AppImage")
feed("reject-replay", "0.2.0", "new.AppImage")   # signed for 0.1.0, announced as 0.2.0
feed("no-downgrade", "0.0.8", "new.AppImage")
PY
python3 -m http.server --bind 127.0.0.1 --directory "$tmp/www" "$port" >/dev/null 2>&1 &
server=$!
Xvfb -displayfd 3 -screen 0 800x600x24 -nolisten tcp 3> "$tmp/display" 2>/dev/null &
xvfb=$!
cargo build -q -p simple-budget --example update_rehearsal
while [ ! -s "$tmp/display" ]; do sleep 0.2; done
pubkey=$(cat "$tmp/throwaway.key.pub")
status=0
for mode in install reject-tamper reject-replay no-downgrade; do
  printf 'old' > "$tmp/installed.AppImage"
  env -u WAYLAND_DISPLAY DISPLAY=":$(cat "$tmp/display")" HOME="$tmp" GDK_BACKEND=x11 \
    target/debug/examples/update_rehearsal "$mode" "http://127.0.0.1:$port/$mode.json" "$tmp/installed.AppImage" "$pubkey" || status=1
  if [ "$mode" = install ]; then
    cmp -s "$tmp/installed.AppImage" "$tmp/www/new.AppImage" && echo "install: the installed file is now the signed update" || { echo "install: FAILED, file not replaced"; status=1; }
  else
    [ "$(cat "$tmp/installed.AppImage")" = old ] || { echo "$mode: FAILED, the installed file changed"; status=1; }
  fi
done
exit $status
