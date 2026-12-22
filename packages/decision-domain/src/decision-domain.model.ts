import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import {
  BulletinIndex,
  BulletinIndexLive,
} from "./bulletin-index.projection.ts";
import { Bulletin } from "./bulletin.aggregate.ts";
import { CardDeadlines, CardDeadlinesLive } from "./card-deadlines.policy.ts";
import { DecisionCard } from "./decision-card.aggregate.ts";
import { GetCounts, GetCountsLive } from "./get-counts.query.ts";
import { GetDecision, GetDecisionLive } from "./get-decision.query.ts";
import { InboxIndex, InboxIndexLive } from "./inbox-index.projection.ts";
import { ListBulletins, ListBulletinsLive } from "./list-bulletins.query.ts";
import { ListInbox, ListInboxLive } from "./list-inbox.query.ts";
import { ListProposals, ListProposalsLive } from "./list-proposals.query.ts";
import {
  WakeSwitchboard,
  WakeSwitchboardLive,
} from "./wake-switchboard.policy.ts";

export class DecisionDomain extends Domain.Model(
  "DecisionDomain",
  {
    aggregates: [DecisionCard, Bulletin],
    views: [],
    policies: [CardDeadlines, WakeSwitchboard],
    projections: [InboxIndex, BulletinIndex],
    queries: [GetDecision, ListInbox, ListProposals, ListBulletins, GetCounts],
  },
  {
    description:
      "A person's decision inbox. Desks propose, Switchboard decides what is shown, and only the person answers.",
  }
) {}

export const DecisionDomainHandlers = Layer.mergeAll(
  CardDeadlinesLive,
  WakeSwitchboardLive,
  InboxIndexLive,
  BulletinIndexLive,
  GetDecisionLive,
  ListInboxLive,
  ListProposalsLive,
  ListBulletinsLive,
  GetCountsLive
);
