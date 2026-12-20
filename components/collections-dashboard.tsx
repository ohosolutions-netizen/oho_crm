"use client";
import { useEffect, useState, type FormEvent } from "react";
import { indiaToday, type CRMRecord } from "../lib/model";
import { readJSON } from "../lib/http";
import { formatMoney } from "../lib/money";

type Report = { from: string; to: string; pendingValue: string; receivedValue: string; pendingCount: number; recorders: { userId: string; name: string; currency: string; amount: string; count: number }[]; pending: CRMRecord[] };
export default function CollectionsDashboard({ version, open }: { version: number; open: (record: CRMRecord) => void }) {
  const today = indiaToday(), month = today.slice(0, 7) + "-01";
  const [from, setFrom] = useState(month), [to, setTo] = useState(today);
  const [applied, setApplied] = useState({ from: month, to: today });
  const [data, setData] = useState<Report | null>(null), [busy, setBusy] = useState(true), [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController(); setBusy(true); setError(""); setData(null);
    fetch("/api/crm?" + new URLSearchParams({ mode: "collections", ...applied }), { signal: abort.signal, cache: "no-store" }).then(async response => {
      const body = await readJSON(response) as Report & { error?: string };
      if (!response.ok) throw new Error(body.error || "Unable to load collections.");
      if (!abort.signal.aborted) setData(body);
    }).catch(failure => { if (!abort.signal.aborted) setError(failure.message); }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [applied, version]);
  function apply(event: FormEvent) { event.preventDefault(); setApplied({ from, to }); }
  return <section className="user-analytics" aria-busy={busy}>
    <form className="card analytics-filters" onSubmit={apply}><label><span>From</span><input required type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} /></label><label><span>To</span><input required type="date" min={from} value={to} onChange={event => setTo(event.target.value)} /></label><button className="primary" disabled={busy || !from || !to || from > to}>{busy ? "Loading…" : "Apply"}</button></form>
    {error && <div className="error-banner" role="alert">{error}<button onClick={() => setApplied({ ...applied })}>Retry</button></div>}
    {data && <>
      <div className="stats-grid"><div className="card payment-metric"><span>Pending collections</span><strong>{data.pendingValue}</strong><small>{data.pendingCount} installments due in the selected period</small></div><div className="card payment-metric"><span>Payments received</span><strong>{data.receivedValue}</strong><small>Active receipts dated in the selected period</small></div></div>
      <section className="card"><div className="card-heading"><div><h2>Collections by employee</h2><p>Credited to the person who recorded the payment. Reversed receipts are excluded.</p></div></div><div className="table-scroll"><table className="records-table"><thead><tr><th>Employee</th><th>Payments recorded</th><th>Collected amount</th></tr></thead><tbody>{data.recorders.map(row => <tr key={row.userId + row.currency}><td>{row.name}</td><td>{row.count}</td><td>{formatMoney(row.amount, row.currency)}</td></tr>)}</tbody></table>{!data.recorders.length && <p className="analytics-caption">No payments received in this period.</p>}</div></section>
      <section className="card"><div className="card-heading"><div><h2>Pending payment follow-ups</h2><p>Unpaid and partly paid installments due {data.from} – {data.to}. Showing the first 100 by due date.</p></div></div><div className="table-scroll"><table className="records-table"><thead><tr><th>Due date</th><th>Installment</th><th>Pending amount</th><th>Status</th></tr></thead><tbody>{data.pending.map(invoice => <tr key={invoice.id}><td>{invoice.data.dueDate}</td><td><button className="record-link" onClick={() => open(invoice)}>{invoice.title}</button></td><td>{formatMoney(Number(invoice.data.amount) - Number(invoice.data.paidAmount), invoice.data.currency)}</td><td>{invoice.data.dueDate < today ? "Overdue" : invoice.data.status === "Part paid" ? "Part paid" : "Pending"}</td></tr>)}</tbody></table>{!data.pending.length && <p className="analytics-caption">No pending installments due in this period.</p>}</div></section>
      <p className="subtle">Payment plans are separate from opportunity pipeline value. Existing invoices and advance amounts are not credited automatically. Receipt totals follow your team access and payment dates; reversals restate those totals.</p>
    </>}
  </section>;
}
