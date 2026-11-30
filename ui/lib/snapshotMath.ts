/**
 * Numbers on a snapshot: recorded clicks are matched to the snapshot's map,
 * then summed per zone (any block of the page). Exposure comes from the
 * scroll-depth distribution, using each block's position on the snapshot.
 */
import type { ErrorRow, PageElement, RageRow, ScrollDepth, SlowRow } from "../hooks/data";
import type { Box, Layout, SnapshotMap } from "./snapshots";

// ── Matching recorded xpaths to the map ──────────────────────────────────────

const HEADING = /^h[1-6]$/i;

/** Possible canonical spellings of one recorded xpath segment. */
function segmentVariants(raw: string): string[] {
  const seg = raw.trim().replace(/\\"/g, '"');
  let m: RegExpExecArray | null;
  if ((m = /^([a-zA-Z][\w-]*?)\[@id="(.+?)"\]$/.exec(seg))) return [`${m[1].toLowerCase()}[@id="${m[2]}"]`];
  if ((m = /^([a-zA-Z][\w-]*?)@id="(.+?)"$/.exec(seg))) return [`${m[1].toLowerCase()}[@id="${m[2]}"]`];
  if ((m = /^([a-zA-Z][\w-]*)\[(\d+)\]$/.exec(seg))) return [`${m[1].toLowerCase()}[${m[2]}]`];
  if (!HEADING.test(seg) && (m = /^([a-zA-Z](?:[\w-]*?[a-zA-Z-])?)(\d+)$/.exec(seg))) {
    // `div2` is the second div — but `app-offer2` may be a tag name.
    return [`${m[1].toLowerCase()}[${m[2]}]`, `${seg.toLowerCase()}[1]`];
  }
  if ((m = /^([a-zA-Z][\w-]*)$/.exec(seg))) return [`${m[1].toLowerCase()}[1]`];
  return [];
}

/** Every key a recorded xpath could have in a snapshot map. */
export function keysForXpath(xpath: string[]): string[] {
  const keys = [JSON.stringify(xpath)];
  if (xpath.length === 0) return keys;
  let prefix = "";
  let rest = xpath;
  const anchor = /^\/\/\*\[@id=\\?"(.+?)\\?"\]$/.exec(xpath[0]);
  if (anchor) {
    prefix = `#${anchor[1]}`;
    rest = xpath.slice(1);
  }
  let combos: string[][] = [[]];
  for (const seg of rest) {
    const variants = segmentVariants(seg);
    if (variants.length === 0) return keys;
    const next: string[][] = [];
    for (const c of combos) for (const v of variants) next.push([...c, v]);
    combos = next.slice(0, 16);
  }
  for (const c of combos) {
    if (prefix) keys.push(c.length ? `${prefix}/${c.join("/")}` : prefix);
    else keys.push(c.join("/"));
  }
  return keys;
}

export interface MatchedElement {
  index: number; // position in map.elements
  clicks: number;
  visits: number;
}

export interface Matching {
  byElement: Map<number, MatchedElement>;
  /** The recorded rows that landed on each element. */
  rowsByElement: Map<number, PageElement[]>;
  matchedClicks: number;
  totalClicks: number;
}

export function matchClicks(map: SnapshotMap, rows: PageElement[]): Matching {
  const index = new Map<string, number>();
  map.elements.forEach((e, i) => {
    for (const k of e.keys) if (!index.has(k)) index.set(k, i);
  });
  const byElement = new Map<number, MatchedElement>();
  const rowsByElement = new Map<number, PageElement[]>();
  let matchedClicks = 0;
  let totalClicks = 0;
  for (const row of rows) {
    totalClicks += row.clicks;
    const i = keysForXpath(row.xpath).map((k) => index.get(k)).find((v) => v !== undefined);
    if (i === undefined) continue;
    matchedClicks += row.clicks;
    const cur = byElement.get(i) ?? { index: i, clicks: 0, visits: 0 };
    cur.clicks += row.clicks;
    // Visits of several recorded rows on one element can overlap: keep the largest.
    cur.visits = Math.max(cur.visits, row.visits);
    byElement.set(i, cur);
    rowsByElement.set(i, [...(rowsByElement.get(i) ?? []), row]);
  }
  return { byElement, rowsByElement, matchedClicks, totalClicks };
}

// ── Exposure ─────────────────────────────────────────────────────────────────

/** Share of visits whose deepest point seen is at least `px` from the top. */
export function reachAt(scroll: ScrollDepth | null, px: number): number | null {
  if (!scroll || !scroll.visits) return null;
  if (px <= 0) return 1;
  let reached = 0;
  for (const [depth, visits] of scroll.steps) {
    if (depth >= px) reached += visits;
    else if (depth + scroll.step > px) reached += (visits * (depth + scroll.step - px)) / scroll.step;
  }
  return Math.min(1, reached / scroll.visits);
}

/**
 * Exposure of a zone or element: the share of visits that saw it. A visit saw
 * it if it scrolled far enough or clicked in it, so never fewer visits see it
 * than click in it (`clicking`). Null without scroll data.
 */
export function seenShare(scroll: ScrollDepth | null, box: Box, clicking: number, pageVisits: number): number | null {
  const scrolled = exposureOf(scroll, box);
  if (scrolled === null) return null;
  return Math.min(1, Math.max(scrolled, pageVisits > 0 ? clicking / pageVisits : 0));
}

/** Counted as seen when half of it — or its first 300 px, if taller — came into view. */
export function exposureOf(scroll: ScrollDepth | null, box: Box): number | null {
  return reachAt(scroll, box.y + Math.min(box.h / 2, 300));
}

/** Depth reached by a given share of visits (0.5 → half the visits get this far). */
export function depthReachedBy(scroll: ScrollDepth | null, share: number): number | null {
  if (!scroll || !scroll.visits || scroll.steps.length === 0) return null;
  let lo = 0;
  let hi = scroll.steps[scroll.steps.length - 1][0] + scroll.step;
  if ((reachAt(scroll, hi) ?? 0) >= share) return hi;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if ((reachAt(scroll, mid) ?? 0) >= share) lo = mid;
    else hi = mid;
  }
  return lo;
}

