import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  makeBarrier,
  onlyInvariant,
  replayTrace,
  SpecChecker,
  tlaTsLayer,
  TraceDivergence,
} from "@rat-stack/spec";
import type { Counterexample, TraceDriver, TraceStep } from "@rat-stack/spec";
import {
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Ref,
  SynchronizedRef,
} from "effect";

const module = "AuthorityBoundary";

const weaker = [
  ["StaleRevocation", "NoStaleRevocationExecution"],
  ["RoleDowngradeWidens", "RoleDowngradeNeverWidens"],
  ["UnknownAllows", "UnknownFailsClosed"],
  ["InvokeEditsPolicy", "NoInvokePolicyEscalation"],
  ["SurfaceBypass", "SurfaceEquivalence"],
] as const;

const flips = [
  {
    guard: "handlerExecutions' = handlerExecutions\n",
    invariant: "DenyZeroExecutions",
    seeded: "handlerExecutions' = handlerExecutions + 1\n",
  },
  {
    guard: "IF EnforceRevocationCheck",
    invariant: "NoStaleRevocationExecution",
    seeded: "IF FALSE",
  },
  {
    guard: "IF RefreshNarrows THEN role ELSE tokenRole",
    invariant: "RoleDowngradeNeverWidens",
    seeded: "tokenRole",
  },
  {
    guard: 'status = "known" \\/ ~FailClosedOnUnknown',
    invariant: "UnknownFailsClosed",
    seeded: "TRUE",
  },
  {
    guard: 'IF v = "local-jwt" THEN Actions',
    invariant: "NoInvokePolicyEscalation",
    seeded: 'IF v \\in {"local-jwt", "session"} THEN Actions',
  },
  {
    guard: "IF AllowOn(reqSurface)",
    invariant: "SurfaceEquivalence",
    seeded: 'IF reqSurface = "http" \\/ AllowOn(reqSurface)',
  },
] as const;

const check = Effect.fnUntraced(function* check(
  suffix: "" | (typeof weaker)[number][0],
  flip?: (typeof flips)[number]
) {
  const checker = yield* SpecChecker;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const base = path.resolve(import.meta.dirname, "../spec", module);
  const cfg = yield* fs.readFileString(`${base}${suffix}.cfg`);
  const spec = yield* fs.readFileString(`${base}.tla`);
  const budget = "20 seconds";

  if (!flip) {
    return yield* checker.check({ budget, cfg, module, spec });
  }

  expect(cfg.split("\n").map((line) => line.trim())).toContain(flip.invariant);
  expect(spec.split(flip.guard)).toHaveLength(2);
  const single = yield* Effect.fromOption(onlyInvariant(cfg, flip.invariant));

  return yield* checker.check({
    budget,
    cfg: single,
    module,
    spec: spec.replace(flip.guard, flip.seeded),
  });
});

const counterexample = Effect.fnUntraced(function* counterexample(
  suffix: "" | (typeof weaker)[number][0],
  invariant: string,
  flip?: (typeof flips)[number]
) {
  const result = yield* check(suffix, flip);
  expect(result).toMatchObject({
    kind: "counterexample",
    kindDetail: "invariant-violation",
    violated: invariant,
  });

  if (result.kind !== "counterexample") {
    return yield* Effect.die(result);
  }

  expect(result.trace.length).toBeGreaterThan(0);

  return result.trace;
});

const makeAuthority = Effect.fnUntraced(function* makeAuthority(
  guarded: boolean
) {
  const store = yield* SynchronizedRef.make({
    grantActive: true,
    grantRevision: 0,
    revocationEpoch: 0,
    role: "internal-member",
    tokenEpoch: 0,
    tokenRole: "internal-member",
  });

  const read = SynchronizedRef.get(store);
  const executions = yield* Ref.make(0);
  const writePost = Ref.update(executions, (count) => count + 1);

  const revoke = SynchronizedRef.update(store, (current) => ({
    ...current,
    grantActive: false,
    grantRevision: current.grantRevision + 1,
  }));

  const downgrade = SynchronizedRef.update(store, (current) => ({
    ...current,
    revocationEpoch: current.revocationEpoch + 1,
    role: "external-collaborator",
  }));

  const execute = Effect.fnUntraced(function* execute(
    cached: Effect.Success<typeof read>,
    checkRequest: Effect.Effect<void>,
    commit: Effect.Effect<void>
  ) {
    yield* checkRequest;
    const allowed = cached.grantActive && cached.role === "internal-member";
    yield* commit;
    yield* SynchronizedRef.updateEffect(store, (current) => {
      const fresh =
        current.grantRevision === cached.grantRevision &&
        current.revocationEpoch === cached.revocationEpoch &&
        current.role === cached.role &&
        current.grantActive;

      return allowed && (!guarded || fresh)
        ? Effect.as(writePost, current)
        : Effect.succeed(current);
    });
  });

  const refresh = Effect.fnUntraced(function* refresh(
    cached: Effect.Success<typeof read>,
    commit: Effect.Effect<void>
  ) {
    yield* commit;
    yield* SynchronizedRef.update(store, (current) => ({
      ...current,
      tokenEpoch: current.revocationEpoch,
      tokenRole: guarded ? current.role : cached.tokenRole,
    }));
  });

  const probeToken = SynchronizedRef.updateEffect(store, (current) =>
    current.grantActive &&
    current.tokenEpoch === current.revocationEpoch &&
    current.tokenRole === "internal-member"
      ? Effect.as(writePost, current)
      : Effect.succeed(current)
  );

  const observe = Effect.gen(function* observe() {
    const current = yield* read;

    return {
      executions: yield* Ref.get(executions),
      grantActive: current.grantActive,
      grantRevision: current.grantRevision,
      revocationEpoch: current.revocationEpoch,
      role: JSON.stringify(current.role),
      tokenEpoch: current.tokenEpoch,
      tokenRole: JSON.stringify(current.tokenRole),
    };
  });

  return { downgrade, execute, observe, probeToken, read, refresh, revoke };
});

