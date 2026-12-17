import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema, Tracer, Exit, Predicate } from "effect";

import { CodeModeAdmission, openAdmissionWindow } from "../src/admission.js";
import { Approval, ApprovalDenied } from "../src/approval.js";
import { defineContract } from "../src/contract.js";
import { implement } from "../src/implement.js";
import type { Invoke } from "../src/sandbox-port.js";
import { Sandbox, SandboxError } from "../src/sandbox-port.js";
import { toExecuteCapability } from "../src/to-code-mode.js";

const operation = (readOnly: boolean) =>
  implement(
    defineContract("lookup", {
      annotations: { readOnly },
      description: "Test only",
      input: Schema.Struct({ field: Schema.String }),
      output: Schema.String,
      failure: Schema.Never,
    }),
    Effect.fn("Test.lookup")(({ field }) => Effect.succeed(field))
  );

const projection = (readOnly: boolean) =>
  toExecuteCapability([operation(readOnly)], {
    host: {
      caller: "private-subject",
      visible: () => true,
      authorize: () => Effect.succeed("allow"),
    },
    pathFor: (name) => `sample.${name}`,
  }).capability;

it.effect(
  "only a read-only timeout or unavailable sandbox allows replay after admission",
  () =>
    Effect.gen(function* losses() {
      for (const defect of [false, true]) {
        const problem = yield* projection(true)
          .handler({ code: "return 1;" })
          .pipe(
            Effect.provideService(Sandbox, {
              run: Effect.fnUntraced(function* drop(
                _code: string,
                invoke: Invoke
              ) {
                yield* invoke("lookup", { field: "one" });

                if (defect) {
                  return yield* Effect.die("lost");
                }

                return yield* new SandboxError({
                  reason: "protocol",
                  message: "lost",
                  diagnostic: {
                    kind: "HostFailure",
                    message: "lost",
                    tag: "SandboxUnavailable",
                  },
                  logs: [],
                });
              }),
            }),
            Effect.flip
          );

        expect(problem).not.toHaveProperty("retryAfterMs");
        expect(problem).toMatchObject({
          retry: { started: "unknown", safe: false },
        });
      }
    })
);

it.effect("only a decoded, authorized call counts as a write", () =>
  Effect.gen(function* attempts() {
    for (const decision of ["deny", "invalid", "excess", "allow"]) {
      const tool = toExecuteCapability([operation(false)], {
        host: {
          caller: "caller",
          visible: () => true,
          authorize: () =>
            Effect.succeed(decision === "deny" ? "deny" : "allow"),
        },
        pathFor: () => "sample.lookup",
      }).capability;

      const issue = yield* tool.handler({ code: "return 1;" }).pipe(
        Effect.provideService(Sandbox, {
          run: Effect.fnUntraced(function* slow(_code: string, invoke: Invoke) {
            const valid =
              decision === "excess"
                ? { field: "one", extra: 1 }
                : { field: "one" };

            yield* invoke("sample.lookup", decision === "invalid" ? {} : valid);

            return yield* new SandboxError({
              reason: "timeout",
              message: "late",
              logs: [],
            });
          }),
        }),
        Effect.flip
      );

      expect(issue).toMatchObject({
        retry: { started: "yes", safe: decision !== "allow" },
      });
    }
  })
);