// ── Conversions ──────────────────────────────────────────────────────────────

/** Map element index → visits that clicked it and how many reached the goal afterwards. */
export type ConversionMatching = Map<number, { visits: number; converted: number }>;

export function matchConversions(map: SnapshotMap, rows: { xpath: string[]; visits: number; converted: number }[]): ConversionMatching {
  const index = new Map<string, number>();
  map.elements.forEach((e, i) => {
    for (const k of e.keys) if (!index.has(k)) index.set(k, i);
  });
  const out: ConversionMatching = new Map();
  for (const row of rows) {
    const i = keysForXpath(row.xpath).map((k) => index.get(k)).find((v) => v !== undefined);
    if (i === undefined) continue;
    const cur = out.get(i) ?? { visits: 0, converted: 0 };
    cur.visits += row.visits;
    cur.converted += row.converted;
    out.set(i, cur);
  }
  return out;
}

// ── Click heatmap ────────────────────────────────────────────────────────────

export interface PlacedClicks {
  cells: { x: number; y: number; clicks: number }[];
  /** Clicks placed using where the element was at the visitor's window width. */
  exact: number;
  /** Clicks placed within the element, from how its clicks are spread. */
  approx: number;
  /** Clicks on elements that are not on this snapshot. */
  unplaced: number;
}

/**
 * Moves every recorded click onto the snapshot. A click's position is in the
 * layout the visitor saw, which depends on the window's width and, on pages
 * with blocks sized to the screen, on its height. The page is measured at the
 * window sizes visitors use (`layouts`); for each click Footprints takes where
 * its element was at the visitor's width and height (between two measured
 * heights, in proportion), keeps the click's spot relative to the element
 * (30% from the left of the button, 60% from its top…) and puts it at the same
 * spot of the element on the snapshot.
 *
 * When the page was not measured at that width, or the click falls well
 * outside where its element was (the page was different for that visitor),
 * its spot within the element is estimated from how the clicks on that
 * element are spread at that window size, rather than pinned to an edge.
 */
