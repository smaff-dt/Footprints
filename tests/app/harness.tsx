/**
 * Test harness: renders SnapshotView outside Dynatrace with a snapshot taken
 * by the extension (tests/overlay) and known click, scroll and conversion data.
 */
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppRoot } from "@dynatrace/strato-components/core";
import { MapMode, SnapshotView } from "../../ui/components/SnapshotView";
import type { Snapshot } from "../../ui/lib/snapshots";
import { GLOBAL_CSS } from "../../ui/theme";

declare global {
  interface Window {
    __data: { snapshot: Snapshot; elements: any[]; scroll: any; pageVisits: number; rows?: any[]; conversions?: any[]; pageConversion?: any; friction?: { rage: any[]; errors: any[]; slow: any[] } };
    frictionAsked: number;
    zoning: { zones: string[]; names: Record<string, string> }[];
    counted: string[][];
    countedBlocks: string[][][];
  }
}

const d = window.__data;
window.zoning = [];
window.counted = [];
window.countedBlocks = [];
window.frictionAsked = 0;
const idle = { rows: null, loading: false, error: null };
function App() {
  const [mode, setMode] = useState<MapMode>("zones");
  // Friction arrives a moment after it is asked for, as from Dynatrace.
  const [friction, setFriction] = useState<any>({ rage: idle, errors: idle, slow: idle });
  const needFriction = useCallback(() => {
    window.frictionAsked++;
    setFriction({ rage: { ...idle, loading: true }, errors: { ...idle, loading: true }, slow: { ...idle, loading: true } });
    // ?nofriction: Dynatrace finds nothing; ?frictionerror: its questions fail.
    const f = (!location.search.includes("nofriction") && d.friction) || { rage: [], errors: [], slow: [] };
    const failed = location.search.includes("frictionerror") ? { ...idle, error: "The query failed" } : null;
    window.setTimeout(
      () => setFriction({ rage: failed ?? { ...idle, rows: f.rage }, errors: failed ?? { ...idle, rows: f.errors }, slow: failed ?? { ...idle, rows: f.slow } }),
      150,
    );
  }, []);
  const [zones, setZones] = useState<string[]>(d.snapshot.zoning?.zones ?? []);
  const [names, setNames] = useState<Record<string, string>>(d.snapshot.names ?? {});
  return (
    <div style={{ padding: 24, maxWidth: 1400, margin: "0 auto" }}>
      <style>{GLOBAL_CSS}</style>
      <SnapshotView
        snapshot={d.snapshot}
        elements={d.elements}
        scroll={d.scroll}
        pageVisits={d.pageVisits}
        periodLabel="Last 7 days"
        saving={false}
        zones={zones}
        names={names}
        onZoning={(z, n) => {
          setZones(z);
          setNames(n);
          window.zoning.push({ zones: z, names: n });
        }}
        countZone={async (sections) => {
          window.counted.push(sections);
          await new Promise((r) => setTimeout(r, 50));
          return { visits: 1234, converted: d.conversions ? 300 : null };
        }}
        countBlocks={async (blocks) => {
          window.countedBlocks.push(blocks);
          await new Promise((r) => setTimeout(r, 50));
          return blocks.map(() => ({ visits: 1234, converted: d.conversions ? 300 : null }));
        }}
        countKey="k"
        mode={mode}
        onMode={setMode}
        heat={mode === "clicks" ? { rows: d.rows ?? [], loading: false, error: null } : null}
        goal={d.conversions ? { label: "Checkout", page: d.pageConversion, elements: d.conversions, loading: false, error: null } : null}
        friction={friction}
        onNeedFriction={needFriction}
      />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <AppRoot>
    <App />
  </AppRoot>,
);
