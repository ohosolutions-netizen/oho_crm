import type { CRMRecord } from "./model";
/** Bounded memory-only cache; CRM data is never persisted on the device. */
export class ClientCache<T> {
  private values = new Map<string, { value: T; at: number; bytes: number }>();
  private bytes = 0;
  constructor(private maxEntries = 40, private maxBytes = 4 * 1024 * 1024, private maxAge = 60_000) {}
  get(key: string) {
    const entry = this.values.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.at > this.maxAge) { this.values.delete(key); this.bytes -= entry.bytes; return undefined; }
    this.values.delete(key); this.values.set(key, entry);
    return { value: entry.value, fresh: Date.now() - entry.at < 5000 };
  }
  set(key: string, value: T) {
    const bytes = JSON.stringify(value).length * 2, previous = this.values.get(key);
    if (previous) { this.bytes -= previous.bytes; this.values.delete(key); }
    if (bytes > this.maxBytes) return;
    while (this.values.size >= this.maxEntries || this.bytes + bytes > this.maxBytes) {
      const oldest = this.values.keys().next().value!;
      this.bytes -= this.values.get(oldest)!.bytes; this.values.delete(oldest);
    }
    this.values.set(key, { value, at: Date.now(), bytes }); this.bytes += bytes;
  }
  clear() { this.values.clear(); this.bytes = 0; }
}
export function retainRecords(incoming: CRMRecord[], existing: CRMRecord[], pinned: Set<string> = new Set(), limit = 300) {
  const merged = [...new Map([...incoming, ...existing].map(record => [record.id, record])).values()];
  // Incoming canonical records win over older copies.
  const latest = new Map(incoming.map(record => [record.id, record]));
  const keep = new Set([...pinned, ...incoming.map(record => record.id)]);
  const retained = merged.filter(record => keep.has(record.id) || record.data.__pendingToken).map(record => latest.get(record.id) || record);
  return [...retained, ...merged.filter(record => !keep.has(record.id) && !record.data.__pendingToken).slice(0, Math.max(0, limit - retained.length))];
}
