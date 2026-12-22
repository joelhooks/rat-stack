import { NodeCrypto } from "@effect/platform-node";
import {
  Clock,
  Data,
  Effect,
  Layer,
  Option,
  ScopedRef,
  Semaphore,
} from "effect";
import type { Duration, FileSystem, Path } from "effect";
import type { Digest } from "effect/crypto";
import type { ChildProcessSpawner } from "effect/process";

import {
  compilerVersion,
  fingerprintCheckout,
  resolveCompiler,
  scanCheckout,
} from "./checkout.js";
import { coldCheck } from "./cold.js";
import { attachCompiler } from "./compiler-link.js";
import type { CompilerLink } from "./compiler-link.js";
import type {
  CheckDiagnostic,
  CheckInput,
  CheckReport,
  FindInput,
  ReadInput,
  WarmStatus,
} from "./contracts.js";
import { CheckerUnavailable } from "./errors/checker-unavailable.js";
import { CompilerSessionFailed } from "./errors/compiler-session-failed.js";
import { startLanguageServer } from "./language-server.js";
import { planCheck } from "./plan.js";
import { residentBytes } from "./process-identity.js";
import { reportOf } from "./report.js";
import { openSession } from "./session.js";
import type { Session } from "./session.js";
import { findSymbols, readDeclaration } from "./symbols.js";
import { WarmCheck } from "./warm-check.js";

export interface EngineOptions {
  readonly compiler?: string | undefined;
  readonly maxResidentBytes?: number | undefined;
  readonly root: string;
  readonly warmTimeout?: Duration.Input | undefined;
}

type Platform =
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | FileSystem.FileSystem
  | Path.Path;

type EngineStateValue = Data.TaggedEnum<{
  Idle: { readonly note: string };
  Refused: { readonly fingerprint: string; readonly note: string };
  Warm: { readonly session: Session };
}>;

const EngineState = Data.taggedEnum<EngineStateValue>();

const defaultMaxResidentBytes = 4 * 1024 ** 3;

const withFreshCompiler = Effect.fnUntraced(function* withFreshCompiler<
  A,
  E,
  R,
>(options: EngineOptions, use: (link: CompilerLink) => Effect.Effect<A, E, R>) {
  const compiler = options.compiler ?? (yield* resolveCompiler(options.root));

  return yield* use(
    yield* attachCompiler(yield* startLanguageServer(options.root, compiler))
  );
}, Effect.scoped);

const coldStatus = Effect.fnUntraced(function* coldStatus(
  { compiler: chosen, root }: EngineOptions,
  note: string
) {
  const compiler = chosen ?? (yield* resolveCompiler(root));
  const { configs } = yield* scanCheckout(root);

  const [version, fingerprint] = yield* Effect.all(
    [
      compilerVersion(root, compiler),
      fingerprintCheckout(root, compiler, configs),
    ],
    { concurrency: 2 }
  );

  return {
    compilerVersion: version,
    fingerprint,
    memoryBytes: 0,
    mode: "cold",
    note,
    uptimeMs: 0,
  } satisfies WarmStatus;
});

const statusOrUnavailable = <R>(
  status: Effect.Effect<WarmStatus, CheckerUnavailable, R>
) =>
  status.pipe(
    Effect.catchTag("CheckerUnavailable", ({ detail }) =>
      Effect.succeed({
        compilerVersion: "unavailable",
        fingerprint: "unavailable",
        memoryBytes: 0,
        mode: "cold",
        note: detail,
        uptimeMs: 0,
      } satisfies WarmStatus)
    )
  );

const platformContext = Effect.context<Platform>();

