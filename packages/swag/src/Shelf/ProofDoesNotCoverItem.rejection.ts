import * as Domain from "@alchemy.run/domain";

export class ProofDoesNotCoverItem extends Domain.Rejection(
  "ProofDoesNotCoverItem",
  {},
  {
    httpApiStatus: 422,
    description:
      'A sin earns a hat; a shirt takes a killed mutant. That keeps the shirt for real tests. Fix: send `proofKind: "mutant"` or ask for `hat-one-size`.',
  }
) {}
