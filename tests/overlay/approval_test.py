"""Footprints opens a site only after the user allowed it, once per site:
the small window that asks, "Don't allow", closing it, "Allow this site",
the list in the toolbar popup, and addresses that are never opened. Also:
a snapshot kept for later goes only to the environment that asked for it."""
import functools, http.server, pathlib, tempfile, threading
from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeout

HERE = pathlib.Path(__file__).parent
EXT = str(HERE.parent.parent / "extension")
PORT = 8129
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(HERE))
h.func.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()

from run import shop, payload
from checks import check, finish

SITE = f"localhost:{PORT}"
data = payload(shop)
data["url"] = f"http://{SITE}/shop.html"


def status(app):
    return app.inner_text("#status")


def ask(ctx, app, d=None):
    """Asks to open the page; returns the small window when the extension opens one, else None."""
    app.evaluate("() => { document.getElementById('status').textContent = 'asked'; }")
    try:
        with ctx.expect_page(timeout=4000) as opened:
            app.evaluate("p => window.footprintsShow(p)", d or data)
        page = opened.value
        page.wait_for_load_state("load")
        return page
    except PlaywrightTimeout:
        return None


with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        tempfile.mkdtemp(), headless=True, channel="chromium",
        args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"],
        viewport={"width": 1280, "height": 800},
    )
    if not ctx.service_workers:
        ctx.wait_for_event("serviceworker", timeout=10000)
    worker = ctx.service_workers[0]
    ext_id = worker.url.split("/")[2]
    allowed = lambda: worker.evaluate("async () => (await chrome.storage.local.get('allowed-sites'))['allowed-sites'] || []")

    app = ctx.new_page()
    app.goto(f"http://{SITE}/fake-app.html")
    app.wait_for_function("document.getElementById('status').textContent === 'pong'", timeout=5000)

    # 1. A site never opened before: the extension asks, and opens nothing yet.
    win = ask(ctx, app)
    check("the first time a site is asked for, a small window of the extension asks the user", win is not None and win.url.startswith(f"chrome-extension://{ext_id}/confirm.html"), win and win.url[:60])
    text = win.inner_text("main")
    check("the window names the site and who asked", f"Allow Footprints to open {SITE}?" in text and f"Asked by the Footprints app on {SITE}." in text, text[:120])
    check("the app is told to wait for the answer", app.evaluate("window.approvals") == [SITE], app.evaluate("window.approvals"))
    check("nothing is opened before the answer", not any(pg.url.endswith("/shop.html") for pg in ctx.pages))

    # 2. "Don't allow".
    win.click("#deny")
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)
    check("“Don’t allow” refuses, and says so in the app", status(app) == f"shown-error: Footprints was not allowed to open {SITE}.", status(app))
    check("the site is not remembered, the page is not opened", allowed() == [] and not any(pg.url.endswith("/shop.html") for pg in ctx.pages))

    # 3. Closing the window is a "no" too.
    win = ask(ctx, app)
    win.close()
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)
    check("closing the window without answering is a no", status(app) == f"shown-error: Footprints was not allowed to open {SITE}.", status(app))

    # 4. "Allow this site": the page opens with the panel, and the site is remembered.
    win = ask(ctx, app)
    with ctx.expect_page(timeout=10000) as opened:
        win.click("#allow")
    tab = opened.value
    tab.wait_for_selector("#footprints-overlay-host", state="attached", timeout=10000)
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)
    check("“Allow this site” opens the page with the Footprints panel", tab.url == data["url"] and status(app) == "shown-ok", (tab.url, status(app)))
    check("the site is remembered", allowed() == [f"http://{SITE}"], allowed())
    tab.close()

    # 5. The next time, nothing is asked.
    again = ask(ctx, app)
    check("an allowed site opens without asking again", again is not None and again.url == data["url"], again and again.url)
    again.close()

    # 6. Another site is asked for separately; addresses that are not web pages are never opened.
    other = ask(ctx, app, {**data, "url": f"http://127.0.0.1:{PORT}/shop.html"})
    check("another site is asked for separately", other is not None and "confirm.html" in other.url and f"127.0.0.1:{PORT}" in other.inner_text("main"))
    other.click("#deny")
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)
    for bad in ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", f"http://user:secret@{SITE}/shop.html", "not an address"]:
        opened_page = ask(ctx, app, {**data, "url": bad})
        app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)
        check(f"never opened: {bad}", opened_page is None and status(app) == "shown-error: The page address is missing or is not a web address.", status(app))

    # 7. The toolbar popup lists the allowed sites and removes them.
    popup = ctx.new_page()
    popup.goto(f"chrome-extension://{ext_id}/popup.html")
    popup.wait_for_selector("#sites li")
    check("the toolbar popup lists the allowed sites", popup.locator("#sites li span").all_inner_texts() == [f"http://{SITE}"], popup.locator("#sites li span").all_inner_texts())
    popup.click("#sites li button")
    popup.wait_for_selector("#sites li", state="detached")
    check("“Remove” forgets the site", allowed() == [] and popup.locator("#none").is_visible())
    popup.close()
    win = ask(ctx, app)
    check("a removed site is asked for again", win is not None and "confirm.html" in win.url)
    win.click("#deny")
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown-')", timeout=8000)

    # 8. Snapshots kept for later go only to the environment that asked for them.
    snap = lambda name: {"kind": "footprints-snapshot", "title": name}
    worker.evaluate(
        "list => chrome.storage.local.set({ 'pending-snapshots': list })",
        [
            {"deliveryId": "d-here", "snapshot": snap("asked here"), "askedBy": f"http://{SITE}"},
            {"deliveryId": "d-elsewhere", "snapshot": snap("asked elsewhere"), "askedBy": "https://other.apps.dynatrace.com"},
            {"deliveryId": "d-old", "snapshot": snap("kept by an older version")},
        ],
    )
    fresh = ctx.new_page()
    fresh.goto(f"http://{SITE}/fake-app.html")
    fresh.wait_for_function("window.snapshots.length >= 2", timeout=8000)
    fresh.wait_for_timeout(800)
    got = fresh.evaluate("window.snapshots.map(s => s.title)")
    check("a snapshot kept for later is handed to the environment that asked for it, not to another", got == ["asked here", "kept by an older version"], got)
    left = worker.evaluate("async () => ((await chrome.storage.local.get('pending-snapshots'))['pending-snapshots'] || []).map(e => e.deliveryId)")
    check("the other environment's snapshot stays kept for it", left == ["d-elsewhere"], left)
    ctx.close()
srv.shutdown()
finish()
