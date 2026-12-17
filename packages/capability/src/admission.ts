import { watchActor } from "@rat-stack/capability/actor-watch";
import { createEffectActor, sendAndAwait, setupEffect } from "@xstate/effect";
import { Clock, Effect, Option, Ref, Schema } from "effect";
import { types } from "xstate";
import type { EventFromLogic } from "xstate";

import type { AdmissionPort, Attempt, RunExit } from "./admission-port.js";
import { ExecuteError } from "./execute-error.js";

export {
  CodeModeAdmission,
  withAdmission,
  type AdmissionPort,
  type Attempt,
  type RunExit,
} from "./admission-port.js";

const policy = Schema.Struct({
  callerLimit: Schema.Int.check(Schema.isGreaterThan(0)),
  totalLimit: Schema.Int.check(Schema.isGreaterThan(0)),
  intervalMs: Schema.Int.check(Schema.isGreaterThan(0)),
  repeats: Schema.Int.check(Schema.isGreaterThan(0)),
  repeatMs: Schema.Int.check(Schema.isGreaterThan(0)),
});

export const defaultWindow = {
  callerLimit: 6,
  totalLimit: 300,
  intervalMs: 60_000,
  repeats: 3,
  repeatMs: 5000,
};

interface Stamp extends Attempt {
  readonly at: number;
}

interface Refusal {
  readonly kind: "LoopDetected" | "RateLimited";
  readonly retryAfterMs: number;
  readonly scope: "caller" | "isolate" | "repeat";
}

const emptyCounts = {
  completed: 0,
  failed: 0,
  timedOut: 0,
  interrupted: 0,
  hostLoss: 0,
};

interface WindowState {
  readonly counts?: Readonly<Record<RunExit, number>>;
  readonly recent: readonly Stamp[];
  readonly active: readonly number[];
  readonly starts: number;
  readonly finishes: number;
  readonly refusal: Refusal | null;
  readonly mismatch: boolean;
}

const waitForSlot = (
  stamps: readonly Stamp[],
  limit: number,
  duration: number,
  now: number
) => {
  const first = stamps[stamps.length - limit];

  return first === undefined ? 0 : Math.max(0, first.at + duration - now);
};

const checkWindow = (
  context: WindowState,
  attempt: Stamp,
  limits: typeof policy.Type
): WindowState => {
  const now = Math.max(attempt.at, context.recent.at(-1)?.at ?? attempt.at);

  const recent = context.recent.filter(
    (item) => item.at + Math.max(limits.intervalMs, limits.repeatMs) > now
  );

  const caller = recent.filter((item) => item.caller === attempt.caller);

  const duplicates = caller.filter(
    (item) =>
      item.codeDigest === attempt.codeDigest &&
      item.inputDigest === attempt.inputDigest
  );

  const repeat = waitForSlot(duplicates, limits.repeats, limits.repeatMs, now);

  const personal = waitForSlot(
    caller,
    limits.callerLimit,
    limits.intervalMs,
    now
  );

  const total = waitForSlot(recent, limits.totalLimit, limits.intervalMs, now);
  const retryAfterMs = Math.max(repeat, personal, total);

  if (retryAfterMs > 0) {
    const scope = personal === retryAfterMs ? "caller" : "isolate";

    return {
      ...context,
      refusal:
        repeat > Math.max(personal, total)
          ? { kind: "LoopDetected", scope: "repeat", retryAfterMs }
          : { kind: "RateLimited", scope, retryAfterMs },
    };
  }

  const starts = context.starts + 1;

  return {
    ...context,
    starts,
    active: [...context.active, starts],
    recent: [...recent, { ...attempt, at: now }],
    refusal: null,
  };
};

const decodePolicy = Schema.decodeSync(policy);

export const admissionMachine = (
  settings: Partial<typeof policy.Type> = {}
) => {
  const limits = decodePolicy({ ...defaultWindow, ...settings });

  if (limits.repeatMs > limits.intervalMs) {
    throw new RangeError(
      "Invalid repeat window. It must fit within the admission interval. Fix: reduce `repeatMs`."
    );
  }

  return setupEffect({
    schemas: {
      input: types<WindowState>(),
      context: types<WindowState>(),
      events: {
        request: types<{ attempt: Stamp }>(),
        finish: types<{ ticket: number; outcome: RunExit }>(),
      },
    },
  }).createMachine({
    initial: "idle",
    context: ({ input }) => input,
    on: {
      request: ({ context, event }) => {
        const next = checkWindow(context, event.attempt, limits);

        return {
          target: next.refusal === null ? ".admitted" : ".refused",
          context: next,
        };
      },
      finish: ({ context, event }) => {
        if (!context.active.includes(event.ticket)) {
          return { target: ".alarm", context: { ...context, mismatch: true } };
        }

        const active = context.active.filter((id) => id !== event.ticket);
        const counts = context.counts ?? emptyCounts;

        return {
          target: active.length === 0 ? ".idle" : ".admitted",
          context: {
            ...context,
            active,
            finishes: context.finishes + 1,
            counts: { ...counts, [event.outcome]: counts[event.outcome] + 1 },
            refusal: null,
          },
        };
      },
    },
    states: { idle: {}, admitted: {}, refused: {}, alarm: {} },
  });
};

