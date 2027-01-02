import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { Caller } from "./caller.ts";
import type { Evidence } from "./evidence.ts";
import { Refused } from "./values.ts";

export class RequireCaller extends RpcMiddleware.Service<
  RequireCaller,
  { provides: Caller | Evidence }
>()("BroadcastDrafts/RequireCaller", { error: Refused }) {}
