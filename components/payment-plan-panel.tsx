"use client";
import { useEffect, useState, type FormEvent } from "react";
import { indiaToday, type Action, type CRMRecord } from "../lib/model";
import { amountText, cents, receipts, schedule, type PaymentPlan } from "../lib/payment-plan";
import { formatMoney } from "../lib/money";
import { readJSON } from "../lib/http";

type Save = (input: Record<string, unknown>) => Promise<unknown>;
type Can = (module: string, action: Action) => boolean;

export function PaymentReceiptControls({ invoice, save, can, refreshed }: { invoice: CRMRecord; save: Save; can: Can; refreshed?: () => void }) {
  const balance = cents(invoice.data.amount) - cents(invoice.data.paidAmount || "0");
  const [amount, setAmount] = useState(amountText(Math.max(0, balance)));
  const [receivedDate, setReceivedDate] = useState(indiaToday());
  const [reference, setReference] = useState("");
  const [receiptId, setReceiptId] = useState(() => crypto.randomUUID());
  const [reversing, setReversing] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const history = receipts(invoice.data);
  async function submit(event: FormEvent, reverse = false) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await save({ kind: "payment-receipt", operation: "edit", paymentAction: reverse ? "reverse" : "receive", id: invoice.id, expectedUpdatedAt: invoice.updatedAt, receiptId: reverse ? reversing : receiptId, amount, receivedDate, reference, reason });
      setReceiptId(crypto.randomUUID()); setReversing(""); setReason(""); setReference(""); refreshed?.();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save payment."); }
    finally { setBusy(false); }
  }
  return <div className="payment-receipts">
    <div className="payment-installment-heading"><strong>{invoice.data.dueDate}</strong><span className="badge">{invoice.data.status === "Unpaid" ? "Pending" : invoice.data.status === "Paid" ? "Payment received" : invoice.data.status}</span></div>
    <p>Scheduled: {formatMoney(invoice.data.amount, invoice.data.currency)} · Received: {formatMoney(invoice.data.paidAmount, invoice.data.currency)} · Pending: {formatMoney(balance / 100, invoice.data.currency)}</p>
    {can("invoices", "edit") && balance > 0 && invoice.data.status !== "Cancelled" && <form className="payment-receipt-form form-grid" onSubmit={event => void submit(event)}>
      <label><span>Amount received *</span><input required type="number" min="0.01" step="0.01" max={balance / 100} value={amount} onChange={event => setAmount(event.target.value)} /></label>
      <label><span>Payment date *</span><input required type="date" max={indiaToday()} value={receivedDate} onChange={event => setReceivedDate(event.target.value)} /></label>
      <label className="full"><span>Payment reference / note</span><input maxLength={300} value={reference} onChange={event => setReference(event.target.value)} /></label>
      <small className="full subtle">Collection credit goes to your signed-in account. Partial payments are supported.</small>
      <button className="primary" disabled={busy}>{busy ? "Saving…" : "Record payment received"}</button>
    </form>}
    {history.length > 0 && <div className="payment-receipt-history"><h4>Receipt history</h4>{history.map(receipt => <article key={receipt.id}>
      <strong>{formatMoney(receipt.amount, invoice.data.currency)} · {receipt.receivedDate}</strong>
      <p>Recorded and credited to {receipt.recordedByName}{receipt.reference ? " · " + receipt.reference : ""}</p>
      {receipt.reversedAt ? <p className="subtle">Reversed · {receipt.reversalReason}</p> : can("invoices", "edit") && can("administration", "edit") && <button type="button" className="text-button" disabled={busy} onClick={() => { setReversing(receipt.id); setReason(""); }}>Reverse receipt</button>}
    </article>)}</div>}
    {reversing && <form className="payment-reversal form-grid" onSubmit={event => void submit(event, true)}><label className="full"><span>Reason for reversal *</span><textarea required minLength={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label><p className="full subtle">This removes the original recorder's collection credit and restores the pending balance. The original receipt stays in history.</p><button className="danger-button" disabled={busy}>Confirm reversal</button><button type="button" className="secondary" disabled={busy} onClick={() => setReversing("")}>Cancel</button></form>}
    {error && <p className="error-banner" role="alert">{error}</p>}
  </div>;
}

export default function PaymentPlanPanel({ opportunity, save, can }: { opportunity: CRMRecord; save: Save; can: Can }) {
  const [data, setData] = useState<{ opportunity: CRMRecord; installments: CRMRecord[]; plan: PaymentPlan | null } | null>(null);
  const [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const month = indiaToday().slice(0, 7);
  const [form, setForm] = useState({ startMonth: month, endMonth: month, day: "20", amount: "" });
  useEffect(() => {
    const abort = new AbortController(); setBusy(true); setError("");
    fetch("/api/crm?mode=payment-plan&opportunityId=" + encodeURIComponent(opportunity.id), { signal: abort.signal, cache: "no-store" }).then(async response => {
      const body = await readJSON(response) as NonNullable<typeof data> & { error?: string };
      if (!response.ok) throw new Error(body.error || "Unable to load payment plan.");
      if (!abort.signal.aborted) { setData(body); if (body.plan) setForm({ startMonth: body.plan.startMonth, endMonth: body.plan.endMonth, day: String(body.plan.day), amount: body.plan.amount }); }
    }).catch(failure => { if (!abort.signal.aborted) setError(failure.message); }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [opportunity.id, opportunity.updatedAt, refresh]);
  const currency = data?.plan?.currency || opportunity.data.currency || "INR";
  let preview: { month: string; dueDate: string }[] = [], previewError = "";
  try { preview = schedule({ ...form, day: Number(form.day), currency }); } catch (failure) { previewError = failure instanceof Error ? failure.message : "Check the schedule."; }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!data) return; setSaving(true); setError("");
    try { await save({ kind: "payment-plan", operation: "edit", id: opportunity.id, expectedUpdatedAt: data.opportunity.updatedAt, ...form }); setEditing(false); setRefresh(value => value + 1); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save schedule."); }
    finally { setSaving(false); }
  }
  const editable = opportunity.data.stage === "Accepted" && can("opportunities", "edit") && can("invoices", "create") && can("invoices", "edit");
  const active = data?.installments.filter(invoice => invoice.data.status !== "Cancelled") || [];
  const scheduled = active.reduce((total, invoice) => total + cents(invoice.data.amount), 0);
  const received = active.reduce((total, invoice) => total + cents(invoice.data.paidAmount || "0"), 0);
  return <section className="detail-section payment-plan-panel" aria-busy={busy}>
    <div className="payment-installment-heading"><h3>Payment plan</h3>{editable && data && <button className="secondary" disabled={busy || saving} onClick={() => setEditing(value => !value)}>{editing ? "Close schedule editor" : data.plan ? "Edit future schedule" : "Set up monthly payments"}</button>}</div>
    <p className="subtle">Monthly collection reminders linked to this won deal. Collections are tracked separately from the sales pipeline.</p>
    {error && <div className="error-banner" role="alert">{error}<button onClick={() => setRefresh(value => value + 1)}>Refresh</button></div>}
    {busy && <p role="status">Loading payment schedule…</p>}
    {data?.plan && <div className="payment-preview"><strong>{active.length} active installments · Scheduled {formatMoney(scheduled / 100, currency)}</strong><p>Received {formatMoney(received / 100, currency)} · Pending {formatMoney((scheduled - received) / 100, currency)}</p></div>}
    {editing && <form className="form-grid payment-plan-form" onSubmit={event => void submit(event)}>
      <label><span>First collection month *</span><input required type="month" value={form.startMonth} onChange={event => setForm({ ...form, startMonth: event.target.value })} /></label>
      <label><span>Last collection month *</span><input required type="month" min={form.startMonth} value={form.endMonth} onChange={event => setForm({ ...form, endMonth: event.target.value })} /></label>
      <label><span>Collection day each month *</span><input required type="number" min={1} max={31} value={form.day} onChange={event => setForm({ ...form, day: event.target.value })} /></label>
      <label><span>Monthly amount ({currency}) *</span><input required type="number" min="0.01" step="0.01" value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })} /></label>
      <p className="full subtle">Both months are included. If a month is shorter, payment falls on its last day. Editing preserves past installments and all receipt history; only future unpaid installments change.</p>
      {previewError ? <p className="full subtle">{previewError}</p> : <div className="full payment-preview"><strong>Requested pattern: {preview.length} months · {formatMoney(preview.length * Number(form.amount), currency)}</strong><p>{preview.map(date => date.dueDate).join(" · ")}</p>{data?.plan && <small>Existing past or receipt-bearing installments keep their original dates and amounts. Actual plan totals may differ from this pattern.</small>}</div>}
      <button className="primary" disabled={saving || busy || !!previewError}>{saving ? "Saving…" : data?.plan ? "Update future installments" : "Create payment schedule"}</button>
    </form>}
    {!busy && data && !data.plan && <p>No payment plan has been set up for this deal.</p>}
    {data?.installments.map(invoice => <details className="payment-installment" key={invoice.id}>
      <summary>{invoice.data.dueDate} · {formatMoney(invoice.data.amount, invoice.data.currency)} · {invoice.data.status === "Unpaid" ? "Pending" : invoice.data.status === "Paid" ? "Payment received" : invoice.data.status}</summary>
      <PaymentReceiptControls key={invoice.id + invoice.updatedAt} invoice={invoice} save={save} can={can} refreshed={() => setRefresh(value => value + 1)} />
    </details>)}
  </section>;
}
