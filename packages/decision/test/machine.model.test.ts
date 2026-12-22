import { expect, it } from "@effect/vitest";
import { Effect, Exit, Match, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { getPathsFromEvents, getShortestPaths } from "xstate/graph";

import {
  DecisionConflict,
  DecisionDeliveryFailed,
  DecisionIntent,
  DecisionRecord,
  DecisionRefused,
  DecisionView,
  SubmitReceipt,
  UndoTooLate,
  submissionKey,
  viewOf,
} from "../src/index.js";
import type { DecisionAction } from "../src/index.js";
import { decisionMachine } from "../src/machine.js";
import type { DecisionEvent } from "../src/machine.js";
import {
  admitted,
  answer,
  answered,
  decision,
  edit,
  later,
  observed,
  opened,
  policy,
  submit,
} from "./fixture.js";
import { openScriptedHost } from "./scripted-host.js";

const Verdict = Schema.Literals(["approve", "decline"]);

const Shift = Schema.Literals([-1, 0, 1]);

const Command = Schema.TaggedUnion({
  Answer: { verdict: Verdict },
  Defer: {},
  Edit: {},
  Press: { event: Schema.Literals(["CHECK", "REOPEN", "RETRY", "UNDO"]) },
  Observe: { shift: Shift, verdict: Schema.NullOr(Verdict) },
  Close: { shift: Shift },
  Postpone: { shift: Shift },
  Work: {
    sequence: Schema.Literals([0, 1, 2, 3]),
    shift: Shift,
    stage: Schema.Literals(["queued", "in_progress", "completed"]),
  },
  Confirm: { undoForMs: Schema.Literals([0, 1000]) },
  Lose: { how: Schema.Literals(["unknown", "defect", "silence"]) },
  Refuse: { how: Schema.Literals(["offline", "refused"]) },
  Conflict: { verdict: Verdict },
  Wait: { ms: Schema.Literals([999, 1000]) },
});

const commands = Arbitrary.array(Arbitrary.schema(Command), { maxLength: 24 });

const unknown = new DecisionDeliveryFailed({
  effect: "unknown",
  reason: "unavailable",
  retryable: true,
});

const offline = new DecisionDeliveryFailed({
  effect: "not-applied",
  reason: "offline",
  retryable: true,
});

const refused = new DecisionRefused({ reason: "forbidden" });

const lost = {
  defect: Effect.die(new Error("synthetic defect")),
  unknown: Effect.fail(unknown),
};

type Host = Effect.Success<ReturnType<typeof openScriptedHost>>;

type Phase = ReturnType<Host["view"]>["_tag"];

const offers = {
  answer: submit(answer("decline")),
  check: { type: "CHECK" },
  edit: submit(edit),
  later: submit(later),
  reopen: { type: "REOPEN" },
  retry: { type: "RETRY" },
  undo: { type: "UNDO" },
} as const satisfies Record<
  typeof DecisionAction.Type,
  typeof DecisionEvent.Type
>;

interface Evidence {
  readonly admittedAt: Set<number>;
  readonly recordedAt: Map<number, string>;
  readonly sequenceAt: Map<number, number>;
  readonly uncertainAt: Set<number>;
}

const noEvidence = (): Evidence => ({
  admittedAt: new Set(),
  recordedAt: new Map(),
  sequenceAt: new Map(),
  uncertainAt: new Set(),
});

const isAnswer = Schema.is(DecisionIntent.cases.Answer);

const holdsReceipt = Schema.is(
  Schema.Union([DecisionView.cases.Accepted, DecisionView.cases.Undoing])
);

const receiptFor = (
  intent: typeof DecisionIntent.Type | undefined,
  revision: number,
  undoForMs: number
) =>
  intent === undefined
    ? admitted(undoForMs)
    : DecisionIntent.match(intent, {
        Answer: () => admitted(undoForMs),
        Defer: ({ until }) =>
          SubmitReceipt.cases.Deferred.make({ revision, until }),
        Edit: () => SubmitReceipt.cases.Drafted.make({}),
      });

const reply = Effect.fnUntraced(function* reply(
  host: Host,
  evidence: Evidence,
  phase: Phase,
  command: typeof Command.Type
) {
  const { revision } = host.view().decision;
  const { intent } = host.context();
  const sentAnswer = phase === "Submitting" && isAnswer(intent);

  yield* Command.match(command, {
    Answer: ({ verdict }) => host.send(submit(answer(verdict))),
    Close: ({ shift }) =>
      host.send(
        observed(
          DecisionRecord.cases.Closed.make({
            reason: "resolved",
            revision: Math.max(0, revision + shift),
          })
        )
      ),
    Confirm: Effect.fnUntraced(function* confirm({ undoForMs }) {
      if (sentAnswer) {
        evidence.admittedAt.add(revision);
      }

      if (phase === "Submitting") {
        yield* host.submits.settle(
          Effect.succeed(receiptFor(intent, revision, undoForMs))
        );
      } else if (phase === "Undoing") {
        yield* host.undos.settle(Effect.succeed({ revision: revision + 1 }));
      }
    }),
    Conflict: Effect.fnUntraced(function* conflict({ verdict }) {
      const error = new DecisionConflict({
        record: answered(verdict, revision),
      });

      if (phase === "Submitting") {
        evidence.recordedAt.set(revision, verdict);
        yield* host.submits.settle(Effect.fail(error));
      } else if (phase === "Undoing") {
        yield* host.undos.settle(Effect.fail(error));
      }
    }),
    Defer: () => host.send(submit(later)),
    Edit: () => host.send(submit(edit)),
    Lose: Effect.fnUntraced(function* lose({ how }) {
      if (sentAnswer) {
        evidence.uncertainAt.add(revision);
      }

      if (how === "silence") {
        yield* host.advance(policy.submitTimeoutMs);
      } else if (phase === "Submitting") {
        yield* host.submits.settle(lost[how]);
      } else if (phase === "Undoing") {
        yield* host.undos.settle(lost[how]);
      }
    }),
    Observe: Effect.fnUntraced(function* observe({ shift, verdict }) {
      const at = Math.max(0, revision + shift);

      const counts = at > revision || (at === revision && phase !== "Undoing");

      if (verdict !== null && counts) {
        evidence.recordedAt.set(at, verdict);
      }

      yield* host.send(
        observed(verdict === null ? opened(at) : answered(verdict, at))
      );
    }),
    Postpone: ({ shift }) =>
      host.send(
        observed(
          DecisionRecord.cases.Deferred.make({
            revision: Math.max(0, revision + shift),
            until: null,
          })
        )
      ),
    Press: ({ event }) => host.send({ type: event }),
    Refuse: Effect.fnUntraced(function* refuse({ how }) {
      if (phase === "Submitting") {
        yield* host.submits.settle(
          Effect.fail(how === "offline" ? offline : refused)
        );
      } else if (phase === "Undoing") {
        yield* host.undos.settle(
          Effect.fail(
            how === "offline" ? offline : new UndoTooLate({ revision })
          )
        );
      }
    }),
    Wait: ({ ms }) => host.advance(ms),
    Work: Effect.fnUntraced(function* work({ sequence, shift, stage }) {
      const at = Math.max(0, revision + shift);

      if (at >= revision) {
        evidence.sequenceAt.set(
          at,
          Math.max(sequence, evidence.sequenceAt.get(at) ?? 0)
        );
      }

      if (at > revision || (at === revision && phase !== "Undoing")) {
        evidence.recordedAt.set(at, "approve");
      }

      yield* host.send(
        observed(
          DecisionRecord.cases.Answered.make({
            ...answered("approve", at),
            progress: { sequence, stage },
          })
        )
      );
    }),
  });
});

it.effect.prop(
  "keeps every promise across generated histories",
  { history: commands, replaySafe: Schema.Boolean },
  ({ history, replaySafe }) =>
    Effect.gen(function* histories() {
      const host = yield* openScriptedHost({
        decision,
        policy: { ...policy, replaySafe },
      });

      const evidence = noEvidence();

      for (const command of history) {
        const before = host.view();
        const sentBefore = host.sentKeys.length;
        const uncertain = evidence.uncertainAt.has(before.decision.revision);
        yield* reply(host, evidence, before._tag, command);
        const after = host.view();
        const { revision } = after.decision;

        expect(revision).toBeGreaterThanOrEqual(before.decision.revision);

        const sent = host.sentKeys.slice(sentBefore);
        expect(sent.length).toBeLessThanOrEqual(1);

        for (const key of sent) {
          expect(
            ["a", "d", "e", "u"].map(
              (operation) =>
                `${decision.id}:r${before.decision.revision}:${operation}`
            )
          ).toContain(key);

          if (key.endsWith(":a") && !replaySafe) {
            expect(uncertain).toBe(false);
          }
        }

        if (holdsReceipt(after)) {
          expect(
            evidence.admittedAt.has(revision) ||
              evidence.recordedAt.has(revision)
          ).toBe(true);

          expect(after.progress?.sequence).toBe(
            evidence.sequenceAt.get(revision)
          );

          if (after.settlement === "recorded") {
            expect(after.answer.values.verdict).toBe(
              evidence.recordedAt.get(revision)
            );
          }
        }

        if (
          DecisionView.guards.Failed(after) &&
          evidence.uncertainAt.has(revision)
        ) {
          expect(
            after.failure.effect === "unknown" ||
              !isAnswer(host.context().intent)
          ).toBe(true);
        }
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 300 } }
);

it.effect.prop(
  "offers exactly the actions the machine accepts",
  { history: commands, replaySafe: Schema.Boolean },
  ({ history, replaySafe }) =>
    Effect.gen(function* offered() {
      const input = { decision, policy: { ...policy, replaySafe } };

      const host = yield* openScriptedHost(input);

      for (const command of history) {
        yield* reply(host, noEvidence(), host.view()._tag, command);
      }

      const context = host.context();
      const { actions, _tag: phase } = host.view();

      for (const [action, event] of Object.entries(offers)) {
        const probe = yield* openScriptedHost(input);

        for (const command of history) {
          yield* reply(probe, noEvidence(), probe.view()._tag, command);
        }

        expect(probe.view()._tag).toBe(phase);
        expect(probe.context()).toEqual(context);
        yield* probe.send(event);
        const moved = probe.view()._tag !== phase;
        expect({ action, moved }).toEqual({
          action,
          moved: actions.some((offer) => offer === action),
        });
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 100 } }
);

it.prop(
  "distinct questions, revisions and operations never share a key",
  {
    left: Schema.Tuple([
      Schema.String.check(Schema.isPattern(/^[a-c:r0-2]{1,6}$/u)),
      Schema.Int.check(Schema.isBetween({ maximum: 22, minimum: 0 })),
      Schema.Literals(["a", "d", "e", "u"]),
    ]),
    right: Schema.Tuple([
      Schema.String.check(Schema.isPattern(/^[a-c:r0-2]{1,6}$/u)),
      Schema.Int.check(Schema.isBetween({ maximum: 22, minimum: 0 })),
      Schema.Literals(["a", "d", "e", "u"]),
    ]),
  },
  ({ left, right }) => {
    expect(submissionKey(...left) === submissionKey(...right)).toBe(
      JSON.stringify(left) === JSON.stringify(right)
    );
  }
);

const invocationOf = (state: "checking" | "submitting" | "undoing") => {
  const id = decisionMachine.states[state]?.invoke[0]?.id;

  if (id === undefined) {
    throw new Error(`${state} must invoke its work`);
  }

  return id;
};

const walkEvents = [
  submit(answer("approve")),
  submit(later),
  submit(edit),
  observed(answered("approve")),
  observed(
    DecisionRecord.cases.Closed.make({ reason: "resolved", revision: 0 })
  ),
  { type: "UNDO" },
  {
    actorId: invocationOf("submitting"),
    output: Exit.succeed(admitted(5000)),
    type: "xstate.done.actor",
  },
  {
    actorId: invocationOf("submitting"),
    output: Exit.succeed(
      SubmitReceipt.cases.Deferred.make({ revision: 0, until: null })
    ),
    type: "xstate.done.actor",
  },
  {
    actorId: invocationOf("submitting"),
    output: Exit.succeed(SubmitReceipt.cases.Drafted.make({})),
    type: "xstate.done.actor",
  },
] as const;

const phaseOf = Match.type<string>().pipe(
  Match.when("accepted", () => "Accepted"),
  Match.when("closed", () => "Closed"),
  Match.when("deferred", () => "Deferred"),
  Match.when("edited", () => "Edited"),
  Match.when("failed", () => "Failed"),
  Match.when("idle", () => "Idle"),
  Match.when("submitting", () => "Submitting"),
  Match.when("undoing", () => "Undoing"),
  Match.orElse((value) => value)
);

it("a bounded graph walk reaches every settled state, an unexpected receipt included, and replays to the same view", () => {
  const paths = getShortestPaths(decisionMachine, {
    events: [...walkEvents],
    input: { decision, policy },
    limit: 2000,
    stopWhen: ({ value }) => value === "closed",
  });

  const reached = new Set(paths.map(({ state }) => state.value));

  expect([...reached].toSorted()).toEqual([
    "accepted",
    "closed",
    "deferred",
    "edited",
    "failed",
    "idle",
    "submitting",
    "undoing",
  ]);

  for (const { state, steps } of paths) {
    const [replayed] = getPathsFromEvents(
      decisionMachine,
      steps.slice(1).map(({ event }) => event),
      { input: { decision, policy }, limit: 100 }
    );

    expect(replayed?.state.value).toBe(state.value);
    expect(viewOf(state)._tag).toBe(phaseOf(state.value));
    expect(viewOf(state).decision.revision).toBe(0);
  }
});
