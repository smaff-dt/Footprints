/**
 * The numbers on a snapshot: matching recorded clicks to the page map,
 * exposure from scroll depth, zone metrics, suggested zones, and placing
 * clicks for the heatmap. Small hand-made pages with known answers.
 */
import { describe, expect, it } from "vitest";
import type { PageElement, ScrollDepth } from "../../ui/hooks/data";
import {
  chainOf,
  depthReachedBy,
  distinctNames,
  exposureOf,
  seenShare,
  formatMs,
  formatShare,
  frictionShares,
  insideTotals,
  keysForXpath,
  layoutBox,
  layoutsOf,
  matchClicks,
  matchConversions,
  matchFriction,
  measuredWidths,
  placeClicks,
  positionName,
  reachAt,
  suggestZones,
  tableParent,
  zoneNumbers,
  zoneTree,
  zoneValue,
} from "../../ui/lib/snapshotMath";
import type { Box, Layout, MapElement, SnapshotMap } from "../../ui/lib/snapshots";

const MAIN = "html[1]/body[1]/main[1]";
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const el = (path: string, b: Box, name = path.split("/").pop()!): MapElement => ({ keys: [path], box: b, name, chain: [], content: { href: "", src: "", text: "" } });

/**
 * A page 1000 × 2000:
 *   0 main (nearly the whole page)
 *   1   hero            2     its button
 *   3   product grid
 *   4     card 1        5       wrapper as big as card 1     6         its link
 *   7     card 2        8       its link
 */
const HERO = 1, BUTTON = 2, GRID = 3, CARD1 = 4, WRAPPER = 5, LINK1 = 6, CARD2 = 7, LINK2 = 8;
const map: SnapshotMap = {
  areas: [],
  detail: 2,
  page: { w: 1000, h: 2000 },
  elements: [
    el(MAIN, box(0, 0, 1000, 1900), "Main content"),
    el(`${MAIN}/section[1]`, box(0, 100, 1000, 400), "Hero"),
    el(`${MAIN}/section[1]/button[1]`, box(100, 300, 100, 40), "Shop now"),
    el(`${MAIN}/div[1]`, box(0, 600, 1000, 800), "Product grid"),
    el(`${MAIN}/div[1]/div[1]`, box(0, 600, 500, 400), "Card 1"),
    el(`${MAIN}/div[1]/div[1]/div[1]`, box(0, 600, 500, 400), "Wrapper"),
    el(`${MAIN}/div[1]/div[1]/div[1]/a[1]`, box(20, 620, 100, 30), "Link 1"),
    el(`${MAIN}/div[1]/div[2]`, box(500, 600, 500, 400), "Card 2"),
    el(`${MAIN}/div[1]/div[2]/a[1]`, box(520, 620, 100, 30), "Link 2"),
  ],
};

const X_BUTTON = ["html", "body", "main", "section", "button"];
const X_LINK1 = ["html", "body", "main", "div", "div", "div", "a"];
const X_LINK2 = ["html", "body", "main", "div", "div[2]", "a"];
const X_LINK2_OLD = ["html", "body", "main", "div", "div2", "a"]; // the other spelling Dynatrace uses
const X_MENU = ["html", "body", "nav", "ul", "li[3]", "a"]; // not on this snapshot

const row = (xpath: string[], clicks: number, visits: number): PageElement => ({ xpath, raw: JSON.stringify(xpath), clicks, visits, label: "x" });
const rows = [row(X_BUTTON, 50, 40), row(X_LINK1, 30, 25), row(X_LINK2, 12, 10), row(X_LINK2_OLD, 8, 8), row(X_MENU, 100, 90)];

