/* oxlint-disable eslint/max-classes-per-file -- The read boundary declares its two composition services together. */
import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Match,
  Option,
  Result,
  Schema,
} from "effect";
import { Base64 } from "effect/encoding";

import {
  App,
  ClassifiedApp,
  ClassifiedElements,
  IphoneDriver,
  Locked,
  PersonId,
  PrivateContent,
  Screenshot,
  SensitiveSheet,
  Unavailable,
} from "./driver.js";
import type {
  Element,
  IphoneDriverService,
  ReadInput,
  ReadFailure,
  ScreenshotInput,
  Visibility,
} from "./driver.js";
import { iphoneReadAuditSpan } from "./tracing.js";

export const ShitRatSession = Schema.Struct({
  principalClass: Schema.Literal("shitrat-session"),
  person: PersonId,
});

export const IphoneSession = Schema.Struct({
  principalClass: Schema.String,
  person: PersonId,
});

export class IphoneSessions extends Context.Service<
  IphoneSessions,
  {
    readonly find: (
      caller: string
    ) => Effect.Effect<Option.Option<typeof IphoneSession.Type>>;
  }
>()("@rat-stack/iphone/reads/IphoneSessions") {}

export const ReadAction = Schema.Literals([
  "screenshot",
  "accessibilityTree",
  "currentApp",
]);

export const AuditOutcome = Schema.Literals([
  "ok",
  "Locked",
  "Disconnected",
  "DeveloperModeOff",
  "Unavailable",
  "SensitiveSheet",
  "PrivateContent",
  "aborted",
]);

export const IphoneAuditRecord = Schema.Struct({
  caller: Schema.String,
  action: ReadAction,
  time: Schema.Finite,
  outcome: AuditOutcome,
});

export class IphoneAudit extends Context.Service<
  IphoneAudit,
  {
    readonly record: (
      record: typeof IphoneAuditRecord.Type
    ) => Effect.Effect<void>;
  }
>()("@rat-stack/iphone/reads/IphoneAudit") {}

const scrub = (text: string) =>
  /\b(?:otp|2fa|mfa|one[\s-]*time|verification|security code|passcode|password|authenticator|login code|sign[\s-]*in code)\b/iu.test(
    text
  )
    ? "[redacted]"
    : text.replaceAll(/(?:\p{Nd}[\s\p{Pd}.]*){3,}\p{Nd}/gu, "[redacted]");

const scrubNullable = (text: string | null) =>
  text === null ? null : scrub(text);

const scrubElement = (element: typeof Element.Type): typeof Element.Type => {
  const secure = /securetext|password|passcode/iu.test(element.type);

  const scrubbed = [element.label, element.id, element.value].map(
    scrubNullable
  );

  const redactWhole =
    secure || element.truncated || scrubbed.includes("[redacted]");

  return {
    type: scrub(element.type),
    label: redactWhole ? null : scrubNullable(element.label),
    id: redactWhole ? null : scrubNullable(element.id),
    value: redactWhole ? null : scrubNullable(element.value),
    center: element.center,
    size: element.size,
    truncated: element.truncated,
  };
};

const visibleTo = (person: string, visibility: typeof Visibility.Type) =>
  Match.valueTags(visibility, {
    NonPersonal: () => true,
    Owned: ({ owner }) => owner === person,
    Unknown: () => false,
  });

const decode = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const parse = Schema.decodeUnknownEffect(schema);

  return Effect.fnUntraced(function* decodePrivateOutput(raw: S["Encoded"]) {
    const decoded = yield* Effect.option(parse(raw));

    return Option.isSome(decoded) ? decoded.value : yield* new Unavailable();
  });
};

const decodeScreen = decode(Screenshot);

const decodeElements = decode(ClassifiedElements);

const decodeApp = decode(ClassifiedApp);

const decodeSession = Schema.is(ShitRatSession);

const checkLock = Effect.fnUntraced(function* checkLock(
  driver: IphoneDriverService,
  input: typeof ReadInput.Type
) {
  if (input.wake !== true) {
    const status = yield* driver.status();

    if (status.locked) {
      return yield* new Locked();
    }
  }

  return yield* Effect.void;
});

