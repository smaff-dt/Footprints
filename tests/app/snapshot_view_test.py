"""The page map, rendered outside Dynatrace with a snapshot taken by the
extension (run tests/overlay/e2e.py first) and known data.

Zones: the page opens with no zone; pointing outlines a block; a click turns
it on (it shows the metric and its card, with the blocks around it), another
click turns it off; a larger block can be picked from the card; zones are
renamed in the zone list; Suggest turns on the zones with the highest click rate. Heatmaps
cannot be clicked. The table lists the clicked elements."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "overlay"))
from run import shop  # noqa: E402  (same rows the snapshot was taken with)
from checks import check, finish  # noqa: E402

snapshot = json.loads((HERE.parent / "overlay" / "snapshot.json").read_text())
elements = [{"xpath": x, "raw": json.dumps(x), "clicks": c, "visits": v, "label": "x"} for x, c, v in shop]
elements.append({"xpath": ["html", "body", 'div[@id="__next"]', "div2", "a"], "raw": "x1", "clicks": 40, "visits": 40, "label": "x"})
rows = []
for e in snapshot["map"]["elements"]:
    b = e["box"]
    if e["keys"][0].startswith("[") and ("Add" in e["name"] or "Shop" in e["name"]):
        rows.append({"xpath": json.loads(e["keys"][0]), "width": snapshot["viewport"]["w"], "x": b["x"] + b["w"] / 2, "y": b["y"] + b["h"] / 2, "clicks": 20})
conversions = [{"xpath": x, "visits": v, "converted": v // (3 if i % 2 else 8)} for i, (x, c, v) in enumerate(shop)]
# Friction, as Dynatrace would answer: rage clicks on the first two "Add" buttons, errors after
# the second one, and response times for "Shop now" (its xpath spelled the way response times are).
add = lambda n: ["html", "body", 'div[@id="__next"]', "main", "div[2]", "div", f"div[{n}]", "button"]
friction = {
    "rage": [{"xpath": add(1), "visits": 280, "most": 7}, {"xpath": add(2), "visits": 27, "most": 3}],
    "errors": [{"xpath": add(2), "visits": 540, "exceptions": 600, "requests": 0, "what": "TypeError: Cannot read properties of undefined (reading 'price')"}],
    "slow": [{"xpath": ["html[1]", "body[1]", 'div[@id="__next"]', "main[1]", "div[1]", "div[1]", "button[1]"], "visits": 6000, "slow": 2400, "p75": 480},
             # Slow, never clicked (like a field visitors type in): small, so the page average stays 6.0%.
             {"xpath": ["html", "body", 'div[@id="__next"]', "main", "div[2]", "h2"], "visits": 4, "slow": 3, "p75": 900}],
}
data = {
    "friction": friction,
    "snapshot": snapshot, "elements": elements,
    "scroll": {"step": 50, "steps": [[900, 20000], [1300, 20000]], "visits": 40000},
    "pageVisits": 40000, "rows": rows, "conversions": conversions, "pageConversion": {"visits": 40000, "converted": 4000},
}
(HERE / "harness.html").write_text(f"""<!doctype html><html><head><meta charset="utf-8"></head><body>
<link rel="stylesheet" href="harness.css"><div id="root"></div><script>window.__data = {json.dumps(data)};</script>
<script src="harness.js"></script></body></html>""")

def pick_metric(pg, label):
    pg.click("[id^=strato-select-trigger]"); pg.wait_for_timeout(300)
    pg.click(f"[role=option]:has-text('{label}')"); pg.wait_for_timeout(200)

def open_details(pg):
    """The "i" shows while the pointer is on the zone, and is drawn again as it moves:
    a real mouse click can land while it is being redrawn (on slow machines), so the
    click is sent to the button itself."""
    pg.wait_for_selector("[aria-label^='Details of']")
    pg.locator("[aria-label^='Details of']").first.dispatch_event("click")

def view(pg, label):
    pg.click(f"[role=radiogroup][aria-label=View] >> text={label}"); pg.wait_for_timeout(200)

def table_lines(pg):
    """The table's rows: [level, name as shown, cells…]."""
    return pg.eval_on_selector_all("tbody tr", """trs => trs.map(tr => [Number(tr.dataset.level), tr.querySelector('[data-name]').textContent,
        ...Array.from(tr.querySelectorAll('td')).slice(1, -1).map(td => td.textContent)])""")

