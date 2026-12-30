import * as DomainHttp from "@alchemy.run/domain/Http";
import { DeskApi } from "@rat-stack/decision-domain/desk-api.api";
import { PersonApi } from "@rat-stack/decision-domain/person-api.api";
import {
  SideChatApi,
  sideChatTools,
} from "@rat-stack/decision-domain/side-chat-api.api";
import { SwitchboardApi } from "@rat-stack/decision-domain/switchboard-api.api";
import { Effect, Layer } from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

const personHttp = DomainHttp.toHttpApi(PersonApi, {
  expose: [
    "EditDecision",
    "TakeBackEdit",
    "NoteDecision",
    "SubmitDecision",
    "UndoDecision",
    "SnoozeDecision",
    "SleepForInvestigation",
    "RetierDecision",
    "AckBulletin",
    "GetDecision",
    "ListInbox",
    "GetCounts",
    "ListBulletins",
  ],
});

const switchboardHttp = DomainHttp.toHttpApi(SwitchboardApi, {
  expose: [
    "OpenDecision",
    "TriageDecision",
    "AnnotateDecision",
    "WakeDecision",
    "ReportProgress",
    "CloseDecision",
    "PostBulletin",
    "GetDecision",
    "ListInbox",
    "ListProposals",
    "GetCounts",
    "ListBulletins",
  ],
});

const deskHttp = DomainHttp.toHttpApi(DeskApi, {
  expose: [
    "ProposeDecision",
    "ReportProgress",
    "GetDecision",
    "ListInbox",
    "ListProposals",
  ],
});

const sideChatHttp = DomainHttp.toHttpApi(SideChatApi, {
  expose: sideChatTools,
});

export const queryNames: ReadonlySet<string> = new Set([
  "GetDecision",
  "ListInbox",
  "ListProposals",
  "GetCounts",
  "ListBulletins",
]);

export const decisionApis = Effect.gen(function* decisionApis() {
  const person = yield* HttpRouter.toHttpEffect(
    HttpApiBuilder.layer(personHttp.api).pipe(Layer.provide(personHttp.layer))
  );

  const switchboard = yield* HttpRouter.toHttpEffect(
    HttpApiBuilder.layer(switchboardHttp.api).pipe(
      Layer.provide(switchboardHttp.layer)
    )
  );

  const desk = yield* HttpRouter.toHttpEffect(
    HttpApiBuilder.layer(deskHttp.api).pipe(Layer.provide(deskHttp.layer))
  );

  const sideChat = yield* HttpRouter.toHttpEffect(
    HttpApiBuilder.layer(sideChatHttp.api).pipe(
      Layer.provide(sideChatHttp.layer)
    )
  );

  return {
    person: { http: person, rpc: (yield* PersonApi).fetch },
    switchboard: { http: switchboard, rpc: (yield* SwitchboardApi).fetch },
    desk: { http: desk, rpc: (yield* DeskApi).fetch },
    sideChat: { http: sideChat, rpc: (yield* SideChatApi).fetch },
  };
}).pipe(Effect.provide(HttpServer.layerServices));