export function placeClicks(
  map: SnapshotMap,
  layouts: Layout[],
  rows: { xpath: string[]; width: number; measured?: boolean; height?: number; x: number; y: number; clicks: number }[],
  cell: number,
): PlacedClicks {
  const index = new Map<string, number>();
  map.elements.forEach((e, i) => {
    for (const k of e.keys) if (!index.has(k)) index.set(k, i);
  });
  const elementOf = new Map<string, number | null>();
  const find = (xpath: string[]) => {
    const key = JSON.stringify(xpath);
    if (!elementOf.has(key)) elementOf.set(key, keysForXpath(xpath).map((k) => index.get(k)).find((v) => v !== undefined) ?? null);
    return elementOf.get(key)!;
  };

  const boxes = new Map<string, Box | null>();
  const boxAt = (i: number, width: number, height: number | undefined): Box | null => {
    const key = `${i}|${width}|${height ?? "-"}`;
    if (!boxes.has(key)) boxes.set(key, layoutBox(layouts, i, width, height));
    return boxes.get(key)!;
  };

  // Spread of the clicks on each element at each window size, for the estimate.
  const sizeKey = (i: number, r: { width: number; height?: number }) => `${i}|${Math.round(r.width / 8)}|${r.height === undefined ? "-" : Math.round(r.height / 48)}`;
  const spread = new Map<string, { x0: number; x1: number; y0: number; y1: number }>();
  for (const r of rows) {
    const i = find(r.xpath);
    if (i === null) continue;
    const k = sizeKey(i, r);
    const s = spread.get(k);
    const cx = r.x + cell / 2;
    const cy = r.y + cell / 2;
    if (!s) spread.set(k, { x0: cx, x1: cx, y0: cy, y1: cy });
    else {
      s.x0 = Math.min(s.x0, cx);
      s.x1 = Math.max(s.x1, cx);
      s.y0 = Math.min(s.y0, cy);
      s.y1 = Math.max(s.y1, cy);
    }
  }

  const out = new Map<string, { x: number; y: number; clicks: number }>();
  let exact = 0;
  let approx = 0;
  let unplaced = 0;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  // How far outside its element a click may fall and still count as on it (a rounding or a border).
  const SLACK = 0.25;
  const fits = (v: number) => v >= -SLACK && v <= 1 + SLACK;
  for (const r of rows) {
    const i = find(r.xpath);
    if (i === null) {
      unplaced += r.clicks;
      continue;
    }
    const target = map.elements[i].box;
    const cx = r.x + cell / 2;
    const cy = r.y + cell / 2;
    let rx: number;
    let ry: number;
    // `measured: false` comes from Dynatrace: no layout was measured near that width.
    const box = r.measured === false ? null : boxAt(i, r.width, r.height);
    const bx = box ? (cx - box.x) / box.w : NaN;
    const by = box ? (cy - box.y) / box.h : NaN;
    if (box && fits(bx) && fits(by)) {
      rx = clamp(bx);
      ry = clamp(by);
      exact += r.clicks;
    } else {
      const s = spread.get(sizeKey(i, r))!;
      rx = s.x1 - s.x0 > 6 ? (cx - s.x0) / (s.x1 - s.x0) : 0.5;
      ry = s.y1 - s.y0 > 6 ? (cy - s.y0) / (s.y1 - s.y0) : 0.5;
      approx += r.clicks;
    }
    const x = target.x + rx * target.w;
    const y = target.y + ry * target.h;
    const k = `${Math.round(x / cell)}|${Math.round(y / cell)}`;
    const c = out.get(k) ?? { x: Math.round(x / cell) * cell - cell / 2, y: Math.round(y / cell) * cell - cell / 2, clicks: 0 };
    c.clicks += r.clicks;
    out.set(k, c);
  }
  return { cells: Array.from(out.values()), exact, approx, unplaced };
}

/**
 * Where element `i` was for a visitor whose window was `width` × `height`:
 * from the layouts measured at the nearest width (within 3%), at that height,
 * or in proportion between the two measured heights around it, or at the
 * nearest measured height. Null when the page was not measured at that width.
 */
export function layoutBox(layouts: Layout[], i: number, width: number, height: number | undefined): Box | null {
  const tolerance = Math.max(16, width * 0.03);
  let bestWidth: number | null = null;
  for (const l of layouts) {
    const d = Math.abs(l.width - width);
    if (d <= tolerance && (bestWidth === null || d < Math.abs(bestWidth - width))) bestWidth = l.width;
  }
  if (bestWidth === null) return null;
  const found = layouts
    .filter((l) => Math.abs(l.width - bestWidth!) <= 1)
    .map((l) => ({ h: l.height, box: l.boxes[String(i)] }))
    .filter((c): c is { h: number | undefined; box: Box } => !!c.box && c.box.w > 0 && c.box.h > 0);
  if (found.length === 0) return null;
  if (height === undefined || found.length === 1) return found[0].box;
  const known = found.filter((c): c is { h: number; box: Box } => c.h !== undefined).sort((a, b) => a.h - b.h);
  if (known.length === 0) return found[0].box;
  const lo = known.filter((c) => c.h <= height).pop();
  const hi = known.find((c) => c.h >= height);
  if (lo && hi && hi.h > lo.h) {
    const t = (height - lo.h) / (hi.h - lo.h);
    const mix = (a: number, b: number) => a + (b - a) * t;
    return { x: mix(lo.box.x, hi.box.x), y: mix(lo.box.y, hi.box.y), w: mix(lo.box.w, hi.box.w), h: mix(lo.box.h, hi.box.h) };
  }
  return (lo ?? hi)!.box;
}

