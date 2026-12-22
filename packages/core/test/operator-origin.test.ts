import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { OperatorOrigin } from "../src/operator-origin.js";

const host = Arbitrary.schema(
  Schema.String.check(
    Schema.isPattern(/^[a-z][a-z0-9-]{0,20}(?:\.[a-z]{2,6}){1,2}$/u)
  )
);

it.prop(
  "operator scripts accept an https origin and refuse plain http, paths and spaces",
  {
    name: host,
    form: Arbitrary.schema(Schema.Literals(["https", "http", "path", "space"])),
  },
  ({ name, form }) => {
    const origins = {
      http: `http://${name}`,
      https: `https://${name}`,
      path: `https://${name}/tokenmaxx`,
      space: `https://${name} `,
    } as const;

    expect(Schema.is(OperatorOrigin)(origins[form])).toBe(form === "https");
  }
);
