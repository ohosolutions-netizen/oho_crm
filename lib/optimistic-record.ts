import type { CRMRecord } from "./model";
/** Financial actions, ownership transfers and conversion always await confirmation. */
export function optimisticRecord(record: CRMRecord | undefined, payload: Record<string, unknown>, token: string): CRMRecord | null {
  if (!record || payload.operation !== "edit" || record.data.__pendingToken) return null;
  const data = payload.data as Record<string, string> | undefined;
  if (!data) return null;
  const stage = payload.kind === "transition" && ["enquiries", "opportunities"].includes(record.module) && !["Accepted", "Proposal sent", "Converted"].includes(String(payload.targetStage));
  const edit = payload.kind === "record" && ["enquiries", "contacts", "companies", "opportunities"].includes(record.module);
  if (!stage && !edit) return null;
  // Revenue, credit, proposal acceptance and owner visibility remain server-authoritative.
  if (edit && ["ownerId", "companyId"].some(key => payload[key] && payload[key] !== record[key as "ownerId" | "companyId"])) return null;
  if (edit && ["amount", "advanceAmount", "paidDate", "paymentStatus", "currency"].some(key => data[key] !== undefined && data[key] !== (record.data[key] || ""))) return null;
  return { ...record, title: edit && typeof payload.title === "string" ? payload.title : record.title,
    data: { ...record.data, ...data, ...(stage ? { [record.module === "enquiries" ? "status" : "stage"]: String(payload.targetStage) } : {}), __pendingToken: token } };
}
export function rollbackRecord(current: CRMRecord, previous: CRMRecord, token: string) {
  return current.id === previous.id && current.data.__pendingToken === token ? previous : current;
}