it.effect(
  "failed spans identify both a refused call and a refused admission",
  () =>
    Effect.gen(function* refused() {
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const gate = yield* openAdmissionWindow({ callerLimit: 1 });

      const job = projection(true)
        .handler({ code: "return 1;" })
        .pipe(
          Effect.provideService(CodeModeAdmission, gate),
          Effect.provideService(Sandbox, {
            run: Effect.fnUntraced(function* bad(
              _code: string,
              invoke: Invoke
            ) {
              const call = yield* invoke("lookup", {});

              if (call.ok) {
                return yield* Effect.die("accepted");
              }

              return {
                result: null,
                logs: [],
                diagnostic: call.diagnostic ?? null,
              };
            }),
          }),
          Effect.withTracer(tracer),
          Effect.flip
        );

      expect(yield* job).toMatchObject({
        kind: "InvalidToolInput",
        retry: { safe: false },
      });
      expect(yield* job).toMatchObject({
        kind: "RateLimited",
        retry: { safe: true },
      });

      const repeats = yield* openAdmissionWindow({ repeats: 1 });

      const repeated = projection(true)
        .handler({ code: "return 1;" })
        .pipe(
          Effect.provideService(CodeModeAdmission, repeats),
          Effect.provideService(Sandbox, {
            run: () => Effect.succeed({ logs: [], result: 1 }),
          }),
          Effect.withTracer(tracer)
        );

      yield* repeated;
      expect(yield* Effect.flip(repeated)).toMatchObject({
        kind: "LoopDetected",
        retry: { safe: false },
      });

      const denied = toExecuteCapability([operation(false)], {
        host: {
          caller: "private-subject",
          visible: () => true,
          authorize: () => Effect.succeed("deny"),
        },
      }).capability;

      for (const kind of [
        "ParseError",
        "InvalidDataValue",
        "PermissionDenied",
        "TimeoutExceeded",
        "HostFailure",
        "UnknownTool",
      ] as const) {
        const issue = yield* denied
          .handler({
            code: kind === "ParseError" ? " ".repeat(65_537) : "return 1;",
            input:
              kind === "InvalidDataValue"
                ? "Bearer private-credential-123"
                : null,
          })
          .pipe(
            Effect.provideService(Sandbox, {
              run: Effect.fnUntraced(function* simulate(
                _code: string,
                invoke: Invoke
              ) {
                if (kind === "TimeoutExceeded" || kind === "HostFailure") {
                  return yield* new SandboxError({
                    reason: kind === "TimeoutExceeded" ? "timeout" : "protocol",
                    logs: [],
                    message: "lost",
                  });
                }

                const result = yield* invoke(
                  kind === "UnknownTool" ? "private-path" : "lookup",
                  { field: "private-input" }
                );

                if (result.ok) {
                  return yield* Effect.die("unexpected grant");
                }

                return {
                  result: null,
                  logs: [],
                  diagnostic: result.diagnostic ?? null,
                };
              }),
            }),
            Effect.withTracer(tracer),
            Effect.flip
          );

        expect(issue).toMatchObject({ kind });
      }

      const failed = spans.filter(
        (span) =>
          Predicate.isTagged(span.status, "Ended") &&
          Exit.isFailure(span.status.exit)
      );

      const executions = failed.filter(
        (span) => span.name === "CodeMode.execute"
      );

      expect(
        executions.map((span) => [
          span.attributes.get("run.outcome"),
          span.attributes.get("run.started"),
          span.attributes.get("run.retrySafe"),
        ])
      ).toEqual([
        ["InvalidToolInput", "yes", false],
        ["RateLimited", "no", true],
        ["LoopDetected", "no", false],
        ["ParseError", "no", false],
        ["InvalidDataValue", "no", false],
        ["PermissionDenied", "yes", false],
        ["TimeoutExceeded", "yes", true],
        ["HostFailure", "unknown", false],
        ["UnknownTool", "yes", false],
      ]);
      expect(
        failed.filter((span) => span.name === "CodeMode.call")
      ).toHaveLength(3);
      expect(
        failed.filter((span) => span.name === "CodeMode.authorizeCall")
      ).toHaveLength(1);
      expect(
        JSON.stringify(spans.map((span) => [span.name, [...span.attributes]]))
      ).not.toContain("private-");

      const refusedEntries = spans.filter(
        (span) =>
          span.name === "CodeMode.enter" &&
          Predicate.isTagged(span.status, "Ended") &&
          Exit.isFailure(span.status.exit)
      );

      expect(refusedEntries).toHaveLength(2);

      for (const name of [
        "CodeMode.call",
        "CodeMode.execute",
        "CodeMode.enter",
      ]) {
        expect(
          spans.some(
            (span) =>
              span.name === name &&
              Predicate.isTagged(span.status, "Ended") &&
              Exit.isFailure(span.status.exit)
          )
        ).toBe(true);
      }
    })
);

