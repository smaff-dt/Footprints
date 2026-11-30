/**
 * Window heights (tests/overlay/height_test.py makes auto-height.json: a page
 * whose hero is 45% of the window height, taken at 1280 x 900 and measured at
 * 1280 x 720 and 1280 x 1080).
 *
 * - planSizes: with the playground's traffic (most clicks from 1280 x 720
 *   windows, some from 1920 x 1080), the picture is taken at 1280 x 720.
 * - placeClicks: a click at the centre of a button, seen in a 720, 810 (not
 *   measured: in between) or 1080 px tall window, lands at the centre of the
 *   button on the snapshot, not on its top or bottom edge.
 * - A click far from where its element was is estimated within the element,
 *   not pinned to an edge.
 * - Snapshots from before 0.5.4 (layouts without a height) still work.
 */
import { readFileSync } from "fs";
import { layoutBox, layoutsOf, placeClicks } from "../../ui/lib/snapshotMath";
import { planSizes } from "../../ui/lib/extension";

let failed = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`, detail);
};

// ── Plan ────────────────────────────────────────────────────────────────────
const playground = [
  { width: 1280, height: 720, clicks: 46522 },
  { width: 1920, height: 1080, clicks: 11643 },
  { width: 2133, height: 1032, clicks: 1 },
];
const plan = planSizes(playground, "desktop");
check("picture taken in the window most visitors use (1280 x 720)", plan.main.width === 1280 && plan.main.height === 720, plan.main);
check("1920 x 1080 measured too", plan.others.some((s) => s.width === 1920 && s.height === 1080), plan.others);

const spreadOut = [
  { width: 1440, height: 760, clicks: 100 },
  { width: 1440, height: 800, clicks: 300 },
  { width: 1440, height: 900, clicks: 400 },
  { width: 1440, height: 1100, clicks: 200 },
];
const plan2 = planSizes(spreadOut, "desktop");
const heights = [plan2.main, ...plan2.others].filter((s) => s.width === 1440).map((s) => s.height).sort((a, b) => a - b);
check("varied heights: the main width is also measured short and tall", heights.length >= 3 && heights[0] <= 800 && heights[heights.length - 1] >= 1100, heights);
check("no data: 1440 x 900", JSON.stringify(planSizes([], "desktop").main) === JSON.stringify({ width: 1440, height: 900 }));
check("at most 8 window sizes", planSizes(Array.from({ length: 40 }, (_, k) => ({ width: 1024 + k * 60, height: 600 + k * 20, clicks: 10 })), "desktop").others.length <= 7);

// ── Placing ─────────────────────────────────────────────────────────────────
const snap = JSON.parse(readFileSync(process.argv[2] || "tests/overlay/auto-height.json", "utf8"));
const map = snap.map;
const layouts = layoutsOf(snap);
const index = map.elements.findIndex((e: any, k: number) => e.name.startsWith("Add") && String(k) in snap.layouts[0].boxes);
const target = map.elements[index].box;
const xpath = JSON.parse(map.elements[index].keys[0]);
const at = (h: number) => layouts.find((l) => l.width === 1280 && l.height === h)!.boxes[String(index)];
const centre = (b: any) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

const between = layoutBox(layouts, index, 1280, 810)!;
check("810 px tall window: the button is half way between 720 and 900", Math.abs(between.y - (at(720).y + at(900).y) / 2) <= 1, { at720: at(720).y, at810: between.y, at900: at(900).y });

const cell = 8;
const clickAt = (h: number, box: any, clicks: number) => {
  const c = centre(box);
  return { xpath, width: 1280, height: h, x: Math.floor(c.x / cell) * cell, y: Math.floor(c.y / cell) * cell, clicks };
};
for (const [h, box] of [[720, at(720)], [810, between], [1080, at(1080)]] as const) {
  const placed = placeClicks(map, layouts, [clickAt(h, box, 5)], cell);
  const p = { x: placed.cells[0].x + cell / 2, y: placed.cells[0].y + cell / 2 };
  const c = centre(target);
  check(`click at the button's centre in a ${h} px tall window lands at its centre on the snapshot`, Math.abs(p.x - c.x) <= cell && Math.abs(p.y - c.y) <= cell && placed.exact === 5, { placed: p, centre: c });
}

// Before: every layout of a width counted as the picture's height. A click from a
// 720 px window was then 81 px above the button, pinned to its top edge.
const old = layoutsOf({ ...snap, layouts: snap.layouts.filter((l: any) => l.height === 900).map(({ height, ...l }: any) => l) });
const pinned = placeClicks(map, old, [clickAt(720, at(720), 5)], cell);
check("old snapshot (no heights) still places clicks", pinned.exact + pinned.approx === 5, pinned);

// Far outside where the element was: estimated within it, not on its edge.
const far = placeClicks(
  map,
  layouts,
  [
    { xpath, width: 1280, height: 900, x: at(900).x + 8, y: at(900).y - 400, clicks: 3 },
    { xpath, width: 1280, height: 900, x: at(900).x + 16, y: at(900).y - 380, clicks: 3 },
  ],
  cell,
);
const ys = far.cells.map((c) => c.y + cell / 2);
check("clicks far from their element are estimated, not pinned to an edge", far.approx === 6 && ys.some((y) => y > target.y + 2), { approx: far.approx, ys, top: target.y });

if (failed) {
  console.log(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("all checks passed");
