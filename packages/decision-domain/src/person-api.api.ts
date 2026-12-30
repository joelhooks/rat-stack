import * as Domain from "@alchemy.run/domain";

import { DecisionDomain } from "./decision-domain.model.ts";

export class PersonApi extends Domain.Api(
  "DecisionPersonApi",
  {
    model: DecisionDomain,
    commands: [
      "EditDecision",
      "TakeBackEdit",
      "NoteDecision",
      "SubmitDecision",
      "UndoDecision",
      "SnoozeDecision",
      "SleepForInvestigation",
      "RetierDecision",
      "AckBulletin",
    ],
    views: [],
    streams: [],
    queries: ["GetDecision", "ListInbox", "GetCounts", "ListBulletins"],
  },
  {
    description:
      "What a signed-in person can do with their inbox. Serve it only where a person is signed in, never as agent tools.",
  }
) {}