/** The layouts a snapshot was measured at: its own (the picture's window), then the others. */
export function layoutsOf(snapshot: { viewport: { w: number; h: number }; map: SnapshotMap; layouts?: Layout[] }): Layout[] {
  const own: Layout = {
    width: snapshot.viewport.w,
    height: snapshot.viewport.h,
    page: snapshot.map.page,
    boxes: Object.fromEntries(snapshot.map.elements.map((e, i) => [String(i), e.box])),
  };
  const measured = (snapshot.layouts ?? [])
    .map((l) => ({ ...l, height: l.height ?? snapshot.viewport.h }))
    .filter((l) => Math.abs(l.width - own.width) > 1 || Math.abs(l.height - own.height!) > 1);
  return [own, ...measured];
}

/** The widths a snapshot was measured at, each with the window heights it was measured at. */
export function measuredWidths(layouts: Layout[]): { width: number; heights: number[] }[] {
  const out: { width: number; heights: number[] }[] = [];
  for (const l of layouts) {
    let m = out.find((o) => Math.abs(o.width - l.width) <= 1);
    if (!m) out.push((m = { width: l.width, heights: [] }));
    if (l.height !== undefined && !m.heights.some((h) => Math.abs(h - l.height!) <= 1)) m.heights.push(l.height);
  }
  return out;
}

// ── Zones: any block of the page ─────────────────────────────────────────────

export interface ZoneTree {
  /** Each element's full structural path ("html[1]/body[1]/…"), when known. */
  paths: (string | null)[];
  /** The nearest element of the map that contains it, or -1. */
  parent: number[];
}

/** What contains what, from the structural paths of the map's elements. */
export function zoneTree(map: SnapshotMap): ZoneTree {
  const paths = map.elements.map((e) => e.keys.find((k) => k.startsWith("html[1]/")) ?? null);
  const byPath = new Map<string, number>();
  paths.forEach((p, i) => p && !byPath.has(p) && byPath.set(p, i));
  const parent = paths.map((p) => {
    if (!p) return -1;
    let q = p;
    for (;;) {
      const cut = q.lastIndexOf("/");
      if (cut <= 0) return -1;
      q = q.slice(0, cut);
      const i = byPath.get(q);
      if (i !== undefined) return i;
    }
  });
  return { paths, parent };
}

/** A list of three or more alike blocks, as the extension names it: "Hot products (10 items)". */
const LIST_NAME = /^(.*) \((\d+) items\)$/;
/** Items at least this big are cards whose content can change (products, slides, results); smaller ones are lines (menus, footer links). */
const CARD_MIN = 80;
/** Names the extension gives to blocks with no text of their own. */
const BARE_KINDS: Record<string, string> = { Image: "picture", "Picture block": "picture", Block: "block", Link: "link", Button: "button" };

/**
 * A name by position for blocks inside a list of cards — "Hot products ·
 * position 3" — or null. Clicks are counted by position in the page, so on a
 * list whose content changes (products in a different order, a rotating
 * banner, search results) the content shown in the snapshot would name the
 * zone after something visitors may never have seen there. Lines of text
 * (menus, footer links) and anything outside a list keep their own name.
 */
export function positionName(map: SnapshotMap, tree: ZoneTree, i: number): string | null {
  const path = tree.paths[i];
  if (!path) return null;
  for (let l = tree.parent[i]; l >= 0; l = tree.parent[l]) {
    const list = LIST_NAME.exec(map.elements[l].name.trim());
    const listPath = tree.paths[l];
    if (!list || !listPath) continue;
    // The card: the block right under the list on the way to element i.
    const segment = path.slice(listPath.length + 1).split("/")[0];
    const at = /^[a-z0-9-]+\[(\d+)\]$/i.exec(segment);
    if (!at) return null;
    const cardPath = `${listPath}/${segment}`;
    const card = tree.paths.indexOf(cardPath);
    const box = card >= 0 ? map.elements[card].box : map.elements[i].box;
    if (box.w < CARD_MIN || box.h < CARD_MIN) return null;
    const heading = list[1].trim() || "List";
    const where = `${heading} · position ${at[1]}`;
    if (path === cardPath) return where;
    // Something inside the card: what kind of thing it is, not what it shows today.
    const own = map.elements[i].name.trim();
    const kind = /\(([a-z ]+)\)$/.exec(own)?.[1] ?? BARE_KINDS[own] ?? "text";
    return `${where} · ${kind}`;
  }
  return null;
}

/**
 * In the table, the row a block is shown under (-1: a row of its own): what is
 * inside a card goes under the card, and a card under its list. Lines of
 * text (menus, footer links) and anything outside a list of cards stay rows
 * of their own.
 */
