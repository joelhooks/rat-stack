import { NodeCrypto } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";

import { IntakeRedeliver } from "../src/intake-redeliver.js";
import {
  AbuseScore,
  IntakeEvents,
  IntakeTicket,
  PAGE_TICKET_SOURCE,
} from "../src/intake.js";
import { InterestTokens } from "../src/interest.js";
import type { AgentIntakeRequest, IntakeResult } from "../src/interest.js";
import {
  JoinContactStore,
  JoinRequest,
  JOIN_ANSWER,
  joinIntakeLayer,
  joinInterest,
} from "../src/join-interest.js";
import type { JoinContactState } from "../src/join-interest.js";
import { scriptedIntakeLayer } from "./fixtures/scripted-intake.js";

const ProviderOutcomeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({ kind: Schema.Literal("refused") }),
  Schema.Struct({
    afterSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 5, minimum: 0 })
    ),
    kind: Schema.Literal("retry"),
  }),
  Schema.Struct({ kind: Schema.Literal("defect") }),
]);

type ProviderOutcome = typeof ProviderOutcomeSchema.Type;

const AttemptSchema = Schema.Struct({
  latencySeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 30, minimum: 0 })
  ),
  outcome: ProviderOutcomeSchema,
});

type Attempt = typeof AttemptSchema.Type;

const finalStateFor = {
  accepted: "accepted",
  refused: "refused",
  retry: "ready",
} as const satisfies Record<IntakeResult["kind"], JoinContactState>;

const DEADLINE_MILLIS = 25_000;

const ACTOR_SETTLEMENT_TURNS = 200;

const latencyMillis = (attempt: Attempt | undefined) =>
  (attempt?.latencySeconds ?? 0) * 1000 + 1;

const settledBy = (attempts: readonly Attempt[], from: number) => {
  const attempt = attempts[from];

  const outcome: ProviderOutcome =
    latencyMillis(attempt) >= DEADLINE_MILLIS
      ? { afterSeconds: 0, kind: "retry" }
      : (attempt?.outcome ?? { kind: "accepted" });

  return {
    cursor: from + 1,
    state: outcome.kind === "defect" ? "ready" : finalStateFor[outcome.kind],
  };
};

const card = {
  agentRef: "model-agent",
  answers: { building: "a workshop tool" },
  consent: { contact: true },
  email: "fictional@example.test",
} as const;

it.effect.prop(
  "join answers at commit before the provider is called, and waitUntil or the redelivery backstop settles the same submission id",
  {
    attempts: Arbitrary.array(Arbitrary.schema(AttemptSchema), {
      maxLength: 6,
      minLength: 1,
    }),
    backgroundDropped: Arbitrary.schema(Schema.Boolean),
  },
  ({ attempts, backgroundDropped }) =>
    Effect.gen(function* answerAtCommit() {
      const sent: AgentIntakeRequest[] = [];
      const afterResponse: Effect.Effect<void>[] = [];
      const providerCalled = yield* Deferred.make<"provider called first">();

      const provider = scriptedIntakeLayer({
        agent: {
          submit: Effect.fnUntraced(function* slowProvider(
            input: AgentIntakeRequest
          ) {
            const attempt = attempts[sent.length];
            sent.push(input);
            yield* Deferred.succeed(providerCalled, "provider called first");
            yield* Effect.sleep(Duration.millis(latencyMillis(attempt)));

            const outcome = attempt?.outcome ?? { kind: "accepted" };

            if (outcome.kind === "defect") {
              return yield* Effect.die("generated provider defect");
            }

            return outcome;
          }),
        },
      });

      const services = yield* Layer.build(
        Layer.mergeAll(joinIntakeLayer, IntakeRedeliver.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              IntakeTicket.testLayer,
              JoinContactStore.testLayer,
              InterestTokens.layer(Redacted.make("model-interest-secret")),
              NodeCrypto.layer,
              IntakeEvents.testLayer,
              AbuseScore.testLayer(),
              provider
            )
          )
        )
      );

      const ticket = yield* IntakeTicket.use((tickets) =>
        tickets.mint(PAGE_TICKET_SOURCE)
      ).pipe(Effect.provideContext(services));

      const answer = yield* joinInterest.handler({ ...card, ticket }).pipe(
        Effect.provideContext(services),
        Effect.provideService(JoinRequest, {
          afterResponse: (work) =>
            Effect.sync(() => {
              afterResponse.push(work);
            }),
          allow: () => Effect.succeed("allowed" as const),
          ip: "203.0.113.17",
          userAgent: "model-test",
        }),
        Effect.raceFirst(Deferred.await(providerCalled))
      );

      expect(answer).not.toBe("provider called first");

      if (answer === "provider called first") {
        return;
      }

      expect(sent).toHaveLength(0);
      expect(answer.message).toBe(JOIN_ANSWER);

      const contacts = yield* JoinContactStore.pipe(
        Effect.provideContext(services)
      );

      expect((yield* contacts.read(answer.statusRef))?.state).toBe("ready");
      expect(afterResponse).toHaveLength(1);

      const background = backgroundDropped
        ? { cursor: 0, state: "ready" as const }
        : settledBy(attempts, 0);

      if (!backgroundDropped) {
        const work = yield* Effect.forkChild(Effect.all(afterResponse));

        for (
          let turn = 0;
          turn < ACTOR_SETTLEMENT_TURNS &&
          !Deferred.isDoneUnsafe(providerCalled) &&
          work.pollUnsafe() === undefined;
          turn += 1
        ) {
          yield* Effect.yieldNow;
        }

        yield* TestClock.adjust(Duration.millis(DEADLINE_MILLIS));

        for (
          let turn = 0;
          turn < ACTOR_SETTLEMENT_TURNS && work.pollUnsafe() === undefined;
          turn += 1
        ) {
          yield* Effect.yieldNow;
        }

        const settled = work.pollUnsafe();

        if (settled === undefined) {
          expect.fail(
            "background delivery did not settle at its virtual deadline"
          );
        }

        yield* settled;
      }

      expect(sent).toHaveLength(background.cursor);
      expect((yield* contacts.read(answer.statusRef))?.state).toBe(
        background.state === "ready" ? "ready" : undefined
      );

      if (background.state === "ready") {
        const backstop = settledBy(attempts, background.cursor);

        yield* TestClock.adjust("5 minutes");

        const redelivery = yield* IntakeRedeliver.use((service) =>
          service.redeliver({ submissionIds: [answer.statusRef] })
        ).pipe(Effect.provideContext(services), Effect.exit, Effect.forkChild);

        yield* TestClock.adjust("10 minutes");
        yield* Fiber.join(redelivery);

        expect(sent).toHaveLength(backstop.cursor);
        expect((yield* contacts.read(answer.statusRef))?.state).toBe(
          backstop.state === "ready" ? "ready" : undefined
        );
      }

      expect(
        sent.every((input) => input.submissionId === answer.statusRef)
      ).toBe(true);
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 100 } }
);
