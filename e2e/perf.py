"""Timings in the real app (optimized build) with a ~100k-transaction demo. Prints what it measured."""
import json
import os, sys, time
from wd import Session, ENTER

app, shots = sys.argv[1], sys.argv[2]
s = Session(app, shots)
PW = "correct horse battery"
out = []


def timed(label, f):
    t = time.monotonic()
    r = f()
    out.append(f"{label}: {time.monotonic() - t:.1f} s")
    return r


try:
    s.wait("//h1[contains(.,'Welcome to Simple Budget')]")
    s.click("//button[contains(.,'Explore with demo data')]")
    s.wait("//input[@type='password'] | //label[contains(.,'Require an app password')]")
    if not s.els("//input[@type='password']"):
        s.click("//label[contains(.,'Require an app password')]/input")
    s.type_into("(//input[@type='password'])[1]", PW)
    s.type_into("(//input[@type='password'])[2]", PW)
    s.click("//button[@type='submit' and contains(.,'Create')]")
    timed("create the demo profile (generate and import 24 months)", lambda: s.wait("//*[contains(.,'Save your recovery code')]", 600))
    s.click("//label[contains(.,'I saved the recovery code')]/input")
    s.click("//button[.='Done']")
    timed("load everything and draw the Overview", lambda: s.wait("//section[@aria-label='Spending this month']//p[starts-with(.,'$')]", 300))
    s.shot("perf-01-overview")

    s.click("//nav//button[contains(.,'Transactions')]")
    timed("open Transactions", lambda: s.wait("//div[@role='row'][1]//input[@type='checkbox']", 120))
    count = s.text("//span[contains(.,' transactions')]")
    out.insert(0, f"transactions: {count}")
    s.shot("perf-02-transactions")
    s.type_into("//input[@type='search' or contains(@placeholder,'Search')]", "coffee")
    timed("search 'coffee'", lambda: s.wait("//span[contains(.,' transactions') and not(contains(.,'" + count.split()[0] + "'))]", 120))

    s.click("(//div[@role='row'])[1]/span[2]")
    s.wait("//aside[@aria-label='Transaction details']")
    v0 = s.js("return document.querySelector('[data-version]').dataset.version")
    s.js("const el = document.querySelector('aside select[aria-label=\"Category\"]'); const o = [...el.options].find(o => o.text === 'Groceries' && o.value !== el.value) || [...el.options].find(o => o.value && o.value !== el.value); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, o.value); el.dispatchEvent(new Event('change', { bubbles: true }))")
    t = time.monotonic()
    # Saving reloads every table the window holds; the shell's data-version changes once that's done.
    deadline = t + 120
    while time.monotonic() < deadline and s.js("return document.querySelector('[data-version]').dataset.version") == v0:
        time.sleep(0.02)
    out.append(f"change one category (save, reload everything, redraw): {time.monotonic() - t:.2f} s")

    s.click("//nav//button[contains(.,'Reports')]")
    timed("open Reports (spending report)", lambda: s.wait("//section//canvas", 120))
    s.click("//nav//button[contains(.,'Cash Flow')]")
    timed("open Cash Flow", lambda: s.wait("//*[.='Projected cash']/ancestor::section//canvas", 120))
    s.click("//nav//button[contains(.,'Overview')]")
    timed("back to the Overview", lambda: s.wait("//section[@aria-label='Spending this month']//p[starts-with(.,'$')]", 120))

    s.click("//button[@aria-label='Lock']")
    s.wait("//h1[contains(.,'Simple Budget is locked')]")
    s.type_into("//input[@type='password']", PW)
    s.keys(ENTER)
    timed("unlock to the Overview (password, open, load, draw)", lambda: s.wait("//section[@aria-label='Spending this month']//p[starts-with(.,'$')]", 300))

    # A dashboard from Simple Viz, drawn by DuckDB-WASM in the window: a total, spending by category and by month.
    def chart(cid, kind, x):
        return {"id": cid, "name": cid, "dataset": "transactions", "type": kind, "enc": {"x": x, "y": [{"field": "spending", "agg": "sum"}], "detail": [], "tooltip": []}, "filters": [], "options": {}, "updatedAt": 1}
    pkg = {"format": "simple-viz-dashboard", "schemaVersion": 1, "id": "perf-dashboard-1", "revision": 1, "name": "Perf", "createdAt": 1, "updatedAt": 1,
           "app": {"name": "Simple Viz", "version": "0.4.0"}, "engine": {"version": "1.0.0", "requires": "1.0.0"}, "home": "d1",
           "dashboards": [{"id": "d1", "name": "Perf", "size": {"mode": "fit", "w": 1200, "h": 640}, "actions": [{"id": "a1", "kind": "filter", "source": "*", "target": "*"}], "updatedAt": 1, "items": [
               {"id": "i1", "kind": "chart", "chartId": "total", "x": 0, "y": 0, "w": 400, "h": 200},
               {"id": "i2", "kind": "chart", "chartId": "by_category", "x": 400, "y": 0, "w": 800, "h": 300},
               {"id": "i3", "kind": "chart", "chartId": "by_month", "x": 0, "y": 300, "w": 1200, "h": 300}]}],
           "charts": [chart("total", "kpi", []), chart("by_category", "bar", [{"field": "category"}]), chart("by_month", "line", [{"field": "date", "grain": "month"}])],
           "calcs": [], "params": [], "hierarchies": [], "datasets": [], "models": [], "maps": [],
           "requires": {"source": "simple-budget", "tables": [{"name": "transactions", "columns": [{"name": "spending", "type": "DECIMAL(18,2)"}]}]}}
    s.js_async("const done = arguments[arguments.length - 1]; window.__TAURI_INTERNALS__.invoke('viz_save', {body: arguments[0], base: null}).then(done, (e) => done(String(e)))", json.dumps(pkg))
    pick = "const el = document.querySelector('select[aria-label=Dashboard]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, 'viz:perf-dashboard-1'); el.dispatchEvent(new Event('change', {bubbles: true}))"
    drawn = lambda: s.wait("//*[@data-testid='kpi-value' and @data-value]", 300) and len(s.els("//*[@data-testid='echart']//canvas")) >= 2
    s.click("//nav//button[contains(.,'Dashboards')]")
    s.wait("//select[@aria-label='Dashboard']")
    s.js(pick)
    timed("open a Simple Viz dashboard, first time (start the engine, load 100k transactions, 3 charts)", drawn)
    s.shot("perf-03-viz-dashboard")
    # Where the first open's time goes: fetching the engine's WebAssembly from the app, and compiling it.
    wasm = [f for f in os.listdir("dist/assets") if f.startswith("duckdb") and f.endswith(".wasm")][0]
    split = s.js_async(r"""const done = arguments[arguments.length - 1], t0 = performance.now();
      fetch(new URL('assets/' + arguments[0], location.href)).then((r) => r.arrayBuffer())
        .then((b) => { const t1 = performance.now(); return WebAssembly.compile(b).then(() => [t1 - t0, performance.now() - t1, b.byteLength]) })
        .then(([get, compile, size]) => done({get, compile, size}), (e) => done({error: String(e)}))""", wasm)
    marks = s.js("return performance.getEntriesByType('measure').filter((m) => m.name.startsWith('viz-engine')).map((m) => m.name.slice(11) + ' ' + (m.duration / 1000).toFixed(2) + ' s')")
    out.append(f"  engine steps: {', '.join(marks)}")
    out.append(f"  of which (measured again): fetch the engine {split['get']/1000:.1f} s, compile it {split['compile']/1000:.1f} s ({split['size']/1e6:.1f} MB)" if "get" in split else f"  split: {split}")
    s.click("//button[@aria-label='Lock']")
    s.wait("//h1[contains(.,'Simple Budget is locked')]")
    s.type_into("//input[@type='password']", PW)
    s.keys(ENTER)
    s.wait("//section[@aria-label='Spending this month']//p[starts-with(.,'$')]", 300)
    time.sleep(5)  # the engine starts in the background after unlocking
    s.click("//nav//button[contains(.,'Dashboards')]")
    s.wait("//select[@aria-label='Dashboard']")
    s.js(pick)
    timed("open it after unlocking (engine already started: load the table, 3 charts)", drawn)
    s.click("//nav//button[contains(.,'Overview')]")
    s.click("//nav//button[contains(.,'Dashboards')]")
    timed("open it again (tables loaded)", drawn)
    print("\n".join(out))
except Exception:
    s.shot("perf-failed")
    print("\n".join(out))
    raise
finally:
    s.close()