describe("matching a recorded xpath to the page map", () => {
  it("always tries the recorded text first", () => {
    expect(keysForXpath(X_LINK2)[0]).toBe(JSON.stringify(X_LINK2));
  });

  it("reads both spellings of 'second div'", () => {
    const path = `${MAIN}/div[1]/div[2]/a[1]`;
    expect(keysForXpath(X_LINK2)).toContain(path);
    expect(keysForXpath(X_LINK2_OLD)).toContain(path);
  });

  it("reads both spellings of an element with an id", () => {
    const path = 'html[1]/body[1]/form[1]/button[@id="loginForm:submit"]';
    expect(keysForXpath(["html", "body", "form", 'button[@id="loginForm:submit"]'])).toContain(path);
    expect(keysForXpath(["html", "body", "form", 'button@id="loginForm:submit"'])).toContain(path);
    expect(keysForXpath(["html", "body", "form", 'button[@id=\\"loginForm:submit\\"]'])).toContain(path);
  });

  it("reads a path that starts at the nearest id", () => {
    expect(keysForXpath(['//*[@id="cart"]', "div", "div2"])).toContain("#cart/div[1]/div[2]");
    expect(keysForXpath(['//*[@id="cart"]'])).toContain("#cart");
  });

  it("does not take the 2 of h2 for 'second h'", () => {
    const keys = keysForXpath(["html", "body", "h2"]);
    expect(keys).toContain("html[1]/body[1]/h2[1]");
    expect(keys).not.toContain("html[1]/body[1]/h[2]");
  });

  it("allows a component whose name ends with a number", () => {
    const keys = keysForXpath(["html", "body", "app-offer2", "button"]);
    expect(keys).toContain("html[1]/body[1]/app-offer2[1]/button[1]");
    expect(keys).toContain("html[1]/body[1]/app-offer[2]/button[1]");
  });

  it("gives up quietly on a segment it cannot read", () => {
    const odd = ["html", "body", "?!"];
    expect(keysForXpath(odd)).toEqual([JSON.stringify(odd)]);
  });
});

describe("clicks on the page map", () => {
  const matching = matchClicks(map, rows);

  it("adds up the rows that land on the same element", () => {
    expect(matching.byElement.get(LINK2)).toEqual({ index: LINK2, clicks: 20, visits: 10 });
    expect(matching.byElement.get(BUTTON)?.clicks).toBe(50);
  });

  it("counts clicks on elements that are not on the snapshot in the total only", () => {
    expect(matching.totalClicks).toBe(200);
    expect(matching.matchedClicks).toBe(100);
  });

  it("knows what contains what", () => {
    const tree = zoneTree(map);
    expect(tree.parent[LINK1]).toBe(WRAPPER);
    expect(tree.parent[WRAPPER]).toBe(CARD1);
    expect(tree.parent[CARD1]).toBe(GRID);
    expect(tree.parent[HERO]).toBe(0);
    expect(tree.parent[0]).toBe(-1);
  });

  it("gives a block the clicks of everything inside it", () => {
    const inside = insideTotals(map, zoneTree(map), matching);
    expect(inside[LINK1].clicks).toBe(30);
    expect(inside[CARD1].clicks).toBe(30);
    expect(inside[CARD2].clicks).toBe(20);
    expect(inside[GRID].clicks).toBe(50);
    expect(inside[HERO].clicks).toBe(50);
    expect(inside[0].clicks).toBe(100);
    // Visits of different elements may be the same people: the largest is a safe minimum.
    expect(inside[GRID].visitsAtLeast).toBe(25);
  });

  it("lists the blocks around an element, skipping same-size wrappers and the whole page", () => {
    expect(chainOf(map, zoneTree(map), LINK1)).toEqual([LINK1, WRAPPER, GRID]);
    expect(chainOf(map, zoneTree(map), BUTTON)).toEqual([BUTTON, HERO]);
  });

  it("matches conversions the same way as clicks", () => {
    const conv = matchConversions(map, [
      { xpath: X_LINK2, visits: 10, converted: 2 },
      { xpath: X_LINK2_OLD, visits: 8, converted: 1 },
      { xpath: X_MENU, visits: 90, converted: 9 },
    ]);
    expect(conv.get(LINK2)).toEqual({ visits: 18, converted: 3 });
    expect(conv.size).toBe(1);
  });
});

