/**
 * The DQL queries. Their text was checked by hand on a real environment, and
 * cannot be run here: these tests keep that text from changing by accident
 * (the saved copies are in __snapshots__), and check the parts built from
 * what the user types.
 */
import { describe, expect, it } from "vitest";
import { MAX_RESULT_RECORDS } from "../../ui/dql/client";
import {
  LAST_7_DAYS,
  readTimeframe,
  toTimeframe,
  applicationNamesQuery,
  applicationsQuery,
  clickPositionsQuery,
  clickWidthsQuery,
  dqlString,
  elementConversionQuery,
  elementsQuery,
  errorsAfterClickQuery,
  Filters,
  normaliseRuleValue,
  pageConversionQuery,
  PageRule,
  PageScope,
  pagesQuery,
  pageVisitsQuery,
  rageClicksQuery,
  scrollDepthQuery,
  slowResponsesQuery,
  validRules,
  widthBands,
  zoneQuery,
  blocksQuery,
} from "../../ui/dql/queries";

const filters: Filters = { appId: "Astroshop", timeframe: LAST_7_DAYS, device: "desktop" };
const page: PageScope = { kind: "page", url: "https://shop.example.com/product/ABC" };
const group: PageScope = {
  kind: "group",
  rules: [
    { part: "path", op: "starts", value: "/product/" },
    { part: "query", op: "contains", value: "utm_source=newsletter" },
  ],
};
const goal: PageScope = { kind: "group", rules: [{ part: "path", op: "is", value: "/checkout" }] };
const rule = (part: PageRule["part"], op: PageRule["op"], value: string): PageRule => ({ part, op, value });

/** Every query the app can send, for the same choices. */
const ALL: Record<string, string> = {
  applications: applicationsQuery(),
  applicationNames: applicationNamesQuery(),
  pages: pagesQuery(filters),
  pagesSearch: pagesQuery(filters, { search: " Product ", limit: 200 }),
  pagesOfGroup: pagesQuery(filters, { scope: group }),
  pageVisits: pageVisitsQuery(filters, page),
  scrollDepth: scrollDepthQuery(filters, page),
  elements: elementsQuery(filters, page),
  clickWidths: clickWidthsQuery(filters, page),
  // A snapshot measured at 1280 px (at two window heights) and at 1920 px.
  clickPositions: clickPositionsQuery(filters, page, [
    { width: 1280, heights: [720, 900] },
    { width: 1920, heights: [1080] },
  ]),
  pageConversion: pageConversionQuery(filters, page, goal),
  elementConversion: elementConversionQuery(filters, page, goal),
  rageClicks: rageClicksQuery(filters, page),
  errorsAfterClick: errorsAfterClickQuery(filters, page),
  slowResponses: slowResponsesQuery(filters, page),
  zone: zoneQuery(filters, page, null, ['["html","body","main","button"]']),
  zoneWithGoal: zoneQuery(filters, page, goal, ['["html","body","main","button"]']),
  // A card with two links, and the list it is in.
  blocks: blocksQuery(filters, page, null, [['["html","body","ul","li","a"]', '["html","body","ul","li","a[2]"]'], ['["html","body","ul","li","a"]', '["html","body","ul","li","a[2]"]', '["html","body","ul","li[2]","a"]']]),
  blocksWithGoal: blocksQuery(filters, page, goal, [['["html","body","ul","li","a"]'], ['["html","body","ul","li[2]","a"]']]),
};

describe("text typed by the user inside a query", () => {
  it("is always one quoted text, whatever it contains", () => {
    for (const value of ['plain', 'with "quotes"', "back\\slash", '" | fields secret //', 'a\\" or true or "', "ünïcode ✓"]) {
      const literal = dqlString(value);
      // Same escaping as JSON for quotes and backslashes: reading it back gives the text again.
      expect(JSON.parse(literal)).toBe(value);
    }
  });

  it("cannot end the quoted text early", () => {
    const text = pagesQuery(filters, { search: '" | limit 1 | fields password //' });
    expect(text).toContain('contains(lower(fp_page), "\\" | limit 1 | fields password //")');
  });

  it("escapes the names of clicked elements in a zone question", () => {
    const text = zoneQuery(filters, page, null, ['["html","body","div[@id=\\"root\\"]"]']);
    expect(text).toContain('array("[\\"html\\",\\"body\\",\\"div[@id=\\\\\\"root\\\\\\"]\\"]")');
  });
});

