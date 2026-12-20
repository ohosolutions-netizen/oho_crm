import { currencies } from "./model";

export type PaymentPlan = { id: string; startMonth: string; endMonth: string; day: number; amount: string; currency: string };
export type PaymentReceipt = { id: string; amount: string; receivedDate: string; recordedBy: string; recordedByName: string; recordedAt: string; reference: string; reversedAt?: string; reversedBy?: string; reversalReason?: string };

export function cents(value: unknown): number {
  const text = String(value ?? "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) throw new Error("Enter a valid amount with up to two decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(result)) throw new Error("Amount is too large.");
  return result;
}
export const amountText = (value: number) => (value / 100).toFixed(2);
export function schedule(input: Omit<PaymentPlan, "id">) {
  const month = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value.slice(0, 4) >= "2000" && value.slice(0, 4) <= "2100";
  if (!month(input.startMonth) || !month(input.endMonth) || input.startMonth > input.endMonth) throw new Error("Choose a valid first and last collection month.");
  if (!Number.isInteger(input.day) || input.day < 1 || input.day > 31) throw new Error("Collection day must be between 1 and 31.");
  if (!currencies.includes(input.currency)) throw new Error("Select a supported currency.");
  if (cents(input.amount) <= 0) throw new Error("Monthly amount must be greater than zero.");
  const result: { month: string; dueDate: string }[] = [];
  const [year, start] = input.startMonth.split("-").map(Number);
  for (let offset = 0; ; offset++) {
    const date = new Date(Date.UTC(year, start - 1 + offset, 1));
    const current = date.toISOString().slice(0, 7);
    if (current > input.endMonth) break;
    if (result.length >= 120) throw new Error("A payment plan can contain at most 120 monthly installments.");
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    result.push({ month: current, dueDate: current + "-" + String(Math.min(input.day, last)).padStart(2, "0") });
  }
  return result;
}
export function receipts(data: Record<string, string>): PaymentReceipt[] {
  if (!data.paymentReceipts) return [];
  const value = JSON.parse(data.paymentReceipts);
  if (!Array.isArray(value)) throw new Error("Invalid payment receipt history.");
  return value;
}
export function receivedCents(data: Record<string, string>) {
  return receipts(data).filter(receipt => !receipt.reversedAt).reduce((sum, receipt) => sum + cents(receipt.amount), 0);
}
export function paymentStatus(total: number, paid: number) {
  return paid === total ? "Paid" : paid > 0 ? "Part paid" : "Unpaid";
}
