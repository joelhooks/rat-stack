import * as Domain from "@alchemy.run/domain";
import { Schema as S } from "effect";

import { Key, Live } from "./values.ts";

export class Evidence extends Domain.RequestContext<Evidence>()(
  "BroadcastDrafts/Evidence",
  S.Struct({
    listed: S.NullOr(S.Boolean),
    source: S.NullOr(Key),
    live: S.NullOr(Live),
  })
) {}
