import { expect, it } from "@effect/vitest";
import { Schema, Struct } from "effect";

import { ApplyReceiptSchema } from "../src/contracts.js";
import type { ApplyReceipt } from "../src/contracts.js";
import { isThisApply } from "../src/machine.js";

const Field = Schema.Literals([
  "appliedAt",
  "outcome",
  "contentGeneration",
  "previousContentGeneration",
  "previousVersions-added",
  "previousVersions-changed",
]);

const otherOutcome = {
  applied: "partial",
  crashed: "applied",
  failed: "applied",
  partial: "applied",
  prepared: "applied",
} as const;

const changedVersions = (receipt: ApplyReceipt) => {
  const versions = receipt.previousVersions ?? {};
  const [firstWorker] = Object.keys(versions);

  return firstWorker === undefined
    ? { Mischief: "prior" }
    : { ...versions, [firstWorker]: `${versions[firstWorker]}-other` };
};

const perturbations: Record<
  typeof Field.Type,
  (receipt: ApplyReceipt) => ApplyReceipt
> = {
  appliedAt: (receipt) => ({
    ...receipt,
    appliedAt: (receipt.appliedAt ?? 0) + 1,
  }),
  contentGeneration: (receipt) => ({
    ...receipt,
    contentGeneration: `${receipt.contentGeneration ?? "none"}-other`,
  }),
  outcome: (receipt) => ({
    ...receipt,
    outcome: otherOutcome[receipt.outcome],
  }),
  previousContentGeneration: (receipt) => ({
    ...receipt,
    previousContentGeneration: `${receipt.previousContentGeneration ?? "none"}-other`,
  }),
  "previousVersions-added": (receipt) => ({
    ...receipt,
    previousVersions: {
      ...receipt.previousVersions,
      "worker-from-another-apply": "v",
    },
  }),
  "previousVersions-changed": (receipt) => ({
    ...receipt,
    previousVersions: changedVersions(receipt),
  }),
};

const perturbed = (receipt: ApplyReceipt, field: typeof Field.Type) =>
  perturbations[field](receipt);

it.prop(
  "a loaded receipt binds only to the apply that wrote it: the same stamped receipt binds, any changed bound field refuses, and an unstamped apply binds nothing",
  {
    appliedAt: Schema.Int.check(
      Schema.isBetween({ maximum: 1e12, minimum: 0 })
    ),
    field: Field,
    receipt: ApplyReceiptSchema,
  },
  ({ appliedAt, field, receipt }) => {
    const stamped = { ...receipt, appliedAt };
    const unstamped = Struct.omit(receipt, ["appliedAt"]);

    expect(isThisApply(stamped, stamped)).toBe(true);
    expect(isThisApply(perturbed(stamped, field), stamped)).toBe(false);
    expect(isThisApply(stamped, perturbed(stamped, field))).toBe(false);
    expect(isThisApply(unstamped, unstamped)).toBe(false);
  },
  { arbitrary: { runs: 200 } }
);
