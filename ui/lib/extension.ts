/**
 * Talks to the Footprints browser extension.
 *
 * The extension injects a small bridge into this app's frame. Messages go
 * through window.postMessage, so the extension never needs Dynatrace
 * credentials: the app reads the data, the extension only draws it.
 */
import { useEffect, useRef, useState } from "react";
import type { PageElement, ScrollDepth } from "../hooks/data";
import { isSnapshot, Snapshot } from "./snapshots";

export interface PagePayload {
  kind: "footprints-page";
  v: 1;
  app: string;
  appId: string;
  page: string;
  url: string;
  period: string;
  device: string;
  deviceKey: string;
  pageVisits: number;
  elements: PageElement[];
  /** How far down the page visits got; null when not available. */
  scroll: ScrollDepth | null;
  /** Why scroll depth is missing, when its query failed. */
  scrollError: string | null;
  /** Automatic snapshots: the kind of device, the window width, and other widths to measure. */
  /**
   * Automatic snapshots: the picture is taken at width × height; `sizes` are
   * the other window sizes where the clicked elements are measured. `widths`
   * repeats their widths for extensions older than 0.5.4.
   */
  capture?: { device: "desktop" | "mobile"; width: number; height: number; widths: number[]; sizes: WindowSize[] };
}

interface ExtensionMessage {
  source: "footprints-extension";
  type: "pong" | "shown" | "snapshot" | "auto-progress" | "auto-done" | "approval";
  version?: string;
  /** "approval": the site the user is being asked to allow, in a small window of the extension. */
  site?: string;
  text?: string;
  pct?: number;
  pending?: boolean;
  requestId?: string;
  ok?: boolean;
  error?: string | null;
  deliveryId?: string;
  snapshot?: unknown;
}

/**
 * Receives snapshots taken by the extension and confirms them once `save`
 * has stored them. The extension keeps a snapshot until it is confirmed.
 */
export function useSnapshotInbox(save: (snapshot: Snapshot) => Promise<string>): void {
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const handled = new Set<string>();
    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window || !isExtensionMessage(event.data) || event.data.type !== "snapshot") return;
      const { deliveryId, snapshot } = event.data;
      if (!deliveryId || handled.has(deliveryId)) return;
      handled.add(deliveryId);
      const answer = (ok: boolean, error: string | null, documentId: string | null) =>
        window.postMessage({ source: "footprints-app", type: "snapshot-saved", deliveryId, ok, error, documentId }, "*");
      if (!isSnapshot(snapshot)) {
        answer(false, "This is not a Footprints snapshot.", null);
        return;
      }
      try {
        answer(true, null, await saveRef.current(snapshot));
      } catch (err) {
        handled.delete(deliveryId);
        answer(false, err instanceof Error ? err.message : String(err), null);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}

function isExtensionMessage(data: unknown): data is ExtensionMessage {
  return !!data && typeof data === "object" && (data as { source?: unknown }).source === "footprints-extension";
}

/** The extension's version once it has answered in this frame (null until then). */
export function useExtensionVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source === window && isExtensionMessage(event.data) && event.data.type === "pong") setVersion(event.data.version || "0");
    };
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "footprints-app", type: "ping" }, "*");
    const retry = window.setInterval(() => window.postMessage({ source: "footprints-app", type: "ping" }, "*"), 3000);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(retry);
    };
  }, []);
  return version;
}

/** Version a.b.c is at least min. */
export function versionAtLeast(version: string | null, min: string): boolean {
  if (!version) return false;
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}

/**
 * The first time Footprints opens a site, the extension asks the user in a
 * small window (once per site). The user needs time to answer: this long is
 * added to the wait.
 */
const APPROVAL_WAIT_MS = 200000;

/** What to tell the user while the extension waits for them to allow a site. */
export function approvalText(site: string): string {
  return `Allow Footprints to open ${site}: answer in the small Footprints window that just opened. This is asked once per site.`;
}

/**
 * Asks the extension for an automatic snapshot: the page is loaded in a
 * background tab at the chosen device's width, pictured, measured at other
 * widths, and the snapshot arrives through useSnapshotInbox.
 */
