import { allRecords, APIError, canSee, database, permit, type Context } from "./server";
import { indiaToday, visibleOwner, type CRMRecord } from "./model";
import { amountText, cents, paymentStatus, receipts, receivedCents, schedule, type PaymentPlan } from "./payment-plan";
import { validDate } from "./stage-rules";
import { formatMoney } from "./money";

function validate<T>(fn: () => T): T { try { return fn(); } catch (error) { throw new APIError(error instanceof Error ? error.message : "Invalid payment details."); } }
async function accessible(c: Context, id: unknown, module: string) {
  const record = (await allRecords("id=? AND module=?", [String(id || ""), module]))[0];
  if (!record || !canSee(c, record)) throw new APIError("This record is not available to you.", 403);
  return record;
}
function expected(record: CRMRecord, value: unknown) {
  if (!value || value !== record.updatedAt) throw new APIError("This record has changed. Refresh before trying again.", 409);
}
// The root record is the concurrency guard for the entire atomic operation.
async function commit(c: Context, root: CRMRecord, changes: CRMRecord[], reason: string) {
  const now = new Date(Math.max(Date.now(), Date.parse(root.updatedAt) + 1)).toISOString();
  const nextRoot = changes.find(record => record.id === root.id)!;
  const mutationId = crypto.randomUUID();
  nextRoot.data = { ...nextRoot.data, paymentMutationId: mutationId };
  const queries = [database().prepare("UPDATE records SET data=?,updated_at=? WHERE id=? AND updated_at=?").bind(JSON.stringify(nextRoot.data), now, root.id, root.updatedAt)];
  const guard = "EXISTS (SELECT 1 FROM records WHERE id=? AND json_extract(data,'$.paymentMutationId')=?)";
  for (const record of changes.filter(record => record.id !== root.id)) {
    queries.push(database().prepare(`INSERT INTO records (id,module,title,owner_id,company_id,data,created_at,updated_at) SELECT ?,?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(id) DO UPDATE SET data=excluded.data,title=excluded.title,updated_at=excluded.updated_at`)
      .bind(record.id, record.module, record.title, record.ownerId, record.companyId, JSON.stringify(record.data), record.createdAt, now, root.id, mutationId));
  }
  for (const record of changes) {
    const old = (await allRecords("id=?", [record.id]))[0] || null;
    queries.push(database().prepare(`INSERT INTO audit (id,actor_id,action,target,details,created_at) SELECT ?,?,?,?,?,? WHERE ${guard}`)
      .bind(crypto.randomUUID(), c.me.id, old ? "edit" : "create", "record:" + record.id,
        JSON.stringify({ reason, paymentEvent: true, before: old, after: { ...record, updatedAt: now, snapshotVersion: 2 } }), now, root.id, mutationId));
  }
  const result = await database().batch(queries);
  if (!result[0].meta.changes) throw new APIError("This record has changed. Refresh before trying again.", 409);
  return { id: root.id, ids: changes.map(record => record.id), ok: true };
}
export async function paymentPlanDetails(c: Context, id: string) {
  permit(c, "invoices", "view");
  const opportunity = await accessible(c, id, "opportunities");
  const installments = (await allRecords("module='invoices' AND json_extract(data,'$.paymentOpportunityId')=?", [id])).filter(record => canSee(c, record));
  return { opportunity, installments: installments.sort((a, b) => a.data.dueDate.localeCompare(b.data.dueDate)), plan: opportunity.data.paymentPlan ? JSON.parse(opportunity.data.paymentPlan) as PaymentPlan : null };
}
export async function savePaymentPlan(c: Context, input: Record<string, unknown>) {
  permit(c, "invoices", "create"); permit(c, "invoices", "edit"); permit(c, "opportunities", "edit");
  const opportunity = await accessible(c, input.id, "opportunities");
  expected(opportunity, input.expectedUpdatedAt);
  if (opportunity.data.stage !== "Accepted") throw new APIError("Payment plans are available for won opportunities only.");
  const previous: PaymentPlan | null = opportunity.data.paymentPlan ? JSON.parse(opportunity.data.paymentPlan) : null;
  const plan: PaymentPlan = { id: previous?.id || crypto.randomUUID(), startMonth: String(input.startMonth || ""), endMonth: String(input.endMonth || ""), day: Number(input.day), amount: String(input.amount || ""), currency: opportunity.data.currency || "INR" };
  const dates = validate(() => schedule(plan));
  plan.amount = amountText(validate(() => cents(plan.amount)));
  const existing = await allRecords("module='invoices' AND json_extract(data,'$.paymentOpportunityId')=?", [opportunity.id]);
  if (existing.some(record => !canSee(c, record))) throw new APIError("You need access to every installment to change this payment plan.", 403);
  if (previous && previous.currency !== plan.currency) throw new APIError("The currency of an existing payment plan cannot change.");
  const changes: CRMRecord[] = [{ ...opportunity, data: { ...opportunity.data, paymentPlan: JSON.stringify(plan) } }];
  const today = indiaToday(), now = new Date().toISOString(), desired = new Map(dates.map(date => [date.month, date]));
  // Past installments and installments with receipt history are preserved exactly.
  const locked = (record: CRMRecord) => record.data.dueDate < today || receipts(record.data).length > 0;
  for (const record of existing) {
    if (locked(record)) { desired.delete(record.data.paymentMonth); continue; }
    const date = desired.get(record.data.paymentMonth);
    if (date && date.dueDate < today) throw new APIError("Schedule edits cannot move future installments into the past.");
    changes.push({ ...record, data: { ...record.data, ...(date ? { amount: plan.amount, dueDate: date.dueDate, nextFollowUp: date.dueDate, status: "Unpaid", followUpStatus: "Pending" } : { status: "Cancelled", nextFollowUp: "", followUpStatus: "Cancelled" }) } });
    desired.delete(record.data.paymentMonth);
  }
  for (const date of desired.values()) {
    if (previous && date.dueDate < today) throw new APIError("Schedule edits can add only current or future installments.");
    const id = crypto.randomUUID();
    changes.push({ id, module: "invoices", title: (opportunity.title.slice(0, 140) + " · " + date.month), ownerId: opportunity.ownerId, companyId: opportunity.companyId, createdAt: now, updatedAt: now,
      data: { paymentPlanId: plan.id, paymentOpportunityId: opportunity.id, opportunityId: opportunity.id, paymentMonth: date.month, paymentReceipts: "[]", currency: plan.currency, invoiceNumber: "PP-" + id, invoiceDate: today, amount: plan.amount, paidAmount: "0.00", dueDate: date.dueDate, nextFollowUp: date.dueDate, followUpAction: "Collect scheduled payment", followUpStatus: "Pending", status: "Unpaid", companyName: opportunity.data.companyName || "" } });
  }
  return commit(c, opportunity, changes, previous ? "Payment schedule updated; past and received installments retained" : "Monthly payment schedule created");
}
export async function recordPayment(c: Context, input: Record<string, unknown>) {
  permit(c, "invoices", "edit");
  const invoice = await accessible(c, input.id, "invoices");
  if (!invoice.data.paymentPlanId) throw new APIError("Select a payment-plan installment.");
  const history = validate(() => receipts(invoice.data));
  if (input.operation === "receive") {
    const id = String(input.receiptId || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new APIError("Refresh the payment form before trying again.");
    const duplicate = history.find(receipt => receipt.id === id);
    if (duplicate) {
      if (duplicate.recordedBy !== c.me.id || duplicate.amount !== amountText(validate(() => cents(input.amount))) || duplicate.receivedDate !== input.receivedDate || duplicate.reference !== String(input.reference || "").trim()) throw new APIError("This receipt reference was already used.", 409);
      return { ok: true, id: invoice.id, ids: [invoice.id] };
    }
    expected(invoice, input.expectedUpdatedAt);
    if (invoice.data.status === "Cancelled") throw new APIError("Cancelled installments cannot receive payments.");
    const amount = validate(() => cents(input.amount)), total = validate(() => cents(invoice.data.amount)), paid = validate(() => receivedCents(invoice.data));
    if (amount <= 0 || amount + paid > total) throw new APIError("Payment must be greater than zero and cannot exceed the pending balance.");
    const receivedDate = String(input.receivedDate || "");
    if (!validDate(receivedDate) || receivedDate > indiaToday()) throw new APIError("Select a valid payment date that is not in the future.");
    const reference = String(input.reference || "").trim();
    if (reference.length > 300) throw new APIError("Payment reference must be 300 characters or fewer.");
    history.push({ id, amount: amountText(amount), receivedDate, recordedBy: c.me.id, recordedByName: c.me.name, recordedAt: new Date().toISOString(), reference });
  } else if (input.operation === "reverse") {
    permit(c, "administration", "edit");
    expected(invoice, input.expectedUpdatedAt);
    const receipt = history.find(item => item.id === input.receiptId);
    if (!receipt || receipt.reversedAt) throw new APIError("Select a receipt that has not already been reversed.");
    const reason = String(input.reason || "").trim();
    if (reason.length < 3 || reason.length > 1000) throw new APIError("Enter a reversal reason between 3 and 1,000 characters.");
    receipt.reversedAt = new Date().toISOString(); receipt.reversedBy = c.me.id; receipt.reversalReason = reason;
  } else throw new APIError("Unknown payment action.");
  const data: Record<string, string> = { ...invoice.data, paymentReceipts: JSON.stringify(history) };
  const paid = validate(() => receivedCents(data));
  data.paidAmount = amountText(paid); data.status = paymentStatus(validate(() => cents(data.amount)), paid);
  data.followUpStatus = data.status === "Paid" ? "Completed" : "Pending";
  data.nextFollowUp = data.status === "Paid" ? "" : data.dueDate;
  return commit(c, invoice, [{ ...invoice, data }], input.operation === "receive" ? "Payment received; credited to " + c.me.name : "Payment receipt reversed: " + String(input.reason));
}

export async function collectionsReport(c: Context, from: string, to: string) {
  permit(c, "invoices", "view");
  if (!validDate(from) || !validDate(to) || from > to) throw new APIError("Choose a valid date range.");
  const invoices = await allRecords("module='invoices' AND json_extract(data,'$.paymentPlanId') IS NOT NULL");
  const eligible = new Set(c.members.filter(member => visibleOwner(c.me, member, c.roles)).map(member => member.id));
  const pendingTotals = new Map<string, number>(), receivedTotals = new Map<string, number>();
  const byRecorder = new Map<string, { userId: string; name: string; currency: string; amount: number; count: number }>();
  const pending: CRMRecord[] = [];
  for (const invoice of invoices) {
    const currency = invoice.data.currency || "INR";
    const balance = cents(invoice.data.amount) - receivedCents(invoice.data);
    if (canSee(c, invoice) && invoice.data.status !== "Cancelled" && balance > 0 && invoice.data.dueDate >= from && invoice.data.dueDate <= to) {
      pendingTotals.set(currency, (pendingTotals.get(currency) || 0) + balance); pending.push(invoice);
    }
    for (const receipt of receipts(invoice.data)) {
      if (receipt.reversedAt || !eligible.has(receipt.recordedBy) || receipt.receivedDate < from || receipt.receivedDate > to) continue;
      const amount = cents(receipt.amount), key = receipt.recordedBy + ":" + currency;
      receivedTotals.set(currency, (receivedTotals.get(currency) || 0) + amount);
      const row = byRecorder.get(key) || { userId: receipt.recordedBy, name: c.members.find(member => member.id === receipt.recordedBy)?.name || receipt.recordedByName, currency, amount: 0, count: 0 };
      row.amount += amount; row.count++; byRecorder.set(key, row);
    }
  }
  const format = (totals: Map<string, number>) => [...totals].map(([currency, value]) => formatMoney(value / 100, currency)).join(" / ") || formatMoney(0);
  return { from, to, pendingValue: format(pendingTotals), receivedValue: format(receivedTotals), pendingCount: pending.length,
    recorders: [...byRecorder.values()].map(row => ({ ...row, amount: amountText(row.amount) })).sort((a, b) => a.name.localeCompare(b.name)),
    pending: pending.sort((a, b) => a.data.dueDate.localeCompare(b.data.dueDate)).slice(0, 100) };
}
