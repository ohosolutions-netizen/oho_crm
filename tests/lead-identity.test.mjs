import assert from "node:assert/strict";
import { sameLeadCompany } from "../lib/lead-identity.ts";

assert.equal(
  sameLeadCompany(
    { companyId: "company-a", companyName: "Company A" },
    { companyId: "company-b", companyName: "Company B" },
  ),
  false,
);
assert.equal(
  sameLeadCompany(
    { companyId: null, companyName: "VG Saraf Hospital" },
    { companyId: null, companyName: "vg-saraf hospital" },
  ),
  true,
);
assert.equal(
  sameLeadCompany(
    { companyId: null, companyName: "" },
    { companyId: "company-b", companyName: "Company B" },
  ),
  true,
);

console.log("Lead company identity checks passed");
