import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { DecisionActorPrincipal } from "./decision-actor.context.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";

export class RequireDecisionActor extends RpcMiddleware.Service<
  RequireDecisionActor,
  { provides: DecisionActorPrincipal }
>()("DecisionDomain/RequireDecisionActor", { error: Unauthorized }) {}