const makeColdEngine = Effect.fnUntraced(function* makeColdEngine(
  options: EngineOptions,
  note: string
) {
  const platform = yield* platformContext;

  return WarmCheck.of({
    checkTypes: Effect.fn("ColdCheck.checkTypes")((input) =>
      coldCheck(options, input).pipe(Effect.provideContext(platform))
    ),
    findSymbol: Effect.fn("ColdCheck.findSymbol")((input) =>
      withFreshCompiler(options, (link) =>
        findSymbols(options.root, link, input)
      ).pipe(
        // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Oxlint mistakes this Effect handler for an async Promise callback.
        Effect.catchTag("CompilerSessionFailed", (cause) =>
          Effect.fail(new CheckerUnavailable({ cause, detail: cause.message }))
        ),
        Effect.provideContext(platform)
      )
    ),
    readSymbol: Effect.fn("ColdCheck.readSymbol")((input) =>
      withFreshCompiler(options, (link) =>
        readDeclaration(options.root, link, input)
      ).pipe(
        // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Oxlint mistakes this Effect handler for an async Promise callback.
        Effect.catchTag("CompilerSessionFailed", (cause) =>
          Effect.fail(new CheckerUnavailable({ cause, detail: cause.message }))
        ),
        Effect.provideContext(platform)
      )
    ),
    status: statusOrUnavailable(coldStatus(options, note)).pipe(
      Effect.provideContext(platform)
    ),
  });
});

