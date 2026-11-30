"""Loads the overlay on two test pages built from real tenant xpaths: recorded
elements are found (both xpath spellings), the panel is shown, and the map a
snapshot would hold is complete."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

from checks import check, finish

HERE = pathlib.Path(__file__).parent
OVERLAY = str(HERE.parent.parent / "extension" / "overlay.js")

P = ["html", "body", "app-root", "app-book-journey", "app-main-layout", "div"]
booking = [
    (P + ["div", "main", "div2", "app-login-form", "form", 'button@id="loginForm:submit"'], 1152, 1152),
    (P + ["div", "main", "div[2]", "app-login-form", "form", 'button[@id="loginForm:submit"]'], 93, 93),
    (P + ["div", "main", "div2", "app-login-form", "form", 'input@id="loginForm:password"'], 1152, 1152),
    (P + ["div", "main", "div2", "app-login-form", "form", "div", 'input@id="loginForm:username"'], 1151, 1151),
    (P + ["div", "main", "div2", "div", "p3", "button"], 1152, 1152),
    (P + ["div", "main", "div[2]", "div", "p[3]", "button"], 92, 92),
    (P + ["div", "main", "div2", "app-billing", "div", "div", "h2", "div", "fa-icon"], 864, 864),
    (P + ["div", "main", "div2", "app-billing", "div", "div", "div3", "button"], 863, 863),
    (P + ["div", "main", "div[2]", "app-billing", "div", "div", "div[3]", "button"], 184, 184),
    (P + ["app-header", "header", "nav", 'a[@id="header:logout"]'], 91, 91),
    (P + ["div", "main", "div[2]", "div[2]", 'button[@id="summaryButton"]'], 55, 55),
]
N = ["html", "body", 'div[@id="__next"]']
shop = [(N + ["div", "div", "a[2]"], 400, 380), (N + ["main", "div", "div", "button"], 9000, 8000)]
shop += [(N + ["main", "div[2]", "div", f"div[{k}]", "button"], 3000 - 100 * k, 2900 - 100 * k) for k in range(1, 11)]
shop += [(N + ["div[2]", "a"], 120, 110), (["html", "body"], 700, 650), (N + ["main", "div[3]", "button"], 300, 300)]


def payload(rows, device="desktop"):
    return {
        "kind": "footprints-page", "v": 1, "app": "Test", "page": "x", "url": "x",
        "period": "Last 7 days", "device": "Desktop", "deviceKey": device,
        "elements": [{"xpath": x, "clicks": c, "visits": v, "label": "/".join(x[-2:])} for x, c, v in rows],
    }


def run(page, name, rows, absent=()):
    """Loads the overlay on a test page; `absent` are rows whose element is not on the page on purpose."""
    page.goto((HERE / f"{name}.html").as_uri())
    page.add_script_tag(path=OVERLAY)
    found = page.evaluate(
        "rows => rows.map(r => { const el = window.__footprints.findElement(r); return el ? (el.id || el.localName + ':' + (el.textContent||'').trim().slice(0,12)) : null; })",
        [x for x, _, _ in rows],
    )
    for (x, _, _), f in zip(rows, found):
        print(f"  {'OK ' if f else 'MISS'} {'/'.join(x[-3:]):55} -> {f}")
    missing = [x for (x, _, _), f in zip(rows, found) if not f]
    check(f"{name}: every recorded element that is on the page is found", missing == list(absent), [x[-3:] for x in missing])
    # Two spellings of one xpath are one element.
    by_el = {}
    for (x, _, _), f in zip(rows, found):
        by_el.setdefault(f, []).append(x)
    both = [v for k, v in by_el.items() if k and len(v) > 1]
    if name == "booking":
        check("booking: both spellings of an xpath (div2 and div[2], @id and [@id]) find the same element", len(both) == 3, len(both))

    page.evaluate("p => window.__footprints.show(p)", payload(rows))
    page.wait_for_timeout(2000)
    # The live page only prepares the snapshot: a panel to save it, nothing drawn on the page.
    panel = page.evaluate("() => window.__footprints.debug.root().getElementById('fp-panel-body').innerText")
    check(f"{name}: the panel offers to save a snapshot", "Save snapshot to Footprints" in panel)
    check(f"{name}: nothing is drawn over the page", page.evaluate("() => window.__footprints.debug.root().getElementById('fp-layer').children.length") == 0)
    check(f"{name}: drawings cannot receive clicks", page.evaluate("() => getComputedStyle(window.__footprints.debug.root().getElementById('fp-layer')).pointerEvents") == "none")

    # The map a snapshot would hold: every clicked element with its recorded xpath, plus the other blocks.
    m = page.evaluate("() => window.__footprints.debug.buildMap()")
    keys = {k for e in m["elements"] for k in e["keys"]}
    expected = [x for x, _, _ in rows if x not in list(absent) and x != ["html", "body"]]
    lost = [x[-3:] for x in expected if json.dumps(x, separators=(",", ":"), ensure_ascii=False) not in keys]
    check(f"{name}: the map holds every clicked element under its recorded xpath", not lost, lost)
    check(f"{name}: the map also holds blocks nobody clicked", len(m["elements"]) > len(expected), len(m["elements"]))
    check(f"{name}: every element of the map has a place and a name", all(e["box"]["w"] > 0 and e["box"]["h"] > 0 and e["name"] for e in m["elements"]))
    check(f"{name}: the page is divided into named areas", len(m["areas"]) >= 3 and all(a["name"] for a in m["areas"]), [a["name"] for a in m["areas"]][:6])


if __name__ == "__main__":
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": 1440, "height": 900})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        print("BOOKING (Angular-like, both xpath spellings)")
        run(pg, "booking", booking)
        print("SHOP (React-like, no components)")
        run(pg, "shop", shop, absent=[N + ["main", "div[3]", "button"]])
        check("no script error on the pages", not errors, errors)
        b.close()
    finish()