it.effect(
  "the repeat key ignores trivia but preserves automatic semicolon insertion",
  () =>
    Effect.gen(function* normalized() {
      const gate = yield* openAdmissionWindow({ repeats: 1 });
      const task = projection(true);

      const run = (code: string) =>
        task.handler({ code }).pipe(
          Effect.provideService(CodeModeAdmission, gate),
          Effect.provideService(Sandbox, {
            run: () => Effect.succeed({ result: 1, logs: [] }),
          })
        );

      yield* run("return 1");
      expect(yield* Effect.flip(run(" /* comment */ return  1"))).toMatchObject(
        { kind: "LoopDetected" }
      );
      yield* run("return 2");
      yield* run("return\n1");
      expect(yield* Effect.flip(run("return /*\n*/ 1"))).toMatchObject({
        kind: "LoopDetected",
      });
      expect(yield* gate.balance).toMatchObject({
        completed: 3,
        refused: 2,
        active: 0,
        mismatch: false,
      });
    })
);

it.effect("only transient unavailability permits a retry before startup", () =>
  Effect.gen(function* preLoad() {
    for (const tag of ["SandboxUnavailable", "SandboxSetup"]) {
      const issue = yield* projection(true)
        .handler({ code: "return 1;" })
        .pipe(
          Effect.provideService(Sandbox, {
            run: () =>
              Effect.fail(
                new SandboxError({
                  reason: "protocol",
                  message: "not started",
                  logs: [],
                  diagnostic: {
                    kind: "HostFailure",
                    message: "not started",
                    tag,
                  },
                })
              ),
          }),
          Effect.flip
        );

      expect(issue).toMatchObject({
        kind: "HostFailure",
        tag,
        retry: { started: "no", safe: tag === "SandboxUnavailable" },
      });

      if (tag === "SandboxUnavailable") {
        expect(issue).toHaveProperty("retryAfterMs", 30_000);
      } else {
        expect(issue).not.toHaveProperty("retryAfterMs");
      }
    }
  })
);

const program = {
  code: "return 'private-program';",
  input: { field: "private-input" },
};

it.effect(
  "nested calls parent to a single execution span with no raw caller or content in its attributes",
  () =>
    Effect.gen(function* trace() {
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const gate = yield* openAdmissionWindow();

      const result = yield* projection(true)
        .handler(program)
        .pipe(
          Effect.provideService(CodeModeAdmission, gate),
          Effect.provideService(Sandbox, {
            run: Effect.fnUntraced(function* guest(
              _code: string,
              invoke: Invoke
            ) {
              yield* invoke("sample.lookup", { field: "private-argument" });
              yield* invoke("private-unknown", {});

              return { logs: ["private-log"], result: "private-result" };
            }),
          }),
          Effect.withTracer(tracer)
        );

      expect(result.result).toBe("private-result");
      const runs = spans.filter((span) => span.name === "CodeMode.execute");
      expect(runs).toHaveLength(1);
      const [run] = runs;
      expect(run?.attributes.get("run.outcome")).toBe("success");
      expect(run?.attributes.get("run.outputBytes")).toBeGreaterThan(0);
      expect(run?.attributes.get("run.inputBytes")).toBe(
        JSON.stringify(program.input).length
      );
      expect(run?.attributes.get("run.codeDigest")).toMatch(/^[0-9a-f]{64}$/u);
      expect(run?.attributes.get("run.toolCount")).toBe(2);
      const calls = spans.filter((span) => span.name === "CodeMode.call");
      expect(calls.map((span) => span.attributes.get("tool.path"))).toEqual([
        "sample.lookup",
        "unknown",
      ]);
      expect(calls.map((span) => span.attributes.get("tool.outcome"))).toEqual([
        "success",
        "UnknownTool",
      ]);

      expect(
        calls.map(
          ({ status }) =>
            Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
        )
      ).toEqual([false, true]);

      for (const name of ["CodeMode.authorizeCall", "Test.lookup"]) {
        const child = spans.find((span) => span.name === name);
        expect(child && Option.getOrUndefined(child.parent)?.spanId).toBe(
          calls[0]?.spanId
        );
      }

      for (const call of calls) {
        expect(Option.getOrUndefined(call.parent)?.spanId).toBe(run?.spanId);
        expect(call.attributes.get("tool.durationMs")).toBeGreaterThanOrEqual(
          0
        );
      }

      expect(
        JSON.stringify(spans.map((span) => [...span.attributes]))
      ).not.toContain("private-");
    })
);

