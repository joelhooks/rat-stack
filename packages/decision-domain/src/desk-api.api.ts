import * as Domain from "@alchemy.run/domain";

import { DecisionDomain } from "./decision-domain.model.ts";

export class DeskApi extends Domain.Api(
  "DecisionDeskApi",
  {
    model: DecisionDomain,
    commands: ["ProposeDecision", "ReportProgress"],
    views: [],
    streams: [],
    queries: ["GetDecision", "ListInbox", "ListProposals"],
  },
  {
    description:
      "What a desk can do: propose a decision, follow its own cards and report the work.",
  }
) {}
