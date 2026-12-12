"""Phase 1 smoke test: first run without a keychain, demo data, pages, lock purges data, unlock."""
import sys, time
from wd import Session, ENTER, ESCAPE
from suite_client import Link, hello

import datetime
import re, json, os
app, shots, saved = sys.argv[1], sys.argv[2], sys.argv[3]
suite_dir = os.path.join(os.path.dirname(shots), "suite")  # SIMPLE_SUITE_DIR in run.sh
s = Session(app, shots)
PW = "correct horse battery"


def no_error_toast(where):
    errs = s.els("//*[contains(@class,'text-red-400')]/..")
    if errs:
        s.shot(f"error-{where}")
        raise SystemExit(f"error toast on {where}: " + s.req("GET", f"{s.s}/element/{errs[0]}/text")["value"])


try:
    s.wait("//h1[contains(.,'Welcome to Simple Budget')]")
    s.shot("01-welcome")
    s.click("//button[contains(.,'Explore with demo data')]")
    # The private D-Bus session may start a throwaway keychain; either way, use an app password.
    s.wait("//input[@type='password'] | //label[contains(.,'Require an app password')]")
    if not s.els("//input[@type='password']"):
        s.click("//label[contains(.,'Require an app password')]/input")
    s.type_into("(//input[@type='password'])[1]", PW)
    s.type_into("(//input[@type='password'])[2]", PW)
    s.click("//button[@type='submit' and contains(.,'Create')]")
    s.wait("//*[contains(.,'Save your recovery code')]", 120)
    code = s.text("//code")
    assert len(code.replace("-", "")) == 26, code
    s.shot("02-recovery")
    s.click("//label[contains(.,'I saved the recovery code')]/input")
    s.click("//button[.='Done']")

    s.wait("//h1[.='Overview']")
    time.sleep(1)
    # Overview is a dashboard: KPI tiles and ECharts canvases.
    s.wait("//section[@aria-label='Spending this month']//p[starts-with(.,'$')]")
    assert s.els("//section[@aria-label='Spending by category']//canvas")
    assert s.els("//*[@data-testid='profile-badge' and .='Demo data']")
    no_error_toast("overview")
    s.shot("03-overview")

    s.click("//nav//button[contains(.,'Accounts')]")
    s.wait("//h1[.='Accounts']")
    s.wait("//*[.='Credit cards']")
    no_error_toast("accounts")
    s.shot("04-accounts")

    s.click("//nav//button[contains(.,'Transactions')]")
    s.wait("//*[contains(.,' transactions') and contains(@class,'justify-between')]")
    s.wait("//div[@role='row'][1]//input[@type='checkbox']")
    count = s.text("//span[contains(.,' transactions')]")
    assert int(count.split()[0].replace(",", "")) > 500, count
    s.click("(//div[@role='row'])[1]/span[2]")
    s.wait("//aside[@aria-label='Transaction details']")
    s.shot("04b-transactions")
    s.click("//button[.='Split this transaction']")
    s.type_into("//input[@aria-label='Line 2 amount']", "1.00")
    s.type_into("//input[@aria-label='Line 1 amount']", s.js("const t = document.querySelector('aside header .tabular').textContent.replace(/[^0-9.]/g, ''); return (Math.round(t * 100) - 100) / 100 + ''"))
    s.click("//button[.='Save split']")
    s.wait("//*[contains(.,'Split saved')]")
    s.wait("//button[.='Remove split']")
    s.click("//aside//button[@aria-label='Close']")
    s.click("//button[@role='radio' and .='Needs review']")
    time.sleep(1)
    no_error_toast("transactions")

    s.click("//button[.='Rules']")
    s.click("//button[contains(.,'New rule')]")
    s.type_into("//input[@placeholder='e.g. Gym membership']", "Coffee shops")
    s.type_into("//input[@aria-label='Value']", "starbucks")
    s.wait("//div[@aria-busy='false']/p[starts-with(.,'Matches ') and not(starts-with(.,'Matches 0 '))]")
    names = s.js("return [...document.querySelectorAll('[aria-busy=false] li')].map(li => li.children[1].textContent)")
    assert names and all("starbucks" in n.lower() for n in names), names
    s.js("const el = document.querySelector('select[aria-label=\"Set the category\"]'); const o = [...el.options].find(o => o.text === 'Coffee'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, o.value); el.dispatchEvent(new Event('change', { bubbles: true })); return o.value")
    s.shot("04c-rules")
    s.click("//button[.='Save and apply to past transactions']")
    s.wait("//*[contains(.,'Rule saved and applied')]")
    s.wait("//li//button[.='Coffee shops']")
    s.keys(ESCAPE)
    no_error_toast("rules")

    s.click("//nav//button[contains(.,'Budgets')]")
    s.wait("//p[.='Household']")
    s.wait("//button[contains(.,'Groceries')]")
    s.wait("//h2[contains(.,'Suggestions from your spending')]")
    lines = len(s.js("return [...document.querySelectorAll('[role=meter]')]"))
    s.shot("05-budgets")
    s.click("(//button[.='Add'])[1]")
    s.wait(f"(//div[@role='meter'])[{lines + 1}]")
    s.click("//button[contains(.,'Groceries')]")
    s.wait("//*[contains(.,'Average of the last 6 full months')]")
    s.shot("05b-budget-line")
    s.keys(ESCAPE)
    no_error_toast("budgets")

    # Dashboards: from a template, add a chart in the builder, export PNG, PDF and a table.
    s.click("//nav//button[contains(.,'Dashboards')]")
    s.wait("//h1[.='Overview']")  # Overview is a dashboard too
    s.click("//button[@aria-label='New dashboard']")
    s.click("//div[@role='radio' and contains(.,'Income and expenses')]")
    s.click("//button[.='Create']")
    s.wait("//h1[.='Income and expenses']")
    s.wait("//section[@aria-label='Where income goes']//canvas")
    s.wait("//section[@aria-label='Spending by category and month']//td[starts-with(.,'$')]")
    time.sleep(1)
    no_error_toast("dashboard")
    s.shot("12-dashboard")
    s.click("//button[contains(.,'Edit')]")
    s.click("//button[contains(.,'Chart')]")
    s.wait("//*[@data-shelf='x']//span[contains(.,'Category')]")
    s.click("//button[.//span[.='Merchant']]")  # a click adds the field to the next shelf
    s.wait("//*[@data-shelf='color']//span[contains(.,'Merchant')]")
    s.click("//button[@aria-label='Remove Merchant']")
    # Every chart type draws in the real webview (frozen prototypes and all).
    for label, drawn in (("Bar", 1), ("Stacked bar", 1), ("Horizontal bar", 1), ("Line", 1), ("Area", 1), ("Pie", 1), ("Donut", 1), ("Scatter", 1), ("Waterfall", 1), ("Treemap", 1), ("Heatmap", 1), ("Calendar heatmap", 1), ("Sankey", 1), ("KPI card", 0), ("Gauge", 1), ("Progress bars", 0), ("Table", 0), ("Pivot table", 0), ("Histogram", 1)):
        s.click(f"//button[@aria-pressed][span[.='{label}']]")
        time.sleep(0.5)
        assert not s.els("//*[contains(text(),'couldn’t be drawn')]"), f"{label} failed to draw"
        if drawn:
            s.wait("//div[@role='dialog']//canvas", 10)
        no_error_toast(f"chart-{label}")
    s.click("//button[@aria-pressed and contains(.,'Donut')]")
    s.type_into("//label[contains(.,'Title')]//input | //input[@placeholder='Untitled chart']", "Spending mix")
    s.wait("//div[@role='dialog']//canvas")
    s.shot("13-builder")
    s.click("//button[.='Save chart']")
    s.wait("//section[@aria-label='Spending mix']")
    s.click("//button[contains(.,'Done')]")
    s.wait("//section[@aria-label='Spending mix']//canvas")
    for item, ext in (("Save as image (PNG)", "png"), ("Save as PDF", "pdf")):
        s.click("//button[@aria-label='More']")
        s.click(f"//*[@role='menuitem' and .='{item}']")
        path = os.path.join(saved, f"Income and expenses.{ext}")
        for _ in range(60):
            if os.path.exists(path) and os.path.getsize(path) > 10000:
                break
            time.sleep(0.5)
        else:
            raise SystemExit(f"{ext} export missing")
    # Radix menus open from the keyboard (or a real pointer), not a scripted click.
    s.js("document.querySelector(\"section[aria-label='Spending mix'] button[aria-label^='Export data']\").focus()")
    s.keys(ENTER)
    s.wait("//*[@role='menuitem' and .='Data as Excel']")
    s.keys("\ue015", ENTER)  # down to "Data as Excel"
    s.wait("//*[contains(.,'Data exported')]")
    assert os.path.exists(os.path.join(saved, "Spending mix.xlsx"))
    no_error_toast("dashboard-export")

    # Simple Viz, both ways: publish a tile to a .svisual file, and show a file Simple Viz published.
    s.js("document.querySelector(\"section[aria-label='Spending mix'] button[aria-label^='Export data']\").focus()")
    s.keys(ENTER)
    s.wait("//*[@role='menuitem' and .='Publish for Simple Viz…']")
    s.keys("\ue015", "\ue015", "\ue015", ENTER)  # down past CSV, Excel, JSON
    s.click("//button[.='Choose where to save…']")
    s.wait("//*[contains(.,'Published to Spending mix.svisual')]")
    with open(os.path.join(saved, "Spending mix.svisual"), encoding="utf-8") as f:
        v = json.load(f)
    assert v["format"] == "simple-visual" and v["title"] == "Spending mix" and v["chart"] == "donut", v
    assert v["columns"][-1]["format"] == "currency" and v["rows"], v
    if os.name == "posix":
        assert os.stat(os.path.join(saved, "Spending mix.svisual")).st_mode & 0o777 == 0o600
    s.click("//button[contains(.,'Edit')]")
    s.click("//button[contains(.,'From Simple Viz')]")
    s.click("//button[contains(.,'Done')]")
    s.wait("//section[@aria-label='Revenue by month']//canvas")
    s.wait("//section[@aria-label='Revenue by month']//span[starts-with(.,'From Simple Viz')]")
    no_error_toast("simple-viz")

    # Reports: a report with full-length tables as PDF, and every transaction as CSV.
    s.click("//nav//button[contains(.,'Reports')]")
    s.wait("//h1[.='Reports']")
    s.wait("//section[@aria-label='Spending']//p[starts-with(.,'$')]")
    s.click("//nav[@aria-label='Reports']//button[.='Cash flow by month']")
    s.wait("//section[@aria-label='Month by month']//td[starts-with(.,'$')]")
    time.sleep(1)
    s.shot("14-report")
    s.click("//button[.='Save as PDF']")
    s.wait("//*[contains(.,'PDF saved')]")
    assert os.path.getsize(os.path.join(saved, "Cash flow by month.pdf")) > 10000
    s.js("document.querySelector(\"button[aria-label='Export Transactions']\").focus()")
    s.keys(ENTER)
    s.wait("//*[@role='menuitem' and .='CSV']")
    s.keys(ENTER)
    s.wait("//*[contains(.,'Transactions exported')]")
    with open(os.path.join(saved, "Transactions.csv"), encoding="utf-8-sig") as f:
        lines = f.read().splitlines()
    assert lines[0].startswith("Date,Description,Bank description,Merchant,Account"), lines[0]
    assert len(lines) > 500, len(lines)
    assert not any(l.split(",")[1].startswith(("=", "+", "@")) for l in lines[1:] if "," in l)
    no_error_toast("reports")

    # Recurring and subscriptions: totals, the next 30 days, a series' payment history.
    s.click("//nav//button[contains(.,'Recurring')]")
    s.wait("//h1[.='Recurring']")
    s.wait("//p[.='Money out per month']/following-sibling::p[starts-with(.,'$')]")
    s.shot("15-recurring")
    s.click("(//table//tbody//tr//button)[1]")
    s.wait("//*[contains(.,'Payments (')]")
    s.keys(ESCAPE)
    s.click("//nav//button[contains(.,'Subscriptions')]")
    s.wait("//h1[.='Subscriptions']")
    s.wait("//p[.='Per year']/following-sibling::p[starts-with(.,'$')]")
    no_error_toast("recurring")

    # Cash flow: the forecast, its calendar, and a what-if compared side by side.
    s.click("//nav//button[contains(.,'Cash Flow')]")
    s.wait("//h1[.='Cash Flow']")
    s.wait("//*[.='Projected cash']/ancestor::section//canvas")
    s.wait("//p[contains(.,'Calendar')] | //h2[contains(.,'Calendar')]")
    s.click("//button[contains(.,'Salary up 5%')]")
    s.click("//button[.='Save and compare']")
    s.wait("//th[.='Salary up 5%']")
    time.sleep(1)
    no_error_toast("cashflow")
    s.js("document.querySelector('h1').scrollIntoView()")
    s.shot("16-cashflow")

    # Savings goals: the demo's goals, then a new one set aside from savings.
    s.click("//nav//button[contains(.,'Savings Goals')]")
    s.wait("//h1[.='Savings Goals']")
    s.wait("//section[@aria-label='Emergency fund']//*[@role='meter']")
    s.click("//button[contains(.,'New goal')]")
    s.type_into("//div[@role='dialog']//label[contains(.,'Name')]//input", "New car")
    s.type_into("//div[@role='dialog']//label[contains(.,'Target amount')]//input", "8000")
    s.type_into("//input[@aria-label='Set aside from High-Yield Savings']", "500")
    s.click("//div[@role='dialog']//button[.='Save']")
    s.wait("//section[@aria-label='New car']//*[contains(.,'$500.00')]")
    no_error_toast("goals")
    s.shot("17-goals")

    # Debt: terms, a plan compared with minimums, balance history.
    s.click("//nav//button[contains(.,'Debt')]")
    s.wait("//h1[.='Debt']")
    s.wait("//td[contains(.,'Snowball')]/following-sibling::td[contains(.,'$')]")
    s.click("//td//button[.='Auto Loan']")
    s.wait("//div[@role='dialog']//input[@placeholder='e.g. 24.99']")
    s.click("//div[@role='dialog']//button[.='Save']")
    s.wait("//*[contains(.,'terms entered by you')]")
    s.wait("//*[.='What you owed']/ancestor::section//canvas")
    no_error_toast("debt")
    s.shot("18-debt")

    s.click("//nav//button[contains(.,'Net Worth')]")
    s.wait("//h1[.='Net Worth']")
    s.wait("//p[.='Liquid net worth']/following-sibling::p[contains(.,'$')]")
    s.wait("//*[.='Over time']/ancestor::section//canvas")
    s.shot("19-networth")

    s.click("//nav//button[contains(.,'Investments')]")
    s.wait("//h1[.='Investments']")
    s.wait("//td[contains(.,'VTI')]")
    s.wait("//*[.='Allocation']/ancestor::section//canvas")
    s.wait("//span[.='Contribution']")
    no_error_toast("investments")
    s.shot("20-investments")

    s.click("//nav//button[contains(.,'Settings')]")
    s.wait("//h1[.='Settings']")
    # Debug builds have no signing key, so no updater: the card says so instead of offering checks.
    s.wait("//section[.//h2[.='Updates']]//p[contains(.,'set up in this build')]")
    s.shot("05-settings")

    # Pending transactions (the demo card's last two days) count until the user picks "Only posted";
    # they stay listed under Pending either way, and switching back restores the total.
    kpi = "//section[@aria-label='Spending this month']//p[starts-with(.,'$')]"
    # WebDriver's visible text is empty for the KPI figure; its text content is what the page shows.
    kpi_text = lambda: s.wait(kpi) and s.js("return document.evaluate(arguments[0], document, null, XPathResult.STRING_TYPE, null).stringValue", kpi)
    pending_card = "//section[.//h2[.='Pending transactions']]"
    s.click("//nav//button[contains(.,'Overview')]")
    before = kpi_text()
    assert before.startswith('$'), before
    s.click("//nav//button[contains(.,'Settings')]")
    s.click(pending_card + "//button[@role='radio' and .='Only posted']")
    s.wait(pending_card + "//button[@role='radio' and .='Only posted' and @aria-checked='true']")
    s.click("//nav//button[contains(.,'Overview')]")
    if datetime.date.today().day > 1:  # on the 1st, yesterday's pending charges belong to last month
        s.wait(f"{kpi}[.!='{before}']")
    print("pending: spending this month", before, "->", kpi_text(), "with only posted counted")
    s.click("//nav//button[contains(.,'Transactions')]")
    s.click("//button[@role='radio' and .='Pending']")
    s.wait("//div[@role='row']//span[.='Pending']")
    s.shot("05b-pending-only-posted")
    s.click("//button[@role='radio' and .='All']")
    s.click("//nav//button[contains(.,'Settings')]")
    s.click(pending_card + "//button[@role='radio' and .='Pending and posted']")
    s.wait(pending_card + "//button[@role='radio' and .='Pending and posted' and @aria-checked='true']")
    s.click("//nav//button[contains(.,'Overview')]")
    s.wait(f"{kpi}[.='{before}']")
    no_error_toast("pending preference")
    s.click("//nav//button[contains(.,'Settings')]")
    s.wait("//h1[.='Settings']")

    # The Simple Suite link (docs/SIMPLE_SUITE_LINK.md), spoken as Simple Viz does: pairing asks in this
    # window, tables carry the app's own figures, changes are announced, and refused or revoked apps get nothing.
    refused = Link(suite_dir)
    hello(refused, "Not Simple Viz")
    s.wait("//*[@role='dialog' and contains(.,'Allow “Not Simple Viz” to read your budget?')]")
    s.click("//*[@role='dialog']//button[.='Don’t allow']")
    r = refused.recv()
    assert not r["ok"] and r["error"]["code"] == "denied", r
    assert refused.closed(), "a refused app's connection stayed open"
    viz = Link(suite_dir)
    hello(viz)
    s.wait("//*[@role='dialog']//dd[contains(.,'python')]")  # the program that asked
    s.shot("05c-suite-pair")
    s.click("//*[@role='dialog']//button[.='Allow']")
    r = viz.recv()
    assert r["ok"] and r["result"]["profileLabel"] == "Demo data" and len(r["result"]["token"]) >= 43, r
    token = r["result"]["token"]
    names = {t["name"] for t in viz.request("describe")["result"]["datasets"]}
    assert {"transactions", "pending_transactions", "accounts", "categories", "budgets", "networth"} <= names, names
    # Every table, read from demo data, keeps the contract Simple Viz checks (docs/SIMPLE_SUITE_LINK.md).
    kinds = {"BIGINT": int, "DECIMAL(18,2)": int, "BOOLEAN": bool, "VARCHAR": str, "DATE": str, "DOUBLE": (int, float)}
    for name in sorted(names):
        r = viz.request("read", dataset=name, offset=0, limit=50000)
        assert r["ok"], (name, r)
        for c in r["result"]["columns"]:
            assert re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", c["name"]) and c["type"] in kinds, (name, c)
        for row in r["result"]["rows"]:
            for c, v in zip(r["result"]["columns"], row):
                ok = v is None or (isinstance(v, kinds[c["type"]]) and (c["type"] == "BOOLEAN" or not isinstance(v, bool)))
                assert ok and (c["type"] != "DATE" or v is None or re.fullmatch(r"\d{4}-\d{2}-\d{2}", v)), (name, c, v)
    t = viz.request("read", dataset="transactions", offset=0, limit=50000)["result"]
    assert t["total"] == len(t["rows"]), t["total"]
    cols = [c["name"] for c in t["columns"]]
    month = datetime.date.today().strftime("%Y-%m-")
    cents = sum(row[cols.index("spending")] for row in t["rows"] if row[cols.index("date")].startswith(month))
    assert f"${cents / 100:,.2f}" == before, (cents, before)  # Overview's figure, to the cent
    assert viz.request("read", dataset="pending_transactions", offset=0, limit=100)["result"]["total"] >= 3
    assert viz.request("subscribe", datasets=["transactions"])["ok"]
    s.click(pending_card + "//button[@role='radio' and .='Only posted']")
    e = viz.wait_event("changed")
    assert list(e["datasets"]) == ["transactions"], e
    assert viz.request("read", dataset="transactions", offset=0, limit=1)["result"]["fingerprint"] == e["datasets"]["transactions"]
    s.click(pending_card + "//button[@role='radio' and .='Pending and posted']")
    viz.wait_event("changed")
    print("suite: paired, read", t["total"], "transactions, change events ok")
    # Garbage closes the connection; requests before hello, unknown tokens and locked profiles are refused.
    junk = Link(suite_dir)
    junk.send_raw(b"\xff\xff\xff\xff")
    assert junk.closed(), "garbage frame accepted"
    early = Link(suite_dir)
    assert early.request("read", dataset="transactions", offset=0, limit=10)["error"]["code"] == "unauthorized"
    stranger = Link(suite_dir)
    hello(stranger, token="x" * 43)
    assert stranger.recv()["error"]["code"] == "unauthorized"
    again = Link(suite_dir)
    hello(again, token=token)
    r = again.recv()
    assert r["ok"] and "token" not in r["result"], r  # a paired app reconnects without asking
    elsewhere = Link(suite_dir)
    hello(elsewhere, token=token, profile_id="00000000-0000-0000-0000-000000000000")
    assert elsewhere.recv()["error"]["code"] == "other_profile"
    # Settings lists it with what it did; Disconnect closes its connections and voids its token.
    s.click("//nav//button[contains(.,'Overview')]")
    s.click("//nav//button[contains(.,'Settings')]")
    apps = "//section[.//h2[.='Connected apps']]"
    s.click(apps + "//summary[.='Activity']")
    s.wait(apps + "//li[contains(.,'Simple Viz · read transactions')]")
    s.wait(apps + "//li[contains(.,'Not Simple Viz · hello') and contains(.,'(refused)')]")
    s.click(apps + "//div[.//p[.='Simple Viz']]/div/button[.='Disconnect']")
    viz.wait_event("revoked")
    again.wait_event("revoked")
    assert viz.closed() and again.closed()
    revoked = Link(suite_dir)
    hello(revoked, token=token)
    assert revoked.recv()["error"]["code"] == "unauthorized"
    s.wait(apps + "//p[contains(.,'No apps are connected')]")
    no_error_toast("suite link")

    # Backup, then restore it: password-checked, integrity-checked, data reloaded.
    s.click("//button[.='Back up…']")
    s.type_into("//div[@role='dialog']//label[contains(.,'Backup password')]//input", "e2e backup pw")
    s.type_into("//div[@role='dialog']//label[contains(.,'Confirm password')]//input", "e2e backup pw")
    s.click("//button[.='Save backup…']")
    s.wait("//*[contains(text(),'Backup saved')]")
    backups = [f for f in os.listdir(saved) if f.endswith(".sbbackup")]
    assert len(backups) == 1, backups
    assert b"Emergency fund" not in open(os.path.join(saved, backups[0]), "rb").read(), "backup isn't encrypted"
    s.click("//button[.='Restore…']")
    s.type_into("//div[@role='dialog']//label[contains(.,'Backup password')]//input", "wrong password")
    s.click("//button[.='Check backup']")
    s.wait("//div[@role='dialog']//p[@role='alert'][contains(.,'password')]")
    s.type_into("//div[@role='dialog']//label[contains(.,'Backup password')]//input", "e2e backup pw")
    s.click("//button[.='Check backup']")
    s.wait("//*[contains(.,'Checked: the file is complete')]")
    s.shot("21-restore")
    s.click("//button[.='Replace my data']")
    s.wait("//*[contains(text(),'Backup restored')]")
    no_error_toast("restore")
    s.click("//nav//button[contains(.,'Savings Goals')]")
    s.wait("//section[@aria-label='New car']")
    s.click("//nav//button[contains(.,'Settings')]")
    s.wait("//h1[.='Settings']")

    # Dark mode via its shortcut, palette via Ctrl+K.
    s.click("//button[@aria-label='Dark mode']")
    assert s.js("return document.documentElement.classList.contains('dark')")
    s.click("//nav//button[contains(.,'Overview')]")
    s.wait("//h1[.='Overview']")
    s.shot("06-overview-dark")

    # Lock: the data must leave the page, not just be covered.
    s.click("//button[@aria-label='Lock']")
    s.wait("//h1[contains(.,'Simple Budget is locked')]")
    assert not s.els("//section[@aria-label='Spending this month']"), "data still in the DOM after lock"
    s.shot("07-locked")
    locked = Link(suite_dir)
    hello(locked)
    assert locked.recv()["error"]["code"] == "locked", "a locked profile answered"
    s.type_into("//input[@type='password']", "wrong password!")
    s.click("//button[@type='submit']")
    s.wait("//*[@role='alert' and contains(.,'incorrect')]")
    s.type_into("//input[@type='password']", PW)
    s.click("//button[@type='submit']")
    s.wait("//h1[.='Overview']", 60)
    no_error_toast("unlock")

    # Recovery code also unlocks.
    s.click("//button[@aria-label='Lock']")
    s.click("//button[contains(.,'Use recovery code')]")
    s.type_into("//input[@type='text']", code.lower())
    s.click("//button[@type='submit']")
    s.wait("//h1[.='Overview']", 60)
    s.shot("08-recovered")

    # Sandbox profile: the bank UI is reachable and asks for keys first. No Plaid call is made.
    s.click("//button[@aria-label='Lock']")
    s.click("//button[contains(.,'Set up another profile')]")
    s.click("//button[contains(.,'Try Plaid Sandbox')]")
    s.wait("//input[@type='password'] | //label[contains(.,'Require an app password')]")
    if not s.els("//input[@type='password']"):
        s.click("//label[contains(.,'Require an app password')]/input")
    s.type_into("(//input[@type='password'])[1]", PW)
    s.type_into("(//input[@type='password'])[2]", PW)
    s.click("//button[@type='submit' and contains(.,'Create')]")
    s.wait("//*[contains(.,'Save your recovery code')]", 120)
    s.click("//label[contains(.,'I saved the recovery code')]/input")
    s.click("//button[.='Done']")
    s.wait("//h1[.='Overview']", 60)
    s.click("//nav//button[contains(.,'Accounts')]")
    s.click("//button[.='Connect a bank']")
    s.wait("//*[.='Connect banks with your own Plaid account']")
    s.click("//button[.='I have my keys']")
    s.wait("//*[.='Enter your Sandbox keys']")
    assert s.js("return [...document.querySelectorAll('button')].find(b => b.textContent.includes('Check and save')).disabled"), "save enabled without keys"
    s.shot("09-plaid-keys")
    s.keys(ESCAPE)
    assert not s.els("//*[@role='dialog']"), "setup dialog still open"
    s.click("//nav//button[contains(.,'Settings')]")
    s.wait("//button[contains(.,'Set up Plaid')]")
    no_error_toast("plaid-setup")

    # Import a CSV (picked by SIMPLE_BUDGET_E2E_PICK) into a new account, then again: nothing new.
    s.click("//nav//button[contains(.,'Accounts')]")
    s.click("//button[.='Import file']")
    s.wait("//*[.='Column names are in']")
    s.type_into("//input[@aria-label='New account name']", "Imported checking")
    s.shot("10-import-map")
    s.click("//button[.='Preview']")
    s.wait("//*[contains(.,'(Jan 16, 2024')]")
    assert s.els("//b[.='3']"), "3 new rows"
    s.shot("11-import-preview")
    s.click("//button[contains(.,'Import 3 transactions')]")
    s.wait("//*[contains(.,'Added 3 transactions')]")
    s.click("//button[.='Done']")
    s.wait("//*[.='Imported checking']")
    s.click("//button[.='Import file']")
    s.wait("//*[contains(.,'Using the settings from the last time')]")
    s.click("//button[.='Preview']")
    s.wait("//*[contains(.,'3 already here')]")
    assert s.js("return [...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Import ') && b.textContent.includes('transactions')).disabled")
    s.keys(ESCAPE)
    no_error_toast("import")
    print("smoke: ok")
finally:
    s.close()