it.effect(
  "a timeout after a write cannot be retried, even if a read comes first",
  () =>
    Effect.gen(function* retry() {
      for (const readOnly of [true, false]) {
        const failure = yield* toExecuteCapability([operation(readOnly)])
          .capability.handler(program)
          .pipe(
            Effect.provideService(Sandbox, {
              run: Effect.fnUntraced(function* lost(
                _code: string,
                invoke: Invoke
              ) {
                expect(
                  (yield* invoke("$codemode.search", { query: "lookup" })).ok
                ).toBe(true);
                expect((yield* invoke("lookup", { field: "ok" })).ok).toBe(
                  true
                );

                return yield* new SandboxError({
                  logs: [],
                  message: "Timeout",
                  reason: "timeout",
                });
              }),
            }),
            Effect.flip
          );

        expect(failure).toMatchObject({
          kind: "TimeoutExceeded",
          retry: { started: "yes", safe: readOnly },
          toolCalls: ["$codemode.search", "lookup"],
        });
      }
    })
);

it.effect(
  "unknown host loss is not safe to retry, and rejected runs never load a sandbox",
  () =>
    Effect.gen(function* rejected() {
      let loads = 0;
      const policy = yield* openAdmissionWindow({ callerLimit: 1 });

      const run = projection(true)
        .handler(program)
        .pipe(
          Effect.provideService(CodeModeAdmission, policy),
          Effect.provideService(Sandbox, {
            run: () =>
              Effect.suspend(() => {
                loads += 1;

                return Effect.fail(
                  new SandboxError({
                    reason: "protocol",
                    message: "unknown",
                    logs: [],
                  })
                );
              }),
          }),
          Effect.flip
        );

      expect(yield* run).toMatchObject({
        kind: "HostFailure",
        retry: { started: "unknown", safe: false },
      });
      expect(yield* run).toMatchObject({
        kind: "RateLimited",
        retry: { started: "no", safe: true },
      });
      expect(loads).toBe(1);
      expect(yield* policy.balance).toMatchObject({
        starts: 1,
        finishes: 1,
        active: 0,
        hostLoss: 1,
        refused: 1,
        mismatch: false,
      });
    })
);

it.effect("only normalized bounded JSON reaches an adapter", () =>
  Effect.gen(function* data() {
    let deep: Schema.Json = null;

    for (let i = 0; i < 5000; i += 1) {
      deep = [deep];
    }

    const disguised = { value: "one" };
    let calls = 0;
    Object.defineProperty(disguised, "toJSON", {
      value: () => {
        calls += 1;

        return null;
      },
    });

    for (const input of [
      disguised,
      { nested: { constructor: "x" } },
      { ["__proto__"]: 1 },
      { prototype: "x" },
      ["-----BEGIN", "PRIVATE", "KEY-----"].join(" "),
      deep,
    ]) {
      const issue = yield* projection(true)
        .handler({ code: "return input;", input })
        .pipe(
          Effect.provideService(Sandbox, {
            run: () => Effect.die("invalid input reached adapter"),
          }),
          Effect.flip
        );

      expect(issue).toMatchObject({
        kind: "InvalidDataValue",
        retry: { started: "no", safe: false },
      });
    }

    expect(calls).toBe(0);
  })
);

