"""Phase 1 smoke test: first run without a keychain, demo data, pages, lock purges data, unlock."""
import sys, time
from wd import Session, ENTER, ESCAPE

app, shots = sys.argv[1], sys.argv[2]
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
    spent = s.text("//p[.='Spent this month']/following-sibling::p[1]")
    assert spent.startswith("$"), spent
    assert s.els("//*[@data-testid='profile-badge' and .='Demo data']")
    no_error_toast("overview")
    s.shot("03-overview")

    s.click("//nav//button[contains(.,'Accounts')]")
    s.wait("//h1[.='Accounts']")
    s.wait("//*[.='Credit cards']")
    no_error_toast("accounts")
    s.shot("04-accounts")

    s.click("//nav//button[contains(.,'Settings')]")
    s.wait("//h1[.='Settings']")
    s.shot("05-settings")

    # Dark mode via its shortcut, palette via Ctrl+K.
    s.click("//button[@aria-label='Dark mode']")
    assert s.js("return document.documentElement.classList.contains('dark')")
    s.click("//nav//button[contains(.,'Overview')]")
    s.wait("//h1[.='Overview']")
    s.shot("06-overview-dark")

    # Lock: the data must leave the page, not just be covered.
    s.click("//button[@aria-label='Lock']")
    s.wait("//h1[contains(.,'Simple Budget is locked')]")
    assert not s.els("//*[contains(.,'Spent this month')]"), "data still in the DOM after lock"
    s.shot("07-locked")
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
