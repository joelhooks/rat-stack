import { Effect } from "effect";

import { CallRefused } from "./call-refused.js";
import type { openCall as enabled } from "./session.js";

export const openCall: typeof enabled = () =>
  Effect.fail(new CallRefused({ reason: "disabled" }));
