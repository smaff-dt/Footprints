"""The whole app with a simulated Dynatrace (tests/app/mock): the snapshots
screen loads no page list until the page picker is opened; a saved snapshot
opens the analysis screen; back to the list; a snapshot from the extension
opens by itself."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "overlay"))
from run import shop  # noqa: E402
from checks import check, finish  # noqa: E402

snapshot = json.loads((HERE.parent / "overlay" / "snapshot.json").read_text())
home = "https://astroshop.example.com/"
snapshot["page"] = home
snapshot["appId"] = "Astroshop"
elements = [{"section": json.dumps(x), "clicks": c, "visits": v, "name": "x", "tag": "button", "node": "button"} for x, c, v in shop]
pages = [{"fp_page": home, "clicks": 9000, "visits": 40000}] + [{"fp_page": f"{home}product/P{i}", "clicks": 100, "visits": 3000 - i} for i in range(30)]
docs = [{
    "id": "doc-0", "version": "1", "name": "Footprints · / (home page) · 2026-10-20 15:09", "type": "footprints-snapshot",
    "description": json.dumps({"v": 1, "a": "Astroshop", "p": "x", "d": "desktop"}),
    "content": snapshot, "modificationInfo": {"createdTime": "2026-10-20T13:09:00Z"},
}]
# Many more snapshots, each with its thumbnail: the list must stay quick.
PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
for i in range(40):
    docs.append({
        "id": f"old-{i}", "version": "1", "name": f"Footprints · /product/P{i} · 2026-09-01 10:00", "type": "footprints-snapshot",
        "description": json.dumps({"v": 2, "a": "Astroshop" if i % 4 else "easyTrade", "p": "x", "d": "mobile" if i % 5 == 0 else "desktop", "c": "auto", "l": f"/product/P{i % 25}"}),
        "content": snapshot, "modificationInfo": {"createdTime": f"2026-09-{1 + i % 28:02d}T10:00:00Z"},
    })
    docs.append({
        "id": f"thumb-{i}", "version": "1", "name": f"Footprints thumbnail · {i % 4} zones", "type": "footprints-thumbnail",
        "description": json.dumps({"v": 1, "s": f"old-{i}"}), "content": PIXEL, "modificationInfo": {"createdTime": "2026-09-01T10:00:00Z"},
    })

script = """
window.dtRuntime = { appEnvironment: { getEnvironmentId: () => "abc12345" } };
window.__people = [{ uid: "u-anna", email: "anna.rossi@example.com", name: "Anna", surname: "Rossi" }, { uid: "u-luca", email: "luca.bianchi@example.com", name: "Luca", surname: "Bianchi" }];
window.__docs = %s;
window.__dt = { queries: [], rows: (q) => {
  const D = %s;
  if (q.includes("by: {app}")) return [{ app: "Astroshop" }, { app: "easyTrade" }];
  if (q.includes("by: {fp_page}")) return D.pages;
  if (q.includes("by: {section = toString(ui_element.xpath), width")) return [];
  if (q.includes("by: {width = browser.window.width, height")) return [{ width: 1280, height: 720, clicks: 900 }, { width: 1920, height: 1080, clicks: 200 }];
  if (q.includes("bin(seen")) return [{ depth: 900, visits: 20000 }, { depth: 1300, visits: 20000 }];
  // Friction: rage clicks on the most clicked element (the second row), nothing else found.
  if (q.includes("fp_window")) return [{ section: D.elements[1].section, visits: 400, most: 5 }];
  if (q.includes("fp_error") || q.includes("inp.ui_element.xpath")) return [];
  if (q.includes("by: {section}") && q.includes("converted")) return [];
  if (q.includes("converted")) return [{ visits: 40000, converted: 4000 }];
  if (q.includes("by: {section}")) return D.elements;
  if (q.includes("countDistinct(dt.rum.session.id)")) return [{ visits: 40000 }];
  return [];
} };
""" % (json.dumps(docs), json.dumps({"pages": pages, "elements": elements}))

# Pictures as in Dynatrace: data URLs allowed, blob URLs blocked.
(HERE / "app_harness.html").write_text(f"""<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="img-src 'self' data: file:"></head><body>
<link rel="stylesheet" href="app_harness.css"><div id="root"></div><script>{script}</script><script src="app_harness.js"></script></body></html>""")

docs_of = lambda pg, t: pg.evaluate(f"window.__docs.filter(d => d.type === '{t}').map(d => [d.id, d.name, d.description])")

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1400, "height": 1000})
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("console", lambda m: ("Content Security Policy" in m.text or "405" in m.text) and errors.append(m.text[:120]))
    pg.goto((HERE / "app_harness.html").as_uri())
    pg.wait_for_selector("h2:has-text('Snapshots')")
    pg.wait_for_selector("[data-snapshot]")
    pg.wait_for_timeout(800)
    count = lambda part: sum(part in q for q in pg.evaluate("window.__dt.queries"))
    downloads = pg.evaluate("window.__downloads || []")
    thumbs0 = sum(d.startswith("thumb-") for d in downloads)
    check("the list of snapshots asks Dynatrace for no page list", count("by: {fp_page}") == 0, count("by: {fp_page}"))
    check("the list downloads no snapshot, only small pictures", sum(not d.startswith("thumb-") for d in downloads) == 0 and thumbs0 > 0, downloads[:3])
    check("only the cards on screen get their picture", 0 < thumbs0 < 40 and pg.locator("[data-snapshot] img").count() == thumbs0, thumbs0)
    cards = [t.replace("\n", " / ") for t in pg.locator("[data-snapshot]").all_inner_texts()]
    print("   first cards:", cards[:3])
    check("each page shows its latest snapshot; older ones are behind a button", len(cards) == 33 and pg.locator("button:has-text('older')").all_inner_texts() == ["Show 8 older snapshots of these pages"], (len(cards), pg.locator("button:has-text('older')").all_inner_texts()))
    check("a card says the page, device, date and zones", "/product/P1 / Desktop · Sep 2 / 1 zone" in cards, cards[1])
    check("snapshots are grouped by application", pg.locator("main h3").all_inner_texts() == ["ASTROSHOP", "EASYTRADE"], pg.locator("main h3").all_inner_texts())
    pg.mouse.wheel(0, 3000); pg.wait_for_timeout(800)
    thumbs1 = sum(d.startswith("thumb-") for d in pg.evaluate("window.__downloads || []"))
    check("scrolling down downloads the pictures that come on screen, each once", thumbs0 < thumbs1 <= 40, thumbs1)
    pg.mouse.wheel(0, -6000); pg.wait_for_timeout(200)
    pg.click("[role=radiogroup][aria-label=Device] >> text=Mobile"); pg.wait_for_timeout(200)
    check("the device filter keeps mobile snapshots only", pg.locator("[data-snapshot]").count() == 6, pg.locator("[data-snapshot]").count())
    pg.click("[role=radiogroup][aria-label=Device] >> text=All"); pg.wait_for_timeout(200)
    pg.screenshot(path=str(HERE / "app-snapshots.png"), full_page=False)

    pg.click("button:has-text('New snapshot')")
    pg.wait_for_selector("[role=dialog][aria-label='New snapshot']")
    check("opening New snapshot still asks for no page list", count("by: {fp_page}") == 0)
    # The application menu opens above the panel: every application can be seen and picked.
    pg.locator("[role=dialog] [id^=strato-select-trigger]").first.click()
    pg.wait_for_selector("[role=option]:has-text('easyTrade')")
    on_top = pg.evaluate("""() => [...document.querySelectorAll('[role=option]')].map(o => {
      const r = o.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return [o.textContent.trim(), !!hit && (o === hit || o.contains(hit))]; })""")
    check("the application menu shows every application above the panel", sorted(on_top) == [["Astroshop", True], ["easyTrade", True]], on_top)
    pg.click("[role=option]:has-text('Astroshop')")
    pg.wait_for_timeout(200)
    pg.click("[role=dialog] button:has-text('Choose a page')")
    pg.wait_for_selector("[role=option]:has-text('product/P0')")
    check("the page list is asked for once, when the picker opens", count("by: {fp_page}") == 1 and pg.locator("[role=option]").count() == 31, (count("by: {fp_page}"), pg.locator("[role=option]").count()))
    pg.click("[role=option]:has-text('/ (home page)')")
    ways = [t.split("\n")[0] for t in pg.locator("[role=radio]").all_inner_texts()]
    check("a snapshot can be taken as Desktop, Mobile or By hand", ways == ["Desktop", "Mobile", "By hand"], ways)
    # The extension (simulated): a desktop snapshot reports its progress, shown as a bar.
    pg.evaluate("""() => {
      window.postMessage({ source: 'footprints-extension', type: 'pong', version: '0.5.4' }, '*');
      window.addEventListener('message', (e) => {
        if (!e.data || e.data.source !== 'footprints-app' || e.data.type !== 'auto-snapshot') return;
        const id = e.data.requestId;
        window.__capture = e.data.payload.capture;
        const say = (text, pct) => window.postMessage({ source: 'footprints-extension', type: 'auto-progress', text, pct }, '*');
        setTimeout(() => say('Loading the pictures…', 30), 100);
        setTimeout(() => say('Taking the picture…', 64), 300);
        setTimeout(() => window.postMessage({ source: 'footprints-extension', type: 'auto-done', requestId: id, ok: true }, '*'), 2500);
      });
    }""")
    pg.wait_for_timeout(300)
    pg.click("[role=dialog] button:has-text('Take snapshot')")
    pg.wait_for_timeout(900)
    check("a progress bar follows the automatic snapshot", pg.locator("text=64%").count() == 1 and "Taking the picture" in pg.inner_text("[role=dialog] [role=status]"), pg.inner_text("[role=dialog] [role=status]").replace("\n", " ")[:90])
    pg.screenshot(path=str(HERE / "app-progress.png"))
    cap = pg.evaluate("window.__capture")
    # Visitors' windows in the test data: mostly 1280 x 720, some 1920 x 1080.
    check("the extension is asked for the window most visitors use, and the next one to measure", (cap["device"], cap["width"], cap["height"]) == ("desktop", 1280, 720) and [(z["width"], z["height"]) for z in cap["sizes"]] == [(1920, 1080)], cap)
    pg.wait_for_selector("text=Desktop snapshot saved", timeout=8000)
    check("the panel says when the snapshot is saved", True)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
    check("Escape closes the panel", pg.locator("[role=dialog][aria-label='New snapshot']").count() == 0)

    pg.click("[data-snapshot='doc-0']")
    pg.wait_for_selector("text=Suggest zones", timeout=10000)
    pg.wait_for_timeout(500)
    facts = pg.inner_text("[data-facts]")
    check("a card opens the analysis of its snapshot", pg.inner_text("h2") == "/ (home page)" and facts.startswith("Astroshop · Desktop snapshot · ") and facts.endswith("40,000 visits"), facts)
    filters = [t.split("\n")[0] for t in pg.locator("[aria-label=Filters] label").all_inner_texts()]
    check("the analysis can change the period and the conversion goal", filters == ["Period", "Conversion goal"], filters)
    check("a snapshot saved before thumbnails existed gets one when opened", len([d for d in docs_of(pg, "footprints-thumbnail") if '"doc-0"' in d[2]]) == 1)
    pg.screenshot(path=str(HERE / "app-analysis.png"))
    # The period: Dynatrace's own timeframe selector; presets and moving back by one period.
    first_lines = lambda: [q.split("\n")[0] for q in pg.evaluate("window.__dt.queries")]
    before = len(first_lines())
    pg.click("[data-period] button[data-dt-component=TimeframeSelector]"); pg.wait_for_timeout(400)
    presets = [t.split("\n")[0] for t in pg.locator("[role=listbox] [role=option], [role=dialog] li").all_inner_texts()]
    check("the period offers the last 24 hours, 7, 14 and 30 days", all(x in presets for x in ["Last 24 hours", "Last 7 days", "Last 14 days", "Last 30 days"]), presets)
    pg.click("text=Last 30 days"); pg.wait_for_timeout(800)
    asked = first_lines()[before:]
    check("choosing the last 30 days asks Dynatrace again for 30 days", len(asked) >= 3 and all(q == "fetch user.events, from:now()-30d" for q in asked), asked[:3])
    pg.click("[data-period] button[aria-label='Move 30 days back']"); pg.wait_for_timeout(800)
    last = first_lines()[-1]
    check("moving back one period asks for the 30 days before", last == "fetch user.events, from:now()-60d, to:now()-30d", last)
    check("the period is remembered for the next visit", pg.evaluate("JSON.parse(localStorage.getItem('fp.timeframe'))") == {"from": "now()-60d", "to": "now()-30d"})
    pg.click("[data-period] button[data-dt-component=TimeframeSelector]"); pg.wait_for_timeout(400)
    pg.click("text=Last 7 days"); pg.wait_for_timeout(800)
    # Friction is three more questions to Dynatrace: asked when a friction metric is chosen, not before.
    def pick_metric(label):
        # The Metric select, opened through the button Strato draws for it.
        pg.evaluate("document.getElementById(document.querySelector('[aria-label=Metric]').getAttribute('aria-labelledby')).click()")
        pg.wait_for_timeout(300)
        pg.click(f"[role=option]:has-text('{label}')")
    friction_asked = lambda: [count("fp_window"), count("fp_error"), count("inp.ui_element.xpath")]
    check("with click rate on the zones, the analysis asks Dynatrace nothing about friction", friction_asked() == [0, 0, 0], friction_asked())
    pick_metric("Rage clicks"); pg.wait_for_timeout(700)
    check("choosing rage clicks asks for the three signals, once each", friction_asked() == [1, 1, 1], friction_asked())
    pg.click("text=Suggest zones"); pg.wait_for_timeout(600)
    said = pg.inner_text("aside [role=status]")
    metric_now = pg.inner_text("[id^=strato-select-trigger]")
    check("Suggest zones always picks by click rate, and switches the metric to it", "highest click rate" in said and metric_now == "Click rate" and pg.locator("[data-zone]").count() == 3, (said[:140], metric_now))
    pg.click("text=Turn all off"); pg.wait_for_timeout(1200)
    check("back on click rate, nothing more is asked about friction", friction_asked() == [1, 1, 1], friction_asked())
    # Turn zones on and off quickly, several times: every change is saved, none is refused.
    img = pg.locator("img").first.bounding_box()
    for k in range(6):
        pg.mouse.click(img["x"] + 60 + 40 * (k % 3), img["y"] + 120 + 10 * k)
        pg.wait_for_timeout(250 if k % 2 else 700)
    pg.wait_for_timeout(2500)
    saved = pg.evaluate("window.__docs.find(d => d.id === 'doc-0').content.zoning")
    shown = pg.locator("[data-zone]").count()
    check("zones turned on and off quickly are all saved, without a conflict", pg.locator("text=Could not save").count() == 0 and saved is not None and len(saved["zones"]) == shown,
          (shown, saved and len(saved["zones"]), pg.evaluate("window.__docs.find(d => d.id === 'doc-0').version")))
    names = [d[1] for d in docs_of(pg, "footprints-thumbnail") if '"doc-0"' in d[2]]
    check("the number of zones follows on the snapshot's card", names == [f"Footprints thumbnail · {shown} {'zone' if shown == 1 else 'zones'}"], names)
    pg.click("button[aria-label='All snapshots']")
    pg.wait_for_selector("[data-snapshot='doc-0'] img", timeout=5000)
    kb = pg.evaluate("Math.round(window.__docs.find(d => d.type === 'footprints-thumbnail' && d.description.includes('doc-0')).content.size / 1024)")
    check("a thumbnail is a small picture (under 40 KB)", 0 < kb < 40, kb)
    pg.locator("[data-snapshot='doc-0']").screenshot(path=str(HERE / "app-card.png"))
    card = pg.inner_text("[data-snapshot='doc-0']").replace("\n", " / ")
    check("back on the list, the card shows the picture and the zones", pg.locator("[data-snapshot='doc-0'] img").count() == 1 and card.endswith(f"{shown} {'zone' if shown == 1 else 'zones'}"), card)
    # A snapshot arriving from the extension is saved and opened.
    s2 = dict(snapshot, capturedAt="2026-10-21T12:00:00Z", capture="auto")
    pg.evaluate("s => window.postMessage({ source: 'footprints-extension', type: 'snapshot', deliveryId: 'd1', snapshot: s }, '*')", s2)
    pg.wait_for_selector("button[aria-label='All snapshots']", timeout=10000)
    pg.wait_for_selector("text=Suggest zones", timeout=10000)
    pg.wait_for_timeout(500)
    check("a snapshot arriving from the extension is saved and opened", "Desktop snapshot" in pg.inner_text("[data-facts]") and pg.evaluate("window.__docs.filter(d => d.type === 'footprints-snapshot').length") == 42, pg.inner_text("[data-facts]"))
    new_id = pg.evaluate("window.__docs.find(d => d.type === 'footprints-snapshot').id")
    # The thumbnail is made just after the snapshot is saved: wait for it (slow machines).
    thumbs = []
    for _ in range(25):
        thumbs = [d for d in docs_of(pg, "footprints-thumbnail") if f'"{new_id}"' in d[2]]
        if thumbs:
            break
        pg.wait_for_timeout(200)
    pg.wait_for_timeout(500)  # and a moment more, so a second one would show
    thumbs = [d for d in docs_of(pg, "footprints-thumbnail") if f'"{new_id}"' in d[2]]
    check("it gets exactly one thumbnail", len(thumbs) == 1, len(thumbs))
    pg.click("button[aria-label='More actions']"); pg.wait_for_timeout(300)
    pg.click("[role=menuitem]:has-text('Delete snapshot')"); pg.wait_for_timeout(200)
    pg.click("[role=alert] button:has-text('Delete')")
    pg.wait_for_selector("h2:has-text('Snapshots')")
    pg.wait_for_timeout(500)
    check("Delete removes the snapshot and its thumbnail", pg.evaluate(f"!window.__docs.some(d => d.id === '{new_id}')") and len([d for d in docs_of(pg, "footprints-thumbnail") if f'"{new_id}"' in d[2]]) == 0)
    # ── Sharing ──
    pg.click("[data-snapshot='doc-0']"); pg.wait_for_selector("text=Suggest zones", timeout=10000); pg.wait_for_timeout(300)
    pg.click("button[aria-label='More actions']"); pg.wait_for_timeout(300)
    pg.click("[role=menuitem]:has-text('Share…')"); pg.wait_for_selector("[role=dialog][aria-label='Share snapshot']"); pg.wait_for_timeout(300)
    pg.fill("[aria-label='Find a person']", "ann"); pg.wait_for_timeout(700)
    found = pg.locator("[aria-label='People found'] [role=listitem]").all_inner_texts()
    check("people are found by name or email", len(found) == 1 and found[0].startswith("Anna Rossi\nanna.rossi@example.com"), found)
    pg.click("[aria-label='People found'] button:has-text('Share')"); pg.wait_for_timeout(500)
    given = pg.evaluate("window.__shares.map(s => [s.documentId === 'doc-0' ? 'snapshot' : 'thumbnail', s.access.join(), s.recipients.join()])")
    check("sharing with a person gives them read access to the snapshot and its picture", sorted(given) == [["snapshot", "read", "u-anna"], ["thumbnail", "read", "u-anna"]], given)
    check("…and the panel lists them", pg.locator("[aria-label='Shared with'] [role=listitem]").all_inner_texts()[0].startswith("Anna Rossi"))
    pg.click("[aria-label='Shared with'] button:has-text('Remove')"); pg.wait_for_timeout(500)
    check("Remove takes the access away", pg.evaluate("window.__shares.every(s => s.recipients.length === 0)") and pg.locator("text=Nobody yet.").count() == 1)
    pg.click("[role=dialog][aria-label='Share snapshot'] button:has-text('Share with everyone')"); pg.wait_for_timeout(800)
    shared = pg.evaluate("[window.__docs.find(d => d.id === 'doc-0').isPrivate, window.__docs.find(d => d.type === 'footprints-thumbnail' && d.description.includes('doc-0')).isPrivate]")
    check("Share makes the snapshot and its picture readable by everyone on the environment", shared == [False, False], shared)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
    check("…and the analysis says so", "Shared with everyone" in pg.inner_text("[data-facts]"), pg.inner_text("[data-facts]"))
    # Another of the user's snapshots, shared with two people.
    pg.evaluate("window.__shares.push({ id: 'share-x', documentId: 'old-3', access: ['read'], recipients: ['u-anna', 'u-luca'] })")
    # A colleague's snapshot, shared with everyone: readable, not changeable.
    pg.evaluate("""() => { const d = window.__docs.find(x => x.id === 'doc-0');
      window.__docs.push({ ...d, id: 'colleague-1', version: '7', name: 'Footprints · /cart · 2026-11-20 10:00', isPrivate: false, access: ['read'],
        description: JSON.stringify({ v: 2, a: 'Astroshop', p: 'y', d: 'desktop', c: 'auto', l: '/cart' }), content: { ...d.content, zoning: { zones: [] } } }); }""")
    pg.click("button[aria-label='All snapshots']"); pg.wait_for_selector("[data-snapshot='colleague-1']", timeout=5000); pg.wait_for_timeout(300)
    mine_card = pg.inner_text("[data-snapshot='doc-0']").replace("\n", " / ")
    their_card = pg.inner_text("[data-snapshot='colleague-1']").replace("\n", " / ")
    two_card = pg.inner_text("[data-snapshot='old-3']").replace("\n", " / ")
    check("the cards say which snapshots are shared, with whom, and which come from someone else", mine_card.endswith("Shared with everyone") and two_card.endswith("Shared with 2 people") and their_card.endswith("Shared with you"), (mine_card, two_card, their_card))
    pg.click("[data-snapshot='colleague-1']"); pg.wait_for_selector("text=Suggest zones", timeout=10000); pg.wait_for_timeout(300)
    check("someone else's snapshot opens with its numbers, and says changes to zones are not saved", "Shared with you: changes to zones are not saved" in pg.inner_text("[data-facts]") and pg.locator("button[aria-label='More actions']").count() == 0, pg.inner_text("[data-facts]"))
    img = pg.locator("img").first.bounding_box()
    pg.mouse.click(img["x"] + 80, img["y"] + 140); pg.wait_for_timeout(1500)
    after = pg.evaluate("window.__docs.find(d => d.id === 'colleague-1').version")
    check("zones can be tried on it, nothing is saved and no error shows", pg.locator("[data-zone]").count() >= 1 and after == "7" and pg.locator("text=Could not save").count() == 0, (pg.locator("[data-zone]").count(), after))
    check("opening it makes no picture for its card (only the owner does)", not any('"colleague-1"' in d[2] for d in docs_of(pg, "footprints-thumbnail")))
    check("no script error, nothing blocked by the page's rules", not errors, errors)
    b.close()
finish()