const auditSpan = Effect.fn(iphoneReadAuditSpan)(function* auditSpan(
  outcome: typeof AuditOutcome.Type
) {
  yield* Effect.annotateCurrentSpan("outcome", outcome);

  if (outcome !== "ok") {
    return yield* Effect.fail(outcome);
  }

  return yield* Effect.void;
});

type ReadError = typeof ReadFailure.Type;

export const readIphone = <A, I extends typeof ReadInput.Type>(
  action: typeof ReadAction.Type,
  read: (
    driver: IphoneDriverService,
    input: I,
    person: string
  ) => Effect.Effect<A, ReadError>
) =>
  Effect.fnUntraced(function* runRead(input: I) {
    const caller = yield* CurrentCaller;
    const sessions = yield* IphoneSessions;
    const audit = yield* IphoneAudit;
    const time = yield* Clock.currentTimeMillis;

    const operation = Effect.gen(function* operation() {
      if (caller === null) {
        return yield* new PrivateContent();
      }

      const identity = yield* sessions.find(caller);

      if (Option.isNone(identity) || !decodeSession(identity.value)) {
        return yield* new PrivateContent();
      }

      const driver = yield* IphoneDriver;
      yield* checkLock(driver, input);

      const result = yield* Effect.result(
        read(driver, input, identity.value.person)
      );

      const active = yield* sessions.find(caller);

      if (
        Option.isNone(active) ||
        !decodeSession(active.value) ||
        active.value.person !== identity.value.person
      ) {
        return yield* new PrivateContent();
      }

      return yield* Effect.fromResult(result);
    });

    return yield* operation.pipe(
      Effect.withTracerEnabled(false),
      Effect.onExit(
        Effect.fnUntraced(function* record(exit) {
          const outcome = Exit.isSuccess(exit)
            ? "ok"
            : Option.match(Cause.findErrorOption(exit.cause), {
                onNone: () => "aborted" as const,
                onSome: (error) => error._tag,
              });

          yield* audit
            .record({ caller: caller ?? "unidentified", action, time, outcome })
            .pipe(Effect.withTracerEnabled(false));
          yield* auditSpan(outcome).pipe(Effect.ignore);
        })
      )
    );
  });

export const screenshot = readIphone(
  "screenshot",
  Effect.fnUntraced(function* screenshot(
    driver: IphoneDriverService,
    input: typeof ScreenshotInput.Type,
    person: string
  ) {
    const raw = yield* driver.screenshot(input);
    const screen = yield* decodeScreen(raw);

    return yield* Match.valueTags(screen, {
      SensitiveSheet: () => Effect.fail(new SensitiveSheet()),
      Unverified: () => Effect.fail(new PrivateContent()),
      Verified: ({ visibility, image }) => {
        if (!visibleTo(person, visibility)) {
          return Effect.fail(new PrivateContent());
        }

        const decoded = Base64.decode(image.base64);

        if (
          Result.isFailure(decoded) ||
          decoded.success[0] !== 0xff ||
          decoded.success[1] !== 0xd8 ||
          decoded.success[2] !== 0xff
        ) {
          return Effect.fail(new Unavailable());
        }

        return Effect.succeed(image);
      },
    });
  })
);

export const accessibilityTree = readIphone(
  "accessibilityTree",
  Effect.fnUntraced(function* accessibilityTree(
    driver: IphoneDriverService,
    input: typeof ReadInput.Type,
    person: string
  ) {
    const raw = yield* driver.elements(input);
    const tree = yield* decodeElements(raw);

    return {
      elements: tree.elements
        .filter(({ visibility }) => visibleTo(person, visibility))
        .map(({ element }) => scrubElement(element)),
      truncated: tree.truncated,
    };
  })
);

export const currentApp = readIphone(
  "currentApp",
  Effect.fnUntraced(function* currentApp(
    driver: IphoneDriverService,
    input: typeof ReadInput.Type,
    person: string
  ) {
    const raw = yield* driver.currentApp(input);
    const { app, visibility } = yield* decodeApp(raw);

    if (!visibleTo(person, visibility)) {
      return yield* new PrivateContent();
    }

    return App.make({ bundleId: scrub(app.bundleId) });
  })
);