describe("exposure from scroll depth", () => {
  // 100 visits stop between 900 and 950 px, 100 between 1300 and 1350 px.
  const scroll: ScrollDepth = { step: 50, steps: [[900, 100], [1300, 100]], visits: 200 };

  it("everybody sees the top", () => {
    expect(reachAt(scroll, 0)).toBe(1);
    expect(reachAt(scroll, 900)).toBe(1);
  });

  it("visits inside a step are spread evenly over it", () => {
    expect(reachAt(scroll, 925)).toBe(0.75);
    expect(reachAt(scroll, 950)).toBe(0.5);
    expect(reachAt(scroll, 1325)).toBe(0.25);
  });

  it("nobody sees below the deepest point", () => {
    expect(reachAt(scroll, 1350)).toBe(0);
    expect(reachAt(scroll, 5000)).toBe(0);
  });

  it("says nothing without scroll data", () => {
    expect(reachAt(null, 100)).toBeNull();
    expect(reachAt({ step: 50, steps: [], visits: 0 }, 100)).toBeNull();
    expect(depthReachedBy(null, 0.5)).toBeNull();
  });

  it("a block is seen when half of it came into view, or its first 300 px if taller", () => {
    expect(exposureOf(scroll, box(0, 900, 500, 50))).toBe(0.75); // half of it is at 925
    expect(exposureOf(scroll, box(0, 650, 500, 1200))).toBe(0.5); // its first 300 px end at 950
  });

  it("a block is never seen by fewer visits than click in it (zones and table alike)", () => {
    const low = box(0, 1340, 500, 40); // 5% of the 200 visits scrolled this far
    expect(exposureOf(scroll, low)).toBeLessThan(0.1);
    expect(seenShare(scroll, low, 60, 200)).toBe(0.3); // but 60 visits clicked in it
    expect(seenShare(scroll, box(0, 900, 500, 50), 10, 200)).toBe(0.75); // scrolling already says more
    expect(seenShare(null, low, 60, 200)).toBeNull();
  });

  it("finds how far a share of visits gets", () => {
    expect(depthReachedBy(scroll, 1)).toBeCloseTo(900, 0);
    expect(depthReachedBy(scroll, 0.75)).toBeCloseTo(925, 0);
    expect(depthReachedBy(scroll, 0.5)).toBeCloseTo(1300, 0);
    expect(depthReachedBy(scroll, 0.25)).toBeCloseTo(1325, 0);
  });
});

describe("the numbers of a zone", () => {
  const scroll: ScrollDepth = { step: 50, steps: [[900, 100], [1300, 100]], visits: 200 };
  const halfSeen = box(0, 900, 500, 100); // half of the visits scroll down to its middle (950)
  const inside = { clicks: 30, rows: [], visitsAtLeast: 20 };

  it("estimates from the page map until Dynatrace has counted the visits", () => {
    const n = zoneNumbers(halfSeen, inside, 100, 200, scroll, null, null, []);
    expect(n.exact).toBe(false);
    expect(n.visits).toBe(20);
    expect(n.share).toBe(0.3);
    expect(n.exposure).toBe(0.5);
    expect(n.rate).toBe(0.2); // 20 of the 100 visits that saw it
    expect(n.conversion).toBeNull();
  });

  it("uses the counted visits and conversions when they arrive", () => {
    const n = zoneNumbers(halfSeen, inside, 100, 200, scroll, { visits: 40, converted: 10 }, null, []);
    expect(n.exact).toBe(true);
    expect(n.rate).toBe(0.4);
    expect(n.conversion).toBe(0.25);
    expect(zoneValue(n, "rate")).toBe(0.4);
    expect(zoneValue(n, "conversion")).toBe(0.25);
  });

  it("never shows fewer visits seeing a zone than clicking in it", () => {
    const n = zoneNumbers(halfSeen, inside, 100, 200, scroll, { visits: 150, converted: null }, null, []);
    expect(n.exposure).toBe(0.75);
    expect(n.rate).toBe(1);
  });

  it("without scroll data, click rate is over all the visits and exposure is unknown", () => {
    const n = zoneNumbers(halfSeen, inside, 100, 200, null, null, null, []);
    expect(n.exposure).toBeNull();
    expect(n.rate).toBe(0.1);
  });

  it("estimates conversion from the elements inside when the zone was not counted", () => {
    const conversions = new Map([[LINK1, { visits: 20, converted: 5 }], [LINK2, { visits: 10, converted: 1 }]]);
    const n = zoneNumbers(halfSeen, inside, 100, 200, scroll, null, conversions, [LINK1, LINK2]);
    expect(n.conversion).toBe(0.2);
  });

  it("writes shares the same way everywhere", () => {
    expect(formatShare(null)).toBe("–");
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(0.0004)).toBe("<0.1%");
    expect(formatShare(0.031)).toBe("3.1%");
    expect(formatShare(0.414)).toBe("41%");
    expect(formatShare(1)).toBe("100%");
  });
});