const makeWarmEngine = Effect.fnUntraced(function* makeWarmEngine(
  options: EngineOptions
) {
  const {
    maxResidentBytes = defaultMaxResidentBytes,
    root,
    warmTimeout = "2 minutes",
  } = options;

  const platform = yield* platformContext;
  const turn = yield* Semaphore.make(1);

  const state = yield* ScopedRef.make<EngineStateValue>(() =>
    EngineState.Idle({ note: "No check has run yet." })
  );

  const cold = yield* makeColdEngine(options, "");

  const become = (next: EngineStateValue) =>
    ScopedRef.set(state, Effect.succeed(next));

  const open = Effect.fnUntraced(function* open(
    compiler: string,
    fingerprint: string
  ) {
    yield* become(EngineState.Idle({ note: "The compiler is starting." }));
    yield* ScopedRef.set(
      state,
      openSession({ compiler, fingerprint, root }).pipe(
        Effect.map((session) => EngineState.Warm({ session }))
      )
    ).pipe(
      Effect.catchTags({
        CanaryRefused: (error) =>
          Effect.logWarning(error.message).pipe(
            Effect.andThen(
              become(EngineState.Refused({ fingerprint, note: error.message }))
            )
          ),
        CompilerSessionFailed: (error) =>
          Effect.logWarning(error.message).pipe(
            Effect.andThen(become(EngineState.Idle({ note: error.message })))
          ),
      })
    );
  });

  const currentFingerprint = Effect.gen(function* currentFingerprint() {
    const compiler = options.compiler ?? (yield* resolveCompiler(root));
    const { configs } = yield* scanCheckout(root);

    return {
      compiler,
      fingerprint: yield* fingerprintCheckout(root, compiler, configs),
    };
  });

  const ensureSession = Effect.gen(function* ensureSession() {
    const { compiler, fingerprint } = yield* currentFingerprint;

    const usable = yield* EngineState.$match(yield* ScopedRef.get(state), {
      Idle: () => Effect.succeed(false),
      Refused: (refused) => Effect.succeed(refused.fingerprint === fingerprint),
      Warm: ({ session }) =>
        session.fingerprint === fingerprint
          ? session.isRunning
          : Effect.succeed(false),
    });

    if (!usable) {
      yield* open(compiler, fingerprint);
    }

    return EngineState.$match(yield* ScopedRef.get(state), {
      Idle: () => Option.none<Session>(),
      Refused: () => Option.none<Session>(),
      Warm: ({ session }) => Option.some(session),
    });
  });

  const recycleWhenLarge = Effect.fnUntraced(function* recycleWhenLarge(
    session: Session
  ) {
    const bytes = yield* residentBytes(session.pid);

    if (Option.exists(bytes, (used) => used > maxResidentBytes)) {
      const note = `The compiler used more than ${maxResidentBytes} bytes and was stopped. The next check starts a new one.`;
      yield* Effect.logWarning(note);
      yield* become(EngineState.Idle({ note }));
    }
  });

  const warmCheck = Effect.fnUntraced(function* warmCheck(
    session: Session,
    input: CheckInput
  ) {
    const { configs } = yield* scanCheckout(root);

    const { projects, unchecked } = yield* planCheck(
      { configs, root, rootsOf: session.rootsOf },
      input
    );

    const diagnostics: CheckDiagnostic[] = [];

    for (const project of projects) {
      diagnostics.push(...(yield* session.check(project)));
    }

    return reportOf(input.scope, "warm", {
      checkedFiles: projects.reduce((sum, { files }) => sum + files.length, 0),
      diagnostics,
      unchecked,
    });
  });

  const distrustsPatch = ScopedRef.get(state).pipe(
    Effect.map(EngineState.$is("Refused"))
  );

  const coldAnswer = Effect.fnUntraced(function* coldAnswer(input: CheckInput) {
    return yield* coldCheck(
      { ...options, distrustPatch: yield* distrustsPatch },
      input
    );
  });

  const abandon = (note: string) =>
    Effect.logWarning(note).pipe(
      Effect.andThen(become(EngineState.Idle({ note })))
    );

  const checkTypes = Effect.fnUntraced(function* checkTypes(input: CheckInput) {
    const session = yield* ensureSession;

    if (Option.isNone(session)) {
      return yield* coldAnswer(input);
    }

    const report = yield* warmCheck(session.value, input).pipe(
      Effect.asSome,
      Effect.timeoutOrElse({
        duration: warmTimeout,
        orElse: () =>
          Effect.fail(
            new CompilerSessionFailed({
              cause: "time limit",
              operation: "a check that passed its time limit",
            })
          ),
      }),
      Effect.catchTags({
        CompilerSessionFailed: (error) =>
          abandon(error.message).pipe(Effect.as(Option.none<CheckReport>())),
        StaleSnapshot: (error) =>
          abandon(error.message).pipe(Effect.as(Option.none<CheckReport>())),
      })
    );

    if (Option.isNone(report)) {
      return yield* coldAnswer(input);
    }

    yield* recycleWhenLarge(session.value);

    return report.value;
  });

  const withCompiler = Effect.fnUntraced(function* withCompiler<A, E, R>(
    use: (link: CompilerLink) => Effect.Effect<A, E | CompilerSessionFailed, R>
  ) {
    const session = yield* ensureSession;

    if (Option.isNone(session)) {
      return yield* withFreshCompiler(options, use);
    }

    const answer = yield* use(session.value.link);
    yield* recycleWhenLarge(session.value);

    return answer;
  });

  const oneAtATime = <A, E>(work: Effect.Effect<A, E, Platform>) =>
    turn.withPermit(work).pipe(Effect.provideContext(platform));

  const status = Effect.gen(function* status() {
    const now = yield* Clock.currentTimeMillis;

    return yield* EngineState.$match(yield* ScopedRef.get(state), {
      Idle: ({ note }) => coldStatus(options, note),
      Refused: ({ note }) => coldStatus(options, note),
      Warm: ({ session }) =>
        residentBytes(session.pid).pipe(
          Effect.map((bytes): WarmStatus => ({
            compilerVersion: session.version,
            fingerprint: session.fingerprint,
            memoryBytes: Option.getOrElse(bytes, () => 0),
            mode: "warm",
            uptimeMs: now - session.startedAt,
          }))
        ),
    });
  });

  return WarmCheck.of({
    checkTypes: Effect.fn("WarmCheck.checkTypes")((input: CheckInput) =>
      oneAtATime(checkTypes(input))
    ),
    findSymbol: Effect.fn("WarmCheck.findSymbol")((input: FindInput) =>
      oneAtATime(withCompiler((link) => findSymbols(root, link, input))).pipe(
        Effect.catchTag("CompilerSessionFailed", () => cold.findSymbol(input))
      )
    ),
    readSymbol: Effect.fn("WarmCheck.readSymbol")((input: ReadInput) =>
      oneAtATime(
        withCompiler((link) => readDeclaration(root, link, input))
      ).pipe(
        Effect.catchTag("CompilerSessionFailed", () => cold.readSymbol(input))
      )
    ),
    status: statusOrUnavailable(status).pipe(Effect.provideContext(platform)),
  });
});

export const warmEngineLayer = (options: EngineOptions) =>
  Layer.effect(WarmCheck, makeWarmEngine(options)).pipe(
    Layer.provide(NodeCrypto.layer)
  );

export const coldEngineLayer = (options: EngineOptions, note: string) =>
  Layer.effect(WarmCheck, makeColdEngine(options, note)).pipe(
    Layer.provide(NodeCrypto.layer)
  );