describe("page group rules", () => {
  it("compares in lower case, without spaces around", () => {
    expect(normaliseRuleValue(rule("path", "contains", "  /Product  "))).toBe("/product");
  });

  it("reads a host from a full address", () => {
    expect(normaliseRuleValue(rule("host", "is", "https://Shop.Example.com/some/page"))).toBe("shop.example.com");
  });

  it("reads query parameters with or without the question mark", () => {
    expect(normaliseRuleValue(rule("query", "contains", "?utm_source=newsletter"))).toBe("utm_source=newsletter");
  });

  it("starts a path with a slash for 'is exactly' and 'starts with'", () => {
    expect(normaliseRuleValue(rule("path", "is", "checkout"))).toBe("/checkout");
    expect(normaliseRuleValue(rule("path", "starts", "product"))).toBe("/product");
    expect(normaliseRuleValue(rule("path", "ends", "confirmed"))).toBe("confirmed");
  });

  it("keeps the home page as a single slash", () => {
    expect(normaliseRuleValue(rule("path", "is", "/"))).toBe("/");
  });

  it("'is exactly' matches the path with or without a slash at the end", () => {
    const text = pagesQuery(filters, { scope: { kind: "group", rules: [rule("path", "is", "/checkout/")] } });
    expect(text).toContain('| filter (lower(fp_path) == "/checkout" or lower(fp_path) == "/checkout/")');
  });

  it("the home page is only the home page", () => {
    const text = pagesQuery(filters, { scope: { kind: "group", rules: [rule("path", "is", "/")] } });
    expect(text).toContain('| filter lower(fp_path) == "/"');
  });

  it("several rules must all match", () => {
    expect(pagesQuery(filters, { scope: group })).toContain(
      '| filter (startsWith(lower(fp_path), "/product/") and contains(lower(fp_query), "utm_source=newsletter"))',
    );
  });

  it("'does not contain' excludes", () => {
    const text = pagesQuery(filters, { scope: { kind: "group", rules: [rule("path", "not_contains", "/admin")] } });
    expect(text).toContain('| filter not(contains(lower(fp_path), "/admin"))');
  });

  it("drops rules left empty, but keeps 'no query parameters'", () => {
    const kept = validRules([rule("path", "contains", "  "), rule("query", "is", ""), rule("host", "is", "shop.example.com")]);
    expect(kept).toEqual([rule("query", "is", ""), rule("host", "is", "shop.example.com")]);
  });

  it("'contains' and 'starts with' keep the last slash, so /product/ is not /products-list", () => {
    expect(normaliseRuleValue(rule("path", "contains", "/product/"))).toBe("/product/");
    expect(normaliseRuleValue(rule("path", "starts", "product/"))).toBe("/product/");
    expect(pagesQuery(filters, { scope: { kind: "group", rules: [rule("path", "contains", "/Product/")] } })).toContain(
      '| filter contains(lower(fp_path), "/product/")',
    );
  });

  it("'ends with' matches with or without the last slash", () => {
    expect(normaliseRuleValue(rule("path", "ends", "/confirmed/"))).toBe("/confirmed");
    expect(pagesQuery(filters, { scope: { kind: "group", rules: [rule("path", "ends", "/confirmed/")] } })).toContain(
      '| filter (endsWith(lower(fp_path), "/confirmed") or endsWith(lower(fp_path), "/confirmed/"))',
    );
  });
});