it.effect("an unapproved alias never starts a write", () =>
  Effect.gen(function* unapproved() {
    const write = implement(
      defineContract("save", {
        needsApproval: true,
        description: "Test write.",
        input: Schema.Struct({}),
        failure: Schema.Never,
        output: Schema.String,
      }),
      () => Effect.succeed("saved")
    );

    const { capability } = toExecuteCapability([write], {
      pathFor: () => "desk.save",
    });

    const approvals: string[] = [];

    const issue = yield* capability.handler({ code: "return 1;" }).pipe(
      Effect.provideService(Approval, {
        approve: Effect.fn("Test.approve")(
          (capabilityName: string): Effect.Effect<void, ApprovalDenied> => {
            approvals.push(capabilityName);

            return capabilityName === "execute"
              ? Effect.void
              : Effect.fail(
                  new ApprovalDenied({ capabilityName, reason: "Not granted" })
                );
          }
        ),
      }),
      Effect.provideService(Sandbox, {
        run: Effect.fnUntraced(function* late(_code: string, invoke: Invoke) {
          yield* invoke("desk.save", {});

          return yield* new SandboxError({
            reason: "timeout",
            message: "late",
            logs: [],
          });
        }),
      }),
      Effect.flip
    );

    expect(approvals).toEqual(["execute", "save"]);
    expect(issue).toMatchObject({
      kind: "TimeoutExceeded",
      retry: { started: "yes", safe: true },
    });
  })
);

it.effect("the broker refuses unsafe JSON before decoding a tool call", () =>
  Effect.gen(function* guest() {
    const data = { field: "one" };
    Object.defineProperty(data, "toJSON", { value: () => null });

    const run = yield* projection(true)
      .handler({ code: "return 1;" })
      .pipe(
        Effect.provideService(Sandbox, {
          run: Effect.fnUntraced(function* guestData(
            _code: string,
            invoke: Invoke
          ) {
            const denied = yield* invoke("lookup", data);

            return { result: denied.ok, logs: [], diagnostic: null };
          }),
        })
      );

    expect(run.result).toBe(false);
  })
);

it.effect("accepts exactly 64 JSON containers and 65536 UTF-8 bytes", () =>
  Effect.gen(function* bounds() {
    let nested: Schema.Json = { items: [true, null, 42] };

    for (let i = 2; i < 64; i += 1) {
      nested = [nested];
    }

    const tool = projection(true);

    const run = (input: Schema.Json) =>
      tool.handler({ code: "return input;", input }).pipe(
        Effect.provideService(Sandbox, {
          run: (_body, _invoke, _names, _limits, data) =>
            Effect.succeed({
              result: data ?? null,
              logs: [],
              diagnostic: null,
            }),
        })
      );

    expect((yield* run(nested)).result).toEqual(nested);
    expect(yield* Effect.flip(run([nested]))).toMatchObject({
      kind: "InvalidDataValue",
    });
    const exact = "é".repeat(32_767);
    expect((yield* run(exact)).result).toEqual(exact);
    expect(yield* Effect.flip(run(`${exact}a`))).toMatchObject({
      kind: "InvalidDataValue",
    });
  })
);

it.effect(
  "the adapter receives checked JS and a snapshot, and repeats depend on data not type spelling",
  () =>
    Effect.gen(function* checked() {
      const gate = yield* openAdmissionWindow({ repeats: 1 });
      const tool = projection(true);
      const input = { field: "one" };

      const run = (code: string, data: Schema.Json) =>
        tool.handler({ code, input: data }).pipe(
          Effect.provideService(CodeModeAdmission, gate),
          Effect.provideService(Sandbox, {
            run: (body, _invoke, _names, _limits, value) =>
              Effect.succeed({
                result: { body, same: value === data },
                logs: [],
                diagnostic: null,
              }),
          })
        );

      const first = yield* run("const x:string='a';return x;", input);
      expect(first.result).toMatchObject({ same: false });
      expect(JSON.stringify(first.result)).not.toContain(":string");
      expect(
        yield* Effect.flip(run("const x:unknown='a';return x;", input))
      ).toMatchObject({ kind: "LoopDetected" });
      yield* run("const x:string='a';return x;", { field: "two" });
    })
);
