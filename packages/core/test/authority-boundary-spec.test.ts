import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Approval,
  AuthorizationDenied,
  Authorize,
  defineContract,
  implement,
} from "@rat-stack/capability";
import {
  makeBarrier,
  replayTrace,
  SpecChecker,
  spockLayer,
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
  Result,
  Schema,
  SynchronizedRef,
} from "effect";

const approvalCases = [
  ["NoExecutionAfterRevocation", "no_execution_after_revocation", "forbidden"],
  ["NoExecutionAfterDowngrade", "no_execution_after_downgrade", "forbidden"],
  ["UnknownFailsClosed", "unknown_fails_closed", "unknown-fail-closed"],
] as const;

type AuthorityModule = "AuthorityBoundary" | "AuthorityBoundaryApproval";

type ApprovalInvariant = (typeof approvalCases)[number][0];

const weaker = [
  ["StaleRevocation", "no_stale_revocation_execution"],
  ["RoleDowngradeWidens", "role_downgrade_never_widens"],
  ["UnknownAllows", "unknown_fails_closed"],
  ["InvokeEditsPolicy", "no_invoke_policy_escalation"],
  ["SurfaceBypass", "surface_equivalence"],
] as const;

const flips = [
  {
    guard: "phase: Denied,",
    invariant: "deny_zero_executions",
    seeded: "phase: Denied, executions: self.executions + 1,",
  },
  {
    guard: "if BUG == StaleRevocation",
    invariant: "no_stale_revocation_execution",
    seeded: "if true",
  },
  {
    guard: "if BUG == RoleDowngradeWidens",
    invariant: "role_downgrade_never_widens",
    seeded: "if true",
  },
  {
    guard: "self.lookup == Known || BUG == UnknownAllows",
    invariant: "unknown_fails_closed",
    seeded: "true",
  },
  {
    guard: "via == LocalJwt ||",
    invariant: "no_invoke_policy_escalation",
    seeded: "via == LocalJwt || via == SessionCookie ||",
  },
  {
    guard: "if self.allow_on(self.surface)",
    invariant: "surface_equivalence",
    seeded: "if self.surface == Http || self.allow_on(self.surface)",
  },
] as const;

type Model = "safe" | (typeof weaker)[number][0] | ApprovalInvariant;

const check = Effect.fnUntraced(function* check(
  model: Model,
  module: AuthorityModule = "AuthorityBoundary",
  flip?: (typeof flips)[number]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const source = yield* module === "AuthorityBoundary"
    ? fs.readFileString(
        path.resolve(import.meta.dirname, "../spec/AuthorityBoundary.spock")
      )
    : fs.readFileString(
        path.resolve(
          import.meta.dirname,
          "../spec/AuthorityBoundaryApproval.spock"
        )
      );

  const budget = "20 seconds";

  if (flip) {
    expect(source.split(flip.guard)).toHaveLength(2);

    const spec = `${source.replace(flip.guard, flip.seeded)}
model mutation { ..safe; invariants = [State::${flip.invariant}]; }`;

    return yield* SpecChecker.use((checker) =>
      checker.check({ budget, model: "mutation", module, spec })
    );
  }

  return yield* SpecChecker.use((checker) =>
    checker.check({ budget, model, module, spec: source })
  );
});

