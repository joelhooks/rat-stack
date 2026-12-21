import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { LoopsOperator } from "./operator.ts";

export const LoopsUnauthorized = Domain.Rejection(
  "LoopsUnauthorized",
  {},
  {
    httpApiStatus: 401,
    description: "Authenticate as a private Loops operator.",
  }
);

export class RequireLoopsOperator extends RpcMiddleware.Service<
  RequireLoopsOperator,
  { provides: LoopsOperator }
>()("Loops/RequireOperator", { error: LoopsUnauthorized }) {}

export const validateLoopsOperator = Effect.fn("LoopsOperator.validate")(
  function* validate() {
    yield* LoopsOperator;
  }
);
