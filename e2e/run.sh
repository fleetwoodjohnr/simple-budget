#!/bin/sh
# Drives the real desktop app through tauri-driver in a virtual X display, with a throwaway home
# and a private D-Bus session (so no system keychain: the app must require a password, and the
# test never touches your real keychain or data).
#   e2e/run.sh
#   E2E_APP=path/to/simple-budget e2e/run.sh    test a binary that's already built
#   E2E_PERF=1 e2e/run.sh    timings on an optimized build with a ~100k-transaction demo (e2e/perf.py)
#   E2E_X11_SHOTS=1 e2e/run.sh    screenshots of the X screen (ImageMagick) instead of through WebDriver
# Needs: tauri-driver (cargo install tauri-driver), WebKitWebDriver, Xvfb, dbus-run-session, python3, `npm ci`.
set -eu
cd "$(dirname "$0")/.."
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME
fix=$(mktemp -d "${TMPDIR:-/tmp}/simple-budget-e2e.XXXXXX")
mkdir -p "$fix/home" "$fix/saved" "$fix/apps"
# A stand-in Simple Viz: the app finds only this folder (debug builds), so no installed app ever starts.
printf '#!/bin/sh\nprintf "%%s\\n" "$@" > "%s/apps/simple-viz.args"\n' "$fix" > "$fix/apps/simple-viz"
chmod +x "$fix/apps/simple-viz"
if [ -n "${E2E_APP:-}" ]; then   # an already built binary, e.g. a release build (with E2E_PERF, its timings)
  app=$E2E_APP script=${E2E_SCRIPT:-e2e/smoke.py} scale=1
  [ -n "${E2E_PERF:-}" ] && script=${E2E_SCRIPT:-e2e/perf.py} scale=120
elif [ -n "${E2E_PERF:-}" ]; then
  npx tauri build --no-bundle >/dev/null
  app=target/release/simple-budget script=${E2E_SCRIPT:-e2e/perf.py} scale=120
else
  npx tauri build --debug --no-bundle >/dev/null
  app=target/debug/simple-budget script=e2e/smoke.py scale=1
fi
Xvfb -displayfd 3 -screen 0 1400x1000x24 -nolisten tcp 3> "$fix/display" 2>/dev/null &
xvfb=$!
driver=
trap '[ -z "$driver" ] || kill -TERM "-$driver" || true; kill "$xvfb" || true' EXIT
while [ ! -s "$fix/display" ]; do sleep 0.2; done
# Its own runtime folder: otherwise the private bus's document portal mounts over the desktop's at
# /run/user/<uid>/doc (WebKit's sandbox asks for it), and the desktop's portal can exit.
mkdir -m 700 "$fix/run"
env -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$fix/run" DISPLAY=":$(cat "$fix/display")" HOME="$fix/home" SIMPLE_BUDGET_HOME="$fix/home/sb" SIMPLE_SUITE_DIR="$fix/suite" SIMPLE_BUDGET_E2E_PICK="$PWD/e2e/bank.csv" SIMPLE_BUDGET_E2E_VISUAL="$PWD/tests/fixtures/svisual/ok-viz-published.svisual" SIMPLE_BUDGET_E2E_SAVE="$fix/saved" SIMPLE_BUDGET_E2E_APPS="$fix/apps" SIMPLE_BUDGET_DEMO_SCALE="$scale" GDK_BACKEND=x11 \
  WEBKIT_DISABLE_COMPOSITING_MODE=1 setsid dbus-run-session -- tauri-driver --port 4444 > "$fix/driver.log" 2>&1 &
driver=$!
sleep 3
status=0
x11=; [ -z "${E2E_X11_SHOTS:-}" ] || x11=":$(cat "$fix/display")"
E2E_X11_SHOTS=$x11 python3 "$script" "$app" "$fix/shots" "$fix/saved" || status=$?
if [ "$status" -ne 0 ]; then
  # Which side went away when a session drops: the app, the web process or the WebDriver.
  echo "--- processes still running ---"
  ps -o pid,stat,etime,comm -g "$driver" 2>/dev/null || true
  echo "--- last lines of $fix/driver.log ---"
  grep -v MESA "$fix/driver.log" | tail -n 40 || true
fi
echo "Screenshots: $fix/shots"
exit $status