def box_of(pg, name):
    """Screen position of the map element whose name starts with `name`."""
    return pg.evaluate("""(name) => {
      const m = window.__data.snapshot.map, img = document.querySelector('img').getBoundingClientRect();
      const e = m.elements.find(e => e.name.startsWith(name));
      const k = img.width / m.page.w;
      return { x: img.left + (e.box.x + e.box.w / 2) * k, y: img.top + (e.box.y + e.box.h / 2) * k, name: e.name };
    }""", name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1440, "height": 1000})
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto((HERE / "harness.html").as_uri())
    pg.wait_for_selector("img")
    check("the page opens with no zone, and says how to make one", pg.locator("[data-zone]").count() == 0 and "No zone yet" in pg.inner_text("aside"))
    img0 = pg.locator("img").bounding_box()

    t = box_of(pg, "Add")
    pg.mouse.move(t["x"], t["y"]); pg.wait_for_timeout(100)
    check("pointing at the page outlines a block, with no pop-up", pg.locator("[aria-hidden=true][style*=dashed]").count() == 1 and pg.locator("[role=tooltip]").count() == 0)
    pg.mouse.click(t["x"], t["y"]); pg.wait_for_timeout(200)
    check("a click turns the block into a zone", pg.locator("[data-zone]").count() == 1)
    check("the zone shows click rate, the default metric", "%" in pg.locator("[data-zone] button").first.inner_text() and pg.inner_text("[id^=strato-select-trigger]") == "Click rate", pg.locator("[data-zone] button").first.inner_text())
    check("its details stay closed until asked for", pg.locator("[aria-label='Selected zone']").count() == 0)
    pg.mouse.move(t["x"] + 3, t["y"] + 2); pg.mouse.move(t["x"], t["y"]); pg.wait_for_timeout(150)
    open_details(pg); pg.wait_for_timeout(200)
    check("the “i” on the zone opens its details", pg.locator("[aria-label='Selected zone']").count() == 1)
    pg.wait_for_timeout(300)
    card = pg.inner_text("[aria-label='Selected zone']").replace("\n", " · ")
    print("   card:", card[:260])
    # 1,234 visits clicked in the zone (counted by "Dynatrace"); all 40,000 saw it: 1,234 / 40,000 = 3.1%.
    # 2,900 of the page's 35,060 clicks are on this button: 8.3%. 300 of the 1,234 reached the goal: 24%.
    check("the details show the four numbers of the zone", all(t in card for t in ["Click rate · 3.1%", "Click share · 8.3%", "Exposure · 100%", "Clicks · 2,900"]), card[:160])
    check("the visits that clicked in the zone are counted exactly, once", "1,234 visits clicked here" in card and pg.evaluate("window.counted.length") == 1, pg.evaluate("window.counted.length"))
    check("conversion after a click is shown next to the page average", "Reached “Checkout” after a click here · 24% · page average 10%" in card)
    chain = [c.strip("▪└ \n") for c in pg.locator("[aria-label='Selected zone'] button").all_inner_texts() if c and c not in ("✕", "Turn this zone off", "Look for rage clicks, errors and slow responses")]
    check("the details list the blocks around it, from the smallest to the largest", chain == ["Hot products · position 1 · button", "Hot products · position 1", "Hot products (10 items)", "Hot products", "Main content"], chain)
    # Cards of a list are named by position (their content can change); the details say what the snapshot shows there.
    check("a block inside a card is named by the card's position, and the details say what the snapshot shows", pg.inner_text("[data-showing]") == "In the snapshot: Add (button)", pg.inner_text("[data-showing]"))
    check("the page keeps its size when the details open", pg.locator("img").bounding_box() == img0)
    # pick a larger block from the card
    pg.locator("[aria-label='Selected zone'] button:has-text('Hot products · position 1')").nth(1).click(); pg.wait_for_timeout(200)
    check("a larger block picked from the details replaces the zone", pg.inner_text("[aria-label='Selected zone'] [aria-pressed=true]").strip("▪└ \n") == "Hot products · position 1" and pg.locator("[data-zone]").count() == 1)
    # second click on the same block turns it off
    t2 = box_of(pg, "Product 1")
    pg.mouse.click(t2["x"] + 60, t2["y"] + 60); pg.wait_for_timeout(200)
    check("a click on a zone turns it off", pg.locator("[data-zone]").count() == 0)

    # Suggest always uses click rate, and switches the zones to show it.
    pick_metric(pg, "Exposure")
    pg.click("text=Suggest zones"); pg.wait_for_timeout(300)
    check("Suggest zones switches the zones to click rate", pg.inner_text("[id^=strato-select-trigger]") == "Click rate", pg.inner_text("[id^=strato-select-trigger]"))
    said = pg.inner_text("[role=status]")
    check("Suggest zones turns on three zones and says why", pg.locator("[data-zone]").count() == 3 and "highest click rate" in said, said[:200])
    labels = pg.eval_on_selector_all("[data-zone] button", "els => els.map(e => e.textContent).filter(t => t.includes('%'))")
    check("each suggested zone shows its click rate", len(labels) == 3, labels)
    # Clicks in absolute numbers, on the same zones.
    pick_metric(pg, "Clicks")
    counts = pg.eval_on_selector_all("[data-zone] button", "els => els.map(e => e.textContent.trim()).filter(t => /^[0-9,]+$/.test(t))")
    check("zones can show their clicks as a number", len(counts) == 3 and all(c.replace(",", "").isdigit() for c in counts), counts)
    pick_metric(pg, "Click rate")
    # Picking a larger block that holds another zone turns that zone off: zones never overlap.
    pg.locator("[data-zone] button:has-text('%')").nth(1).click(); pg.wait_for_timeout(150)
    pg.locator("[aria-label='Selected zone'] button:has-text('Hot products (10 items)')").click(); pg.wait_for_timeout(200)
    note = pg.inner_text("[role=status] >> nth=-1")
    check("zones never overlap: a larger block turns off the zones inside it, and says so", pg.locator("[data-zone]").count() == 2 and "zones cannot overlap" in note, note)
    # Suggest again: replaces what was on.
    pg.click("text=Suggest zones"); pg.wait_for_timeout(300)
    check("suggesting again replaces the zones that were on", pg.locator("[data-zone]").count() == 3)
    pick_metric(pg, "Conversion")
    pg.wait_for_timeout(300)
    conv = [t for t in pg.locator("[data-zone] button").all_inner_texts() if "%" in t]
    check("with a goal, zones can show conversion", conv == ["24%", "24%", "24%"], conv)
    pg.click("aside [aria-label^=Rename] >> nth=0")
    pg.keyboard.press("Control+A"); pg.keyboard.type("Product grid"); pg.keyboard.press("Enter"); pg.wait_for_timeout(100)
    last = pg.evaluate("window.zoning[window.zoning.length - 1]")
    check("zones and the names given to them are saved with the snapshot", len(last["zones"]) == 3 and list(last["names"].values()) == ["Product grid"] and list(last["names"])[0] in last["zones"], last["names"])
    pick_metric(pg, "Click share")
    pg.screenshot(path=str(HERE / "zones.png"), full_page=True)
    pg.click("[role=radiogroup][aria-label='Size of the page'] >> text=50%"); pg.wait_for_timeout(200)
    check("50% shows the page at half its size", round(pg.locator("img").bounding_box()["width"] / img0["width"], 2) == 0.5)
    pg.click("[role=radiogroup][aria-label='Size of the page'] >> text=Fit"); pg.wait_for_timeout(200)

    view(pg, "Click heatmap")
    pg.mouse.move(t["x"], t["y"]); pg.mouse.click(t["x"], t["y"]); pg.wait_for_timeout(150)
    check("the click heatmap is only read: no zones, no pop-up", pg.locator("[role=tooltip]").count() == 0 and pg.locator("[data-zone]").count() == 0 and pg.locator("canvas").count() == 1)
    # How clicks were placed: kept out of sight for users, readable for checks.
    placement = json.loads(pg.get_attribute("[data-placement]", "data-placement"))
    check("every click of the test data is placed on its element", placement == {"placed": 20 * len(rows), "exact": 20 * len(rows), "approx": 0, "unplaced": 0}, placement)
    check("how clicks were placed is not shown to users", pg.locator("[data-placement]").is_hidden() and "exact" not in pg.inner_text("aside"))
    check("nor how many of the page's clicks are on the snapshot", pg.locator("[data-coverage]").is_hidden() and "of this period's clicks" not in pg.inner_text("body"))
    view(pg, "Scroll heatmap")
    pg.mouse.move(t["x"], t["y"] + 200); pg.wait_for_timeout(150)
    tip = pg.inner_text("[role=tooltip]").replace("\n", " ")
    check("pointing at the scroll heatmap reads the share of visits that get there", tip.endswith("of visits scroll down to here") and "%" in tip, tip)
    # Half of the visits stop around 900 px, half around 1,300 px, on a page 1,032 px tall.
    side = pg.inner_text("aside").replace("\n", " ")
    check("the scroll heatmap says how far 75%, 50% and 25% of visits get", all(t in side for t in ["75% of visits see", "50% of visits see", "25% of visits see", "40,000 visits in the period"]), side[150:330])
    view(pg, "Table"); pg.wait_for_timeout(300)
    lines = table_lines(pg)
    check("the table has a row per block: the list of cards, with all the clicks in it, before the most clicked element", [l[:3] for l in lines[:2]] == [[0, "Hot products (10 items)", "24,500"], [0, "Shop now (button)", "9,000"]] and lines[1][3:6] == ["26%", "8,000", "20%"], lines[:2])
    check("the visits of the table's blocks are counted by Dynatrace in one question", pg.evaluate("window.countedBlocks.length") == 1 and len(pg.evaluate("window.countedBlocks[0]")) > 1 and lines[0][4] == "1,234", (pg.evaluate("window.countedBlocks.length"), lines[0]))
    pg.click("[aria-label='Open Hot products (10 items)']"); pg.wait_for_timeout(200)
    opened = table_lines(pg)
    cards = [l[1] for l in opened if l[0] == 1]
    check("opening the list shows its cards by position, the most clicked first", cards[:2] == ["position 1", "position 2"] and len(cards) >= 3, cards)
    pg.click("text=Open all"); pg.wait_for_timeout(200)
    every = table_lines(pg)
    parts = [l for l in every if l[0] == 2]
    check("…and each card what was clicked in it", any(l[1] == "button" for l in parts), [l[:3] for l in parts][:6])
    leaves = [l for l in every if not any(m[0] == l[0] + 1 for m in every[every.index(l) + 1:every.index(l) + 2])]
    check("all the clicked elements are in the table", sum(1 for l in leaves if l[1] != "Hot products") == 13, [l[:2] for l in leaves])
    pg.click("text=Close all"); pg.wait_for_timeout(200)
    pg.locator("tbody tr button:has-text('Show')").first.click(); pg.wait_for_timeout(300)
    check("Show in the table opens that element as a zone, with its details", pg.locator("[aria-label='Selected zone']").count() == 1 and pg.locator("[data-zone]").count() >= 1)
    # ── Friction: rage clicks, errors after a click, slow responses ──
    view(pg, "Table"); pg.wait_for_timeout(500)
    check("opening the table asks Dynatrace for friction", pg.evaluate("window.frictionAsked") >= 1, pg.evaluate("window.frictionAsked"))
    head = pg.locator("thead").inner_text().replace("\t", " | ").replace("\n", " | ")
    check("the table has a column for each signal", all(t in head for t in ["Rage clicks", "Errors after click", "Slow response"]), head)
    typed = [l for l in table_lines(pg) if l[1] == "Hot products"]
    # Never clicked, but slow (like a field visitors type in): listed; 3 of the page's 40,000 visits.
    check("an element with slow responses but no click is in the table", len(typed) == 1 and typed[0][2] == "0" and "<0.1%" in typed[0], typed)
    pg.click("thead >> text=Errors after click"); pg.wait_for_timeout(200)
    pg.click("text=Open all"); pg.wait_for_timeout(200)
    worst = table_lines(pg)
    # 540 of the 2,700 visits that clicked the second "Add" button met an error: 20%.
    check("sorted by errors after click, each level puts the one with most of them first", [l[:3] for l in worst[:3]] == [[0, "Hot products (10 items)", "24,500"], [1, "position 2", "2,800"], [2, "button", "2,800"]] and "20%" in worst[2], worst[:3])
    pg.click("text=Close all"); pg.wait_for_timeout(100)
    pg.click("thead >> text=Clicks"); pg.wait_for_timeout(100)

    view(pg, "Zones")
    pg.click("text=Turn all off"); pg.wait_for_timeout(200)
    pg.click("[id^=strato-select-trigger]"); pg.wait_for_timeout(300)
    options = pg.locator("[role=option]").all_inner_texts()
    check("zones can show rage clicks, errors after click or slow response", options[-3:] == ["Rage clicks", "Errors after click", "Slow response"], options)
    pg.click("[role=option]:has-text('Rage clicks')"); pg.wait_for_timeout(500)
    pg.click("text=Suggest zones"); pg.wait_for_timeout(500)
    said = pg.inner_text("[role=status]")
    check("with rage clicks on, Suggest zones still picks by click rate, and switches back to it", "highest click rate" in said and pg.inner_text("[id^=strato-select-trigger]") == "Click rate", said[:120])
    pick_metric(pg, "Rage clicks")
    labels = pg.eval_on_selector_all("[data-zone] button", "els => els.map(e => e.textContent).filter(t => t.includes('%'))")
    # 27 of the 1,234 visits counted in "Product 2" rage-clicked its button: 2.2%.
    check("the zones can be colored by rage clicks", "2.2%" in labels and len(labels) == 3, labels)
    pg.locator("aside button", has_text="Hot products · position 2").first.click(); pg.wait_for_timeout(500)
    card = pg.inner_text("[aria-label='Selected zone']").replace("\n", " · ")
    check("the details show rage clicks next to the page average", "Rage clicks · 2.2% · page average 0.9% · 27 visits, up to 3 clicks in 2 seconds" in card, card[card.find("FRICTION"):][:160])
    check("…errors after a click, with their kind and an example", "Errors after click · 44% · page average 1.6% · 540 visits · JavaScript errors · For example: TypeError: Cannot read properties of undefined (reading 'price')" in card, card[card.find("Errors after"):][:200])
    check("…and no claim about speed where no response time was recorded", "Slow response · – · page average 6.0% · No response time was recorded here" in card, card[card.find("Slow response"):][:120])
    pick_metric(pg, "Errors after click")
    labels = pg.eval_on_selector_all("[data-zone] button", "els => els.map(e => e.textContent).filter(t => t.includes('%'))")
    check("the zones can be colored by errors after click, a zone without any in grey", sorted(labels) == ["0%", "0%", "44%"] and pg.evaluate("[...document.querySelectorAll('[data-zone]')].filter(z => z.textContent.includes('0%') && !z.textContent.includes('44%')).every(z => getComputedStyle(z).borderColor === 'rgb(148, 154, 166)')"), labels)
    pick_metric(pg, "Slow response")
    pg.click("text=Turn all off"); pg.wait_for_timeout(200)
    t = box_of(pg, "Shop now")
    pg.mouse.click(t["x"], t["y"]); pg.wait_for_timeout(400)
    pg.mouse.move(t["x"] + 3, t["y"] + 2); pg.mouse.move(t["x"], t["y"]); pg.wait_for_timeout(150)
    open_details(pg); pg.wait_for_timeout(400)
    card = pg.inner_text("[aria-label='Selected zone']").replace("\n", " · ")
    # Over all the page's 40,000 visits: 2,400 had their slowest moment, over 0.2 s, on "Shop now".
    check("a slow response is over all the visits of the page", "Slow response · 6.0% · page average 6.0% · 3 in 4 get an answer within 480 ms" in card, card[card.find("Slow response"):][:120])
    check("no script error on the page", not errors, errors)

    # Nothing found, and a question that fails: both are said, in words.
    for query, expect, what in [
        ("?nofriction", "No rage clicks on this page in the period.", "when Dynatrace finds no rage clicks, the panel says so"),
        ("?frictionerror", "Could not load rage clicks: The query failed", "when the question fails, the panel shows why"),
    ]:
        pick_metric(pg, "Click rate")  # the metric is remembered from one visit to the next
        pg.goto((HERE / "harness.html").as_uri() + query)
        pg.wait_for_selector("img"); pg.wait_for_timeout(300)
        check("with click rate on the zones, friction is not asked to Dynatrace", pg.evaluate("window.frictionAsked") == 0, pg.evaluate("window.frictionAsked"))
        pick_metric(pg, "Rage clicks")
        pg.wait_for_selector("[data-friction-status]", timeout=3000)
        pg.wait_for_function("document.querySelector('[data-friction-status]').textContent.indexOf('Looking') < 0", timeout=3000)
        status = pg.inner_text("[data-friction-status]")
        check(what, status == expect and pg.evaluate("window.frictionAsked") == 1, status)
    check("no script error on the page", not errors, errors)
    b.close()
finish()