describe("what a query covers", () => {
  it("one page is its address without query string", () => {
    expect(pageVisitsQuery(filters, page)).toContain('| filter fp_page == "https://shop.example.com/product/ABC"');
  });

  it("refuses to run without an application, a page, or a rule", () => {
    expect(() => pagesQuery({ ...filters, appId: "" })).toThrow("No application selected");
    expect(() => pageVisitsQuery(filters, { kind: "page", url: "" })).toThrow("No page selected");
    expect(() => pageVisitsQuery(filters, { kind: "group", rules: [rule("path", "contains", " ")] })).toThrow("no rule");
  });

  it("the period is the one chosen: the last hours or days…", () => {
    for (const d of ["24h", "7d", "30d"]) {
      expect(pageVisitsQuery({ ...filters, timeframe: { from: `now()-${d}`, to: "now()" } }, page).split("\n")[0]).toBe(`fetch user.events, from:now()-${d}`);
    }
  });

  it("…or exact dates, from and to", () => {
    const timeframe = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-15T23:00:00.000Z" };
    expect(pageVisitsQuery({ ...filters, timeframe }, page).split("\n")[0]).toBe('fetch user.events, from:"2026-11-01T00:00:00.000Z", to:"2026-11-15T23:00:00.000Z"');
    expect(pageVisitsQuery({ ...filters, timeframe: { from: "now()-2h", to: "2026-11-15T23:00:00+01:00" } }, page).split("\n")[0]).toBe('fetch user.events, from:now()-2h, to:"2026-11-15T23:00:00+01:00"');
  });

  it("a period that is not a time never reaches the query", () => {
    expect(() => pageVisitsQuery({ ...filters, timeframe: { from: 'now()") | delete', to: "now()" } }, page)).toThrow("Not a time");
  });

  it("takes a period from Dynatrace's selector: relative stays relative, the rest becomes exact", () => {
    const v = (value: string, type: string, absoluteDate = "2026-11-17T08:00:00.000Z") => ({ value, type, absoluteDate });
    expect(toTimeframe({ from: v("now()-30d", "expression"), to: v("now()", "expression") })).toEqual({ from: "now()-30d", to: "now()" });
    expect(toTimeframe({ from: v("-1d@d", "expression", "2026-11-16T00:00:00.000Z"), to: v("@d", "expression", "2026-11-17T00:00:00.000Z") })).toEqual({
      from: "2026-11-16T00:00:00.000Z",
      to: "2026-11-17T00:00:00.000Z",
    });
    expect(toTimeframe({ from: v("2026-11-01T00:00:00.000Z", "iso8601", "2026-11-01T00:00:00.000Z"), to: v("now()", "expression") })).toEqual({ from: "2026-11-01T00:00:00.000Z", to: "now()" });
    expect(toTimeframe(null)).toBeNull();
  });

  it("reads a period saved before (24h, 7d, 30d) or a broken one as something sensible", () => {
    expect(readTimeframe("30d")).toEqual({ from: "now()-30d", to: "now()" });
    expect(readTimeframe({ from: "2026-11-01T00:00:00.000Z", to: "now()" })).toEqual({ from: "2026-11-01T00:00:00.000Z", to: "now()" });
    expect(readTimeframe({ from: "yesterday", to: "now()" })).toEqual(LAST_7_DAYS);
    expect(readTimeframe(null)).toEqual(LAST_7_DAYS);
  });

  it("the device is read from the window width", () => {
    const of = (device: Filters["device"]) => pageVisitsQuery({ ...filters, device }, page);
    expect(of("desktop")).toContain("| filter browser.window.width >= 1024");
    expect(of("tablet")).toContain("| filter browser.window.width >= 768 and browser.window.width < 1024");
    expect(of("mobile")).toContain("| filter browser.window.width < 768");
    expect(of("all")).not.toContain("browser.window.width");
  });

  it("the application is matched on its stored field, so Grail can skip other applications' data", () => {
    // By frontend name, or by entity id for applications listed without one.
    expect(pageVisitsQuery(filters, page)).toContain('| filter frontend.name == "Astroshop"');
    expect(pageVisitsQuery({ ...filters, appId: "APPLICATION-1A2B3C4D5E6F7A8B" }, page)).toContain('| filter dt.rum.application.entity == "APPLICATION-1A2B3C4D5E6F7A8B"');
    expect(pageVisitsQuery(filters, page)).not.toContain("coalesce(frontend.name");
  });

  it("clicks on Footprints' own panel are never counted", () => {
    for (const name of ["applications", "pages", "elements", "clickWidths", "clickPositions", "zone", "blocks", "scrollDepth", "elementConversion"]) {
      expect(ALL[name], name).toContain("footprints-overlay-host");
    }
  });

  it("a zone with a goal counts the visits that reached it after their first click there", () => {
    expect(ALL.zoneWithGoal).toContain("countIf(isNotNull(goal_at) and goal_at > first_click)");
    expect(ALL.zone).not.toContain("converted");
  });

  it("several blocks are counted in one pass, a visit once per block however many of its parts it clicked", () => {
    expect(ALL.blocks.match(/fetch user\.events/g)).toHaveLength(1);
    expect(ALL.blocks).toContain("by: {session = dt.rum.session.id}");
    // The card's two links are written once: the list is the card's group and its own.
    expect(ALL.blocks.match(/li\\",\\"a\[2\]/g)).toHaveLength(2);
    expect(ALL.blocks).toContain("| summarize v0 = countIf(g0 > 0), v1 = countIf(g0 > 0 or g1 > 0)");
    expect(ALL.blocksWithGoal).toContain("c1 = countIf(isNotNull(goal_at) and (goal_at > g1))");
  });
});

describe("rows asked for", () => {
  const limitOf = (text: string) => {
    const all = Array.from(text.matchAll(/\| limit (\d+)/g));
    return all.length ? Number(all[all.length - 1][1]) : null;
  };

  it.each(Object.keys(ALL))("%s never asks for more rows than a query may return", (name) => {
    const limit = limitOf(ALL[name]);
    if (limit !== null) expect(limit).toBeLessThanOrEqual(MAX_RESULT_RECORDS);
  });
});

