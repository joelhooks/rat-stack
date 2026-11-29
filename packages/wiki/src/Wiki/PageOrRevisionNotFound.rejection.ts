import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class PageOrRevisionNotFound extends Domain.Rejection(
  "PageOrRevisionNotFound",
  {
    kind: Schema.Literals(["page", "redirect", "revision", "site"]),
    value: Schema.String,
  },
  {
    httpApiStatus: 404,
    description:
      "The wiki item does not exist. Read the current index or history and use an existing target.",
  }
) {}