const project = ({ state }: TraceStep) => ({
  executions: Number(state.handlerExecutions),
  grantActive: state.grantActive === "TRUE",
  grantRevision: Number(state.grantRevision),
  revocationEpoch: Number(state.revocationEpoch),
  role: state.role,
  tokenEpoch: Number(state.tokenEpoch),
  tokenRole: state.tokenRole,
});

type Race = "StaleRevocation" | "RoleDowngradeWidens";

const startRace = Effect.fnUntraced(function* startRace(
  race: Race,
  guarded: boolean
) {
  const authority = yield* makeAuthority(guarded);
  const start = yield* makeBarrier();
  const checked = yield* makeBarrier();
  const commit = yield* makeBarrier();
  const change = yield* makeBarrier();
  const revoking = race === "StaleRevocation";

  const request = yield* Effect.forkScoped(
    Effect.gen(function* request() {
      yield* start.arrive;
      const cached = yield* authority.read;

      return yield* revoking
        ? authority.execute(cached, checked.arrive, commit.arrive)
        : authority.refresh(cached, commit.arrive);
    })
  );

  const owner = yield* Effect.forkScoped(
    change.arrive.pipe(
      Effect.andThen(revoking ? authority.revoke : authority.downgrade)
    )
  );

  const driver: TraceDriver<ReturnType<typeof project>> = {
    actions: new Map([
      [
        "StartRequest",
        () =>
          start.release.pipe(
            Effect.andThen(
              revoking ? checked.awaitArrival : commit.awaitArrival
            )
          ),
      ],
      [
        "CheckRequest",
        () => checked.release.pipe(Effect.andThen(commit.awaitArrival)),
      ],
      [
        revoking ? "RevokePeerGrant" : "DowngradeRole",
        () => change.release.pipe(Effect.andThen(Fiber.join(owner))),
      ],
      [
        revoking ? "AuthorizeAndExecute" : "RefreshToken",
        () => commit.release.pipe(Effect.andThen(Fiber.join(request))),
      ],
    ]),
    observe: authority.observe,
    project,
  };

  return { driver, probeToken: authority.probeToken };
});

const replayRace = Effect.fnUntraced(function* replayRace(
  race: Race,
  trace: Counterexample["trace"]
) {
  const request = trace.find((step) => step.action === "StartRequest");
  expect(request?.state.reqAction).toBe('"write-post"');
  expect(['"federated-jwt"', '"oauth"']).toContain(request?.state.reqVia);

  const weak = yield* startRace(race, false);
  yield* replayTrace(trace, weak.driver);
  const strong = yield* startRace(race, true);

  const divergence = yield* replayTrace(trace, strong.driver).pipe(
    Effect.catchTag("TraceDivergence", Effect.succeed)
  );

  expect(divergence, `Guarded replay reproduced ${race}`).toBeInstanceOf(
    TraceDivergence
  );
  expect(divergence).toMatchObject({ index: trace.length - 1 });

  if (race === "RoleDowngradeWidens") {
    expect(divergence).toMatchObject({
      actual: {
        executions: 0,
        tokenEpoch: 1,
        tokenRole: '"external-collaborator"',
      },
      expected: {
        executions: 0,
        tokenEpoch: 1,
        tokenRole: '"internal-member"',
      },
    });
    yield* weak.probeToken;
    yield* strong.probeToken;
  } else {
    expect(divergence).toMatchObject({
      actual: { executions: 0, grantActive: false, grantRevision: 1 },
      expected: { executions: 1, grantActive: false, grantRevision: 1 },
    });
  }

  expect((yield* weak.driver.observe).executions).toBe(1);
  expect((yield* strong.driver.observe).executions).toBe(0);
});

it.layer(Layer.merge(NodeServices.layer, tlaTsLayer), {
  excludeTestServices: true,
})("authority boundary", (test) => {
  test.effect("checks every decision at the modeled bounds", () =>
    Effect.gen(function* safety() {
      const outcome = yield* check("");
      expect(outcome).toMatchObject({ kind: "checked" });
      expect(
        outcome.kind === "checked" && outcome.distinct
      ).toBeGreaterThanOrEqual(12_968);
    })
  );

  for (const [suffix, invariant] of weaker) {
    test.effect(`${suffix} violates ${invariant}`, () =>
      Effect.gen(function* weakened() {
        const trace = yield* counterexample(suffix, invariant);

        if (suffix === "StaleRevocation" || suffix === "RoleDowngradeWidens") {
          yield* replayRace(suffix, trace);
        }
      })
    );
  }

  for (const flip of flips) {
    test.effect(`${flip.invariant} alone catches the changed guard`, () =>
      Effect.asVoid(counterexample("", flip.invariant, flip))
    );
  }
});

it.effect("an unchanged grant still admits a member write", () =>
  Effect.gen(function* allowedWrite() {
    const authority = yield* makeAuthority(true);
    const cached = yield* authority.read;
    yield* authority.execute(cached, Effect.void, Effect.void);
    expect((yield* authority.observe).executions).toBe(1);
  })
);

it.effect(
  "refresh keeps a member's write permission when the role is unchanged",
  () =>
    Effect.gen(function* allowedRefresh() {
      const authority = yield* makeAuthority(true);
      const cached = yield* authority.read;
      yield* authority.refresh(cached, Effect.void);
      yield* authority.probeToken;
      expect((yield* authority.observe).executions).toBe(1);
    })
);
