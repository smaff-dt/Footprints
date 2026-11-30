const intFmt = new Intl.NumberFormat("en-US");

export function formatInt(n: number): string {
  return intFmt.format(Math.round(n));
}

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function deviceName(device: string): string {
  const names: Record<string, string> = { desktop: "Desktop", tablet: "Tablet", mobile: "Mobile", all: "Desktop" };
  return names[device] ?? device;
}

/** "Today, 11:16", "Yesterday, 09:02", "Oct 18" (or "Oct 18, 2025" in another year). */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

const UNITS: Record<string, [string, string]> = { s: ["second", "seconds"], m: ["minute", "minutes"], h: ["hour", "hours"], d: ["day", "days"], w: ["week", "weeks"], M: ["month", "months"], y: ["year", "years"] };

/** A period in words: "Last 7 days", "Nov 1, 2026, 00:00 – Nov 15, 2026, 23:59", "Nov 1, 2026, 00:00 – now". */
export function formatPeriod(tf: { from: string; to: string }): string {
  const rel = /^now\(\)-(\d+)([smhdwMy])$/.exec(tf.from);
  if (rel && tf.to === "now()") {
    const n = Number(rel[1]);
    const [one, many] = UNITS[rel[2]];
    return n === 1 ? `Last ${one}` : `Last ${n} ${many}`;
  }
  const end = (t: string) => {
    if (t === "now()") return "now";
    const ago = /^now\(\)-(\d+)([smhdwMy])$/.exec(t);
    if (ago) return `${ago[1]} ${UNITS[ago[2]][Number(ago[1]) === 1 ? 0 : 1]} ago`;
    return formatWhen(t);
  };
  return `${end(tf.from)} – ${end(tf.to)}`;
}
