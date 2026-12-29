import {
  Clock,
  Duration,
  Effect,
  Option,
  Ref,
  Result,
  Schedule,
  Schema,
} from "effect";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  errors,
} from "jose";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

type FindKey = ReturnType<typeof createLocalJWKSet>;

type FindKeyInput = Parameters<FindKey>;

export const KEYS_FRESH_FOR = Duration.minutes(10);

export const KEYS_USABLE_FOR = Duration.hours(1);

export const COOLDOWN = Duration.seconds(30);

export const COOLDOWN_WITHOUT_KEYS = Duration.seconds(5);

const LOOK_AGAIN_AFTER = Duration.millis(25);

interface KeysRead {
  readonly at: number;
  readonly find: FindKey;
}

interface Memory {
  readonly fault: KeyFault;
  readonly fetching: boolean;
  readonly held: Option.Option<KeysRead>;
  readonly startedAt: number;
}

class KeyFault extends Schema.TaggedError<
  KeyFault,
  { readonly brand: unique symbol }
>()("KeyFault", { cause: Schema.Defect() }) {}

const keyFault = (cause: unknown) => new KeyFault({ cause });

const within = (since: number, limit: Duration.Duration, now: number) =>
  now - since < Duration.toMillis(limit);

const usableAt = ({ held }: Memory, now: number) =>
  held.pipe(Option.filter(({ at }) => within(at, KEYS_USABLE_FOR, now)));

const fetchUnderWay = ({ fetching, startedAt }: Memory, now: number) =>
  fetching && within(startedAt, COOLDOWN_WITHOUT_KEYS, now);

const nextStep = (memory: Memory, now: number) => {
  if (fetchUnderWay(memory, now)) {
    return ["wait", memory] as const;
  }

  const abandoned = memory.fetching;

  const cooldown =
    !abandoned && Option.isSome(usableAt(memory, now))
      ? COOLDOWN
      : COOLDOWN_WITHOUT_KEYS;

  return within(memory.startedAt, cooldown, now)
    ? (["answer", memory] as const)
    : (["fetch", { ...memory, fetching: true, startedAt: now }] as const);
};

const readKeys = (url: URL, fetchKeys: FetchImplementation) =>
  Effect.tryPromise({
    try: () => {
      const remote = createRemoteJWKSet(url, {
        [customFetch]: fetchKeys,
        timeoutDuration: Duration.toMillis(COOLDOWN_WITHOUT_KEYS),
      });

      return remote
        .reload()
        .then(() => createLocalJWKSet(remote.jwks() ?? { keys: [] }));
    },
    catch: keyFault,
  });

const lookUp = ({ find }: KeysRead, input: FindKeyInput) =>
  Effect.tryPromise({ try: () => find(...input), catch: keyFault });

const refresh = Effect.fnUntraced(function* refresh(
  memory: Ref.Ref<Memory>,
  read: ReturnType<typeof readKeys>
) {
  const step = yield* Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => Ref.modify(memory, (held) => nextStep(held, now))),
    Effect.repeat({
      schedule: Schedule.spaced(LOOK_AGAIN_AFTER),
      while: (next) => next === "wait",
    })
  );

  if (step === "answer") {
    return;
  }

  const { startedAt } = yield* Ref.get(memory);
  const outcome = yield* Effect.result(read);
  const at = yield* Clock.currentTimeMillis;

  yield* Ref.update(memory, (before) => ({
    ...before,
    ...Result.match(outcome, {
      onFailure: (fault) => ({ fault }),
      onSuccess: (find) => ({ held: Option.some({ at, find }) }),
    }),
    fetching: before.startedAt !== startedAt && before.fetching,
  }));
});

const findKey = Effect.fnUntraced(function* findKey(
  memory: Ref.Ref<Memory>,
  read: ReturnType<typeof readKeys>,
  input: FindKeyInput
) {
  const now = yield* Clock.currentTimeMillis;
  const before = yield* Ref.get(memory);

  const known = usableAt(before, now).pipe(
    Option.filter(
      ({ at }) => within(at, KEYS_FRESH_FOR, now) || fetchUnderWay(before, now)
    )
  );

  if (Option.isSome(known)) {
    const found = yield* lookUp(known.value, input).pipe(
      Effect.asSome,
      Effect.catchIf(
        ({ cause }) => cause instanceof errors.JWKSNoMatchingKey,
        () => Effect.succeedNone
      )
    );

    if (Option.isSome(found)) {
      return found.value;
    }
  }

  yield* refresh(memory, read);

  const after = yield* Ref.get(memory);
  const held = usableAt(after, yield* Clock.currentTimeMillis);

  return Option.isSome(held)
    ? yield* lookUp(held.value, input)
    : yield* after.fault;
});

export const issuerKeys = (
  address: string,
  fetchKeys: FetchImplementation = fetch
): JWTVerifyGetKey => {
  const read = readKeys(new URL(address), fetchKeys);

  const memory = Ref.makeUnsafe<Memory>({
    fault: keyFault(new errors.JWKSTimeout()),
    fetching: false,
    held: Option.none(),
    startedAt: Number.NEGATIVE_INFINITY,
  });

  return (...input) =>
    Effect.runPromise(
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- jose expects the fault it threw itself, whatever it was.
      findKey(memory, read, input).pipe(Effect.mapError(({ cause }) => cause))
    );
};