export function tableParent(map: SnapshotMap, tree: ZoneTree, i: number): number {
  const path = tree.paths[i];
  if (!path) return -1;
  for (let l = tree.parent[i]; l >= 0; l = tree.parent[l]) {
    const listPath = tree.paths[l];
    if (!LIST_NAME.test(map.elements[l].name.trim()) || !listPath) continue;
    const segment = path.slice(listPath.length + 1).split("/")[0];
    if (!/^[a-z0-9-]+\[\d+\]$/i.test(segment)) return -1;
    const cardPath = `${listPath}/${segment}`;
    const card = tree.paths.indexOf(cardPath);
    const box = card >= 0 ? map.elements[card].box : map.elements[i].box;
    if (box.w < CARD_MIN || box.h < CARD_MIN) return -1;
    return path === cardPath || card < 0 ? l : card;
  }
  return -1;
}

/** "Hot products (10 items)" → "Hot products"; "“Why us”" → "Why us"; long names cut. */
function areaLabel(name: string): string {
  let s = name.trim();
  const quoted = /^“(.*)”$/.exec(s);
  if (quoted) s = quoted[1];
  const list = LIST_NAME.exec(s);
  if (list) s = list[1].trim();
  return s.length > 32 ? `${s.slice(0, 31).trimEnd()}…` : s;
}

/** "… · link" → "… · link 2"; "Add (button)" → "Add (button 2)"; else "… · 2". */
function numbered(name: string, n: number): string {
  if (/ · [a-z ]+$/.test(name)) return `${name} ${n}`;
  if (/\([a-z ]+\)$/.test(name)) return name.replace(/\)$/, ` ${n})`);
  return `${name} · ${n}`;
}

/**
 * Names that tell apart the links, buttons and fields that would otherwise
 * share one ("Binoculars (link)" in the menu and in the footer): each gets
 * the name of the first block around it that differs ("Binoculars (link) ·
 * Footer"). Parts of one card are numbered from the top instead ("Hot
 * products · position 3 · link 1", "… · link 2"), since what a card shows can
 * change; so is anything still alike after that. Other names stay as given.
 */
export function distinctNames(map: SnapshotMap, tree: ZoneTree, names: string[]): string[] {
  const out = names.slice();
  const byName = new Map<string, number[]>();
  names.forEach((n, i) => {
    if (/\([a-z ]+\)$/.test(n) || / · position \d+/.test(n)) byName.set(n, [...(byName.get(n) ?? []), i]);
  });
  const topDown = (list: number[]) =>
    list.slice().sort((a, b) => map.elements[a].box.y - map.elements[b].box.y || map.elements[a].box.x - map.elements[b].box.x);
  for (const [name, members] of byName) {
    if (members.length < 2) continue;
    const suffix = new Map<number, string>();
    if (!/ · position \d+/.test(name)) {
      const chains = members.map((i) => {
        const c: number[] = [];
        for (let j = tree.parent[i]; j >= 0; j = tree.parent[j]) c.unshift(j);
        return c;
      });
      const depth = Math.max(...chains.map((c) => c.length));
      for (let d = 0; d < depth; d++) {
        const at = chains.map((c) => (c[d] !== undefined ? areaLabel(map.elements[c[d]].name) : ""));
        if (at.every((a) => a === at[0])) continue;
        members.forEach((i, k) => at[k] && suffix.set(i, at[k]));
        break;
      }
    }
    const named = new Map<string, number[]>();
    for (const i of members) {
      const n = suffix.has(i) ? `${name} · ${suffix.get(i)}` : name;
      named.set(n, [...(named.get(n) ?? []), i]);
    }
    for (const [n, alike] of named) {
      if (alike.length === 1) out[alike[0]] = n;
      else topDown(alike).forEach((i, k) => (out[i] = numbered(n, k + 1)));
    }
  }
  return out;
}

function sameBoxish(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < 6 && Math.abs(a.y - b.y) < 6 && Math.abs(a.w - b.w) < 6 && Math.abs(a.h - b.h) < 6;
}

/**
 * The blocks around element i, from i itself to the largest: wrappers exactly
 * as big as the block before them are skipped, and so is anything covering
 * (nearly) the whole page.
 */
export function chainOf(map: SnapshotMap, tree: ZoneTree, i: number): number[] {
  const page = map.page.w * map.page.h;
  const out = [i];
  for (let j = tree.parent[i]; j >= 0; j = tree.parent[j]) {
    const b = map.elements[j].box;
    if (b.w * b.h >= page * 0.92) break;
    if (sameBoxish(b, map.elements[out[out.length - 1]].box)) continue;
    out.push(j);
  }
  return out;
}

export interface Inside {
  clicks: number;
  /** Recorded rows on it or inside it. */
  rows: PageElement[];
  /** The most visits on any one of those rows: a lower bound of the visits that clicked in it. */
  visitsAtLeast: number;
}

