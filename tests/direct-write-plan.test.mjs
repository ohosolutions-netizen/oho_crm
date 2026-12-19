import test from "node:test";
import assert from "node:assert/strict";
import {
  directRecordEligible,
  directActionEligible,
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

test("single-record stage and follow-up changes use direct storage", () => {
  assert.equal(
    directActionEligible({
      kind: "transition",
      operation: "edit",
      targetStage: "Discovery to be Scheduled",
      data: { taskDisposition: "Keep" },
    }),
    true,
  );
  assert.equal(
    directActionEligible({ kind: "followup", operation: "edit" }),
    true,
  );
  assert.equal(
    directActionEligible({ kind: "stage-override", operation: "edit" }),
    true,
  );
});

test("proposal mutations retain the transaction path", () => {
  for (const targetStage of ["Proposal sent", "Accepted"])
    assert.equal(
      directActionEligible({
        kind: "transition",
        operation: "edit",
        targetStage,
        data: {},
      }),
      false,
    );
});

test("meeting creation and linked task closure use direct multi-record storage", () => {
  for (const input of [
    {
      kind: "transition",
      operation: "edit",
      targetStage: "Discovery scheduled",
      data: {},
    },
    {
      kind: "transition",
      operation: "edit",
      targetStage: "Discovery completed",
      data: { taskDisposition: "Close" },
    },
  ])
    assert.equal(directActionEligible(input), true);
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