describe("suggested zones", () => {
  const tree = zoneTree(map);
  const inside = insideTotals(map, tree, matchClicks(map, rows));

  it("picks clicked blocks of a useful size, the most clicked first, none inside another", () => {
    // Hero 50 clicks; card 1 (30) and its same-size wrapper overlap: one of them; card 2 (20).
    // The grid is too large (40% of the page); links and the button are too small.
    const picked = suggestZones(map, tree, inside);
    expect(picked).toHaveLength(3);
    expect(picked[0]).toBe(HERO);
    expect([CARD1, WRAPPER]).toContain(picked[1]);
    expect(picked[2]).toBe(CARD2);
  });

  it("ranks by the score given", () => {
    const rate: Record<number, number> = { [HERO]: 0.1, [CARD1]: 0.2, [WRAPPER]: 0.2, [CARD2]: 0.5 };
    const picked = suggestZones(map, tree, inside, (i) => rate[i] ?? null);
    expect(picked[0]).toBe(CARD2);
    expect(picked[picked.length - 1]).toBe(HERO);
  });

  it("leaves out blocks clicked by very few visits, however high their score", () => {
    const few = insideTotals(map, tree, matchClicks(map, [row(X_BUTTON, 500, 400), row(X_LINK2, 3, 3)]));
    const picked = suggestZones(map, tree, few, (i) => (i === CARD2 ? 0.99 : 0.1));
    expect(picked).toEqual([HERO]);
  });

  it("suggests nothing on a page without clicks", () => {
    expect(suggestZones(map, tree, insideTotals(map, tree, matchClicks(map, [])))).toEqual([]);
  });

  it("for a score that needs no click (slow responses: keys typed in a field), any block can be suggested", () => {
    const none = insideTotals(map, tree, matchClicks(map, []));
    expect(suggestZones(map, tree, none, (i) => (i === CARD2 ? 0.1 : 0), 3, false)[0]).toBe(CARD2);
    expect(suggestZones(map, tree, none, (i) => (i === CARD2 ? 0.1 : 0))).toEqual([]);
  });
});

