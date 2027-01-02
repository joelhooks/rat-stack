import * as Domain from "@alchemy.run/domain";

import { Actor } from "./values.ts";

export class Caller extends Domain.RequestContext<Caller>()(
  "BroadcastDrafts/Caller",
  Actor
) {}