export function takeAutoSnapshot(payload: PagePayload, onProgress: (text: string, pct: number | null) => void, timeoutMs = 240000): Promise<{ pending: boolean }> {
  const requestId = `fp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const late = () => {
      window.removeEventListener("message", onMessage);
      reject(new Error("The browser extension did not finish the snapshot in time. Try again, or take it “By hand”."));
    };
    let timer = window.setTimeout(late, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isExtensionMessage(event.data)) return;
      if (event.data.type === "approval" && event.data.requestId === requestId) {
        window.clearTimeout(timer);
        timer = window.setTimeout(late, timeoutMs + APPROVAL_WAIT_MS);
        onProgress(approvalText(event.data.site || "this site"), 1);
        return;
      }
      if (event.data.type === "auto-progress" && event.data.text) onProgress(event.data.text, typeof event.data.pct === "number" ? event.data.pct : null);
      if (event.data.type !== "auto-done" || event.data.requestId !== requestId) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (event.data.ok) resolve({ pending: false });
      else if (event.data.pending) resolve({ pending: true });
      else reject(new Error(event.data.error || "The browser extension could not take the snapshot."));
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "footprints-app", type: "auto-snapshot", requestId, payload }, "*");
  });
}

export interface WindowSize {
  width: number;
  height: number;
}

/** At most this many window sizes are measured for one snapshot, the picture's included. */
export const MAX_SIZES = 8;

/**
 * The window sizes to use for an automatic snapshot.
 *
 * - Widths: the most common one for the device, and others until about 90%
 *   of clicks are covered (at most 5).
 * - Heights: each width is measured at the height most of its visitors use.
 *   Pages with blocks sized to the screen (a hero as tall as the window) move
 *   with the height, so while there is room the most common width is also
 *   measured at a short and a tall window (10th and 90th percentile of its
 *   clicks), then the other widths: positions in between are interpolated.
 *
 * The picture is taken at the first size, the one most visitors use.
 */
export function planSizes(
  sizes: { width: number; height?: number; clicks: number }[],
  device: "desktop" | "mobile",
): { main: WindowSize; others: WindowSize[]; coverage: number } {
  const fallback: WindowSize = device === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const fits = (w: number) => (device === "desktop" ? w >= 1024 && w <= 3840 : w >= 280 && w < 768);
  const tallEnough = (h: number | undefined): h is number => h !== undefined && h >= 300 && h <= 2400;
  const rows = sizes.filter((s) => fits(s.width) && s.clicks > 0);

  // Widths, by their clicks whatever the height.
  const perWidth = new Map<number, number>();
  for (const r of rows) perWidth.set(r.width, (perWidth.get(r.width) ?? 0) + r.clicks);
  const list = Array.from(perWidth, ([width, clicks]) => ({ width, clicks })).sort((a, b) => b.clicks - a.clicks);
  const total = list.reduce((s, w) => s + w.clicks, 0);
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(16, b * 0.03);
  const coveredBy = (picked: number[]) => list.filter((x) => picked.some((p) => near(x.width, p))).reduce((s, x) => s + x.clicks, 0);
  const widths: number[] = [];
  for (const w of list) {
    if (widths.length >= 5) break;
    if (widths.some((p) => near(w.width, p))) continue;
    widths.push(w.width);
    if (total && coveredBy(widths) / total >= 0.9) break;
  }

  // Heights used at each width, shortest first, with their clicks.
  const heightsAt = (width: number) => {
    const m = new Map<number, number>();
    for (const r of rows) if (near(r.width, width) && tallEnough(r.height)) m.set(r.height, (m.get(r.height) ?? 0) + r.clicks);
    return Array.from(m, ([height, clicks]) => ({ height, clicks })).sort((a, b) => a.height - b.height);
  };
  const percentile = (hs: { height: number; clicks: number }[], q: number) => {
    const all = hs.reduce((s, h) => s + h.clicks, 0);
    let seen = 0;
    for (const h of hs) {
      seen += h.clicks;
      if (seen >= q * all) return h.height;
    }
    return hs[hs.length - 1]?.height;
  };
  const typical = (hs: { height: number; clicks: number }[]) => hs.slice().sort((a, b) => b.clicks - a.clicks)[0]?.height;

  const mainWidth = widths[0] ?? fallback.width;
  const mainHeight = typical(heightsAt(mainWidth)) ?? fallback.height;
  const main: WindowSize = { width: mainWidth, height: Math.round(mainHeight) };
  const others: WindowSize[] = widths.slice(1).map((width) => ({ width, height: Math.round(typical(heightsAt(width)) ?? main.height) }));

  // A short and a tall window, where visitors' heights spread enough to matter.
  const planned = () => [main, ...others];
  for (const width of widths) {
    const hs = heightsAt(width);
    for (const q of [0.1, 0.9]) {
      if (planned().length >= MAX_SIZES) break;
      const h = percentile(hs, q);
      if (h === undefined) continue;
      const height = Math.round(h);
      if (planned().some((s) => s.width === width && Math.abs(s.height - height) <= 48)) continue;
      others.push({ width, height });
    }
  }
  return { main, others, coverage: total ? coveredBy(widths) / total : 0 };
}

/**
 * Asks the extension to open the page with its panel, to take a snapshot by
 * hand. `onApproval` is called when the extension first asks the user to
 * allow the site.
 */
export function showOnPage(payload: PagePayload, onApproval?: (site: string) => void, timeoutMs = 8000): Promise<void> {
  const requestId = `fp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const late = () => {
      window.removeEventListener("message", onMessage);
      reject(new Error("The browser extension did not answer. If you just installed or updated it, reload this page (Cmd/Ctrl + R) and try again."));
    };
    let timer = window.setTimeout(late, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isExtensionMessage(event.data)) return;
      if (event.data.type === "approval" && event.data.requestId === requestId) {
        window.clearTimeout(timer);
        timer = window.setTimeout(late, APPROVAL_WAIT_MS);
        onApproval?.(event.data.site || "this site");
        return;
      }
      if (event.data.type !== "shown" || event.data.requestId !== requestId) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (event.data.ok) resolve();
      else reject(new Error(event.data.error || "The browser extension could not open the page."));
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "footprints-app", type: "show", requestId, payload }, "*");
  });
}

/** Fallback when the extension cannot be reached from the app. */
export async function copyPayload(payload: PagePayload): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