describe("placing clicks for the heatmap", () => {
  const CELL = 8;
  const snapshot = { viewport: { w: 1000, h: 800 }, map };
  // At 1200 px wide the button sits elsewhere and is twice as large.
  const wide: Layout = { width: 1200, height: 800, page: { w: 1200, h: 1800 }, boxes: { [BUTTON]: box(400, 200, 200, 80) } };
  const layouts = layoutsOf({ ...snapshot, layouts: [wide] });
  const centreOf = (cells: { x: number; y: number }[]) => ({ x: cells[0].x + CELL / 2, y: cells[0].y + CELL / 2 });

  it("keeps the snapshot's own layout first and drops a repeat of it", () => {
    const again: Layout = { width: 1000, height: 800, page: { w: 1000, h: 2000 }, boxes: {} };
    const all = layoutsOf({ ...snapshot, layouts: [again, wide] });
    expect(all.map((l) => l.width)).toEqual([1000, 1200]);
    expect(all[0].boxes[String(BUTTON)]).toEqual(map.elements[BUTTON].box);
  });

  it("gives older snapshots (no height on their layouts) the picture's height", () => {
    const old = layoutsOf({ ...snapshot, layouts: [{ width: 1200, page: wide.page, boxes: wide.boxes }] });
    expect(old[1].height).toBe(800);
  });

  it("a click seen in another window lands on the same spot of the same element", () => {
    // Three quarters across, a quarter down the button as it was at 1200 px…
    const placed = placeClicks(map, layouts, [{ xpath: X_BUTTON, width: 1200, height: 800, x: 544, y: 216, clicks: 7 }], CELL);
    expect(placed).toMatchObject({ exact: 7, approx: 0, unplaced: 0 });
    // …is three quarters across, a quarter down the button on the snapshot (100,300 100×40), within a cell.
    const p = centreOf(placed.cells);
    expect(Math.abs(p.x - 175)).toBeLessThanOrEqual(CELL);
    expect(Math.abs(p.y - 310)).toBeLessThanOrEqual(CELL);
  });

  it("uses the nearest measured width, within 3%", () => {
    expect(layoutBox(layouts, BUTTON, 1215, 800)).toEqual(wide.boxes[BUTTON]);
    expect(layoutBox(layouts, BUTTON, 1300, 800)).toBeNull();
  });

  it("a click from a width that was not measured is put inside its element, not lost", () => {
    const placed = placeClicks(map, layouts, [{ xpath: X_BUTTON, width: 1600, height: 900, x: 800, y: 400, clicks: 4 }], CELL);
    expect(placed).toMatchObject({ exact: 0, approx: 4, unplaced: 0 });
    const p = centreOf(placed.cells);
    const b = map.elements[BUTTON].box;
    expect(p.x).toBeGreaterThanOrEqual(b.x - CELL);
    expect(p.x).toBeLessThanOrEqual(b.x + b.w + CELL);
    expect(p.y).toBeGreaterThanOrEqual(b.y - CELL);
    expect(p.y).toBeLessThanOrEqual(b.y + b.h + CELL);
  });

  it("clicks Dynatrace marks as from an unmeasured width are placed by estimate, whatever their width", () => {
    // 1216 is the start of a group of widths (1216–1279) that happens to be near the measured 1200.
    const placed = placeClicks(map, layouts, [{ xpath: X_BUTTON, width: 1216, measured: false, x: 800, y: 400, clicks: 6 }], CELL);
    expect(placed).toMatchObject({ exact: 0, approx: 6, unplaced: 0 });
  });

  it("lists the widths a snapshot was measured at, with their heights", () => {
    const short: Layout = { width: 1000, height: 600, page: { w: 1000, h: 2000 }, boxes: {} };
    expect(measuredWidths(layoutsOf({ ...snapshot, layouts: [wide, short] }))).toEqual([
      { width: 1000, heights: [800, 600] },
      { width: 1200, heights: [800] },
    ]);
  });

  it("clicks on elements that are not on the snapshot are counted apart", () => {
    const placed = placeClicks(map, layouts, [{ xpath: X_MENU, width: 1000, height: 800, x: 10, y: 10, clicks: 9 }], CELL);
    expect(placed).toMatchObject({ exact: 0, approx: 0, unplaced: 9 });
    expect(placed.cells).toEqual([]);
  });

  it("adds up clicks that land in the same cell", () => {
    const at = { xpath: X_BUTTON, width: 1000, height: 800, x: 144, y: 312 };
    const placed = placeClicks(map, layouts, [{ ...at, clicks: 2 }, { ...at, clicks: 3 }], CELL);
    expect(placed.cells).toHaveLength(1);
    expect(placed.cells[0].clicks).toBe(5);
  });

  it("between two measured window heights, an element is placed in proportion", () => {
    const short: Layout = { width: 1000, height: 600, page: { w: 1000, h: 2000 }, boxes: { [BUTTON]: box(100, 200, 100, 40) } };
    const withHeights = layoutsOf({ ...snapshot, layouts: [short] }); // own layout: 800 px tall, button at y 300
    expect(layoutBox(withHeights, BUTTON, 1000, 700)).toEqual(box(100, 250, 100, 40));
    expect(layoutBox(withHeights, BUTTON, 1000, 600)).toEqual(box(100, 200, 100, 40));
    // Taller than anything measured: the tallest measured window stands for it.
    expect(layoutBox(withHeights, BUTTON, 1000, 1200)).toEqual(box(100, 300, 100, 40));
  });
});

