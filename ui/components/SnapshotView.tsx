/**
 * A saved snapshot with its numbers.
 *
 * - Zones: the page opens with no zone. Pointing at it outlines the block
 *   under the pointer (any block of the page, clicked or not); a click turns
 *   it into a zone, which stays on and shows the chosen metric; another click
 *   turns it off. The "i" on a zone shows its details in the side panel,
 *   with the blocks around it, from the smallest to the largest, to pick the
 *   right one. Zones and their names are saved with the snapshot.
 * - Friction: three more metrics for zones (and columns of the table) — rage
 *   clicks, errors after a click, slow responses. They are extra questions to
 *   Dynatrace, asked only when one of them is chosen or the table is opened.
 * - Click heatmap and Scroll heatmap: read through their colors only.
 * - Table: the clicked elements of the page, sortable; what is inside a card
 *   is grouped under the card, and cards under their list, each with its
 *   totals (visits counted by Dynatrace, all blocks in one question).
 *
 * One toolbar on top; the page on a grey ground at the size chosen (Fit,
 * 75%, 50%); a side panel next to it that is always there, so the page keeps
 * its size when details open.
 *
 * Numbers are recomputed from the current filters; the snapshot only stores
 * the picture and the map of the page.
 */
import { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { BLOCKS_MAX, BLOCKS_SECTIONS_MAX, HEAT_CELL, ZONE_MAX_ELEMENTS } from "../dql/queries";
import type { ClickPosition, Conversion, ElementConversion, ErrorRow, PageElement, RageRow, ScrollDepth, SlowRow } from "../hooks/data";
import { formatInt } from "../lib/format";
import {
  chainOf,
  depthReachedBy,
  distinctNames,
  seenShare,
  formatMs,
  formatShare,
  Friction,
  FRICTION_SIGNALS,
  FrictionShares,
  FrictionSignal,
  frictionShares,
  insideTotals,
  isFriction,
  layoutsOf,
  matchClicks,
  matchConversions,
  matchFriction,
  placeClicks,
  reachAt,
  suggestZones,
  ZONE_METRICS,
  ZoneMetric,
  formatMetric,
  ZoneNumbers,
  zoneNumbers,
  zoneTree,
  zoneValue,
  positionName,
  tableParent,
} from "../lib/snapshotMath";
import type { Box, Snapshot } from "../lib/snapshots";
import { usePersistentState } from "../lib/storage";
import { c } from "../theme";
import { Button } from "@dynatrace/strato-components/buttons";
import { Select } from "@dynatrace/strato-components/forms";
import { Colors } from "@dynatrace/strato-design-tokens";
import { AiIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { Checkbox, Segmented } from "./Controls";
import { ClickHeatLayer, HeatLegend, heatRgb, ScrollHeatLayer } from "./Heatmaps";

export type MapMode = "zones" | "clicks" | "scroll" | "table";
type Zoom = "fit" | "75" | "50";

export interface HeatData {
  rows: ClickPosition[] | null;
  loading: boolean;
  error: string | null;
}

export interface GoalData {
  label: string;
  page: Conversion | null;
  elements: ElementConversion[] | null;
  loading: boolean;
  error: string | null;
}

/** One friction signal as asked to Dynatrace: its rows once answered. */
export interface SignalData<T> {
  rows: T[] | null;
  loading: boolean;
  error: string | null;
}

export interface FrictionData {
  rage: SignalData<RageRow>;
  errors: SignalData<ErrorRow>;
  slow: SignalData<SlowRow>;
}

/** How each signal is called in sentences. */
const SIGNAL_TEXT: Record<FrictionSignal, { label: string; looking: string; none: string }> = {
  rage: { label: "Rage clicks", looking: "Looking for rage clicks…", none: "No rage clicks on this page in the period." },
  errors: { label: "Errors after click", looking: "Looking for errors after clicks…", none: "No error followed a click on this page in the period." },
  slow: { label: "Slow response", looking: "Reading response times…", none: "No response time was recorded for this page in the period." },
};

/** Visits that clicked in a zone, counted by Dynatrace; converted is null without a goal. */
export interface ZoneCount {
  visits: number;
  converted: number | null;
}

type Count = ZoneCount | "loading" | "error";

/** A zone with nothing in it (no clicks, no friction…): grey, apart from the scale. */
const NOTHING = { fill: "rgba(148,154,166,0.22)", line: "rgb(148,154,166)", bg: "rgb(120,126,138)", fg: "#FFFFFF" };

/** Zone colors on the same cold-to-hot scale as the heatmaps; null: nothing to show. */
function zoneColor(ratio: number | null): { fill: string; line: string; bg: string; fg: string } {
  if (ratio === null) return NOTHING;
  const [r, g, b] = heatRgb(ratio);
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 150;
  return { fill: `rgba(${r},${g},${b},0.38)`, line: `rgb(${r},${g},${b})`, bg: `rgb(${r},${g},${b})`, fg: light ? "#16191F" : "#FFFFFF" };
}
const BLUE = Colors.Border.Primary.Accent;


/** Names taken from a line of text come in quotes: drop them for display. */
function clean(name: string): string {
  const m = /^“(.*)”$/.exec(name.trim());
  return m ? m[1] : name;
}

function contains(b: Box, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
}

export function SnapshotView(props: {
  snapshot: Snapshot;
  elements: PageElement[];
  scroll: ScrollDepth | null;
  pageVisits: number;
  periodLabel?: string;
  saving: boolean;
  /** Paths of the zones turned on, and names given to zones. */
  zones: string[];
  names: Record<string, string>;
  onZoning: (zones: string[], names: Record<string, string>) => void;
  /** Exact visits (and conversions) of a zone; `countKey` changes with the period and goal. */
  countZone?: (sections: string[]) => Promise<ZoneCount>;
  /** The same for several blocks in one question (the table's cards and lists). */
  countBlocks?: (blocks: string[][]) => Promise<ZoneCount[]>;
  countKey?: string;
  mode?: MapMode;
  onMode?: (mode: MapMode) => void;
  heat?: HeatData | null;
  goal?: GoalData | null;
  /** Rage clicks, errors after a click, slow responses: asked through `onNeedFriction` when first needed. */
  friction?: FrictionData | null;
  onNeedFriction?: () => void;
}) {
  const { snapshot, scroll, pageVisits } = props;
  const map = snapshot.map;
  const mode: MapMode = props.mode ?? "zones";
  const goal = props.goal ?? null;
  const hasScroll = !!(scroll && scroll.visits);
  const W = map.page.w;
  const H = map.page.h;

  const matching = useMemo(() => matchClicks(map, props.elements), [map, props.elements]);
  const tree = useMemo(() => zoneTree(map), [map]);
  const inside = useMemo(() => insideTotals(map, tree, matching), [map, tree, matching]);
  const conversions = useMemo(() => (goal?.elements ? matchConversions(map, goal.elements) : null), [map, goal?.elements]);
  const byPath = useMemo(() => {
    const m = new Map<string, number>();
    tree.paths.forEach((p, i) => p && !m.has(p) && m.set(p, i));
    return m;
  }, [tree]);
  // Matched elements inside each block (for estimated conversions).
  const indexesInside = useMemo(() => {
    const out = new Map<number, number[]>();
    for (const i of matching.byElement.keys()) for (let j = i; j >= 0; j = tree.parent[j]) out.set(j, [...(out.get(j) ?? []), i]);
    return out;
  }, [matching, tree]);

  const [metric, setMetric] = usePersistentState<ZoneMetric>("fp.zoneMetric2", "rate");
  const frictionData = props.friction ?? null;
  const metricOptions = ZONE_METRICS.filter((m) => (hasScroll || !m.needsScroll) && (goal || !m.needsGoal) && (frictionData || !m.friction));
  const activeMetric: ZoneMetric = metricOptions.some((m) => m.value === metric) ? metric : metricOptions[0].value;
  // Friction is asked to Dynatrace only when it is looked at.
  const wantsFriction = !!frictionData && ((mode === "zones" && isFriction(activeMetric)) || mode === "table");
  const needFriction = props.onNeedFriction;
  useEffect(() => {
    if (wantsFriction) needFriction?.();
  }, [wantsFriction, needFriction]);
  const friction = useMemo<Friction | null>(
    () =>
      frictionData && (frictionData.rage.rows || frictionData.errors.rows || frictionData.slow.rows)
        ? matchFriction(map, tree, { rage: frictionData.rage.rows, errors: frictionData.errors.rows, slow: frictionData.slow.rows }, props.elements, pageVisits)
        : null,
    [map, tree, frictionData?.rage.rows, frictionData?.errors.rows, frictionData?.slow.rows, props.elements], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [showLines, setShowLines] = useState(true);
  const [storedZoom, setZoom] = usePersistentState<Zoom>("fp.zoom", "fit");
  const zoom: Zoom = storedZoom === "75" || storedZoom === "50" ? storedZoom : "fit";
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [pointerY, setPointerY] = useState<{ pageY: number; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  const [overlapNote, setOverlapNote] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);

  // Zones on, as element indexes (paths not on this snapshot are ignored).
  const zoneIdx = useMemo(() => props.zones.map((p) => byPath.get(p)).filter((i): i is number => i !== undefined), [props.zones, byPath]);
  const zoneSet = useMemo(() => new Set(zoneIdx), [zoneIdx]);
  const pathOf = (i: number) => tree.paths[i] ?? "";
  // Blocks in a list of cards are named by position: their content can change.
  // No two blocks share a name ("Binoculars (link) · Header", "… · position 3 · link 2").
  const shownNames = useMemo(() => distinctNames(map, tree, map.elements.map((e, i) => positionName(map, tree, i) ?? clean(e.name))), [map, tree]);
  const shownName = (i: number) => shownNames[i];
  const nameOf = (i: number) => props.names[pathOf(i)] || shownName(i);

  useEffect(() => {
    setSelected(null);
    setHover(null);
    setPreview(null);
    setPointerY(null);
  }, [mode]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setSelected(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── Exact numbers for the zones turned on ──────────────────────────────────
  const [counts, setCounts] = useState<Map<string, Count>>(() => new Map());
  const sectionsOf = (i: number) => Array.from(new Set(inside[i].rows.map((r) => r.raw).filter((s): s is string => !!s)));
  const countKeyOf = (i: number) => `${props.countKey ?? ""}|${pathOf(i)}`;
  useEffect(() => {
    if (!props.countZone) return;
    for (const i of zoneIdx) {
      const key = countKeyOf(i);
      if (counts.has(key)) continue;
      const sections = sectionsOf(i);
      if (sections.length === 0) {
        setCounts((m) => new Map(m).set(key, { visits: 0, converted: goal ? 0 : null }));
        continue;
      }
      if (sections.length > ZONE_MAX_ELEMENTS) continue;
      setCounts((m) => new Map(m).set(key, "loading"));
      props.countZone(sections).then(
        (r) => setCounts((m) => new Map(m).set(key, r)),
        () => setCounts((m) => new Map(m).set(key, "error")),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoneIdx, props.countKey, props.countZone]);

  // ── The table: elements, and the cards and lists around them ───────────────
  const parentInTable = useMemo(() => map.elements.map((_, i) => tableParent(map, tree, i)), [map, tree]);
  // Clicked elements, and those with friction but no click: a field visitors type
  // in is often the slowest part of a form without ever being clicked.
  const listed = useMemo(() => {
    const out = new Set<number>(matching.byElement.keys());
    for (const [i, t] of friction?.own ?? []) if (t.inpVisits > 0 || t.errorVisits > 0 || t.rageVisits > 0) out.add(i);
    return Array.from(out);
  }, [matching, friction]);
  const tableBlocks = useMemo(() => {
    const out = new Set<number>();
    for (const i of listed) for (let g = parentInTable[i]; g >= 0; g = parentInTable[g]) out.add(g);
    return Array.from(out);
  }, [listed, parentInTable]);
  // The blocks' visits, counted by Dynatrace in one question when the table opens
  // (the most clicked first); they also serve the zones turned on later.
  useEffect(() => {
    if (mode !== "table" || (!props.countBlocks && !props.countZone)) return;
    const asked: number[] = [];
    const carried = new Set<string>();
    for (const g of tableBlocks.filter((b) => !counts.has(countKeyOf(b))).sort((a, b) => inside[b].clicks - inside[a].clicks)) {
      const own = sectionsOf(g);
      const more = own.filter((x) => !carried.has(x));
      if (own.length === 0 || asked.length >= BLOCKS_MAX || carried.size + more.length > BLOCKS_SECTIONS_MAX) continue;
      more.forEach((x) => carried.add(x));
      asked.push(g);
    }
    if (asked.length === 0) return;
    const keys = asked.map(countKeyOf);
    const put = (value: (j: number) => Count) =>
      setCounts((m) => {
        const n = new Map(m);
        keys.forEach((k, j) => n.set(k, value(j)));
        return n;
      });
    put(() => "loading");
    const sections = asked.map(sectionsOf);
    const run = props.countBlocks ? props.countBlocks(sections) : Promise.all(sections.map((b) => props.countZone!(b)));
    run.then(
      (r) => put((j) => r[j] ?? "error"),
      () => put(() => "error"),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, tableBlocks, props.countKey, props.countBlocks, props.countZone]);
  /** A block's totals for the table; until Dynatrace has counted, visits are the sum of its parts'. */
  function blockNumbers(i: number): { numbers: ZoneNumbers; counting: boolean } {
    const cnt = counts.get(countKeyOf(i));
    if (cnt && typeof cnt === "object") return { numbers: numbersOf(i), counting: false };
    let sum = 0;
    for (const j of indexesInside.get(i) ?? []) sum += matching.byElement.get(j)?.visits ?? 0;
    const estimate = Math.min(sum, inside[i].clicks, pageVisits > 0 ? pageVisits : sum);
    const numbers = zoneNumbers(
      map.elements[i].box,
      inside[i],
      matching.totalClicks,
      pageVisits,
      scroll,
      { visits: estimate, converted: null },
      conversions,
      indexesInside.get(i) ?? [],
      friction ? { all: friction, totals: friction.inside.get(i) } : null,
    );
    return { numbers, counting: cnt === "loading" };
  }

  function numbersOf(i: number): ZoneNumbers {
    const cnt = counts.get(countKeyOf(i));
    const counted = cnt && typeof cnt === "object" ? cnt : null;
    return zoneNumbers(
      map.elements[i].box,
      inside[i],
      matching.totalClicks,
      pageVisits,
      scroll,
      counted,
      conversions,
      indexesInside.get(i) ?? [],
      friction ? { all: friction, totals: friction.inside.get(i) } : null,
    );
  }
  const zoneNums = new Map(zoneIdx.map((i) => [i, numbersOf(i)]));
  const valueOf = (i: number) => zoneValue(zoneNums.get(i) ?? numbersOf(i), activeMetric);
  // Colors by rank among the zones that are on: the highest is red, the lowest
  // blue, the others spread evenly in between, in order (equal values, equal
  // colors). One zone far ahead of the others (a buy box with 58% of the
  // clicks) would otherwise leave all the rest the same blue; the number on
  // each zone gives the size. Zones with nothing (0 or no value) are grey,
  // apart from the scale.
  const ranked = Array.from(new Set(zoneIdx.map((i) => valueOf(i) ?? 0).filter((v) => v > 0))).sort((x, y) => x - y);
  const ratioOf = (i: number): number | null => {
    const v = valueOf(i) ?? 0;
    if (v <= 0) return null;
    return ranked.length > 1 ? ranked.indexOf(v) / (ranked.length - 1) : 0.5;
  };

  // ── Changing the zoning ────────────────────────────────────────────────────
  function setZones(next: number[], names = props.names) {
    props.onZoning(Array.from(new Set(next.map(pathOf).filter(Boolean))), names);
  }
  /** Zones never overlap: turning one on turns off any zone it touches (inside, around or across it). */
  function overlaps(a: number, b: number): boolean {
    const p = map.elements[a].box;
    const q = map.elements[b].box;
    const w = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
    const h = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    return w > 2 && h > 2;
  }
  function turnOn(i: number, also: number[] = [], openCard = false) {
    const gone = zoneIdx.filter((z) => z !== i && !also.includes(z) && overlaps(z, i));
    setZones([...zoneIdx.filter((z) => !gone.includes(z) && !also.includes(z)), i]);
    setSelected(openCard ? i : null);
    setOverlapNote(gone.length ? `${gone.map(nameOf).join(", ")} turned off: zones cannot overlap.` : null);
  }
  function toggle(i: number) {
    if (zoneSet.has(i)) {
      setZones(zoneIdx.filter((z) => z !== i));
      if (selected === i) setSelected(null);
      setOverlapNote(null);
    } else turnOn(i);
  }
  function replaceZone(from: number, to: number) {
    if (from === to) return;
    turnOn(to, [from], true);
    setPreview(null);
  }
  function rename(i: number, name: string) {
    setZones(zoneIdx, { ...props.names, [pathOf(i)]: name });
  }
  function suggest() {
    // With a friction metric on the zones: the zones where it is highest.
    if (isFriction(activeMetric)) {
      const signal = activeMetric;
      const text = SIGNAL_TEXT[signal];
      if (!friction || !friction.loaded[signal]) {
        setSuggestNote(frictionData?.[signal].error ? `Could not load ${text.label.toLowerCase()}: ${frictionData[signal].error}` : text.looking);
        return;
      }
      // Slow responses are over all the page's visits and also come from keys typed in a
      // field: any block can be suggested. Rage clicks and errors follow clicks.
      const picked = suggestZones(map, tree, inside, (i) => zoneValue(numbersOf(i), signal), 3, signal !== "slow").filter((i) => (zoneValue(numbersOf(i), signal) ?? 0) > 0);
      if (picked.length === 0) {
        setSuggestNote(text.none);
        return;
      }
      setZones(picked);
      setSelected(null);
      setOverlapNote(null);
      setSuggestNote(
        `${picked.length === 1 ? "This zone has" : `These ${picked.length} zones have`} the highest share of ${text.label.toLowerCase()}${signal === "slow" ? "" : " among the zones visitors click most"}: ${picked.map((i) => nameOf(i)).join(", ")}.`,
      );
      return;
    }
    // Otherwise ranked by click rate (when scroll data gives it, else by clicks),
    // and the zones then show click rate, so the labels match the choice.
    const byRate = metricOptions.some((m) => m.value === "rate");
    const picked = suggestZones(map, tree, inside, byRate ? (i) => zoneValue(numbersOf(i), "rate") : null);
    if (picked.length === 0) {
      setSuggestNote("No clicks recorded on this page in the period: nothing to suggest yet.");
      return;
    }
    // The suggestion replaces the zones that were on.
    setZones(picked);
    if (byRate) setMetric("rate");
    setSelected(null);
    setOverlapNote(null);
    const share = picked.reduce((s, i) => s + inside[i].clicks, 0) / Math.max(1, matching.totalClicks);
    const names = picked.map((i) => nameOf(i)).join(", ");
    setSuggestNote(
      byRate
        ? `These ${picked.length} zones have the highest click rate, and get ${formatShare(share)} of the page's clicks: ${names}.`
        : `These ${picked.length} zones get ${formatShare(share)} of the page's clicks: ${names}.`,
    );
  }

  /**
   * What a click would act on: a zone that is on, if the pointer is in one
   * (a click turns it off); otherwise the smallest block under the pointer.
   */
  function blockAt(e: MouseEvent<HTMLDivElement>): number | null {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const y = ((e.clientY - rect.top) / rect.height) * H;
    const onZone = zoneIdx.filter((i) => contains(map.elements[i].box, x, y)).sort((a, b) => map.elements[a].box.w * map.elements[a].box.h - map.elements[b].box.w * map.elements[b].box.h)[0];
    if (onZone !== undefined) return onZone;
    let best = -1;
    let bestSize = Infinity;
    map.elements.forEach((el, i) => {
      if (!contains(el.box, x, y)) return;
      const size = el.box.w * el.box.h;
      if (size < bestSize) {
        best = i;
        bestSize = size;
      }
    });
    return best >= 0 ? best : null;
  }

  // ── Click heatmap ──────────────────────────────────────────────────────────
  const heat = props.heat ?? null;
  const placed = useMemo(() => (heat?.rows ? placeClicks(map, layoutsOf(snapshot), heat.rows, HEAT_CELL) : null), [heat?.rows, map, snapshot]);
  const placedTotal = placed ? placed.exact + placed.approx : 0;

  // Scroll lines; lines that fall almost on top of each other share one label.
  const lineGroups = useMemo(() => {
    if (!hasScroll) return [];
    const ls = [0.75, 0.5, 0.25]
      .map((share) => ({ share, d: depthReachedBy(scroll, share) }))
      .filter((l): l is { share: number; d: number } => l.d !== null && l.d > 0 && l.d < H);
    const groups: { d: number; shares: number[] }[] = [];
    for (const l of ls) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(l.d - last.d) < Math.max(40, H * 0.015)) last.shares.push(l.share);
      else groups.push({ d: l.d, shares: [l.share] });
    }
    return groups;
  }, [hasScroll, scroll, H]);

  const at = (b: Box): CSSProperties => ({
    left: `${(100 * b.x) / W}%`,
    top: `${(100 * b.y) / H}%`,
    width: `${(100 * b.w) / W}%`,
    height: `${(100 * b.h) / H}%`,
  });

  const coverage = matching.totalClicks ? matching.matchedClicks / matching.totalClicks : 1;
  const notes: string[] = [];
  if (matching.totalClicks && coverage < 0.8) {
    notes.push(
      `Only ${formatShare(coverage)} of this period's clicks are on elements of this snapshot. The page may have changed since it was taken: consider a new snapshot.`,
    );
  }
  if (snapshot.truncated) notes.push("The page is very long: the snapshot stops at 16,000 pixels.");
  if (goal?.error) notes.push(`Could not compute conversions: ${goal.error}`);

  const metricInfo = ZONE_METRICS.find((m) => m.value === activeMetric)!;
  const hoverI = mode === "zones" && hover && hover.i !== selected ? hover.i : null;
  const zoomPct = zoom === "50" ? 50 : zoom === "75" ? 75 : 100;
  // Never larger than the page really is: a phone page is shown at phone size
  // (the screen's width, for a page zoomed out to fit it), not stretched to
  // the panel. Desktop pages are wider than the panel, so they still fit it.
  const naturalW = Math.min(W, snapshot.viewport?.w || W);
  const selectedOn = selected !== null && zoneSet.has(selected) ? selected : null;

  function focusZone(i: number) {
    setSelected(selected === i ? null : i);
    canvasRef.current?.querySelector(`[data-zone="${CSS.escape(pathOf(i))}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* One toolbar: the view on the left, what it shows in the middle, actions on the right */}
      <div
        role="toolbar"
        aria-label="Page map"
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px", padding: 8, border: `1px solid ${c.line}`, borderRadius: 9, background: c.surface }}
      >
        {props.onMode && (
          <Segmented<MapMode>
            label="View"
            value={mode}
            onChange={(m) => props.onMode!(m)}
            options={[
              { value: "zones", label: "Zones" },
              { value: "clicks", label: "Click heatmap" },
              { value: "scroll", label: "Scroll heatmap", disabled: !hasScroll },
              { value: "table", label: "Table" },
            ]}
          />
        )}
        {mode === "zones" && (
          <>
            <Divider />
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: c.muted, position: "relative" }}>
              <span>Show</span>
              <Select<ZoneMetric> value={activeMetric} onChange={(v) => v && setMetric(v)} aria-label="Metric">
                <Select.Content>
                  {metricOptions.map((m) => (
                    <Select.Option key={m.value} value={m.value}>
                      {m.label}
                    </Select.Option>
                  ))}
                </Select.Content>
              </Select>
              <button
                type="button"
                aria-label={`What is ${metricInfo.label}?`}
                aria-expanded={showHelp}
                onClick={(e) => {
                  e.preventDefault();
                  setShowHelp((v) => !v);
                }}
                style={{ width: 24, height: 24, borderRadius: 999, border: `1px solid ${c.lineStrong}`, background: c.surface, color: c.muted, cursor: "pointer", fontWeight: 600, fontSize: 12 }}
              >
                i
              </button>
              {showHelp && (
                <span
                  role="note"
                  style={{ position: "absolute", top: "100%", left: 0, marginTop: 6, zIndex: 10, width: 300, padding: "10px 12px", borderRadius: 10, background: c.surface, border: `1px solid ${c.line}`, boxShadow: "0 8px 24px rgba(22,25,31,0.18)", color: c.ink, fontWeight: 500, fontSize: 13 }}
                >
                  <strong>{metricInfo.label}:</strong> {metricInfo.help}
                </span>
              )}
            </div>
            {zoneIdx.length > 1 && <HeatLegend low="Lowest" high="Highest" />}
          </>
        )}
        {mode === "clicks" && (
          <>
            <Divider />
            <HeatLegend low="Fewer clicks" high="More clicks" />
          </>
        )}
        {mode === "scroll" && (
          <>
            <Divider />
            <HeatLegend low="Few visits get here" high="All visits" />
          </>
        )}
        <span style={{ flex: "1 1 0" }} />
        {mode === "zones" && (
          <Button variant="emphasized" onClick={suggest}>
            <Button.Prefix>
              <AiIcon />
            </Button.Prefix>
            Suggest zones
          </Button>
        )}
        {(mode === "zones" || mode === "scroll") && hasScroll && <Toggle label="Scroll lines" checked={showLines} onChange={setShowLines} />}
        {mode !== "table" && (
          <Segmented<Zoom>
            label="Size of the page"
            value={zoom}
            onChange={setZoom}
            options={[
              { value: "fit", label: "Fit" },
              { value: "75", label: "75%" },
              { value: "50", label: "50%" },
            ]}
          />
        )}
      </div>

      {notes.map((n) => (
        <div key={n} role="note" style={{ padding: "10px 12px", borderRadius: 10, background: c.warnSoft, color: c.warnInk, fontSize: 14 }}>
          {n}
        </div>
      ))}

      {mode === "table" ? (
        <TopTable
          map={map}
          matching={matching}
          scroll={scroll}
          pageVisits={pageVisits}
          conversions={conversions}
          goalLabel={goal?.label ?? null}
          friction={friction}
          frictionStatus={frictionData ? <FrictionStatus data={frictionData} signals={FRICTION_SIGNALS} /> : null}
          nameOf={nameOf}
          listed={listed}
          parentInTable={parentInTable}
          blockNumbers={blockNumbers}
          onShow={(i) => {
            if (!zoneSet.has(i)) turnOn(i);
            props.onMode?.("zones");
            window.setTimeout(() => setSelected(i), 0);
          }}
        />
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
          {/* The page, on a grey ground, at the size chosen */}
          <div style={{ flex: "999 1 560px", minWidth: 0, padding: 16, border: `1px solid ${c.line}`, borderRadius: 9, background: c.surfaceAlt }}>
            <div
              ref={canvasRef}
              onMouseMove={(e) => {
                if (mode === "zones") {
                  const i = blockAt(e);
                  setHover(i !== null ? { i, x: e.clientX, y: e.clientY } : null);
                }
                if (mode === "scroll") {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setPointerY({ pageY: ((e.clientY - rect.top) / rect.height) * H, x: e.clientX, y: e.clientY });
                }
              }}
              onMouseLeave={() => {
                setHover(null);
                setPointerY(null);
              }}
              onClick={(e) => {
                if (mode !== "zones") return;
                const i = blockAt(e);
                if (i !== null) toggle(i);
              }}
              style={{
                width: `${zoomPct}%`,
                maxWidth: (naturalW * zoomPct) / 100,
                margin: "0 auto",
                position: "relative",
                background: "#FFFFFF",
                boxShadow: "0 2px 10px rgba(0,0,0,0.10)",
                cursor: mode === "zones" ? "pointer" : "default",
              }}
            >
              <img src={snapshot.image.dataUrl} alt={`Snapshot of ${snapshot.title || snapshot.url}`} draggable={false} style={{ display: "block", width: "100%", height: "auto", userSelect: "none" }} />
              {mode === "clicks" && placed && <ClickHeatLayer cells={placed.cells} width={W} height={H} />}
              {mode === "scroll" && hasScroll && <ScrollHeatLayer scroll={scroll!} height={H} />}

              {mode === "zones" &&
                zoneIdx
                  .slice()
                  .sort((a, b) => map.elements[b].box.w * map.elements[b].box.h - map.elements[a].box.w * map.elements[a].box.h)
                  .map((i) => {
                    const v = valueOf(i);
                    const h = zoneColor(ratioOf(i));
                    const isSel = selected === i;
                    const showInfo = isSel || hover?.i === i;
                    return (
                      <div
                        key={i}
                        data-zone={pathOf(i)}
                        style={{
                          position: "absolute",
                          ...at(map.elements[i].box),
                          boxSizing: "border-box",
                          borderRadius: 4,
                          border: isSel ? `3px solid ${BLUE}` : `2px solid ${h.line}`,
                          background: h.fill,
                          pointerEvents: "none",
                        }}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelected(isSel ? null : i);
                          }}
                          title={`${nameOf(i)} — click for details`}
                          style={{
                            position: "absolute",
                            left: 3,
                            top: 3,
                            padding: "2px 8px",
                            borderRadius: 999,
                            border: 0,
                            fontSize: 12,
                            fontWeight: 600,
                            background: isSel ? BLUE : h.bg,
                            color: isSel ? "#FFFFFF" : h.fg,
                            boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
                            pointerEvents: "auto",
                            cursor: "pointer",
                          }}
                        >
                          {formatMetric(v, activeMetric)}
                        </button>
                        {showInfo && (
                          <button
                            type="button"
                            aria-label={`Details of ${nameOf(i)}`}
                            title="Details"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelected(isSel ? null : i);
                            }}
                            style={{
                              position: "absolute",
                              right: 3,
                              top: 3,
                              width: 22,
                              height: 22,
                              borderRadius: 999,
                              border: 0,
                              background: BLUE,
                              color: "#FFFFFF",
                              fontSize: 13,
                              fontWeight: 600,
                              fontStyle: "italic",
                              fontFamily: "Georgia, serif",
                              boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                              pointerEvents: "auto",
                              cursor: "pointer",
                            }}
                          >
                            i
                          </button>
                        )}
                      </div>
                    );
                  })}

              {showLines &&
                mode !== "clicks" &&
                lineGroups.map((g) => (
                  <div key={g.d} style={{ position: "absolute", left: 0, right: 0, top: `${(100 * g.d) / H}%`, borderTop: `2px dashed rgba(11,86,229,0.85)`, pointerEvents: "none" }}>
                    <span style={{ position: "absolute", right: 8, top: -20, padding: "1px 8px", borderRadius: "6px 6px 0 0", background: BLUE, color: "#FFFFFF", fontSize: 11, fontWeight: 600 }}>
                      {joinShares(g.shares)} of visits see down to here
                    </span>
                  </div>
                ))}

              {hoverI !== null && !zoneSet.has(hoverI) && <Outline box={map.elements[hoverI].box} at={at} dashed />}
              {preview !== null && <Outline box={map.elements[preview].box} at={at} />}
            </div>
          </div>

          {/* The side panel: always there, so the page keeps its size */}
          <aside
            aria-label={mode === "zones" ? "Zones" : mode === "clicks" ? "About the click heatmap" : "About the scroll heatmap"}
            style={{
              flex: "1 1 300px",
              maxWidth: 400,
              minWidth: 0,
              position: "sticky",
              top: 12,
              maxHeight: "calc(100vh - 24px)",
              overflow: "auto",
              display: "flex",
              flexDirection: "column",
              border: `1px solid ${c.line}`,
              borderRadius: 9,
              background: c.surface,
            }}
          >
            {mode === "zones" && (
              <>
                {suggestNote && <PanelNote onClose={() => setSuggestNote(null)}>✦ {suggestNote}</PanelNote>}
                {overlapNote && <PanelNote onClose={() => setOverlapNote(null)}>{overlapNote}</PanelNote>}
                {selectedOn !== null && (
                  <ZoneDetails
                    name={nameOf(selectedOn)}
                    showing={positionName(map, tree, selectedOn) ? clean(map.elements[selectedOn].name) : null}
                    metric={activeMetric}
                    numbers={numbersOf(selectedOn)}
                    counting={counts.get(countKeyOf(selectedOn)) === "loading"}
                    goal={goal ? { label: goal.label, page: goal.page } : null}
                    friction={frictionData ? { data: frictionData, average: friction?.average ?? null, onLook: props.onNeedFriction ?? null } : null}
                    chain={chainOf(map, tree, selectedOn).map((j) => ({ i: j, name: nameOf(j) }))}
                    current={selectedOn}
                    onPick={(j) => replaceZone(selectedOn, j)}
                    onPreview={setPreview}
                    onOff={() => toggle(selectedOn)}
                    onClose={() => setSelected(null)}
                  />
                )}
                <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
                  {zoneIdx.length === 0 ? (
                    <>
                      <div style={{ fontWeight: 600 }}>No zone yet</div>
                      <div style={{ fontSize: 13, color: c.muted }}>
                        Point at the page to see its blocks, and click one to turn it into a zone; click it again to turn it off. Or let Footprints suggest the zones with the highest
                        click rate.
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>
                          Zones on ({zoneIdx.length}) · by {metricInfo.label.toLowerCase()}
                        </span>
                        <Button
                          size="condensed"
                          onClick={() => {
                            setZones([]);
                            setSelected(null);
                          }}
                        >
                          Turn all off
                        </Button>
                      </div>
                      {zoneIdx
                        .slice()
                        .sort((a, b) => (valueOf(b) ?? -1) - (valueOf(a) ?? -1))
                        .map((i) => (
                          <ZoneRow
                            key={i}
                            value={formatMetric(valueOf(i), activeMetric)}
                            ratio={ratioOf(i)}
                            name={nameOf(i)}
                            suggested={props.names[pathOf(i)] ? shownName(i) : null}
                            selected={selected === i}
                            onSelect={() => focusZone(i)}
                            onRemove={() => toggle(i)}
                            onRename={(name) => rename(i, name)}
                          />
                        ))}
                      <div style={{ fontSize: 12, color: c.muted }}>The “i” on a zone shows its details here.</div>
                    </>
                  )}
                  {frictionData && isFriction(activeMetric) && <FrictionStatus data={frictionData} signals={[activeMetric]} />}
                </div>
              </>
            )}
            {mode === "clicks" && (
              <PanelText title="Click heatmap">
                <p style={{ margin: 0 }}>Every click of the period, placed on the element that was clicked. Red where clicks pile up, blue where there are few.</p>
                {heat?.loading && <p style={{ margin: 0, color: c.muted }}>Placing the clicks…</p>}
                {heat?.error && <p style={{ margin: 0, color: c.criticalInk }}>Could not load click positions: {heat.error}</p>}
                {/* How the clicks were placed: for checking and tests, not shown to users. */}
                {placed && !heat?.loading && (
                  <span hidden data-placement={JSON.stringify({ placed: placedTotal, exact: placed.exact, approx: placed.approx, unplaced: placed.unplaced })} />
                )}
              </PanelText>
            )}
            {mode === "scroll" && hasScroll && (
              <PanelText title="Scroll heatmap">
                <p style={{ margin: 0 }}>How far down the page visits get. Red near the top, where everybody is; blue down where few visits arrive. Point at the page to read the share at any height.</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {[0.75, 0.5, 0.25].map((share) => {
                    const d = depthReachedBy(scroll, share);
                    return (
                      <Stat
                        key={share}
                        label={`${Math.round(share * 100)}% of visits see`}
                        value={d === null ? "–" : d >= H ? "The whole page" : `The top ${Math.max(1, Math.round((100 * d) / H))}% of the page`}
                      />
                    );
                  })}
                </div>
                <p style={{ margin: 0, color: c.muted, fontSize: 12 }}>{formatInt(scroll!.visits)} visits in the period.</p>
              </PanelText>
            )}
          </aside>
        </div>
      )}

      {pointerY && hasScroll && (
        <HoverCard x={pointerY.x} y={pointerY.y} width={240}>
          <span style={{ fontSize: 20, fontWeight: 600, color: "#B8461A" }}>{formatShare(reachAt(scroll, pointerY.pageY))}</span>{" "}
          <span style={{ color: c.muted }}>of visits scroll down to here</span>
        </HoverCard>
      )}
    </div>
  );
}

function joinShares(shares: number[]): string {
  const p = shares.map((s) => `${Math.round(s * 100)}%`);
  return p.length === 1 ? p[0] : `${p.slice(0, -1).join(", ")} and ${p[p.length - 1]}`;
}


function Outline(props: { box: Box; at: (b: Box) => CSSProperties; dashed?: boolean }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: "absolute",
        ...props.at(props.box),
        boxSizing: "border-box",
        borderRadius: 4,
        border: `3px ${props.dashed ? "dashed" : "solid"} ${BLUE}`,
        boxShadow: "0 0 0 3px rgba(11,86,229,0.2)",
        pointerEvents: "none",
      }}
    />
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <Checkbox label={props.label} checked={props.checked} onChange={props.onChange} />;
}

function HoverCard(props: { x: number; y: number; children: ReactNode; width?: number }) {
  const width = props.width ?? 300;
  const left = Math.min(props.x + 16, window.innerWidth - width - 12);
  const top = Math.min(props.y + 16, window.innerHeight - 120);
  return (
    <div
      role="tooltip"
      style={{
        position: "fixed",
        left: Math.max(12, left),
        top: Math.max(12, top),
        width,
        zIndex: 20,
        pointerEvents: "none",
        background: c.surface,
        color: c.ink,
        border: `1px solid ${c.line}`,
        borderRadius: 12,
        boxShadow: "0 8px 28px rgba(22,25,31,0.22)",
        padding: 12,
        fontSize: 13,
        lineHeight: 1.45,
      }}
    >
      {props.children}
    </div>
  );
}

function Stat(props: { label: string; value: string; accent?: boolean; title?: string }) {
  return (
    <div title={props.title} style={{ background: props.accent ? c.accentSoft : c.surfaceAlt, borderRadius: 8, padding: "6px 8px" }}>
      <div style={{ fontSize: 11, color: c.muted }}>{props.label}</div>
      <div style={{ fontSize: 16, fontWeight: 600, color: props.accent ? c.accent : c.ink }}>{props.value}</div>
    </div>
  );
}

const kicker: CSSProperties = { fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: c.muted };

function Divider() {
  return <span aria-hidden="true" style={{ width: 1, height: 24, background: c.line }} />;
}

/** A short message at the top of the side panel, with a close button. */
function PanelNote(props: { children: ReactNode; onClose: () => void }) {
  return (
    <div role="status" style={{ display: "flex", gap: 8, alignItems: "flex-start", justifyContent: "space-between", padding: "10px 12px 10px 16px", background: c.accentSoft, borderBottom: `1px solid ${c.line}`, fontSize: 13 }}>
      <span>{props.children}</span>
      <Button size="condensed" aria-label="Dismiss" onClick={props.onClose}>
        <Button.Prefix>
          <XmarkIcon />
        </Button.Prefix>
      </Button>
    </div>
  );
}

function PanelText(props: { title: string; children: ReactNode }) {
  return (
    <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
      <div style={{ fontWeight: 600, fontSize: 14 }}>{props.title}</div>
      {props.children}
    </div>
  );
}

/** The details of a zone, in the side panel: its numbers, and the blocks around it to pick a larger or smaller one. */
function ZoneDetails(props: {
  name: string;
  /** What a block named by its position shows in the snapshot. */
  showing: string | null;
  metric: ZoneMetric;
  numbers: ZoneNumbers;
  counting: boolean;
  goal: { label: string; page: Conversion | null } | null;
  friction: { data: FrictionData; average: Friction["average"] | null; onLook: (() => void) | null } | null;
  chain: { i: number; name: string }[];
  current: number;
  onPick: (i: number) => void;
  onPreview: (i: number | null) => void;
  onOff: () => void;
  onClose: () => void;
}) {
  const n = props.numbers;
  const approx = n.exact ? "" : "≈ ";
  return (
    <section aria-label="Selected zone" style={{ padding: "12px 16px", borderBottom: `1px solid ${c.line}`, display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={kicker}>Zone</div>
          <div style={{ fontWeight: 600, fontSize: 16, overflowWrap: "anywhere" }}>{props.name}</div>
          {props.showing && (
            <div data-showing style={{ fontSize: 12, color: c.muted, overflowWrap: "anywhere" }} title="Clicks are counted by position on the page: when the content of this position changes, they still count here.">
              In the snapshot: {props.showing}
            </div>
          )}
        </div>
        <Button size="condensed" aria-label="Close" onClick={props.onClose}>
          <Button.Prefix>
            <XmarkIcon />
          </Button.Prefix>
        </Button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 6 }}>
        <Stat label="Click rate" value={n.rate === null ? "–" : `${approx}${formatShare(n.rate)}`} accent={props.metric === "rate"} title="Of the visits that saw the zone, the share that clicked in it" />
        <Stat label="Click share" value={formatShare(n.share)} accent={props.metric === "share"} title="Of all the clicks on the page, the share that happens in this zone" />
        <Stat label="Exposure" value={formatShare(n.exposure)} accent={props.metric === "exposure"} title="Share of visits that saw the zone: they scrolled far enough, or clicked in it" />
        <Stat label="Clicks" value={formatInt(n.clicks)} />
      </div>
      <div style={{ color: c.muted }}>{props.counting ? "Counting the visits that clicked here…" : `${n.exact ? "" : "At least "}${formatInt(n.visits)} visits clicked here.`}</div>
      {props.goal && (
        <div style={{ padding: "8px 10px", borderRadius: 8, background: props.metric === "conversion" ? c.accentSoft : c.surfaceAlt }}>
          <div style={{ fontSize: 12, color: c.muted }}>Reached “{props.goal.label}” after a click here</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>
            {n.conversion === null ? "–" : `${approx}${formatShare(n.conversion)}`}
            {props.goal.page && props.goal.page.visits > 0 && (
              <span style={{ fontSize: 12, fontWeight: 500, color: c.muted }}> · page average {formatShare(props.goal.page.converted / props.goal.page.visits)}</span>
            )}
          </div>
        </div>
      )}
      {props.friction && <FrictionBlock shares={n.friction} metric={props.metric} approx={approx} {...props.friction} />}
      {props.chain.length > 1 && (
        <div>
          <div style={{ fontSize: 12, color: c.muted, marginBottom: 4 }}>Pick the block, from the smallest to the largest:</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }} onMouseLeave={() => props.onPreview(null)}>
            {props.chain.map((l, k) => {
              const on = l.i === props.current;
              return (
                <button
                  key={l.i}
                  type="button"
                  aria-pressed={on}
                  onClick={() => props.onPick(l.i)}
                  onMouseEnter={() => props.onPreview(on ? null : l.i)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    minHeight: 28,
                    padding: "0 8px",
                    paddingLeft: 8 + k * 10,
                    borderRadius: 6,
                    border: 0,
                    background: on ? c.accentSoft : "transparent",
                    color: on ? c.accent : c.ink,
                    fontWeight: on ? 600 : 400,
                    textAlign: "left",
                    cursor: "pointer",
                    fontSize: 13,
                  }}
                >
                  <span aria-hidden="true" style={{ color: c.muted }}>
                    {k === 0 ? "▪" : "└"}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div>
        <Button size="condensed" onClick={props.onOff}>
          Turn this zone off
        </Button>
      </div>
    </section>
  );
}

/** What Dynatrace has answered so far for the given signals: still looking, an error, or nothing found. */
function FrictionStatus(props: { data: FrictionData; signals: FrictionSignal[] }) {
  const lines: { key: string; text: string; critical?: boolean }[] = [];
  for (const s of props.signals) {
    const d = props.data[s];
    const t = SIGNAL_TEXT[s];
    if (d.error) lines.push({ key: s, text: `Could not load ${t.label.toLowerCase()}: ${d.error}`, critical: true });
    else if (d.loading) lines.push({ key: s, text: t.looking });
    else if (d.rows && d.rows.length === 0) lines.push({ key: s, text: t.none });
  }
  if (lines.length === 0) return null;
  return (
    <div role="status" data-friction-status style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
      {lines.map((l) => (
        <span key={l.key} style={{ color: l.critical ? c.criticalInk : c.muted }}>
          {l.text}
        </span>
      ))}
    </div>
  );
}

/** Rage clicks, errors after a click and slow responses of one zone, each next to the page average. */
function FrictionBlock(props: {
  shares: FrictionShares | null;
  metric: ZoneMetric;
  approx: string;
  data: FrictionData;
  average: Friction["average"] | null;
  onLook: (() => void) | null;
}) {
  const { data, shares } = props;
  const asked = FRICTION_SIGNALS.some((s) => data[s].rows || data[s].loading || data[s].error);
  if (!asked) {
    return props.onLook ? (
      <div>
        <Button size="condensed" onClick={props.onLook}>
          Look for rage clicks, errors and slow responses
        </Button>
      </div>
    ) : null;
  }
  const t = shares?.totals;
  const detail: Record<FrictionSignal, string | null> = {
    rage: t && t.rageVisits > 0 ? `${formatInt(t.rageVisits)} ${t.rageVisits === 1 ? "visit" : "visits"}, up to ${formatInt(t.rageMost)} clicks in 2 seconds` : null,
    errors:
      t && t.errorVisits > 0
        ? `${formatInt(t.errorVisits)} ${t.errorVisits === 1 ? "visit" : "visits"} · ${t.exceptions > 0 && t.requests > 0 ? "JavaScript errors and failed requests" : t.requests > 0 ? "failed requests" : "JavaScript errors"}`
        : null,
    slow: t && t.p75 !== null ? `3 in 4 get an answer within ${formatMs(t.p75)}` : "No response time was recorded here",
  };
  return (
    <div data-friction style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={kicker}>Friction after a click here</div>
      {FRICTION_SIGNALS.map((s) => {
        const d = data[s];
        const value = shares ? shares[s] : null;
        const average = props.average ? props.average[s] : null;
        return (
          <div key={s} style={{ padding: "6px 8px", borderRadius: 8, background: props.metric === s ? c.accentSoft : c.surfaceAlt }}>
            <div style={{ fontSize: 11, color: c.muted }}>{SIGNAL_TEXT[s].label}</div>
            {d.error ? (
              <div style={{ color: c.criticalInk }}>Could not load: {d.error}</div>
            ) : d.loading || !d.rows ? (
              <div style={{ color: c.muted }}>{d.loading ? "Looking…" : "–"}</div>
            ) : (
              <>
                <div style={{ fontSize: 16, fontWeight: 600, color: props.metric === s ? c.accent : c.ink }}>
                  {value === null ? "–" : `${value > 0 ? props.approx : ""}${formatShare(value)}`}
                  {average !== null && <span style={{ fontSize: 12, fontWeight: 500, color: c.muted }}> · page average {formatShare(average)}</span>}
                </div>
                {detail[s] && <div style={{ fontSize: 12, color: c.muted }}>{detail[s]}</div>}
                {s === "errors" && t && t.errorWhat && (
                  <div title={t.errorWhat} style={{ fontSize: 12, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    For example: {t.errorWhat}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ZoneRow(props: {
  value: string;
  ratio: number | null;
  name: string;
  suggested: string | null;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.name);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  function commit() {
    const name = draft.trim();
    setEditing(false);
    if (name && name !== props.name) props.onRename(name);
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") {
      setDraft(props.name);
      setEditing(false);
    }
  }

  const h = zoneColor(props.ratio);
  const iconButton: CSSProperties = { width: 28, height: 28, flex: "none", borderRadius: 6, border: 0, background: "transparent", color: c.muted, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" };
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 4px",
        borderRadius: 6,
        background: props.selected ? c.accentSoft : "transparent",
      }}
    >
      <span style={{ minWidth: 50, textAlign: "center", padding: "1px 6px", borderRadius: 999, fontWeight: 600, fontSize: 12, background: h.bg, color: h.fg }}>{props.value}</span>
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          aria-label="Zone name"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onBlur={commit}
          maxLength={60}
          style={{ flex: 1, minWidth: 0, minHeight: 34, padding: "0 8px", borderRadius: 8, border: `1px solid ${c.accent}`, background: c.surface, color: c.ink, fontSize: 14 }}
        />
      ) : (
        <button type="button" onClick={props.onSelect} style={{ flex: 1, minWidth: 0, textAlign: "left", border: 0, background: "transparent", color: c.ink, cursor: "pointer", padding: 0, minHeight: 30 }}>
          <span style={{ display: "block", fontWeight: props.selected ? 600 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{props.name}</span>
          {props.suggested && <span style={{ display: "block", fontSize: 12, color: c.muted }}>Suggested: {props.suggested}</span>}
        </button>
      )}
      {!editing && (
        <>
          <button
            type="button"
            aria-label={`Rename ${props.name}`}
            onClick={() => {
              setDraft(props.name);
              setEditing(true);
            }}
            style={iconButton}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
          <button type="button" aria-label={`Turn ${props.name} off`} onClick={props.onRemove} style={iconButton}>
            ✕
          </button>
        </>
      )}
    </div>
  );
}

type SortKey = "clicks" | "share" | "visits" | "rate" | "exposure" | "conversion" | FrictionSignal;

/** One line of the table: an element, a card or a list (with the lines under it), or "elsewhere" in a block. */
interface TableRow {
  i: number;
  key: string;
  name: string;
  clicks: number;
  share: number;
  visits: number | null;
  rate: number | null;
  exposure: number | null;
  conversion: number | null;
  rage: number | null;
  errors: number | null;
  slow: number | null;
  /** Visits not counted yet: the cells that depend on them wait. */
  counting: boolean;
  children: TableRow[];
}

/**
 * The clicked elements of the page, sortable. What is inside a card is
 * grouped under the card, and cards under their list: a row per block, opened
 * with ▸, each level sorted on its own. "Show" turns a row into a zone on the
 * picture.
 */
function TopTable(props: {
  map: Snapshot["map"];
  matching: ReturnType<typeof matchClicks>;
  /** Elements in the table: clicked, or with friction but no click. */
  listed: number[];
  parentInTable: number[];
  scroll: ScrollDepth | null;
  pageVisits: number;
  conversions: ReturnType<typeof matchConversions> | null;
  goalLabel: string | null;
  friction: Friction | null;
  frictionStatus: ReactNode;
  nameOf: (i: number) => string;
  /** A block's totals, and whether Dynatrace is still counting its visits. */
  blockNumbers: (i: number) => { numbers: ZoneNumbers; counting: boolean };
  onShow: (i: number) => void;
}) {
  const [sort, setSort] = usePersistentState<SortKey>("fp.tableSort", "clicks");
  const [open, setOpen] = useState<Set<number>>(() => new Set());

  function ownRow(i: number, key: string, name: string): TableRow {
    const m = props.matching.byElement.get(i) ?? { clicks: 0, visits: 0 };
    const box = props.map.elements[i].box;
    const exposure = seenShare(props.scroll, box, m.visits, props.pageVisits);
    const seen = exposure !== null ? exposure * props.pageVisits : props.pageVisits;
    const conv = props.conversions?.get(i);
    const fr = frictionShares(props.friction, props.friction?.own.get(i), m.visits, props.pageVisits);
    return {
      i,
      key,
      name,
      clicks: m.clicks,
      share: props.matching.totalClicks ? m.clicks / props.matching.totalClicks : 0,
      visits: m.visits,
      rate: seen > 0 ? Math.min(1, m.visits / seen) : null,
      exposure,
      conversion: conv && conv.visits ? conv.converted / conv.visits : null,
      rage: fr ? fr.rage : null,
      errors: fr ? fr.errors : null,
      slow: fr ? fr.slow : null,
      counting: false,
      children: [],
    };
  }
  function blockRow(i: number, children: TableRow[]): TableRow {
    const { numbers: n, counting } = props.blockNumbers(i);
    return {
      i,
      key: `b${i}`,
      name: props.nameOf(i),
      clicks: n.clicks,
      share: n.share,
      visits: n.visits,
      rate: n.rate,
      exposure: n.exposure,
      conversion: n.conversion,
      rage: n.friction ? n.friction.rage : null,
      errors: n.friction ? n.friction.errors : null,
      slow: n.friction ? n.friction.slow : null,
      counting,
      children,
    };
  }

  // The tree: each listed element under its card, each card under its list.
  const under = new Map<number, Set<number>>();
  const top = new Set<number>();
  for (const i of props.listed) {
    let child = i;
    for (let g = props.parentInTable[child]; g >= 0; child = g, g = props.parentInTable[g]) {
      under.set(g, (under.get(g) ?? new Set()).add(child));
    }
    top.add(child);
  }
  const listedSet = new Set(props.listed);
  function build(i: number): TableRow {
    const kids = under.get(i);
    if (!kids) return ownRow(i, `e${i}`, props.nameOf(i));
    const children = Array.from(kids).map(build);
    // Clicks on the block itself, between its parts.
    if (listedSet.has(i)) children.push(ownRow(i, `o${i}`, `${props.nameOf(i)} · elsewhere`));
    return blockRow(i, children);
  }
  const value = (r: TableRow) => (r.counting && sort !== "clicks" && sort !== "share" ? null : ((r[sort] as number | null) ?? null));
  const sorted = (list: TableRow[]): TableRow[] =>
    list
      .map((r) => ({ ...r, children: sorted(r.children) }))
      .sort((a, b) => (value(b) ?? -1) - (value(a) ?? -1));
  const rows = sorted(Array.from(top).map(build));
  const blocks: number[] = [];
  const walk = (list: TableRow[]) => list.forEach((r) => r.children.length && (blocks.push(r.i), walk(r.children)));
  walk(rows);
  const allOpen = blocks.length > 0 && blocks.every((b) => open.has(b));

  // Under a block, a line shows only what tells it apart: "position 3", then "link 2".
  function shortName(name: string, parent: string | null): string {
    if (!parent) return name;
    const head = (LIST_HEAD.exec(parent)?.[1] ?? parent).trim();
    return name.startsWith(`${head} · `) ? name.slice(head.length + 3) : name;
  }

  const cols: { key: SortKey; label: string; show: boolean; fmt: (r: TableRow) => string }[] = [
    { key: "clicks", label: "Clicks", show: true, fmt: (r) => formatInt(r.clicks) },
    { key: "share", label: "Click share", show: true, fmt: (r) => formatShare(r.share) },
    { key: "visits", label: "Visits clicking", show: true, fmt: (r) => (r.visits === null ? "–" : formatInt(r.visits)) },
    { key: "rate", label: "Click rate", show: !!props.scroll, fmt: (r) => formatShare(r.rate) },
    { key: "exposure", label: "Exposure", show: !!props.scroll, fmt: (r) => formatShare(r.exposure) },
    { key: "conversion", label: "Conversion", show: !!props.goalLabel, fmt: (r) => formatShare(r.conversion) },
    { key: "rage", label: "Rage clicks", show: !!props.friction?.loaded.rage, fmt: (r) => formatShare(r.rage) },
    { key: "errors", label: "Errors after click", show: !!props.friction?.loaded.errors, fmt: (r) => formatShare(r.errors) },
    { key: "slow", label: "Slow response", show: !!props.friction?.loaded.slow, fmt: (r) => formatShare(r.slow) },
  ];
  const shown = cols.filter((col) => col.show);
  const cell: CSSProperties = { padding: "8px 10px", borderBottom: `1px solid ${c.line}`, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
  if (rows.length === 0) return <div style={{ color: c.muted }}>Nobody clicked on this page in the selected period.</div>;

  const lines: ReactNode[] = [];
  const emit = (list: TableRow[], level: number, parent: string | null) => {
    for (const r of list) {
      if (lines.length >= 300) return;
      const isBlock = r.children.length > 0;
      const isOpen = open.has(r.i);
      lines.push(
        <tr key={r.key} data-level={level} style={level ? { background: c.surfaceAlt } : undefined}>
          <td style={{ ...cell, textAlign: "left", whiteSpace: "normal", maxWidth: 380, paddingLeft: 10 + level * 22 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              {isBlock ? (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? "Close" : "Open"} ${r.name}`}
                  onClick={() =>
                    setOpen((s) => {
                      const n = new Set(s);
                      if (isOpen) n.delete(r.i);
                      else n.add(r.i);
                      return n;
                    })
                  }
                  style={{ width: 20, height: 20, flex: "none", border: 0, padding: 0, background: "transparent", color: c.muted, cursor: "pointer", fontSize: 12 }}
                >
                  {isOpen ? "▾" : "▸"}
                </button>
              ) : (
                <span aria-hidden="true" style={{ display: "block", width: 20, height: 20, flex: "none" }} />
              )}
              <span data-name>{shortName(r.name, parent)}</span>
            </div>
          </td>
          {shown.map((col) => (
            <td key={col.key} style={{ ...cell, fontWeight: sort === col.key ? 700 : 400 }}>
              {r.counting && col.key !== "clicks" && col.key !== "share" ? "…" : col.fmt(r)}
            </td>
          ))}
          <td style={cell}>
            {!r.key.startsWith("o") && (
              <Button size="condensed" onClick={() => props.onShow(r.i)}>
                Show
              </Button>
            )}
          </td>
        </tr>,
      );
      if (isBlock && isOpen) emit(r.children, level + 1, r.name);
    }
  };
  emit(rows, 0, null);

  return (
    <>
    {props.frictionStatus}
    {blocks.length > 0 && (
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button size="condensed" onClick={() => setOpen(allOpen ? new Set() : new Set(blocks))}>
          {allOpen ? "Close all" : "Open all"}
        </Button>
      </div>
    )}
    <div style={{ overflowX: "auto", border: `1px solid ${c.line}`, borderRadius: 10 }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
        <thead>
          <tr>
            <th style={{ ...cell, textAlign: "left" }}>Element</th>
            {shown.map((col) => (
              <th key={col.key} style={cell} aria-sort={sort === col.key ? "descending" : "none"}>
                <button type="button" onClick={() => setSort(col.key)} style={{ border: 0, background: "transparent", color: sort === col.key ? c.accent : c.ink, fontWeight: 600, cursor: "pointer", padding: 0 }}>
                  {col.label}
                  {sort === col.key ? " ▾" : ""}
                </button>
              </th>
            ))}
            <th style={cell} />
          </tr>
        </thead>
        <tbody>{lines}</tbody>
      </table>
    </div>
    </>
  );
}

/** "Hot products (10 items)" → "Hot products". */
const LIST_HEAD = /^(.*) \(\d+ items\)$/;
