/**
 * Planning an automatic snapshot: which window sizes the page is pictured
 * and measured at, from the sizes visitors use.
 */
import { describe, expect, it } from "vitest";
import { MAX_SIZES, planSizes, versionAtLeast } from "../../ui/lib/extension";

describe("window sizes of an automatic snapshot", () => {
  it("takes the picture in the window most visitors use, and measures the next one", () => {
    // The playground's traffic.
    const plan = planSizes(
      [
        { width: 1280, height: 720, clicks: 46522 },
        { width: 1920, height: 1080, clicks: 11643 },
        { width: 2133, height: 1032, clicks: 1 },
      ],
      "desktop",
    );
    expect(plan.main).toEqual({ width: 1280, height: 720 });
    expect(plan.others).toContainEqual({ width: 1920, height: 1080 });
    expect(plan.coverage).toBeGreaterThan(0.99);
  });

  it("also measures a short and a tall window when heights vary", () => {
    const plan = planSizes(
      [
        { width: 1440, height: 760, clicks: 100 },
        { width: 1440, height: 800, clicks: 300 },
        { width: 1440, height: 900, clicks: 400 },
        { width: 1440, height: 1100, clicks: 200 },
      ],
      "desktop",
    );
    expect(plan.main).toEqual({ width: 1440, height: 900 });
    const heights = [plan.main, ...plan.others].map((s) => s.height).sort((a, b) => a - b);
    expect(heights.length).toBeGreaterThanOrEqual(3);
    expect(heights[0]).toBeLessThanOrEqual(800);
    expect(heights[heights.length - 1]).toBeGreaterThanOrEqual(1100);
  });

  it("falls back to a common size without data", () => {
    expect(planSizes([], "desktop").main).toEqual({ width: 1440, height: 900 });
    expect(planSizes([], "mobile").main).toEqual({ width: 390, height: 844 });
    expect(planSizes([], "desktop").coverage).toBe(0);
  });

  it("uses only the widths of the device asked for", () => {
    const sizes = [
      { width: 1920, height: 1080, clicks: 900 },
      { width: 390, height: 844, clicks: 80 },
      { width: 360, height: 800, clicks: 20 },
      { width: 820, height: 1180, clicks: 500 }, // a tablet: neither
    ];
    expect(planSizes(sizes, "mobile").main).toEqual({ width: 390, height: 844 });
    expect(planSizes(sizes, "desktop").main).toEqual({ width: 1920, height: 1080 });
    const widths = [planSizes(sizes, "mobile").main, ...planSizes(sizes, "mobile").others].map((s) => s.width);
    expect(widths).not.toContain(820);
    expect(widths).not.toContain(1920);
  });

  it("treats widths a few pixels apart as one", () => {
    const plan = planSizes(
      [
        { width: 1280, height: 720, clicks: 500 },
        { width: 1290, height: 720, clicks: 400 },
        { width: 1920, height: 1080, clicks: 100 },
      ],
      "desktop",
    );
    const widths = new Set([plan.main, ...plan.others].map((s) => s.width));
    expect(widths.has(1280)).toBe(true);
    expect(widths.has(1290)).toBe(false);
  });

  it("never plans more window sizes than the limit", () => {
    const many = Array.from({ length: 40 }, (_, k) => ({ width: 1024 + k * 60, height: 600 + k * 20, clicks: 10 }));
    const plan = planSizes(many, "desktop");
    expect(plan.others.length + 1).toBeLessThanOrEqual(MAX_SIZES);
  });

  it("ignores impossible window heights", () => {
    const plan = planSizes([{ width: 1440, height: 40, clicks: 100 }], "desktop");
    expect(plan.main).toEqual({ width: 1440, height: 900 });
  });
});

describe("extension version check", () => {
  it("compares versions number by number", () => {
    expect(versionAtLeast("0.5.4", "0.5.4")).toBe(true);
    expect(versionAtLeast("0.5.10", "0.5.4")).toBe(true);
    expect(versionAtLeast("1.0.0", "0.5.4")).toBe(true);
    expect(versionAtLeast("0.5.3", "0.5.4")).toBe(false);
    expect(versionAtLeast("0.4.9", "0.5.4")).toBe(false);
  });

  it("no extension is never recent enough", () => {
    expect(versionAtLeast(null, "0.5.4")).toBe(false);
  });
});
