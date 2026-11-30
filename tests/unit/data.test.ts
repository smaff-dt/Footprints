/**
 * Reading Dynatrace rows. Grail sends whole numbers as text and xpaths as the
 * text of a list: these tests use rows shaped like the real ones.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../ui/dql/client", async (original) => ({
  ...(await original<typeof import("../../ui/dql/client")>()),
  runQuery: vi.fn(),
}));

import { num, runQuery, str } from "../../ui/dql/client";
import { LAST_7_DAYS, type Filters, type PageScope } from "../../ui/dql/queries";
import { loadClickWidths, loadPageElements, loadPageVisits, loadScrollDepth, mapErrors, mapRage, mapSlow, searchPages } from "../../ui/hooks/data";

const filters: Filters = { appId: "Astroshop", timeframe: LAST_7_DAYS, device: "desktop" };
const page: PageScope = { kind: "page", url: "https://shop.example.com/" };
const answer = (rows: Record<string, unknown>[]) => vi.mocked(runQuery).mockResolvedValueOnce(rows);

beforeEach(() => vi.mocked(runQuery).mockReset());

describe("numbers and texts from Grail", () => {
  it("reads numbers sent as text", () => {
    expect(num("46522")).toBe(46522);
    expect(num(12.5)).toBe(12.5);
  });

  it("reads anything else as zero", () => {
    expect(num(null)).toBe(0);
    expect(num(undefined)).toBe(0);
    expect(num("")).toBe(0);
    expect(num("many")).toBe(0);
  });

  it("reads a missing text as empty", () => {
    expect(str(null)).toBe("");
    expect(str(undefined)).toBe("");
    expect(str(12)).toBe("12");
  });
});

describe("clicked elements", () => {
  it("reads each row's xpath, numbers and name", async () => {
    answer([{ section: '["html","body","main","button"]', clicks: "9000", visits: "8000", name: "Shop now", tag: "button", node: "button" }]);
    expect(await loadPageElements(filters, page)).toEqual([
      { xpath: ["html", "body", "main", "button"], raw: '["html","body","main","button"]', clicks: 9000, visits: 8000, label: "Shop now (button)" },
    ]);
  });

  it("skips rows without a readable xpath", async () => {
    answer([
      { section: "not a list", clicks: "5", visits: "5" },
      { section: "[]", clicks: "5", visits: "5" },
      { section: null, clicks: "5", visits: "5" },
      { section: '["html","body"]', clicks: "700", visits: "650", tag: "body" },
    ]);
    const rows = await loadPageElements(filters, page);
    expect(rows).toHaveLength(1);
    expect(rows[0].xpath).toEqual(["html", "body"]);
  });
});

describe("scroll depth", () => {
  it("orders the steps from the top and counts the visits", async () => {
    answer([
      { depth: "1300", visits: "20000" },
      { depth: "900", visits: "20000" },
      { depth: "2000", visits: "0" },
      { depth: "-50", visits: "3" },
    ]);
    expect(await loadScrollDepth(filters, page)).toEqual({ step: 50, steps: [[900, 20000], [1300, 20000]], visits: 40000 });
  });

  it("is empty when nobody scrolled", async () => {
    answer([]);
    expect(await loadScrollDepth(filters, page)).toEqual({ step: 50, steps: [], visits: 0 });
  });
});

describe("window sizes and visits", () => {
  it("keeps sizes with a width; a missing height stays unknown", async () => {
    answer([
      { width: "1280", height: "720", clicks: "900" },
      { width: "1920", height: null, clicks: "200" },
      { width: null, height: "800", clicks: "5" },
    ]);
    expect(await loadClickWidths(filters, page)).toEqual([
      { width: 1280, height: 720, clicks: 900 },
      { width: 1920, height: undefined, clicks: 200 },
    ]);
  });

  it("reads the visits of a page, zero when there is no row", async () => {
    answer([{ visits: "40000" }]);
    expect(await loadPageVisits(filters, page)).toBe(40000);
    answer([]);
    expect(await loadPageVisits(filters, page)).toBe(0);
  });

  it("searching pages asks Dynatrace for the text typed", async () => {
    answer([{ fp_page: "https://shop.example.com/product/P1", clicks: "100", visits: "80" }, { fp_page: "", clicks: "1", visits: "1" }]);
    const found = await searchPages(filters, "Product");
    expect(found).toEqual([{ url: "https://shop.example.com/product/P1", clicks: 100, visits: 80 }]);
    expect(vi.mocked(runQuery).mock.calls[0][0]).toContain('contains(lower(fp_page), "product")');
  });
});

describe("friction rows", () => {
  const section = '["html","body","main","button"]';
  const xpath = ["html", "body", "main", "button"];

  it("reads rage clicks", () => {
    expect(mapRage([{ section, visits: "37", most: "7" }])).toEqual([{ xpath, visits: 37, most: 7 }]);
  });

  it("reads errors after a click, with a short example", () => {
    const [row] = mapErrors([{ section, visits: "12", exceptions: "15", requests: "0", what: `  TypeError: ${"x".repeat(400)}` }]);
    expect(row).toMatchObject({ xpath, visits: 12, exceptions: 15, requests: 0 });
    expect(row.what.startsWith("TypeError: x")).toBe(true);
    expect(row.what.length).toBe(200);
  });

  it("reads response times; a missing example or time is empty, not text", () => {
    expect(mapSlow([{ section: '["html[1]","body[1]","button[1]"]', visits: "30", slow: "12", p75: 480.5 }])).toEqual([
      { xpath: ["html[1]", "body[1]", "button[1]"], visits: 30, slow: 12, p75: 480.5 },
    ]);
    expect(mapErrors([{ section, visits: "3", exceptions: "3", requests: "0", what: null }])[0].what).toBe("");
  });

  it("skips rows without an element or without visits", () => {
    expect(mapRage([{ section: null, visits: "5", most: "3" }, { section: "oops", visits: "5", most: "3" }, { section, visits: "0", most: "0" }])).toEqual([]);
    expect(mapErrors([{ section: "[]", visits: "5" }])).toEqual([]);
    expect(mapSlow([{ section: null, visits: "5" }])).toEqual([]);
  });
});
