import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { Operator } from "./Operator.context.ts";
import { Unauthorized } from "./Unauthorized.rejection.ts";

export class OperatorToken extends RpcMiddleware.Service<
  OperatorToken,
  { provides: Operator }
>()("Swag/OperatorToken", { error: Unauthorized }) {}
