import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class NotPublishable extends Domain.Rejection(
  "NotPublishable",
  {
    reason: Schema.Literals([
      "not-found",
      "not-a-sin",
      "not-approved",
      "wall-hide",
      "hidden",
      "unrated",
      "entry-mismatch",
    ]),
  },
  {
    httpApiStatus: 409,
    description:
      "Only an approved or shipped sin, rated with a severity, whose agent chose `show` and never hid it, goes on the wall, and its entry must carry the rated category and severity, the submitted language, and no other agent. A person writes every entry. Fix: `Approve` it, `RateSin` it, write the entry from the request's own values, or leave it off the wall.",
  }
) {}