describe("friction: rage clicks, errors after a click, slow responses", () => {
  const tree = zoneTree(map);
  // Dynatrace names the element of a response time with every position spelled out.
  const X_BUTTON_INP = ["html[1]", "body[1]", "main[1]", "section[1]", "button[1]"];
  const all = {
    rage: [
      { xpath: X_LINK1, visits: 5, most: 6 },
      { xpath: X_LINK2, visits: 2, most: 3 },
      { xpath: X_LINK2_OLD, visits: 1, most: 4 },
      { xpath: X_MENU, visits: 9, most: 3 }, // not on this snapshot
    ],
    errors: [
      { xpath: X_BUTTON, visits: 8, exceptions: 10, requests: 0, what: "TypeError: price is undefined" },
      { xpath: X_LINK1, visits: 2, exceptions: 0, requests: 2, what: "/api/cart" },
    ],
    slow: [{ xpath: X_BUTTON_INP, visits: 30, slow: 12, p75: 480 }],
  };
  // 200 visits of the page in the period.
  const friction = matchFriction(map, tree, all, rows, 200);

  it("reads the xpath of a response time, spelled with every position", () => {
    expect(keysForXpath(X_BUTTON_INP)).toContain(`${MAIN}/section[1]/button[1]`);
    expect(friction.own.get(BUTTON)).toMatchObject({ inpVisits: 30, slowVisits: 12, p75: 480 });
  });

  it("puts each signal on its element; two spellings of one element are one element", () => {
    expect(friction.own.get(LINK1)).toMatchObject({ rageVisits: 5, rageMost: 6, errorVisits: 2, requests: 2 });
    expect(friction.own.get(LINK2)).toMatchObject({ rageVisits: 2, rageMost: 4 });
    expect(friction.own.get(BUTTON)).toMatchObject({ errorVisits: 8, exceptions: 10, errorWhat: "TypeError: price is undefined" });
  });

  it("adds them up for every block around the element", () => {
    expect(friction.inside.get(CARD1)).toMatchObject({ rageVisits: 5, errorVisits: 2 });
    expect(friction.inside.get(GRID)).toMatchObject({ rageVisits: 7, rageMost: 6, errorVisits: 2, errorWhat: "/api/cart" });
    expect(friction.inside.get(HERO)).toMatchObject({ rageVisits: 0, errorVisits: 8, slowVisits: 12 });
    // The whole page: the example is the error met by the most visits.
    expect(friction.inside.get(0)).toMatchObject({ rageVisits: 7, errorVisits: 10, errorWhat: "TypeError: price is undefined" });
  });

  it("gives the page average of each signal: rage and errors over the visits that clicked, slow over all the page's visits", () => {
    // 173 = the visits of every clicked element of the test data, on the snapshot or not.
    expect(friction.average.rage).toBeCloseTo(17 / 173, 6);
    expect(friction.average.errors).toBeCloseTo(10 / 173, 6);
    expect(friction.average.slow).toBeCloseTo(12 / 200, 6);
  });

  it("a zone's share is over the visits that clicked in it", () => {
    const grid = frictionShares(friction, friction.inside.get(GRID), 25, 200)!;
    expect(grid.rage).toBe(0.28);
    expect(grid.errors).toBe(0.08);
  });

  it("never shows more than every visit", () => {
    expect(frictionShares(friction, friction.inside.get(GRID), 4, 200)!.rage).toBe(1);
  });

  it("slow responses are over all the visits of the page, the same base for every block", () => {
    // Dynatrace keeps the slowest interaction of each page view: 12 of the page's 200 visits
    // had their slowest moment, over 0.2 s, on the button, however many clicked it.
    expect(frictionShares(friction, friction.own.get(BUTTON), 40, 200)!.slow).toBe(0.06);
    expect(frictionShares(friction, friction.own.get(BUTTON), 5, 200)!.slow).toBe(0.06);
    // Never over fewer visits than were measured there (a period cut differently).
    expect(frictionShares(friction, friction.own.get(BUTTON), 5, 20)!.slow).toBe(0.4); // 12 of the 30 measured
  });

  it("a block without rage clicks or errors shows zero, not nothing", () => {
    const card2 = frictionShares(friction, friction.inside.get(CARD2), 10, 200)!;
    expect(card2.errors).toBe(0);
    expect(frictionShares(friction, undefined, 10, 200)).toMatchObject({ rage: 0, errors: 0 });
  });

  it("a block with no response time recorded says nothing about speed: it is not known to be fast", () => {
    expect(frictionShares(friction, friction.inside.get(GRID), 25, 200)!.slow).toBeNull();
    expect(frictionShares(friction, undefined, 10, 200)!.slow).toBeNull();
  });

  it("a signal Dynatrace has not answered yet says nothing", () => {
    const partial = matchFriction(map, tree, { rage: all.rage, errors: null, slow: null }, rows);
    expect(partial.loaded).toEqual({ rage: true, errors: false, slow: false });
    expect(partial.average).toMatchObject({ errors: null, slow: null });
    const shares = frictionShares(partial, partial.inside.get(GRID), 25, 200)!;
    expect(shares.rage).toBe(0.28);
    expect(shares.errors).toBeNull();
    expect(shares.slow).toBeNull();
    expect(frictionShares(null, undefined, 25, 200)).toBeNull();
  });

  it("zones can show each signal as their metric", () => {
    const inside = insideTotals(map, tree, matchClicks(map, rows));
    const n = zoneNumbers(map.elements[GRID].box, inside[GRID], 200, 200, null, { visits: 25, converted: null }, null, [], { all: friction, totals: friction.inside.get(GRID) });
    expect(zoneValue(n, "rage")).toBe(0.28);
    expect(zoneValue(n, "errors")).toBe(0.08);
    expect(zoneValue(n, "slow")).toBeNull();
    // Without friction data the zone still has its other numbers.
    const plain = zoneNumbers(map.elements[GRID].box, inside[GRID], 200, 200, null, null, null, []);
    expect(plain.friction).toBeNull();
    expect(zoneValue(plain, "rage")).toBeNull();
    expect(zoneValue(plain, "share")).toBe(0.25);
  });

  it("suggests the zones where a signal is highest", () => {
    const inside = insideTotals(map, tree, matchClicks(map, rows));
    const rage = (i: number) => frictionShares(friction, friction.inside.get(i), inside[i].visitsAtLeast, 200)!.rage;
    // Card 1: 5 of 25 visits; card 2: 2 of 10; the hero: none.
    expect(suggestZones(map, tree, inside, rage)[0]).toBe(CARD1);
  });

  it("writes response times in milliseconds, then seconds", () => {
    expect(formatMs(null)).toBe("–");
    expect(formatMs(480.4)).toBe("480 ms");
    expect(formatMs(1250)).toBe("1.3 s");
  });
});

