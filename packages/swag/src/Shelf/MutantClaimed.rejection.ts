import * as Domain from "@alchemy.run/domain";

export class MutantClaimed extends Domain.Rejection(
  "MutantClaimed",
  {},
  {
    httpApiStatus: 409,
    description:
      "That mutant is already claimed on a pending, approved or shipped request. Each mutant earns one item. Fix: kill another mutant from `mutants.out/missed.txt`.",
  }
) {}
