import * as InMemory from "@alchemy.run/domain/InMemory";
import {
  DecisionDomain,
  DecisionDomainHandlers,
} from "@rat-stack/decision-domain/decision-domain.model";
import { contentDigest } from "@rat-stack/decision-domain/digest";
import { openInboxMemory } from "@rat-stack/decision-domain/inbox-memory";
import { InboxStore } from "@rat-stack/decision-domain/inbox-store";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { PersonTap } from "@rat-stack/decision-domain/values";
import type { CardDraft } from "@rat-stack/decision-domain/values";
import type { Wake } from "@rat-stack/decision-domain/wake-schedule";
import {
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { TestClock } from "effect/testing";
import type { JWTVerifyGetKey } from "jose";

import { noCredentials } from "../src/credentials.ts";
import type { DecisionCredentials } from "../src/credentials.ts";
import { deadlineSweep } from "../src/deadline-sweep.ts";
import { decisionApis } from "../src/decision-apis.ts";
import { hubLimits, openHubLedger } from "../src/hub-ledger.ts";
import type { HubLimits } from "../src/hub-ledger.ts";
import { InboxFeed } from "../src/inbox-feed.ts";
import type { InboxChangeValue } from "../src/inbox-feed.ts";
import { InboxArchive, inboxSqlLayer } from "../src/inbox-sql.ts";
import { Principals, RequireDecisionActorLive } from "../src/principals.ts";
import { decisionRoutes } from "../src/routes.ts";
import { recordingWakeDelivery } from "../src/webhook-wake-delivery.ts";
import { openHubSql, openIndexSql } from "./sqlite.ts";

export const tokens = {
  personAction: "synthetic-person-action-token-000001",
  switchboard: "synthetic-switchboard-token-00000001",
  press: "synthetic-press-desk-token-000000001",
  studio: "synthetic-studio-desk-token-00000001",
  sideChat: "synthetic-side-chat-secret-000000001",
  wake: "synthetic-wake-hmac-secret-000000001",
};

export const access = {
  audience: "synthetic-access-audience",
  teamDomain: "synthetic-team.cloudflareaccess.com",
  emails: ["owner@example.test"],
};

export const credentials: DecisionCredentials = {
  ...noCredentials,
  access: Option.some(access),
  personAction: [Redacted.make(tokens.personAction)],
  switchboard: Option.some(Redacted.make(tokens.switchboard)),
  sideChat: [Redacted.make(tokens.sideChat)],
  desks: [
    { deskName: "press", token: Redacted.make(tokens.press) },
    { deskName: "studio", token: Redacted.make(tokens.studio) },
  ],
};

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const as = {
  person: bearer(tokens.personAction),
  switchboard: bearer(tokens.switchboard),
  press: bearer(tokens.press),
  studio: bearer(tokens.studio),
};

export const sideChatRef = { environmentId: "env-1", threadId: "side-1" };

export const draft: typeof CardDraft.Type = {
  title: "Send the {{campaign}} digest",
  statusSummary: "The synthetic draft is ready.",
  choices: [
    { value: "approve", label: "Approve" },
    { value: "decline", label: "Decline" },
  ],
  guard: { class: "send", specifics: "Send to 12 synthetic readers." },
  bucket: "urgent",
  need: "approval",
  ownerDesk: "press",
  sideChatRef,
};

export const openCard = (target: string, card: Partial<typeof draft> = {}) => ({
  target,
  input: { card: { ...draft, ...card } },
});

export const tap = Effect.fnUntraced(function* tap(
  target: string,
  record: {
    readonly cardRevision: number;
    readonly specificsHash?: string | null | undefined;
  },
  submissionKey: string
) {
  return {
    target,
    input: {
      values: { choice: "approve" },
      contentDigest: yield* contentDigest(draft),
      cardRevision: record.cardRevision,
      guardSeen: record.specificsHash,
      submissionKey,
      provenance: PersonTap.make({
        surface: "t3",
        receiptId: `receipt-${submissionKey}`,
      }),
    },
  };
});

export interface CallBody {
  readonly target?: string;
  readonly input?: unknown;
}

export interface SentRequest {
  readonly body?: CallBody | string;
  readonly cancelBody?: boolean;
  readonly headers?: Record<string, string>;
}

const FramesJson = Schema.fromJsonString(Schema.Array(InboxStreamFrame));

export const decodeFrames = Schema.decodeUnknownEffect(FramesJson);

const encodeFrames = Schema.encodeEffect(FramesJson);

const decodeFrame = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InboxStreamFrame)
);

const origin = "https://decision.example.test";