/** Clicks on each element or anything inside it. */
export function insideTotals(map: SnapshotMap, tree: ZoneTree, matching: Matching): Inside[] {
  const out: Inside[] = map.elements.map(() => ({ clicks: 0, rows: [], visitsAtLeast: 0 }));
  for (const [i, rows] of matching.rowsByElement) {
    for (let j = i; j >= 0; j = tree.parent[j]) {
      const t = out[j];
      for (const r of rows) {
        t.clicks += r.clicks;
        t.rows.push(r);
        t.visitsAtLeast = Math.max(t.visitsAtLeast, r.visits);
      }
    }
  }
  return out;
}

// ── Friction: rage clicks, errors after a click, slow responses ──────────────

export type FrictionSignal = "rage" | "errors" | "slow";
export const FRICTION_SIGNALS: FrictionSignal[] = ["rage", "errors", "slow"];

/** What Dynatrace answered for each signal; null while it is not loaded. */
export interface FrictionRows {
  rage: RageRow[] | null;
  errors: ErrorRow[] | null;
  slow: SlowRow[] | null;
}

/** The three signals added up for one block of the page. */
export interface FrictionTotals {
  rageVisits: number;
  /** The most clicks seen within two seconds. */
  rageMost: number;
  errorVisits: number;
  exceptions: number;
  requests: number;
  /** An example: the message of the error met by the most visits. */
  errorWhat: string;
  errorWhatVisits: number;
  /** Visits where an interaction here was the slowest of the page view, and how many of those were slow. */
  inpVisits: number;
  slowVisits: number;
  /** Response time (ms) three visits in four stay under, for the element most often interacted with. */
  p75: number | null;
  p75Visits: number;
}

function noFriction(): FrictionTotals {
  return { rageVisits: 0, rageMost: 0, errorVisits: 0, exceptions: 0, requests: 0, errorWhat: "", errorWhatVisits: 0, inpVisits: 0, slowVisits: 0, p75: null, p75Visits: 0 };
}

/** Adds `b` to `a`. Visits are summed: for a block holding several elements this can count a visit twice. */
function addFriction(a: FrictionTotals, b: FrictionTotals): void {
  a.rageVisits += b.rageVisits;
  a.rageMost = Math.max(a.rageMost, b.rageMost);
  a.errorVisits += b.errorVisits;
  a.exceptions += b.exceptions;
  a.requests += b.requests;
  if (b.errorWhat && b.errorWhatVisits > a.errorWhatVisits) {
    a.errorWhat = b.errorWhat;
    a.errorWhatVisits = b.errorWhatVisits;
  }
  a.inpVisits += b.inpVisits;
  a.slowVisits += b.slowVisits;
  if (b.p75 !== null && b.p75Visits > a.p75Visits) {
    a.p75 = b.p75;
    a.p75Visits = b.p75Visits;
  }
}

export interface Friction {
  /** Which signals Dynatrace has answered. */
  loaded: Record<FrictionSignal, boolean>;
  /** Per element of the map: on that element itself. */
  own: Map<number, FrictionTotals>;
  /** Per element of the map: on it or on anything inside it. */
  inside: Map<number, FrictionTotals>;
  /** Across the page, for comparison: rage and errors over the visits that clicked, slow over all the page's visits (null when not loaded). */
  average: Record<FrictionSignal, number | null>;
}

/** Puts the rows of the three signals on the elements of the map, and adds them up for every block around them. */
export function matchFriction(map: SnapshotMap, tree: ZoneTree, rows: FrictionRows, elements: PageElement[], pageVisits = 0): Friction {
  const index = new Map<string, number>();
  map.elements.forEach((e, i) => {
    for (const k of e.keys) if (!index.has(k)) index.set(k, i);
  });
  const find = (xpath: string[]) => keysForXpath(xpath).map((k) => index.get(k)).find((v) => v !== undefined);
  const own = new Map<number, FrictionTotals>();
  const at = (xpath: string[]): FrictionTotals | null => {
    const i = find(xpath);
    if (i === undefined) return null;
    let t = own.get(i);
    if (!t) own.set(i, (t = noFriction()));
    return t;
  };
  // Two spellings of one element are the same visitors seen twice or two groups of them:
  // like clicks (matchClicks), the larger number is kept.
  for (const r of rows.rage ?? []) {
    const t = at(r.xpath);
    if (!t) continue;
    t.rageVisits = Math.max(t.rageVisits, r.visits);
    t.rageMost = Math.max(t.rageMost, r.most);
  }
  for (const r of rows.errors ?? []) {
    const t = at(r.xpath);
    if (!t) continue;
    if (r.visits > t.errorVisits) {
      t.errorVisits = r.visits;
      t.exceptions = r.exceptions;
      t.requests = r.requests;
    }
    if (r.what && r.visits > t.errorWhatVisits) {
      t.errorWhat = r.what;
      t.errorWhatVisits = r.visits;
    }
  }
  for (const r of rows.slow ?? []) {
    const t = at(r.xpath);
    if (!t) continue;
    if (r.visits > t.inpVisits) {
      t.inpVisits = r.visits;
      t.slowVisits = r.slow;
      t.p75 = r.p75;
      t.p75Visits = r.visits;
    }
  }
  const inside = new Map<number, FrictionTotals>();
  for (const [i, t] of own) {
    for (let j = i; j >= 0; j = tree.parent[j]) {
      let sum = inside.get(j);
      if (!sum) inside.set(j, (sum = noFriction()));
      addFriction(sum, t);
    }
  }
  const clicking = elements.reduce((s, e) => s + e.visits, 0);
  const total = <T>(list: T[] | null, of: (r: T) => number) =>
    list === null ? null : clicking > 0 ? Math.min(1, list.reduce((sum, r) => sum + of(r), 0) / clicking) : null;
  return {
    loaded: { rage: rows.rage !== null, errors: rows.errors !== null, slow: rows.slow !== null },
    own,
    inside,
    average: {
      rage: total(rows.rage, (r) => r.visits),
      errors: total(rows.errors, (r) => r.visits),
      // Over all the visits of the page, like each element's (see frictionShares).
      slow: rows.slow === null ? null : pageVisits > 0 ? Math.min(1, rows.slow.reduce((sum, r) => sum + r.slow, 0) / pageVisits) : null,
    },
  };
}

