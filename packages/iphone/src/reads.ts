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
  ClassifiedPersonLocation,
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
  ActFailure,
  IphoneDriverService,
  PersonLocation,
  PersonLocationFailure,
  PersonLocationInput,
  ReadInput,
  ScreenshotInput,
  Visibility,
} from "./driver.js";
import {
  iphoneActAuditSpan,
  iphoneLocationAuditSpan,
  iphoneReadAuditSpan,
} from "./tracing.js";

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

export const ActAction = Schema.Literals([
  "launchApp",
  "tapElement",
  "pressButton",
  "restoreForeground",
]);

const isActAction = Schema.is(ActAction);

const PhoneAction = Schema.Union([
  ReadAction,
  ActAction,
  Schema.Literal("personLocation"),
]);

export const AuditOutcome = Schema.Literals([
  "ok",
  "PostMismatch",
  "Locked",
  "Disconnected",
  "DeveloperModeOff",
  "Unavailable",
  "SensitiveSheet",
  "PrivateContent",
  "SystemAlert",
  "RefusedLabel",
  "ElementNotFound",
  "AmbiguousElement",
  "IncompletePeopleTree",
  "aborted",
]);

export const IphoneAuditRecord = Schema.Struct({
  caller: Schema.String,
  action: PhoneAction,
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

export const visibleTo = (person: string, visibility: typeof Visibility.Type) =>
  Match.valueTags(visibility, {
    NonPersonal: () => true,
    Owned: ({ owner }) => owner === person,
    Unknown: () => false,
  });

export const decodePhoneOutput = <S extends Schema.Decoder<unknown>>(
  schema: S
) => {
  const parse = Schema.decodeUnknownEffect(schema);

  return Effect.fnUntraced(function* decodePrivateOutput(raw: S["Encoded"]) {
    const decoded = yield* Effect.option(parse(raw));

    return Option.isSome(decoded) ? decoded.value : yield* new Unavailable();
  });
};

const decodeScreen = decodePhoneOutput(Screenshot);

const decodeElements = decodePhoneOutput(ClassifiedElements);

const decodeApp = decodePhoneOutput(ClassifiedApp);

const decodeLocation = decodePhoneOutput(ClassifiedPersonLocation);

const decodeSession = Schema.is(ShitRatSession);

export const checkLock = Effect.fnUntraced(function* checkLock(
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

const auditSpan = (template: string) =>
  Effect.fn(template)(function* recordOutcome(
    outcome: typeof AuditOutcome.Type
  ) {
    yield* Effect.annotateCurrentSpan("outcome", outcome);

    if (outcome !== "ok") {
      return yield* Effect.fail(outcome);
    }

    return yield* Effect.void;
  });

const readAudit = auditSpan(iphoneReadAuditSpan);

const actAudit = auditSpan(iphoneActAuditSpan);

const locationAudit = auditSpan(iphoneLocationAuditSpan);

const isAct = Schema.is(ActAction);

const traceFor = (action: typeof PhoneAction.Type) => {
  if (isAct(action)) {
    return actAudit;
  }

  return action === "personLocation" ? locationAudit : readAudit;
};

type PhoneError = typeof PersonLocationFailure.Type | typeof ActFailure.Type;

export interface PhoneAccess {
  readonly caller: string;
  readonly person: string;
  readonly verifyActive: Effect.Effect<void, PrivateContent>;
}

export const useIphone = <A, I, E extends PhoneError>(
  action: typeof PhoneAction.Type,
  use: (
    driver: IphoneDriverService,
    input: I,
    access: PhoneAccess
  ) => Effect.Effect<A, E>,
  successOutcome: (value: A) => "ok" | "PostMismatch" = () => "ok"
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

      const { person } = identity.value;

      const verifyActive = Effect.gen(function* verifyActiveSession() {
        const active = yield* sessions.find(caller);

        if (
          Option.isNone(active) ||
          !decodeSession(active.value) ||
          active.value.person !== person
        ) {
          return yield* new PrivateContent();
        }

        return yield* Effect.void;
      });

      const driver = yield* IphoneDriver;

      const result = yield* Effect.result(
        use(driver, input, { caller, person, verifyActive })
      );

      if (!isActAction(action)) {
        yield* verifyActive;
      }

      return yield* Effect.fromResult(result);
    });

    return yield* operation.pipe(
      Effect.withTracerEnabled(false),
      Effect.onExit(
        Effect.fnUntraced(function* record(exit) {
          const outcome = Exit.isSuccess(exit)
            ? successOutcome(exit.value)
            : Option.match(Cause.findErrorOption(exit.cause), {
                onNone: () => "aborted" as const,
                onSome: (error) => error._tag,
              });

          yield* audit
            .record({ caller: caller ?? "unidentified", action, time, outcome })
            .pipe(Effect.withTracerEnabled(false));
          const trace = traceFor(action);
          yield* trace(outcome).pipe(Effect.ignore);
        })
      )
    );
  });

const readIphone = <
  A,
  I extends typeof ReadInput.Type,
  E extends typeof PersonLocationFailure.Type,
>(
  action: typeof ReadAction.Type | "personLocation",
  read: (
    driver: IphoneDriverService,
    input: I,
    person: string
  ) => Effect.Effect<A, E>
) =>
  useIphone(
    action,
    Effect.fnUntraced(function* readWithLock(
      driver: IphoneDriverService,
      input: I,
      { person }: PhoneAccess
    ) {
      yield* checkLock(driver, input);

      return yield* read(driver, input, person);
    })
  );

const scrubLocation = (
  location: typeof PersonLocation.Type,
  selected: boolean
) => {
  const body = {
    freshness: location.freshness,
    observedAt: location.observedAt,
    city: scrub(location.city),
    region: scrub(location.region),
    features: location.features.map(({ label, distancePx }) => ({
      label: scrub(label),
      distancePx,
    })),
    streets: location.streets.map(scrub),
  };

  return selected && location.area !== undefined
    ? { ...body, area: scrub(location.area) }
    : body;
};

export const personLocation = readIphone(
  "personLocation",
  Effect.fnUntraced(function* readPersonLocation(
    driver: IphoneDriverService,
    input: typeof PersonLocationInput.Type,
    person: string
  ) {
    if (input.personId !== person) {
      return yield* new PrivateContent();
    }

    const result = yield* driver.personLocation({
      ...input,
      select: input.select ?? false,
    });

    const classified = yield* decodeLocation(result);

    return yield* Match.valueTags(classified, {
      Unknown: () => Effect.fail(new PrivateContent()),
      Owned: ({ owner, location }) =>
        owner === person
          ? Effect.succeed(scrubLocation(location, input.select === true))
          : Effect.fail(new PrivateContent()),
    });
  })
);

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
