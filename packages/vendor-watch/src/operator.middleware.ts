import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { Operator } from "./operator.context.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";

export class OperatorToken extends RpcMiddleware.Service<
  OperatorToken,
  { provides: Operator }
>()("VendorWatch/OperatorToken", { error: Unauthorized }) {}