const counterexample = Effect.fnUntraced(function* counterexample(
  model: Model,
  invariant: string,
  module: AuthorityModule = "AuthorityBoundary",
  flip?: (typeof flips)[number]
) {
  const result = yield* check(model, module, flip);
  expect(result).toMatchObject({
    kind: "counterexample",
    kindDetail: "invariant",
    violated: `State::${invariant}`,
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
    role: "Member",
    tokenEpoch: 0,
    tokenRole: "Member",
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
    role: "Collaborator",
  }));

  const execute = Effect.fnUntraced(function* execute(
    cached: Effect.Success<typeof read>,
    checkRequest: Effect.Effect<void>,
    commit: Effect.Effect<void>
  ) {
    yield* checkRequest;
    const allowed = cached.grantActive && cached.role === "Member";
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
    current.tokenRole === "Member"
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
  executions: Number(state.executions),
  grantActive: state.grant_active === "true",
  grantRevision: Number(state.grant_revision),
  revocationEpoch: Number(state.revocation_epoch),
  role: state.role,
  tokenEpoch: Number(state.token_epoch),
  tokenRole: state.token_role,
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
        "State::start_request",
        () =>
          start.release.pipe(
            Effect.andThen(
              revoking ? checked.awaitArrival : commit.awaitArrival
            )
          ),
      ],
      [
        "State::check_request",
        () => checked.release.pipe(Effect.andThen(commit.awaitArrival)),
      ],
      [
        revoking ? "State::revoke_peer_grant" : "State::downgrade_role",
        () => change.release.pipe(Effect.andThen(Fiber.join(owner))),
      ],
      [
        revoking ? "State::authorize_and_execute" : "State::refresh_token",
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
  const request = trace.find((step) => step.action === "State::start_request");
  expect(request?.state.op).toBe('"WritePost"');
  expect(['"FederatedJwt"', '"Oauth"']).toContain(request?.state.via);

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
        tokenRole: '"Collaborator"',
      },
      expected: {
        executions: 0,
        tokenEpoch: 1,
        tokenRole: '"Member"',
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

const postContract = defineContract("post", {
  authorization: { action: "write-post", policyClass: "invoke" },
  description: "Write a member post",
  failure: Schema.Never,
  input: Schema.Struct({}),
  needsApproval: true,
  output: Schema.Void,
});

const startApproval = Effect.fnUntraced(function* startApproval(
  guarded: boolean,
  verdict: AuthorizationDenied["verdict"]
) {
  const active = yield* Ref.make(true);
  const member = yield* Ref.make(true);
  const known = yield* Ref.make(true);
  const executions = yield* Ref.make(0);
  const write = Ref.update(executions, (count) => count + 1);
  const pending = yield* makeBarrier();
  const granted = yield* makeBarrier();

  const policy = Authorize.of({
    authorize: Effect.fnUntraced(function* authorize({ capabilityName }) {
      if (!(yield* Ref.get(known))) {
        return yield* AuthorizationDenied.refusal(
          capabilityName,
          "unknown-fail-closed"
        );
      }

      if (!(yield* Ref.get(active)) || !(yield* Ref.get(member))) {
        return yield* AuthorizationDenied.refusal(capabilityName, "forbidden");
      }

      return yield* Effect.void;
    }),
  });

  const approval = Approval.of({
    approve: Effect.fnUntraced(function* approve() {
      yield* pending.arrive;
      yield* granted.arrive;
    }),
  });

  const post = implement(postContract, () => write);

  const control = Effect.gen(function* checkOnlyBeforeApproval() {
    yield* policy.authorize({
      ...postContract.authorization,
      capabilityName: postContract.name,
      input: {},
      surface: "session",
    });
    yield* approval.approve(postContract.name, {});
    yield* write;
  });

  const request = yield* (guarded ? post.handler({}) : control).pipe(
    Effect.provideService(Authorize, policy),
    Effect.provideService(Approval, approval),
    Effect.result,
    Effect.forkScoped
  );

  const finish = Effect.gen(function* finish() {
    yield* granted.release;
    const result = yield* Fiber.join(request);

    expect(Result.isFailure(result)).toBe(guarded);

    if (Result.isFailure(result)) {
      expect(result.failure).toBeInstanceOf(AuthorizationDenied);
      expect(result.failure).toMatchObject({ capabilityName: "post", verdict });
    }
  });

  const observe = Effect.gen(function* observe() {
    return {
      active: yield* Ref.get(active),
      executions: yield* Ref.get(executions),
      known: yield* Ref.get(known),
      member: yield* Ref.get(member),
    };
  });

  const driver: TraceDriver<Effect.Success<typeof observe>> = {
    actions: new Map([
      ["State::authorize_request", () => pending.awaitArrival],
      ["State::revoke_peer_grant", () => Ref.set(active, false)],
      ["State::downgrade_role", () => Ref.set(member, false)],
      ["State::lookup_unavailable", () => Ref.set(known, false)],
      [
        "State::grant_approval",
        () => pending.release.pipe(Effect.andThen(granted.awaitArrival)),
      ],
      ["State::authorize_and_execute", () => finish],
    ]),
    observe,
    project: ({ state }) => ({
      active: state.grant_active === "true",
      executions: state.phase === '"Executed"' ? 1 : 0,
      known: state.lookup === '"Known"',
      member: state.role === '"Member"',
    }),
  };

  return driver;
});

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("authority boundary", (test) => {
  test.effect("checks every decision at the modeled bounds", () =>
    Effect.gen(function* safety() {
      expect(yield* check("safe")).toEqual({
        kind: "checked",
        distinct: 12_968,
        generated: 23_336,
        depth: 9,
      });
    })
  );

  test.effect("checks authority across the approval wait", () =>
    Effect.gen(function* approvalSafety() {
      expect(yield* check("safe", "AuthorityBoundaryApproval")).toEqual({
        kind: "checked",
        distinct: 32,
        generated: 44,
        depth: 6,
      });
    })
  );

  for (const [model, invariant, verdict] of approvalCases) {
    test.effect(`rechecking after approval enforces ${invariant}`, () =>
      Effect.gen(function* replayApproval() {
        const trace = yield* counterexample(
          model,
          invariant,
          "AuthorityBoundaryApproval"
        );

        const weak = yield* startApproval(false, verdict);
        yield* replayTrace(trace, weak);
        expect((yield* weak.observe).executions).toBe(1);

        const strong = yield* startApproval(true, verdict);
        const divergence = yield* replayTrace(trace, strong).pipe(Effect.flip);
        expect(divergence).toBeInstanceOf(TraceDivergence);
        expect(divergence).toMatchObject({
          index: trace.length - 1,
          actual: { executions: 0 },
          expected: { executions: 1 },
        });
      })
    );
  }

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
      Effect.asVoid(
        counterexample("safe", flip.invariant, "AuthorityBoundary", flip)
      )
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