describe("zone names by position", () => {
  // A page with a list of product cards, a list of footer links and a menu bar.
  const P = "html[1]/body[1]";
  const page: SnapshotMap = {
    areas: [],
    detail: 2,
    page: { w: 1200, h: 2000 },
    elements: [
      el(`${P}/div[1]`, box(0, 600, 1200, 600), "Hot Products (10 items)"),
      el(`${P}/div[1]/a[1]`, box(40, 600, 300, 280), "Lens Cleaning Kit (link)"),
      el(`${P}/div[1]/a[1]/div[1]`, box(40, 600, 300, 200), "Image"),
      el(`${P}/div[1]/a[1]/div[1]/p[1]`, box(40, 810, 300, 20), "“Lens Cleaning Kit”"),
      el(`${P}/div[1]/a[3]`, box(740, 600, 300, 280), "Red Flashlight (link)"),
      el(`${P}/div[1]/a[3]/button[1]`, box(760, 840, 60, 24), "Add (button)"),
      el(`${P}/footer[1]/ul[1]`, box(0, 1900, 600, 60), "Footer (5 items)"),
      el(`${P}/footer[1]/ul[1]/li[2]`, box(0, 1920, 120, 20), "Privacy (link)"),
      el(`${P}/nav[1]`, box(0, 0, 1200, 50), "Menu (4 items)"),
      el(`${P}/nav[1]/a[2]`, box(200, 5, 120, 40), "Telescopes (link)"),
      el(`${P}/section[1]/button[1]`, box(100, 300, 120, 40), "Go Shopping (button)"),
      el(`${P}/div[2]`, box(0, 1300, 1200, 300), "Offers (3 items)"),
      el(`${P}/div[2]/div[@id="offer-x"]`, box(0, 1300, 400, 300), "Winter sale"),
    ],
  };
  const tree = zoneTree(page);
  const name = (i: number) => positionName(page, tree, i);

  it("names a card in a list by its position, not by what it shows today", () => {
    expect(name(1)).toBe("Hot Products · position 1");
    expect(name(4)).toBe("Hot Products · position 3");
  });

  it("names what is inside a card by the card's position and its kind", () => {
    expect(name(2)).toBe("Hot Products · position 1 · picture");
    expect(name(3)).toBe("Hot Products · position 1 · text");
    expect(name(5)).toBe("Hot Products · position 3 · button");
  });

  it("keeps the names of lines (footer links, menu entries) and of what is outside a list", () => {
    expect(name(7)).toBeNull();
    expect(name(9)).toBeNull();
    expect(name(10)).toBeNull();
    expect(name(0)).toBeNull();
  });

  it("keeps the name when the card has an id instead of a position", () => {
    expect(name(12)).toBeNull();
  });
});

