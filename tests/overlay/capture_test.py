"""Snapshot of a long page with a sticky header and a fixed cookie bar: pictures stitched without repeats."""
import base64, functools, http.server, io, json, pathlib, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
EXT = str(HERE.parent.parent / "extension")

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(HERE))
handler.func.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8125), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

from run import payload
from checks import allow_sites, check, finish

data = payload([(["html", "body", f"section[{k}]", "button"], 100 * k, 90 * k) for k in range(1, 9)] + [(["html", "body", "header", "a"], 50, 40)])
data["url"] = "http://localhost:8125/sticky.html"
data["appId"] = "Astroshop"
data["pageVisits"] = 40000
data["scroll"] = {"step": 50, "steps": [[900, 20000], [1300, 20000]], "visits": 40000}
data["scrollError"] = None

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        tempfile.mkdtemp(), headless=True, channel="chromium",
        args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"],
        viewport={"width": 1440, "height": 900},
    )
    if not ctx.service_workers:
        ctx.wait_for_event("serviceworker", timeout=10000)
    allow_sites(ctx, "http://localhost:8125")
    app = ctx.new_page()
    app.goto("http://localhost:8125/fake-app.html")
    app.wait_for_function("document.getElementById('status').textContent === 'pong'", timeout=5000)
    check("the extension answers the app", True)

    with ctx.expect_page(timeout=10000) as new_tab:
        app.evaluate("p => window.footprintsShow(p)", data)
    tab = new_tab.value
    tab.wait_for_load_state("load")
    # Simulates the site's analytics: a listener that sees every click on the page.
    tab.evaluate("() => { window.pageClicks = 0; document.addEventListener('click', () => window.pageClicks++, true); }")
    app.wait_for_function("document.getElementById('status').textContent.startsWith('shown')", timeout=5000)
    check("the app is told the page was opened", app.inner_text("#status") == "shown-ok", app.inner_text("#status"))

    panel = None
    for _ in range(50):
        panel = next((f for f in tab.frames if f.url.startswith("chrome-extension://") and "panel.html" in f.url), None)
        if panel and panel.query_selector(".primary"):
            break
        tab.wait_for_timeout(200)
    check("the panel runs in an isolated extension frame", bool(panel and panel.query_selector(".primary")))

    panel.click("[data-act=collapse]")
    tab.wait_for_timeout(300)
    panel.click("[data-act=expand]")
    tab.wait_for_timeout(300)
    check("clicks on the panel are not seen by the page's scripts (its analytics)", tab.evaluate("window.pageClicks") == 0, tab.evaluate("window.pageClicks"))

    panel.click("[data-act=save]")
    app.wait_for_function("window.snapshots.length > 0", timeout=60000)
    snap = app.evaluate("() => window.snapshots[0]")
    tab.wait_for_timeout(500)
    said = panel.inner_text("[role=status]")
    check("the snapshot is delivered to the app, and the panel says so", snap["kind"] == "footprints-snapshot" and said.startswith("Snapshot saved"), said)
    img = base64.b64decode(snap["image"]["dataUrl"].split(",", 1)[1])
    (HERE / "snapshot-sticky.jpg").write_bytes(img)
    m = snap["map"]
    found = [e for e in m["elements"] if e["keys"][0].startswith("[")]
    print(f"   image {snap['image']['width']}x{snap['image']['height']} px, {len(img)//1024} KB")
    print(f"   map: page {m['page']}, {len(m['areas'])} areas, {len(m['elements'])} elements, {len(found)} matched to data rows")
    print("   area names:", [a["name"] for a in m["areas"]][:8])
    print("   sample keys:", found[0]["keys"][:3] if found else None)
    check("the picture is as large as the page", snap["image"]["width"] == round(m["page"]["w"] * snap["image"]["scale"]) and snap["image"]["height"] == round(m["page"]["h"] * snap["image"]["scale"]), (snap["image"]["width"], snap["image"]["height"]))
    check("the page is scrolled back to where it was", tab.evaluate("window.scrollY") == 0)
    check("the panel is back on the page after the pictures", tab.evaluate("!!document.getElementById('footprints-overlay-host') && document.getElementById('footprints-overlay-host').style.display !== 'none'"))
    check("every clicked element of the page is on the map", len(found) == 9, len(found))
    # The picture, read down its left edge: the sticky header once at the top,
    # each band once and in order, the footer at the bottom, no cookie bar.
    import colorsys
    from PIL import Image
    im = Image.open(io.BytesIO(img)).convert("RGB")
    sc = snap["image"]["scale"]
    column = [im.getpixel((5, y)) for y in range(im.height)]
    grey = lambda px, v, tol=9: all(abs(c - v) <= tol for c in px)
    header = [y for y, px in enumerate(column) if grey(px, 0x11)]
    cookie = [y for y, px in enumerate(column) if grey(px, 0x33)]
    footer = [y for y, px in enumerate(column) if grey(px, 0x22, 6)]
    check("the sticky header is in the picture once, at the top", len(header) >= 50 * sc and max(header) < 64 * sc, (len(header), max(header) if header else None))
    check("the cookie bar is not in the picture", not cookie, cookie[:5])
    check("the footer is at the bottom", len(footer) >= 150 * sc and min(footer) > (m["page"]["h"] - 260) * sc, (len(footer), min(footer) if footer else None))
    bands = []
    for k in range(8):
        want = tuple(round(c * 255) for c in colorsys.hls_to_rgb((40 + 40 * k) / 360, 0.85, 0.6))
        got = column[round((60 + 500 * k + 250) * sc)]
        bands.append(all(abs(a - b) <= 12 for a, b in zip(want, got)))
    check("the eight bands follow each other without a repeat or a gap", all(bands), bands)
    ctx.close()
srv.shutdown()
finish()
