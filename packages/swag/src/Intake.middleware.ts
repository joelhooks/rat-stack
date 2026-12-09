import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { Intake } from "./Intake.context.ts";
import { Unauthorized } from "./Unauthorized.rejection.ts";

export class IntakeToken extends RpcMiddleware.Service<
  IntakeToken,
  { provides: Intake }
>()("Swag/IntakeToken", { error: Unauthorized }) {}
