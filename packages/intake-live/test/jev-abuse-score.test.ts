import { describe, expect, it } from "@effect/vitest";
import {
  AbuseScore,
  PAGE_TICKET_SOURCE,
  SCORER_UNAVAILABLE,
} from "@rat-stack/core/intake";
import type { AbuseInput } from "@rat-stack/core/intake";
import { DEFAULT_JEV_MODEL } from "@rat-stack/judge-router";
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Redacted,
  Result,
  Schema,
} from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import {
  JEV_FLAGGED,
  JEV_OFF,
  jevAbuseScoreLayer,
  TYPESAFE_URL,
} from "../src/index.js";
import {
  answerText,
  contactFragments,
  leaksContact,
} from "./contact-shapes.js";

interface Seen {
  readonly auth: string | undefined;
  readonly body: string;
  readonly url: string;
}

interface FakeJevOptions {
  readonly headers?: Record<string, string>;
  readonly model?: string;
  readonly noul?: number;
  readonly rawBody?: string;
  readonly requestId?: string | null;
  readonly status?: number;
}

const fakeJev = (options: FakeJevOptions = {}) => {
  const seen: Seen[] = [];
  const status = options.status ?? 200;
  const noul = options.noul ?? 0;
  const model = options.model ?? DEFAULT_JEV_MODEL;

  const requestId =
    options.requestId === undefined ? "ts-test-req-1" : options.requestId;

  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const raw = request.body;

      seen.push({
        auth: request.headers.authorization,
        body: Predicate.isTagged(raw, "Uint8Array")
          ? new TextDecoder().decode(raw.body)
          : "",
        url: request.url,
      });

      const init: ResponseInit =
        options.headers === undefined
          ? { status }
          : { headers: options.headers, status };

      if (options.rawBody !== undefined) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(options.rawBody, init)
          )
        );
      }

      const basePayload = {
        answers: { abuse: { noul, type: "noul" } },
        model,
        usage: { input_tokens: 1, output_tokens: 1 },
      };

      const payload =
        requestId === null
          ? basePayload
          : { ...basePayload, request_id: requestId };

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json(payload, init))
      );
    })
  );

  return { layer, seen };
};

const dead = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          description: "network down",
          request,
        }),
      })
    )
  )
);

const defective = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make(() => Effect.die(new Error("unexpected client defect")))
);

const decodeSentRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.String,
      questions: Schema.Json,
      state: Schema.Json,
    })
  )
);

const apiKey = Option.some(Redacted.make("typesafe-test-key"));

const inputWith = (answers: AbuseInput["answers"]): AbuseInput => ({
  agentRef: "agent-under-test",
  answers,
  clientBucket: { ipHash: "ip", uaHash: "ua" },
  ticket: { mintedAt: 0, source: PAGE_TICKET_SOURCE },
});

const scoreLater = Effect.fnUntraced(function* scoreLater(input: AbuseInput) {
  yield* TestClock.adjust("1 minute");

  return yield* (yield* AbuseScore).score(input);
});