export const startServer = Effect.fnUntraced(function* startServer(
  options: {
    readonly credentials?: DecisionCredentials;
    readonly keys?: JWTVerifyGetKey;
    readonly limits?: Partial<HubLimits>;
    readonly encodeSwitchboardBody?: (
      body: HttpServerResponse.HttpServerResponse["body"]
    ) => Effect.Effect<unknown, Schema.SchemaError>;
  } = {}
) {
  const clock = { now: 0 };
  const wakes: (typeof Wake.Type)[] = [];
  const pushed: (typeof InboxStreamFrame.Type)[] = [];
  const platform = InMemory.make({ manual: true, now: () => clock.now });
  const reference = yield* openInboxMemory;
  const { database, driver } = yield* openIndexSql;

  const ledger = yield* openHubLedger(yield* openHubSql, {
    ...hubLimits,
    ...options.limits,
  });

  const feed = Layer.succeed(InboxFeed, {
    publish: Effect.fnUntraced(function* publish(
      changes: readonly InboxChangeValue[]
    ) {
      for (const frame of yield* ledger.publish(changes)) {
        pushed.push(yield* decodeFrame(frame).pipe(Effect.orDie));
      }
    }),
  });

  const index = inboxSqlLayer(Effect.succeed(driver)).pipe(Layer.provide(feed));

  const mirrored = Layer.effect(
    InboxStore,
    Effect.gen(function* mirrored() {
      const store = yield* InboxStore;

      return {
        ...store,
        recordCards: Effect.fnUntraced(function* recordCards(rows) {
          yield* reference.service.recordCards(rows);
          yield* store.recordCards(rows);
        }),
        recordBulletins: Effect.fnUntraced(function* recordBulletins(rows) {
          yield* reference.service.recordBulletins(rows);
          yield* store.recordBulletins(rows);
        }),
      };
    })
  ).pipe(Layer.provideMerge(index));

  const model = yield* Layer.build(
    RequireDecisionActorLive.pipe(
      Layer.provideMerge(
        Principals.from(options.credentials ?? credentials, options.keys)
      ),
      Layer.provideMerge(DecisionDomain.layer(DecisionDomainHandlers)),
      Layer.provideMerge(mirrored),
      Layer.provide(
        recordingWakeDelivery((wake) =>
          Effect.sync(() => {
            wakes.push(wake);
          })
        )
      ),
      Layer.provide(platform.layer)
    )
  );

  const framesResponse = Effect.fnUntraced(function* framesResponse(
    since: number | undefined
  ) {
    const frames = yield* ledger.catchUp(since);

    return HttpServerResponse.text(
      yield* encodeFrames(
        yield* Effect.forEach(frames, (frame) => decodeFrame(frame), {
          concurrency: 1,
        })
      )
    );
  }, Effect.orDie);

  const apis = yield* decisionApis.pipe(Effect.provideContext(model));
  const { encodeSwitchboardBody } = options;

  const switchboard =
    encodeSwitchboardBody === undefined
      ? apis.switchboard
      : {
          ...apis.switchboard,
          http: apis.switchboard.http.pipe(
            Effect.tap((response) =>
              HttpApiSchemaError.wrap(
                "Body",
                encodeSwitchboardBody(response.body)
              ).pipe(Effect.orDie)
            )
          ),
        };

  const routes = decisionRoutes({
    apis: { ...apis, switchboard },
    archive: Context.get(model, InboxArchive),
    hub: {
      cursor: ledger.cursor,
      mintTicket: ledger.mintTicket(),
      redeemTicket: ledger.redeemTicket,
      socket: framesResponse,
      stream: framesResponse,
    },
    principals: Context.get(model, Principals),
    webDesk: {
      script: Effect.succeed("export {};"),
      styles: Effect.succeed("body { margin: 0; }"),
    },
  });

  const send = Effect.fnUntraced(function* send(
    method: string,
    path: string,
    { body, headers = {}, cancelBody }: SentRequest = {}
  ) {
    const init = {
      method,
      headers: {
        host: new URL(origin).host,
        "content-type": "application/json",
        ...headers,
      },
    };

    const request = new Request(
      `${origin}${path}`,
      body === undefined
        ? init
        : {
            ...init,
            body: Predicate.isString(body) ? body : JSON.stringify(body),
          }
    );

    if (cancelBody === true && request.body) {
      const stream = request.body;
      yield* Effect.promise(() => stream.cancel());
    }

    const context = yield* Effect.context();

    const response = yield* routes.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request)
      ),
      Effect.scoped
    );

    const web = HttpServerResponse.toWeb(response, { context });
    const text = yield* Effect.promise(() => web.text());
    yield* platform.control.drain;

    return { status: web.status, headers: web.headers, text };
  });

  const moveTo = Effect.fnUntraced(function* moveTo(at: number) {
    clock.now = at;
    yield* TestClock.setTime(at);
  });

  return {
    database,
    drain: platform.control.drain,
    failures: platform.control.failures,
    index: Context.get(model, InboxStore),
    ledger,
    moveTo,
    pushed,
    reference,
    send,
    sweep: yield* deadlineSweep.pipe(Effect.provideContext(model)),
    upgrade: { upgrade: "websocket" },
    wakes,
  };
});
