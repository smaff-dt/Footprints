"""Window heights: on a page whose hero follows the window height (45vh), the
grid moves down in taller windows. The app asks for a desktop snapshot taken
in a 1280 x 900 window and measured at 1280 x 720 and 1280 x 1080 too; each
measurement keeps its height, and the elements move by 45% of the height
difference. Writes auto-height.json for tests/app/height_place_test.ts."""
import functools, http.server, json, pathlib, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
EXT = str(HERE.parent.parent / "extension")
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(HERE))
handler.func.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8127), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

from run import shop, payload
from checks import allow_sites, check, finish

data = payload(shop)
data["url"] = "http://localhost:8127/responsive.html"
data["appId"] = "Astroshop"
data["pageVisits"] = 40000
data["scroll"] = None
data["scrollError"] = None
data["capture"] = {
    "device": "desktop", "width": 1280, "height": 900,
    "widths": [1280, 1280], "sizes": [{"width": 1280, "height": 720}, {"width": 1280, "height": 1080}],
}

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        tempfile.mkdtemp(), headless=True, channel="chromium",
        args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"],
        viewport={"width": 1500, "height": 900},
    )
    if not ctx.service_workers:
        ctx.wait_for_event("serviceworker", timeout=10000)
    allow_sites(ctx, "http://localhost:8127")
    app = ctx.new_page()
    app.goto("http://localhost:8127/fake-app.html")
    app.wait_for_function("document.getElementById('status').textContent === 'pong'", timeout=5000)
    app.evaluate("""() => { window.done = []; window.progress = [];
      window.addEventListener('message', e => { if (e.data && e.data.source === 'footprints-extension') {
        if (e.data.type === 'auto-progress') window.progress.push(e.data.text);
        if (e.data.type === 'auto-done') window.done.push(e.data); } }); }""")
    app.evaluate("p => window.postMessage({ source: 'footprints-app', type: 'auto-snapshot', requestId: 'h1', payload: p }, '*')", data)
    app.wait_for_function("window.done.length > 0", timeout=90000)
    res = app.evaluate("window.done[0]")
    check("the automatic snapshot is taken and delivered", res.get("ok"), res.get("error") or "")
    snap = app.evaluate("window.snapshots[window.snapshots.length - 1]")
    (HERE / "auto-height.json").write_text(json.dumps(snap))
    sizes = [(l["width"], l.get("height")) for l in snap["layouts"]]
    check("the picture is taken in a 1280 x 900 window", snap["viewport"] == {"w": 1280, "h": 900}, snap["viewport"])
    check("each measurement keeps its window height", sizes == [(1280, 900), (1280, 720), (1280, 1080)], sizes)
    measuring = [t for t in app.evaluate("window.progress") if t.startswith("Measuring")]
    check("progress names the window sizes being measured", len(measuring) == 2 and "1280 × 720" in measuring[0] and "1280 × 1080" in measuring[1], measuring)
    # Only clicked elements are measured: the first "Add" button.
    i = next(k for k, e in enumerate(snap["map"]["elements"]) if e["name"].startswith("Add") and str(k) in snap["layouts"][0]["boxes"])
    ys = {l.get("height"): l["boxes"][str(i)]["y"] for l in snap["layouts"]}
    print("first Add button top at each height:", ys)
    check("the button moves by 45% of the height difference, as the hero does", abs((ys[900] - ys[720]) - 0.45 * 180) <= 2 and abs((ys[1080] - ys[900]) - 0.45 * 180) <= 2, ys)
    ctx.close()
srv.shutdown()
finish()
