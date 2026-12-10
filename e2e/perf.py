"""Timings in the real app (optimized build) with a ~100k-transaction demo. Prints what it measured."""
import sys, time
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
    print("\n".join(out))
except Exception:
    s.shot("perf-failed")
    print("\n".join(out))
    raise
finally:
    s.close()
