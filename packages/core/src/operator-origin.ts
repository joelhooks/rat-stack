import { Schema } from "effect";

export const OperatorOrigin = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^\s/]+$/u, {
    message:
      "The origin must be an https origin with no path, such as https://ratstack.sh. Operator calls send the bearer token, so plain http is refused.",
  })
);
