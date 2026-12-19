const directModules = new Set([
  "leadEnquiries",
  "contacts",
  "opportunities",
  "projects",
]);

export function leadPhoneTail(input) {
  const digits = String(input?.data?.phone || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function directRecordEligible(input, duplicateLeadPhone = false) {
  if (
    input?.kind !== "record" ||
    !["create", "edit"].includes(input?.operation)
  )
    return false;
  if (directModules.has(input.module)) return true;
  if (input.module !== "enquiries") return false;
  return input.operation === "edit" || !duplicateLeadPhone;
}

export function directActionEligible(input) {
  if (input?.operation !== "edit") return false;
  if (["stage-override", "followup"].includes(input?.kind)) return true;
  if (input?.kind !== "transition") return false;
  if (["Discovery scheduled", "Proposal sent", "Accepted"].includes(input.targetStage))
    return false;
  const data = input.data || {};
  if (data.taskDisposition === "Close") return false;
  if (data.closedTaskIds && data.closedTaskIds !== "[]") return false;
  return true;
}