/**
 * The three signals of one block (null when not loaded, or nothing to count):
 * rage clicks and errors over the visits that clicked in it; slow responses
 * over all the visits of the page.
 */
export interface FrictionShares {
  rage: number | null;
  errors: number | null;
  slow: number | null;
  totals: FrictionTotals;
}

export function frictionShares(friction: Friction | null, totals: FrictionTotals | undefined, visits: number, pageVisits: number): FrictionShares | null {
  if (!friction) return null;
  const t = totals ?? noFriction();
  const share = (loaded: boolean, n: number, of: number) => (!loaded ? null : of > 0 ? Math.min(1, n / of) : n > 0 ? 1 : null);
  return {
    rage: share(friction.loaded.rage, t.rageVisits, visits),
    errors: share(friction.loaded.errors, t.errorVisits, visits),
    // Dynatrace keeps one interaction per page view, the slowest. So the share is taken
    // over all the visits of the page, the same base for every block: "the visits whose
    // worst wait, over 0.2 s, was here". The shares of separate blocks add up to at most
    // 100%. A block that was never the slowest has no measurement: no claim either way.
    slow: t.inpVisits > 0 ? share(friction.loaded.slow, t.slowVisits, Math.max(pageVisits, t.inpVisits)) : null,
    totals: t,
  };
}