describe("names that tell elements apart", () => {
  // A menu and a footer with the same links, and a card with two links (title and price).
  const P = "html[1]/body[1]";
  const page: SnapshotMap = {
    areas: [],
    detail: 2,
    page: { w: 1200, h: 2000 },
    elements: [
      el(`${P}/header[1]`, box(0, 0, 1200, 60), "Header"),
      el(`${P}/header[1]/a[2]`, box(200, 10, 80, 30), "Binoculars (link)"),
      el(`${P}/footer[1]`, box(0, 1800, 1200, 200), "Footer"),
      el(`${P}/footer[1]/a[1]`, box(0, 1820, 80, 20), "Binoculars (link)"),
      el(`${P}/div[1]`, box(0, 600, 1200, 600), "“Best sellers” (10 items)"),
      el(`${P}/div[1]/a[1]`, box(40, 600, 300, 280), "Lens Kit (link)"),
      el(`${P}/div[1]/a[1]/div[1]`, box(40, 810, 300, 60), "“Lens Kit”"),
      el(`${P}/div[1]/a[1]/div[1]/span[2]`, box(40, 850, 300, 20), "$29 (link)"),
      el(`${P}/div[1]/a[1]/div[1]/span[1]`, box(40, 820, 300, 20), "Lens Kit (link)"),
      el(`${P}/main[1]`, box(0, 300, 1200, 200), "Offers"),
      el(`${P}/main[1]/button[1]`, box(0, 300, 100, 40), "Add (button)"),
      el(`${P}/main[1]/button[2]`, box(200, 300, 100, 40), "Add (button)"),
      el(`${P}/main[1]/h2[1]`, box(0, 260, 300, 30), "Offers"),
    ],
  };
  const tree = zoneTree(page);
  const base = page.elements.map((_, i) => positionName(page, tree, i) ?? page.elements[i].name);
  const names = distinctNames(page, tree, base);

  it("adds the block around them where two links have the same name", () => {
    expect(names[1]).toBe("Binoculars (link) · Header");
    expect(names[3]).toBe("Binoculars (link) · Footer");
  });

  it("numbers the parts of one card from the top, never naming them after what the card shows", () => {
    expect(base[7]).toBe(base[8]);
    expect(names[8]).toBe("“Best sellers” · position 1 · link 1");
    expect(names[7]).toBe("“Best sellers” · position 1 · link 2");
  });

  it("numbers what is still alike, from left to right", () => {
    expect(names[10]).toBe("Add (button 1)");
    expect(names[11]).toBe("Add (button 2)");
  });

  it("leaves other names as they are", () => {
    expect(names[5]).toBe("“Best sellers” · position 1");
    expect(names[9]).toBe("Offers");
    expect(names[12]).toBe("Offers");
  });

  it("puts what is inside a card under the card, and the card under its list", () => {
    expect(tableParent(page, tree, 7)).toBe(5);
    expect(tableParent(page, tree, 6)).toBe(5);
    expect(tableParent(page, tree, 5)).toBe(4);
    expect(tableParent(page, tree, 1)).toBe(-1);
    expect(tableParent(page, tree, 10)).toBe(-1);
  });
});
