"use client";
import { useEffect, useState, type FormEvent } from "react";
import { indiaToday, type Member } from "../lib/model";
import { readJSON } from "../lib/http";
import Select from "./select";

type Analytics = {
  userId: string; from: string; to: string;
  funnel: { label: string; count: number; percent: number }[];
  activity: { date: string; module: string; action: string; count: number; records: number }[];
};
const actionNames: Record<string, string> = { edit: "Record edits", transition: "Stage changes", convert: "Conversions", followup: "Follow-up updates", note: "Notes added", activity: "Activity updates", enquiry: "Lead updates", delete: "Records deleted" };

export default function UserAnalytics({ users, version }: { users: Member[]; version: number }) {
  const today = indiaToday();
  const activeUsers = users.filter(user => user.active).sort((a, b) => a.name.localeCompare(b.name));
  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState(today.slice(0, 7) + "-01");
  const [to, setTo] = useState(today);
  const [applied, setApplied] = useState<{ userId: string; from: string; to: string } | null>(null);
  const [data, setData] = useState<Analytics | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!applied) return;
    const abort = new AbortController();
    setBusy(true); setData(null); setError("");
    fetch("/api/crm?" + new URLSearchParams({ mode: "analytics", ...applied }), { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        const body = await readJSON(response) as Analytics & { error?: string };
        if (!response.ok) throw new Error(body.error || "Unable to load analytics.");
        if (!abort.signal.aborted) setData(body);
      })
      .catch(reason => { if (!abort.signal.aborted) setError(reason.message || "Unable to load analytics."); })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [applied, version, refresh]);
  function apply(event: FormEvent) {
    event.preventDefault(); setData(null); setApplied({ userId, from, to });
  }
  const days = new Map<string, { total: number; leads: number; deals: number; other: number; actions: Map<string, number> }>();
  for (const row of data?.activity || []) {
    let day = days.get(row.date);
    if (!day) { day = { total: 0, leads: 0, deals: 0, other: 0, actions: new Map() }; days.set(row.date, day); }
    day.total += row.count;
    if (row.module === "enquiries") day.leads += row.count;
    else if (row.module === "opportunities") day.deals += row.count;
    else day.other += row.count;
    day.actions.set(row.action, (day.actions.get(row.action) || 0) + row.count);
  }
  // Include days without updates so quiet days remain visible.
  if (data) for (let at = Date.parse(data.from + "T00:00:00Z"); at <= Date.parse(data.to + "T00:00:00Z"); at += 86400000) {
    const date = new Date(at).toISOString().slice(0, 10);
    if (!days.has(date)) days.set(date, { total: 0, leads: 0, deals: 0, other: 0, actions: new Map() });
  }
  const total = [...days.values()].reduce((sum, day) => sum + day.total, 0);
  const name = data?.userId === "all" ? "All active users" : activeUsers.find(user => user.id === data?.userId)?.name || "Selected user";
  return <section className="user-analytics" aria-busy={busy}>
    <form className="card analytics-filters" onSubmit={apply}>
      <label><span>Active user</span><Select searchable required value={userId} onChange={event => setUserId(event.target.value)}>
        <option value="">Select an active user</option>
        <option value="all">All active users</option>
        {activeUsers.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </Select></label>
      <label><span>From</span><input type="date" required value={from} max={to || today} onClick={event => event.currentTarget.showPicker?.()} onChange={event => setFrom(event.target.value)} /></label>
      <label><span>To</span><input type="date" required value={to} min={from} max={today} onClick={event => event.currentTarget.showPicker?.()} onChange={event => setTo(event.target.value)} /></label>
      <button className="primary" disabled={busy || !userId || !from || !to || from > to}>{busy ? "Loading…" : "Apply"}</button>
    </form>
    {error && <div className="error-banner" role="alert">{error}<button onClick={() => setRefresh(value => value + 1)}>Retry</button></div>}
    {!applied && <div className="card analytics-empty">Select a user or All active users and a date range to view conversion and activity reports.</div>}
    {busy && <p role="status" className="subtle">Loading user analytics…</p>}
    {data && <>
      <section className="card conversion-card">
        <div className="card-heading"><div><h2>{name} · Conversion matrix</h2><p>Leads created {data.from} – {data.to} · progress to date</p></div></div>
        <div className="conversion-funnel">{data.funnel.map((step, index) => <div className={`conversion-step conversion-step-${index}`} key={step.label}><span>{step.label}</span><strong>{step.count.toLocaleString("en-IN")}</strong><small>{step.percent}%</small></div>)}</div>
        <p className="conversion-caption">Leads currently owned by {name}, created in the selected period. Percentages use new leads as the denominator. Linked opportunities count each lead once; unlinked imported deals are excluded. Includes recorded history and progress implied by the current stage.</p>
      </section>
      <section className="card">
        <div className="card-heading"><div><h2>Daily modifications · {total.toLocaleString("en-IN")} updates</h2><p>Changes made by {name}, grouped by India calendar day.</p></div></div>
        <p className="analytics-caption">Counts are update events, so several changes to the same record count separately. Includes edits, stage changes, conversions, follow-ups, notes and deletions. Record creation, exports and sign-ins are excluded.</p>
        <div className="table-scroll"><table className="records-table analytics-table"><thead><tr><th>Date (IST)</th><th>Total updates</th><th>Lead updates</th><th>Opportunity updates</th><th>Other record updates</th><th>What changed</th></tr></thead><tbody>
          {[...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, day]) => <tr key={date}><td>{date}</td><td>{day.total}</td><td>{day.leads}</td><td>{day.deals}</td><td>{day.other}</td><td>{[...day.actions].map(([action, count]) => `${actionNames[action] || action}: ${count}`).join(" · ") || "No updates"}</td></tr>)}
        </tbody></table></div>
      </section>
    </>}
  </section>;
}
