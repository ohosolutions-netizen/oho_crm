import test from "node:test";
import assert from "node:assert/strict";
import {
  directRecordEligible,
  leadPhoneTail,
} from "../catalyst/direct-write-plan.mjs";

test("unique lead creates and lead edits use direct storage", () => {
  assert.equal(
    directRecordEligible({
      kind: "record",
      operation: "create",
      module: "enquiries",
    }),
    true,
  );
  assert.equal(
    directRecordEligible({
      kind: "record",
      operation: "edit",
      module: "enquiries",
    }),
    true,
  );
});

test("possible duplicate lead creates retain the transaction path", () => {
  assert.equal(
    directRecordEligible(
      { kind: "record", operation: "create", module: "enquiries" },
      true,
    ),
    false,
  );
});

test("phone matching uses the same ten digit identity as CRM duplicate checks", () => {
  assert.equal(
    leadPhoneTail({ data: { phone: "+91 99613-86890" } }),
    "9961386890",
  );
});
