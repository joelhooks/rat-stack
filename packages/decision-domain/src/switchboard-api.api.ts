import * as Domain from "@alchemy.run/domain";

import { DecisionDomain } from "./decision-domain.model.ts";

export class SwitchboardApi extends Domain.Api(
  "DecisionSwitchboardApi",
  {
    model: DecisionDomain,
    commands: [
      "OpenDecision",
      "TriageDecision",
      "AnnotateDecision",
      "WakeDecision",
      "ReportProgress",
      "CloseDecision",
      "PostBulletin",
    ],
    views: [],
    streams: [],
    queries: [
      "GetDecision",
      "ListInbox",
      "ListProposals",
      "GetCounts",
      "ListBulletins",
    ],
  },
  {
    description:
      "What Switchboard can do: choose what reaches the person, keep it current and post bulletins. It can never answer.",
  }
) {}
