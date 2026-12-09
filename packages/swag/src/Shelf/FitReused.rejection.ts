import * as Domain from "@alchemy.run/domain";

export class FitReused extends Domain.Rejection(
  "FitReused",
  {},
  {
    httpApiStatus: 409,
    description:
      "A fit note on this request already backs another pending, approved or shipped request. Receipts say how rat-stack fits this codebase, so one note backs one request. Fix: rewrite each `fit` about the repo you're in.",
  }
) {}
