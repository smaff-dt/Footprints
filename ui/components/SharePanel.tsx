/**
 * Who can open a snapshot: everyone on the environment, and chosen people.
 * Only the owner sees this panel; the others open the snapshot read-only.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { SearchInput } from "@dynatrace/strato-components/forms";
import { findPeople, peopleByIds, Person, sharedWith, shareWithPerson, unshareWithPerson } from "../lib/sharing";
import { thumbnailDocId } from "../lib/thumbnails";
import { c } from "../theme";
import { SidePanel } from "./SidePanel";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SharePanel(props: {
  open: boolean;
  onClose: () => void;
  snapshotId: string;
  /** Shared with everyone on the environment. */
  everyone: boolean;
  onEveryone: (shared: boolean) => Promise<void>;
  /** Called before the first person is added (a snapshot of a page group then keeps the group's rules). */
  beforeShare: () => Promise<void>;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);

  // Who it is shared with, read when the panel opens.
  useEffect(() => {
    if (!props.open) return;
    let alive = true;
    setPeople(null);
    setError(null);
    sharedWith(props.snapshotId)
      .then((ids) => (ids.length ? peopleByIds(ids).then((known) => [...known, ...ids.filter((id) => !known.some((p) => p.id === id)).map((id) => ({ id, name: "Someone no longer on this account", email: "" }))]) : []))
      .then(
        (list) => alive && setPeople(list),
        (e) => alive && (setPeople([]), setError(`Could not read who this snapshot is shared with: ${message(e)}`)),
      );
    return () => {
      alive = false;
    };
  }, [props.open, props.snapshotId]);

  // People matching what is typed, a moment after typing stops.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setFound(null);
      return;
    }
    const n = ++asked.current;
    const t = window.setTimeout(() => {
      findPeople(q).then(
        (list) => n === asked.current && setFound(list),
        (e) => n === asked.current && (setFound([]), setError(`Could not look for people: ${message(e)}`)),
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [query]);

  async function docs(): Promise<string[]> {
    const thumb = await thumbnailDocId(props.snapshotId).catch(() => null);
    return thumb ? [props.snapshotId, thumb] : [props.snapshotId];
  }
  async function add(p: Person) {
    setBusy(p.id);
    setError(null);
    try {
      if (!people?.length) await props.beforeShare();
      await shareWithPerson(await docs(), p.id);
      setPeople((list) => [...(list ?? []).filter((x) => x.id !== p.id), p]);
      setQuery("");
    } catch (e) {
      setError(`Could not share with ${p.name}: ${message(e)}`);
    } finally {
      setBusy(null);
    }
  }
  async function remove(p: Person) {
    setBusy(p.id);
    setError(null);
    try {
      await unshareWithPerson(await docs(), p.id);
      setPeople((list) => (list ?? []).filter((x) => x.id !== p.id));
    } catch (e) {
      setError(`Could not stop sharing with ${p.name}: ${message(e)}`);
    } finally {
      setBusy(null);
    }
  }
  async function everyone() {
    setBusy("everyone");
    setError(null);
    try {
      await props.onEveryone(!props.everyone);
    } finally {
      setBusy(null);
    }
  }

  const row = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "8px 0", borderBottom: `1px solid ${c.line}` } as const;
  const who = (p: Person) => (
    <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
      {p.email && p.email !== p.name && <span style={{ fontSize: 12, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.email}</span>}
    </span>
  );
  const sharedIds = new Set((people ?? []).map((p) => p.id));

  return (
    <SidePanel title="Share snapshot" open={props.open} onClose={props.onClose}>
      <section aria-label="Everyone on this environment" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontWeight: 600 }}>Everyone on this environment</div>
        <div style={{ color: c.muted, fontSize: 14 }}>
          {props.everyone ? "Everyone on this environment can open this snapshot." : "Only you and the people below can open this snapshot."}
        </div>
        <div>
          <Button onClick={() => void everyone()} disabled={busy === "everyone"}>
            {props.everyone ? "Stop sharing with everyone" : "Share with everyone"}
          </Button>
        </div>
      </section>

      <section aria-label="People" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontWeight: 600 }}>People</div>
        <div style={{ color: c.muted, fontSize: 14 }}>They can open the snapshot and look at its zones; only you can change it.</div>
        <SearchInput value={query} onChange={(v) => setQuery(v)} placeholder="Name or email" aria-label="Find a person" />
        {found && (
          <div role="list" aria-label="People found">
            {found.length === 0 && <div style={{ color: c.muted, fontSize: 14, padding: "8px 0" }}>Nobody found.</div>}
            {found.map((p) => (
              <div role="listitem" key={p.id} style={row}>
                {who(p)}
                {sharedIds.has(p.id) ? (
                  <span style={{ color: c.muted, fontSize: 13 }}>Shared</span>
                ) : (
                  <Button size="condensed" onClick={() => void add(p)} disabled={busy === p.id}>
                    Share
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        <div style={{ fontWeight: 600, fontSize: 14, marginTop: 8 }}>Shared with</div>
        {people === null ? (
          <div style={{ color: c.muted, fontSize: 14 }}>Reading…</div>
        ) : people.length === 0 ? (
          <div style={{ color: c.muted, fontSize: 14 }}>Nobody yet.</div>
        ) : (
          <div role="list" aria-label="Shared with">
            {people.map((p) => (
              <div role="listitem" key={p.id} style={row}>
                {who(p)}
                <Button size="condensed" onClick={() => void remove(p)} disabled={busy === p.id}>
                  Remove
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
      {error && (
        <div role="alert" style={{ padding: "10px 12px", borderRadius: 10, background: c.warnSoft, color: c.warnInk, fontSize: 14 }}>
          {error}
        </div>
      )}
    </SidePanel>
  );
}
