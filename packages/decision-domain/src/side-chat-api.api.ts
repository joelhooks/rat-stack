import * as Domain from "@alchemy.run/domain";

import { DecisionDomain } from "./decision-domain.model.ts";

export class SideChatApi extends Domain.Api(
  "decision",
  {
    model: DecisionDomain,
    commands: ["AnnotateDecision", "WakeDecision"],
    views: [],
    streams: [],
    queries: ["GetDecision"],
  },
  {
    description:
      "What a side chat can do with the one decision it belongs to: read it, add notes and wake it. It can never answer.",
  }
) {}

export const sideChatTools = [
  "GetDecision",
  "AnnotateDecision",
  "WakeDecision",
] as const;
