export function companyIdentity(value: unknown) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function sameLeadCompany(
  existing: { companyId: string | null; companyName?: string },
  incoming: { companyId: string | null; companyName?: string },
) {
  if (existing.companyId && incoming.companyId)
    return existing.companyId === incoming.companyId;
  const existingName = companyIdentity(existing.companyName);
  const incomingName = companyIdentity(incoming.companyName);
  return !existingName || !incomingName || existingName === incomingName;
}