const refused = ({ kind, retryAfterMs, scope }: Refusal) =>
  new ExecuteError({
    kind,
    retryAfterMs,
    scope,
    message:
      kind === "LoopDetected"
        ? "This program and input repeated too quickly. The repeat window is full. Fix: change the request or wait for `retryAfterMs`."
        : "Too many programs started in this window. The execution allowance is full. Fix: wait for `retryAfterMs` before calling execute again.",
    logs: [],
    toolCalls: [],
    truncated: false,
    retry: { started: "no", safe: kind === "RateLimited" },
  });

const balanceOf = ({
  starts,
  finishes,
  active,
  mismatch,
  counts = emptyCounts,
}: WindowState) => ({
  ...counts,
  starts,
  finishes,
  active: active.length,
  mismatch:
    mismatch ||
    starts - finishes !== active.length ||
    finishes !== Object.values(counts).reduce((sum, n) => sum + n, 0),
});

const alarm = (state: ReturnType<typeof balanceOf>) =>
  Effect.logError("Code mode admission balance mismatch", state);

export const openAdmissionWindow = Effect.fn("CodeMode.openAdmissionWindow")(
  function* open(settings: Partial<typeof policy.Type> = {}) {
    const machine = admissionMachine(settings);

    const cells = yield* Ref.make<WindowState>({
      active: [],
      finishes: 0,
      mismatch: false,
      recent: [],
      refusal: null,
      starts: 0,
    });

    const refusals = yield* Ref.make(0);

    const balance = Effect.gen(function* balanceSnapshot() {
      const state = yield* Ref.get(cells);

      return { ...balanceOf(state), refused: yield* Ref.get(refusals) };
    });

    yield* Effect.addFinalizer(() =>
      balance.pipe(
        Effect.flatMap((state) =>
          state.mismatch || state.active !== 0 ? alarm(state) : Effect.void
        )
      )
    );

    const commit = Effect.fnUntraced(
      function* transaction(event: EventFromLogic<typeof machine>) {
        const input = yield* Ref.get(cells);
        const actor = yield* createEffectActor(machine, { input });
        yield* watchActor("codeModeAdmission", actor);

        const { context } = yield* sendAndAwait(actor, event).pipe(
          Effect.orDie
        );

        if (context.refusal !== null) {
          return Option.some(context);
        }

        return yield* Ref.modify(cells, (current) =>
          current === input
            ? [Option.some(context), context]
            : [Option.none<WindowState>(), current]
        );
      },
      Effect.scoped,
      Effect.repeat({ until: Option.isSome }),
      Effect.map(Option.getOrThrow)
    );

    const enter: AdmissionPort["enter"] = Effect.fn("CodeMode.enter")(
      function* enter(request) {
        if (request.caller.trim() === "") {
          yield* Ref.update(refusals, (n) => n + 1);

          return yield* new ExecuteError({
            kind: "PermissionDenied",
            message:
              "Admission refused. The caller key is blank. Fix: configure `caller` before execution.",
            logs: [],
            toolCalls: [],
            truncated: false,
            retry: { started: "no", safe: false },
          });
        }

        const at = yield* Clock.currentTimeMillis;

        const context = yield* commit({
          type: "request",
          attempt: { ...request, at },
        });

        if (context.refusal !== null) {
          yield* Ref.update(refusals, (n) => n + 1);

          return yield* refused(context.refusal);
        }

        const release = (outcome: RunExit) =>
          commit({
            outcome,
            type: "finish",
            ticket: context.starts,
          }).pipe(
            Effect.flatMap((snapshot) => {
              const state = balanceOf(snapshot);

              return state.mismatch ? alarm(state) : Effect.void;
            })
          );

        return { release };
      }
    );

    return { enter, balance };
  }
);