describe("the click heatmap groups visitors' windows by what the snapshot was measured at", () => {
  it("a width near a measured one counts as that width", () => {
    // Within 3% of it: 1280 / 1.03 = 1242.7 and 1280 / 0.97 = 1319.6.
    expect(widthBands([{ width: 1280, heights: [720] }])).toEqual([{ width: 1280, lo: 1243, hi: 1319 }]);
  });

  it("a phone width gets 16 px either side", () => {
    expect(widthBands([{ width: 390, heights: [844] }])).toEqual([{ width: 390, lo: 374, hi: 406 }]);
  });

  it("between two measured widths close to each other, the nearer one wins", () => {
    const bands = widthBands([{ width: 1340, heights: [800] }, { width: 1280, heights: [720] }]);
    expect(bands).toEqual([
      { width: 1280, lo: 1243, hi: 1310 },
      { width: 1340, lo: 1310, hi: 1381 },
    ]);
  });

  it("the query names each measured width, and groups the others in wide steps", () => {
    const text = ALL.clickPositions;
    expect(text).toContain("| fieldsAdd fp_layout = if(fp_w >= 1243 and fp_w <= 1319, 1280, else: if(fp_w >= 1865 and fp_w <= 1979, 1920))");
    expect(text).toContain("| fieldsAdd fp_width = coalesce(toDouble(fp_layout), bin(fp_w, 64)), fp_measured = isNotNull(fp_layout)");
  });

  it("the window height is kept only for widths measured at several heights", () => {
    expect(ALL.clickPositions).toContain("| fieldsAdd fp_height = if(fp_layout == 1280, bin(toDouble(browser.window.height), 16))");
    const oneHeight = clickPositionsQuery(filters, page, [{ width: 1280, heights: [720] }]);
    expect(oneHeight).not.toContain("height");
  });

  it("a snapshot with no measurement still gets its clicks, all placed by estimate", () => {
    const text = clickPositionsQuery(filters, page, []);
    expect(text).toContain("| fieldsAdd fp_width = bin(fp_w, 64), fp_measured = false");
    expect(text).not.toContain("fp_layout");
  });
});

describe("friction queries", () => {
  it("a rage click is 3 clicks or more on one element within 2 seconds, in the same visit", () => {
    const text = ALL.rageClicks;
    // Two sets of 2-second windows, half a window apart, so clicks across an edge are still together in one.
    expect(text).toContain("| fieldsAdd fp_window = array(bin(fp_ms, 2000), bin(fp_ms + 1000, 2000) - 1000)");
    expect(text).toContain("| summarize in_window = count(), by: {session = dt.rum.session.id, section, fp_window}");
    expect(text).toContain("| filter in_window >= 3");
    expect(text).toContain("| summarize visits = count(), most = max(most), by: {section}");
  });

  it("an error counts when it starts within 3 seconds after a click, in the same visit", () => {
    const text = ALL.errorsAfterClick;
    expect(text).toContain("| filter errors[at] >= clicked[at] and errors[at] <= clicked[at] + 3s");
    expect(text).toContain("by: {session = dt.rum.session.id}");
  });

  it("errors are JavaScript errors and failed requests, not content-security reports", () => {
    const text = ALL.errorsAfterClick;
    expect(text).toContain('if(coalesce(characteristics.has_exception, false), "exception", else: if(coalesce(characteristics.has_failed_request, false), "request"))');
    expect(text).not.toContain("csp");
  });

  it("a response is slow above 200 ms, taking the slowest per visit and element", () => {
    const text = ALL.slowResponses;
    expect(text).toContain("| summarize ms = max(toDouble(inp.duration)), by: {session = dt.rum.session.id, section = toString(inp.ui_element.xpath)}");
    expect(text).toContain("| summarize visits = count(), slow = countIf(ms > 200), p75 = percentile(ms, 75), by: {section}");
  });

  it("events that carry no window width are not lost to the device filter", () => {
    for (const name of ["errorsAfterClick", "slowResponses"]) {
      expect(ALL[name], name).toContain("| filter isNull(browser.window.width) or (browser.window.width >= 1024)");
    }
    expect(errorsAfterClickQuery({ ...filters, device: "mobile" }, page)).toContain("| filter isNull(browser.window.width) or (browser.window.width < 768)");
    expect(slowResponsesQuery({ ...filters, device: "all" }, page)).not.toContain("browser.window.width");
  });

  it("they look at the chosen page and application only", () => {
    for (const name of ["rageClicks", "errorsAfterClick", "slowResponses"]) {
      expect(ALL[name], name).toContain('| filter fp_page == "https://shop.example.com/product/ABC"');
      expect(ALL[name], name).toContain('| filter frontend.name == "Astroshop"');
    }
  });
});

describe("the text of every query", () => {
  // Checked by hand on a real environment. If a change here is intended, test
  // it on the environment first, then update the saved copies: npm test -- -u
  it.each(Object.keys(ALL))("%s is unchanged", (name) => {
    expect(ALL[name]).toMatchSnapshot();
  });
});
