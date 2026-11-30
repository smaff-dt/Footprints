/**
 * Names shown to the user: elements, pages, page groups, dates, and the
 * small facts kept with each snapshot.
 */
import { describe, expect, it } from "vitest";
import { deviceName, formatInt, formatPeriod, formatRelative } from "../../ui/lib/format";
import { elementLabel, pageHost, pagePath } from "../../ui/lib/labels";
import { choicesFor, describeRules, labelForKey, looseChoice, PageGroup, pageName } from "../../ui/lib/pages";
import { isSnapshot, pageHash } from "../../ui/lib/snapshots";

describe("element names", () => {
  it("prefers the name Dynatrace captured", () => {
    expect(elementLabel("Add to cart", "button[2]", "button")).toBe("Add to cart (button)");
    expect(elementLabel("Telescopes", "a", "a")).toBe("Telescopes (link)");
  });

  it("falls back to the element's id when the name is masked or missing", () => {
    expect(elementLabel("masked", 'button[@id="loginForm:submit"]', "button")).toBe("Submit (button)");
    expect(elementLabel("", 'input[@id=\\"checkoutEmail\\"]', "input")).toBe("Checkout email (input field)");
  });

  it("falls back to the kind of element", () => {
    expect(elementLabel("", "div[3]", "div")).toBe("Area");
    expect(elementLabel("", "img", "")).toBe("Image");
  });

  it("does not show a CSS-like name as if it were text", () => {
    expect(elementLabel("div .product-card", "div[2]", "div")).toBe("Area");
  });
});

describe("page names", () => {
  it("shows the path; the home page says so", () => {
    expect(pageName("https://shop.example.com/product/2ZYFJ3GM2N")).toBe("/product/2ZYFJ3GM2N");
    expect(pageName("https://shop.example.com/")).toBe("/ (home page)");
    expect(pagePath("https://shop.example.com")).toBe("/");
    expect(pageHost("https://shop.example.com:8443/x")).toBe("shop.example.com:8443");
  });

  it("copes with something that is not an address", () => {
    expect(pagePath("not an address")).toBe("not an address");
    expect(pageHost("not an address")).toBe("");
  });
});

describe("page groups", () => {
  const groups: PageGroup[] = [
    { id: "g1", appId: "Astroshop", name: "Product pages", rules: [{ part: "path", op: "contains", value: "/product/" }] },
    { id: "g2", appId: "easyTrade", name: "Trading", rules: [{ part: "host", op: "is", value: "trade.example.com" }] },
  ];
  const pages = [
    { url: "https://shop.example.com/", clicks: 90, visits: 50 },
    { url: "https://shop.example.com/cart", clicks: 30, visits: 20 },
  ];

  it("describes rules in words", () => {
    expect(
      describeRules([
        { part: "path", op: "is", value: "/" },
        { part: "query", op: "contains", value: "utm" },
      ]),
    ).toBe("Path is exactly “/” and query parameters contains “utm”");
  });

  it("offers the application's own groups first, then its pages", () => {
    const choices = choicesFor(pages, groups, "Astroshop");
    expect(choices.map((c) => c.key)).toEqual(["group:g1", "https://shop.example.com/", "https://shop.example.com/cart"]);
    expect(choices[0].scope).toEqual({ kind: "group", rules: groups[0].rules });
    expect(choices[1].label).toBe("/ (home page)");
    expect(choices[1].visits).toBe(50);
  });

  it("adds the host when the application has several", () => {
    const choices = choicesFor([...pages, { url: "https://blog.example.com/", clicks: 5, visits: 5 }], [], "Astroshop");
    expect(choices[0].label).toBe("/ (home page) · shop.example.com");
  });

  it("accepts a page address that is not in the list, but nothing else", () => {
    expect(looseChoice("https://shop.example.com/sale")?.scope).toEqual({ kind: "page", url: "https://shop.example.com/sale" });
    expect(looseChoice("group:g1")).toBeNull();
    expect(looseChoice("javascript:alert(1)")).toBeNull();
    expect(looseChoice("")).toBeNull();
  });

  it("names a snapshot's page or group", () => {
    expect(labelForKey("group:g1", groups)).toBe("Product pages");
    expect(labelForKey("group:gone", groups)).toBe("Page group");
    expect(labelForKey("https://shop.example.com/cart", groups)).toBe("/cart");
  });
});

describe("dates and numbers", () => {
  const now = new Date(2026, 10, 11, 15, 0);

  it("says today and yesterday", () => {
    expect(formatRelative(new Date(2026, 10, 11, 9, 5).toISOString(), now)).toMatch(/^Today, /);
    expect(formatRelative(new Date(2026, 10, 10, 23, 50).toISOString(), now)).toMatch(/^Yesterday, /);
  });

  it("adds the year only for another year", () => {
    expect(formatRelative(new Date(2026, 9, 18, 12, 0).toISOString(), now)).not.toMatch(/2026/);
    expect(formatRelative(new Date(2025, 9, 18, 12, 0).toISOString(), now)).toMatch(/2025/);
  });

  it("leaves a date it cannot read as it is", () => {
    expect(formatRelative("not a date", now)).toBe("not a date");
  });

  it("writes whole numbers with separators", () => {
    expect(formatInt(46522.4)).toBe("46,522");
  });

  it("names devices", () => {
    expect(deviceName("mobile")).toBe("Mobile");
    expect(deviceName("desktop")).toBe("Desktop");
  });
});

describe("snapshots", () => {
  const good = {
    kind: "footprints-snapshot",
    page: "https://shop.example.com/",
    image: { dataUrl: "data:image/jpeg;base64,AAAA", width: 10, height: 10, scale: 1 },
    map: { areas: [], elements: [], page: { w: 10, h: 10 }, detail: 2 },
  };

  it("recognises a snapshot", () => {
    expect(isSnapshot(good)).toBe(true);
  });

  it("refuses anything else", () => {
    expect(isSnapshot(null)).toBe(false);
    expect(isSnapshot({ ...good, kind: "footprints-page" })).toBe(false);
    expect(isSnapshot({ ...good, map: { areas: [] } })).toBe(false);
    // The picture must be a picture inside the document, never an address to load.
    expect(isSnapshot({ ...good, image: { ...good.image, dataUrl: "https://evil.example.com/x.jpg" } })).toBe(false);
    expect(isSnapshot({ ...good, image: { ...good.image, dataUrl: "data:text/html,<script>" } })).toBe(false);
  });

  it("gives a page the same short code every time", () => {
    expect(pageHash("https://shop.example.com/")).toBe(pageHash("https://shop.example.com/"));
    expect(pageHash("https://shop.example.com/")).toMatch(/^[0-9a-f]{8}$/);
    expect(pageHash("https://shop.example.com/")).not.toBe(pageHash("https://shop.example.com/cart"));
  });
});

describe("periods in words", () => {
  it("says the last hours or days", () => {
    expect(formatPeriod({ from: "now()-7d", to: "now()" })).toBe("Last 7 days");
    expect(formatPeriod({ from: "now()-24h", to: "now()" })).toBe("Last 24 hours");
    expect(formatPeriod({ from: "now()-1d", to: "now()" })).toBe("Last day");
  });

  it("says a period that ends before now", () => {
    expect(formatPeriod({ from: "now()-60d", to: "now()-30d" })).toBe("60 days ago – 30 days ago");
    expect(formatPeriod({ from: "2026-11-01T00:00:00.000Z", to: "now()" })).toMatch(/2026.* – now$/);
  });
});