/** 480 → "480 ms"; 1250 → "1.3 s". */
export function formatMs(ms: number | null): string {
  if (ms === null) return "–";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

// ── Zone metrics ─────────────────────────────────────────────────────────────

export type ZoneMetric = "exposure" | "share" | "rate" | "clicks" | "conversion" | FrictionSignal;

export const ZONE_METRICS: { value: ZoneMetric; label: string; help: string; needsScroll?: boolean; needsGoal?: boolean; friction?: boolean }[] = [
  { value: "rate", label: "Click rate", help: "Of the visits that saw the zone, the share that clicked in it.", needsScroll: true },
  { value: "share", label: "Click share", help: "Of all the clicks on the page, the share that happens in this zone." },
  { value: "clicks", label: "Clicks", help: "How many clicks happened in the zone in the period." },
  { value: "exposure", label: "Exposure", help: "The share of visits that saw the zone: they scrolled far enough, or clicked in it.", needsScroll: true },
  { value: "conversion", label: "Conversion", help: "Of the visits that clicked in the zone, the share that then reached the conversion goal.", needsGoal: true },
  {
    value: "rage",
    label: "Rage clicks",
    help: "Of the visits that clicked in the zone, the share that clicked the same element 3 times or more within 2 seconds: a sign that something did not react as expected. Controls made to be clicked again and again (a carousel arrow, a quantity button) show up here too.",
    friction: true,
  },
  {
    value: "errors",
    label: "Errors after click",
    help: "Of the visits that clicked in the zone, the share where a JavaScript error or a failed request followed within 3 seconds. An error that happens all the time on the page also lands here: compare with the page average.",
    friction: true,
  },
  {
    value: "slow",
    label: "Slow response",
    help: "Of all the visits of the page, the share whose slowest moment was here and took more than 0.2 seconds: the page took that long to react to a click or to a key typed in the zone (Interaction to Next Paint). Dynatrace keeps the slowest interaction of each page view, so zones add up to at most 100%.",
    friction: true,
  },
];

export function isFriction(metric: ZoneMetric): metric is FrictionSignal {
  return metric === "rage" || metric === "errors" || metric === "slow";
}

export interface ZoneNumbers {
  clicks: number;
  share: number;
  exposure: number | null;
  /** Visits that clicked in it; `exact` when Dynatrace counted them, else a lower bound. */
  visits: number;
  exact: boolean;
  rate: number | null;
  conversion: number | null;
  /** Rage clicks, errors after a click and slow responses; null when the host does not ask for them. */
  friction: FrictionShares | null;
}

export function zoneNumbers(
  box: Box,
  inside: Inside,
  totalClicks: number,
  pageVisits: number,
  scroll: ScrollDepth | null,
  counted: { visits: number; converted: number | null } | null,
  conversions: ConversionMatching | null,
  indexesInside: number[],
  friction: { all: Friction; totals: FrictionTotals | undefined } | null = null,
): ZoneNumbers {
  const visits = counted ? counted.visits : inside.visitsAtLeast;
  const exposure = seenShare(scroll, box, visits, pageVisits);
  const seenVisits = exposure !== null ? exposure * pageVisits : pageVisits;
  let conversion: number | null = null;
  if (counted && counted.converted !== null) conversion = visits > 0 ? counted.converted / visits : null;
  else if (conversions) {
    let v = 0;
    let c = 0;
    for (const i of indexesInside) {
      const x = conversions.get(i);
      if (x) {
        v += x.visits;
        c += x.converted;
      }
    }
    conversion = v > 0 ? c / v : null;
  }
  return {
    clicks: inside.clicks,
    share: totalClicks ? inside.clicks / totalClicks : 0,
    exposure,
    visits,
    exact: !!counted,
    rate: seenVisits > 0 ? Math.min(1, visits / seenVisits) : null,
    conversion,
    friction: friction ? frictionShares(friction.all, friction.totals, visits, pageVisits) : null,
  };
}

export function zoneValue(n: ZoneNumbers, metric: ZoneMetric): number | null {
  if (isFriction(metric)) return n.friction ? n.friction[metric] : null;
  return metric === "share" ? n.share : metric === "rate" ? n.rate : metric === "clicks" ? n.clicks : metric === "exposure" ? n.exposure : n.conversion;
}

/** A metric's value as shown on a zone: a number of clicks, or a share. */
export function formatMetric(v: number | null, metric: ZoneMetric): string {
  if (metric !== "clicks") return formatShare(v);
  return v === null ? "–" : Math.round(v).toLocaleString("en-US");
}

export function formatShare(v: number | null): string {
  if (v === null) return "–";
  const pct = v * 100;
  if (pct > 0 && pct < 0.1) return "<0.1%";
  return `${pct.toFixed(pct >= 10 || pct === 0 ? 0 : 1)}%`;
}

/**
 * Two or three zones that score highest: blocks between 0.3% and 35% of the
 * page, none inside another. The score is the metric shown on the zones when
 * given (so the suggestion matches the numbers on them), else the clicks.
 * Blocks clicked by very few visits are left out, so a tiny sample cannot win.
 */
export function suggestZones(
  map: SnapshotMap,
  tree: ZoneTree,
  inside: Inside[],
  score: ((i: number) => number | null) | null = null,
  count = 3,
  /** False when the score does not need clicks (slow responses also come from keys typed in a field). */
  clickedOnly = true,
): number[] {
  const page = map.page.w * map.page.h;
  const sized = map.elements
    .map((e, i) => ({ i, a: e.box.w * e.box.h, clicks: inside[i].clicks, visits: inside[i].visitsAtLeast }))
    .filter((c) => (c.clicks > 0 || !clickedOnly) && c.a >= page * 0.003 && c.a <= page * 0.35);
  const mostVisits = Math.max(0, ...sized.map((c) => c.visits));
  const candidates = sized
    .filter((c) => !score || !clickedOnly || c.visits >= mostVisits * 0.1)
    .map((c) => ({ ...c, s: score ? score(c.i) ?? 0 : c.clicks }))
    .sort((x, y) => y.s - x.s || y.clicks - x.clicks || y.a - x.a);
  const picked: number[] = [];
  const overlap = (a: number, b: number) => {
    const p = map.elements[a].box;
    const q = map.elements[b].box;
    return Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 2 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 2;
  };
  const related = (a: number, b: number) => {
    if (overlap(a, b)) return true;
    for (let j = tree.parent[a]; j >= 0; j = tree.parent[j]) if (j === b) return true;
    for (let j = tree.parent[b]; j >= 0; j = tree.parent[j]) if (j === a) return true;
    return false;
  };
  for (const c of candidates) {
    if (picked.length >= count) break;
    if (picked.some((p) => p === c.i || related(p, c.i))) continue;
    picked.push(c.i);
  }
  return picked;
}