describe("jev abuse score", () => {
  it.effect.prop(
    "never sends an email, link, or phone shape to Jev",
    {
      building: answerText,
      format: answerText,
      leaveWith: answerText,
      today: answerText,
      when: answerText,
    },
    (answers) =>
      Effect.gen(function* redactedOnly() {
        const jev = fakeJev({ noul: 0.1 });

        yield* scoreLater(inputWith(answers)).pipe(
          Effect.provide(
            jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(jev.layer))
          )
        );

        const answered = Object.entries(answers)
          .filter(([, value]) => value.trim() !== "")
          .map(([key]) => key);

        expect(jev.seen).toHaveLength(answered.length === 0 ? 0 : 1);

        for (const request of jev.seen) {
          const { state } = decodeSentRequest(request.body);

          expect(Object.keys(state ?? {}).toSorted()).toEqual(
            answered.toSorted()
          );
          const sent = JSON.stringify(state);

          expect(leaksContact(sent)).toBe(false);

          for (const fragment of contactFragments) {
            expect(sent).not.toContain(fragment);
          }
        }
      })
  );

  it.effect(
    "asks Jev one noul question with pinned jev-1.13.0 and holds a high score",
    () =>
      Effect.gen(function* flagged() {
        const jev = fakeJev({ noul: 0.93 });

        const verdict = yield* scoreLater(
          inputWith({ building: "BUY CHEAP TOKENS NOW" })
        ).pipe(
          Effect.provide(
            jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(jev.layer))
          )
        );

        expect(verdict).toStrictEqual({
          hold: true,
          score: 0.93,
          signals: [JEV_FLAGGED],
        });
        expect(jev.seen).toHaveLength(1);
        expect(jev.seen[0]?.url).toBe(TYPESAFE_URL);
        expect(jev.seen[0]?.auth).toBe("Bearer typesafe-test-key");
        expect(decodeSentRequest(jev.seen[0]?.body ?? "")).toMatchObject({
          model: DEFAULT_JEV_MODEL,
          questions: { abuse: { type: "noul" } },
          state: { building: "BUY CHEAP TOKENS NOW" },
        });
      })
  );

  it.effect("passes a genuine answer with Jev's score attached", () =>
    Effect.gen(function* clear() {
      const jev = fakeJev({ noul: 0.04 });

      const verdict = yield* scoreLater(
        inputWith({ today: "I run evals for a support bot" })
      ).pipe(
        Effect.provide(
          jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(jev.layer))
        )
      );

      expect(verdict).toStrictEqual({
        hold: false,
        score: 0.04,
        signals: ["jev_clear"],
      });
    })
  );

  it.effect(
    "scores with code signals only and never calls out without a key",
    () =>
      Effect.gen(function* codeOnly() {
        const jev = fakeJev({ noul: 1 });

        const verdict = yield* scoreLater(
          inputWith({ building: "a harness" })
        ).pipe(
          Effect.provide(
            jevAbuseScoreLayer({ apiKey: Option.none() }).pipe(
              Layer.provide(jev.layer)
            )
          )
        );

        expect(verdict).toStrictEqual({
          hold: false,
          score: 0,
          signals: [JEV_OFF],
        });
        expect(jev.seen).toHaveLength(0);
      })
  );

  it.effect(
    "holds as scorer_unavailable on transport errors, 500, malformed bodies, and model mismatch",
    () =>
      Effect.gen(function* unavailable() {
        for (const client of [
          dead,
          fakeJev({ status: 500 }).layer,
          fakeJev({ noul: 7 }).layer,
          fakeJev({ requestId: null }).layer,
          fakeJev({ rawBody: "not-json" }).layer,
          fakeJev({ model: "jev-1.14.0", noul: 0.1 }).layer,
        ]) {
          const verdict = yield* scoreLater(
            inputWith({ building: "a harness" })
          ).pipe(
            Effect.provide(
              jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(client))
            )
          );

          expect(verdict).toStrictEqual({
            hold: true,
            score: 1,
            signals: [SCORER_UNAVAILABLE],
          });
        }
      })
  );

  it.effect("holds as scorer_unavailable on HTTP 429 with zero retries", () =>
    Effect.gen(function* rateLimited() {
      const jev = fakeJev({
        headers: { "retry-after": "30", "x-request-id": "ts-429-1" },
        rawBody: "rate limited",
        status: 429,
      });

      const verdict = yield* scoreLater(
        inputWith({ building: "a harness" })
      ).pipe(
        Effect.provide(
          jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(jev.layer))
        )
      );

      expect(verdict).toStrictEqual({
        hold: true,
        score: 1,
        signals: [SCORER_UNAVAILABLE],
      });
      expect(jev.seen).toHaveLength(1);
    })
  );

  it.effect("rejects moving aliases such as jev-latest at layer setup", () =>
    Effect.gen(function* unpinnedRejected() {
      const jev = fakeJev({ noul: 0.1 });

      const built = yield* Effect.scoped(
        Layer.build(
          jevAbuseScoreLayer({ apiKey, model: "jev-latest" }).pipe(
            Layer.provide(jev.layer)
          )
        )
      ).pipe(Effect.result);

      expect(Result.isFailure(built)).toBe(true);

      if (Result.isFailure(built)) {
        expect(built.failure.model).toBe("jev-latest");
      }

      expect(jev.seen).toHaveLength(0);
    })
  );

  it.effect("accepts an explicit pinned model override", () =>
    Effect.gen(function* customPinnedModel() {
      const jev = fakeJev({ model: "jev-1.14.0", noul: 0.2 });

      const verdict = yield* scoreLater(
        inputWith({ building: "a harness" })
      ).pipe(
        Effect.provide(
          jevAbuseScoreLayer({ apiKey, model: "jev-1.14.0" }).pipe(
            Layer.provide(jev.layer)
          )
        )
      );

      expect(verdict).toStrictEqual({
        hold: false,
        score: 0.2,
        signals: ["jev_clear"],
      });
      expect(decodeSentRequest(jev.seen[0]?.body ?? "").model).toBe(
        "jev-1.14.0"
      );
    })
  );

  it.effect(
    "holds as scorer_unavailable without calling out over token budget",
    () =>
      Effect.gen(function* overTokenBudget() {
        const jev = fakeJev({ noul: 0.1 });

        const verdict = yield* scoreLater(
          inputWith({ building: "a harness" })
        ).pipe(
          Effect.provide(
            jevAbuseScoreLayer({ apiKey, maxTokens: 10 }).pipe(
              Layer.provide(jev.layer)
            )
          )
        );

        expect(verdict).toStrictEqual({
          hold: true,
          score: 1,
          signals: [SCORER_UNAVAILABLE],
        });
        expect(jev.seen).toHaveLength(0);
      })
  );

  it.effect(
    "propagates unexpected client defects instead of swallowing them",
    () =>
      Effect.gen(function* defectPropagates() {
        const exit = yield* scoreLater(
          inputWith({ building: "a harness" })
        ).pipe(
          Effect.provide(
            jevAbuseScoreLayer({ apiKey }).pipe(Layer.provide(defective))
          ),
          Effect.exit
        );

        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          expect(Cause.hasDies(exit.cause)).toBe(true);
        }
      })
  );

  it.effect(
    "skips Jev when there is nothing to read, and flags junk in code",
    () =>
      Effect.gen(function* nothingToRead() {
        const jev = fakeJev({ noul: 0 });

        const layer = jevAbuseScoreLayer({ apiKey }).pipe(
          Layer.provide(jev.layer)
        );

        const empty = yield* scoreLater(inputWith({})).pipe(
          Effect.provide(layer)
        );

        const junk = yield* scoreLater(
          inputWith({ building: "!!!!!!!!!!!!!!!!!!!!!!!!!!!!" })
        ).pipe(Effect.provide(layer));

        expect(empty).toStrictEqual({
          hold: false,
          score: 0.3,
          signals: ["no_answers"],
        });
        expect(junk.hold).toBe(true);
        expect(junk.signals).toContain("answer_junk");
        expect(jev.seen).toHaveLength(1);
      })
  );
});
