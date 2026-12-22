import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Predicate, Redacted, Result } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { DEFAULT_JEV_MODEL, Judge } from "../src/index.js";
import { TYPESAFE_SYSTEMONE_URL, typeSafeJudgeLayer } from "../src/typesafe.js";

const mockHttpLayer = (
  handler: (request: {
    readonly auth: string | undefined;
    readonly body: string;
    readonly url: string;
  }) => Response
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const auth = request.headers.authorization;
        const rawBody = request.body;

        const body = Predicate.isTagged(rawBody, "Uint8Array")
          ? new TextDecoder().decode(rawBody.body)
          : "";

        return HttpClientResponse.fromWeb(
          request,
          handler({ auth, body, url: request.url })
        );
      })
    )
  );

describe("TypeSafeJudge pinned adapter", () => {
  it.effect(
    "rejects moving aliases such as jev-latest at layer construction",
    () =>
      Effect.gen(function* verifyUnpinnedRejected() {
        const result = yield* Effect.scoped(
          Layer.build(
            typeSafeJudgeLayer({
              apiKey: Redacted.make("sk-test"),
              model: "jev-latest",
            }).pipe(
              Layer.provide(
                mockHttpLayer(() => new Response("{}", { status: 200 }))
              )
            )
          )
        ).pipe(Effect.result);

        expect(Result.isFailure(result)).toBe(true);

        if (Result.isFailure(result)) {
          expect(result.failure.model).toBe("jev-latest");
        }
      })
  );

  it.effect(
    "decodes noul, choice, and score questions and verifies pinned response model",
    () =>
      Effect.gen(function* verifyAllQuestionKinds() {
        const seenRequests: {
          readonly auth: string | undefined;
          readonly body: string;
          readonly url: string;
        }[] = [];

        const layer = typeSafeJudgeLayer({
          apiKey: Redacted.make("cos-dedicated-key"),
          model: DEFAULT_JEV_MODEL,
        }).pipe(
          Layer.provide(
            mockHttpLayer((req) => {
              seenRequests.push(req);

              return Response.json(
                {
                  answers: {
                    escalate: { noul: 0.91 },
                    severity: {
                      confidence: 0.96,
                      legend: { "0": "low", "1": "high" },
                      probabilities: { "0": 0.98, "1": 0.02 },
                      score: 0.02,
                    },
                    tier: {
                      choice: "now",
                      confidence: 0.88,
                      probabilities: { check_in: 0.12, now: 0.88 },
                    },
                  },
                  model: DEFAULT_JEV_MODEL,
                  usage: { input_tokens: 84, output_tokens: 18 },
                },
                {
                  headers: { "x-typesafe-request-id": "req_typesafe_123" },
                  status: 200,
                }
              );
            })
          )
        );

        const result = yield* Judge.use((judge) =>
          judge.ask(
            { kind: "incident", summary: "Synthetic outage report" },
            {
              escalate: {
                ask: "Does this require immediate operator attention?",
                no: "Routine maintenance or resolved incident",
                type: "noul",
                yes: "Active customer-facing outage without an assigned owner",
              },
              severity: {
                ask: "Rate severity from lowest to highest",
                levels: ["low", "high"],
                type: "score",
              },
              tier: {
                ask: "Pick dispatch tier",
                options: { check_in: "Next check-in", now: "Interrupt now" },
                type: "choice",
              },
            }
          )
        ).pipe(Effect.provide(layer));

        expect(seenRequests).toHaveLength(1);
        expect(seenRequests[0]?.url).toBe(TYPESAFE_SYSTEMONE_URL);
        expect(seenRequests[0]?.auth).toBe("Bearer cos-dedicated-key");
        expect(seenRequests[0]?.body).toContain('"criteria":{"check_in":');
        expect(seenRequests[0]?.body).toContain('"criteria":["low","high"]');
        expect(result.model).toBe(DEFAULT_JEV_MODEL);
        expect(result.requestId).toBe("req_typesafe_123");
        expect(result.inputTokens).toBe(84);
        expect(result.outputTokens).toBe(18);
        expect(result.answers.escalate).toEqual({
          probability: 0.91,
          type: "noul",
        });
        expect(result.answers.tier).toEqual({
          choice: "now",
          confidence: 0.88,
          probabilities: { check_in: 0.12, now: 0.88 },
          type: "choice",
        });
        expect(result.answers.severity).toEqual({
          confidence: 0.96,
          probabilities: { "0": 0.98, "1": 0.02 },
          score: "low",
          type: "score",
        });
      })
  );

  it.effect("fails with JudgeModelMismatch when response model drifts", () =>
    Effect.gen(function* verifyModelMismatch() {
      const layer = typeSafeJudgeLayer({
        apiKey: Redacted.make("sk-test"),
        model: DEFAULT_JEV_MODEL,
      }).pipe(
        Layer.provide(
          mockHttpLayer(() =>
            Response.json(
              {
                answers: { urgent: { noul: 0.5 } },
                model: "jev-1.14.0",
                request_id: "ts-drift-1",
              },
              { status: 200 }
            )
          )
        )
      );

      const outcome = yield* Judge.use((judge) =>
        judge.ask(
          { summary: "Synthetic" },
          {
            urgent: {
              ask: "Urgent?",
              no: "No",
              type: "noul",
              yes: "Yes",
            },
          }
        )
      ).pipe(Effect.provide(layer), Effect.result);

      expect(Result.isFailure(outcome)).toBe(true);

      if (Result.isFailure(outcome)) {
        expect(outcome.failure.message).toContain("jev-1.14.0");
      }
    })
  );

  it.effect(
    "maps HTTP 429 to terminal JudgeRateLimited with zero retries",
    () =>
      Effect.gen(function* verify429Terminal() {
        let requests = 0;

        const layer = typeSafeJudgeLayer({
          apiKey: Redacted.make("sk-test"),
          model: DEFAULT_JEV_MODEL,
        }).pipe(
          Layer.provide(
            mockHttpLayer(() => {
              requests += 1;

              return new Response("rate limited", {
                headers: { "retry-after": "30", "x-request-id": "ts-429-1" },
                status: 429,
              });
            })
          )
        );

        const outcome = yield* Judge.use((judge) =>
          judge.ask(
            { summary: "Synthetic" },
            {
              urgent: {
                ask: "Urgent?",
                no: "No",
                type: "noul",
                yes: "Yes",
              },
            }
          )
        ).pipe(Effect.provide(layer), Effect.result);

        expect(requests).toBe(1);
        expect(Result.isFailure(outcome)).toBe(true);

        if (Result.isFailure(outcome)) {
          expect(outcome.failure.message).toContain("429");
        }
      })
  );
});
