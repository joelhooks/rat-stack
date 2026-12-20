import { Effect, Match, Schema } from "effect";

import {
  ActObservation,
  ActReceipt,
  AmbiguousElement,
  DismissAlert,
  ElementNotFound,
  ExactElement,
  ForegroundCommand,
  PrivateContent,
  RefusedLabel,
  SafeAlertButton,
  SystemAlert,
  Unavailable,
} from "./driver.js";
import type {
  ActOptions,
  HomeInput,
  IphoneDriverService,
  LaunchAppInput,
  TapElementInput,
} from "./driver.js";
import type { ActAction, PhoneAccess } from "./reads.js";
import { checkLock, decodePhoneOutput, useIphone, visibleTo } from "./reads.js";

const refusedWords =
  /\b(?:shar(?:e[ds]?|ing|eplay)|reshar(?:e|ing)|buy(?:s|ing)?|pay(?:s|ing|ment[s]?|pal|now)?|applepay|googlepay|purchas(?:e[ds]?|ing)|checkout|check out|sign ?in|log ?in|login|sign ?up|directions?|rout(?:e[s]?|ing)|navigat(?:e|ion|ing)|phone call|stopsharing|dontshare|sharelocation|startsharing)\b/u;

const refusedLabel = (label: string) =>
  refusedWords.test(
    label
      .normalize("NFKD")
      .replaceAll(/[\p{M}\p{Cf}]/gu, "")
      .replaceAll(/(?<lower>\p{Ll})(?<upper>\p{Lu})/gu, "$<lower> $<upper>")
      .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
      .toLowerCase()
  );

const decodeObservation = decodePhoneOutput(ActObservation);

const decodeReceipt = decodePhoneOutput(ActReceipt);

const isSafeButton = Schema.is(SafeAlertButton);

const chooseDismissal = Effect.fnUntraced(function* chooseDismissal(
  alert: typeof ActObservation.cases.Alert.Type,
  input: typeof ActOptions.Type
) {
  const [button, ...otherButtons] = alert.buttons.filter(isSafeButton);

  if (
    alert.kind !== "LocationPermission" ||
    input.dismissAlerts?.includes(alert.kind) !== true ||
    button === undefined ||
    otherButtons.length > 0
  ) {
    return yield* new SystemAlert({ kind: alert.kind });
  }

  return DismissAlert.make({ kind: alert.kind, button });
});

const verifyTarget = Effect.fnUntraced(function* verifyTarget(
  { candidates }: typeof ActObservation.cases.Foreground.Type,
  target: typeof ExactElement.Type,
  person: string
) {
  if (
    candidates.truncated ||
    candidates.elements.some(({ element }) => element.truncated)
  ) {
    return yield* new Unavailable();
  }

  const [first, ...others] = candidates.elements.filter(
    ({ element }) =>
      element.type === target.kind && element.label === target.label
  );

  if (first === undefined) {
    return yield* new ElementNotFound();
  }

  if (others.length > 0) {
    return yield* new AmbiguousElement();
  }

  if (!visibleTo(person, first.visibility)) {
    return yield* new PrivateContent();
  }

  return yield* Effect.void;
});

const observe = Effect.fnUntraced(function* observe(
  driver: IphoneDriverService,
  wake: boolean,
  target: typeof ExactElement.Type | null
) {
  const raw = yield* driver.inspectAct(
    target === null ? { wake } : { wake, target }
  );

  return yield* decodeObservation(raw);
});

const requireForeground = Match.type<typeof ActObservation.Type>().pipe(
  Match.tagsExhaustive({
    Alert: ({ kind }) => Effect.fail(new SystemAlert({ kind })),
    Foreground: (value) => Effect.succeed(value),
  })
);

const dismissAndObserve = Effect.fnUntraced(function* dismissAndObserve(
  driver: IphoneDriverService,
  input: typeof ActOptions.Type,
  { caller, verifyActive }: PhoneAccess,
  wake: boolean,
  target: typeof ExactElement.Type | null,
  alert: typeof ActObservation.cases.Alert.Type
) {
  const command = yield* chooseDismissal(alert, input);
  yield* verifyActive;

  const receipt = yield* driver.commitAct({
    caller,
    wake,
    revision: alert.revision,
    command,
  });

  const verified = yield* decodeReceipt(receipt);

  if (verified.verification === "PostMismatch") {
    return verified;
  }

  const next = yield* observe(driver, wake, target);

  return yield* requireForeground(next);
});

const performAct = Effect.fnUntraced(function* performAct(
  driver: IphoneDriverService,
  input: typeof ActOptions.Type,
  command: typeof ForegroundCommand.Type,
  access: PhoneAccess
) {
  const target = ForegroundCommand.guards.TapElement(command)
    ? ExactElement.make(command)
    : null;

  if (target !== null && refusedLabel(target.label)) {
    return yield* new RefusedLabel();
  }

  yield* checkLock(driver, input);
  const wake = input.wake === true;
  const first = yield* observe(driver, wake, target);

  const foreground = yield* Match.valueTags(first, {
    Foreground: (value) => Effect.succeed(value),
    Alert: (alert) =>
      dismissAndObserve(driver, input, access, wake, target, alert),
  });

  if ("accepted" in foreground) {
    return foreground;
  }

  if (target !== null) {
    yield* verifyTarget(foreground, target, access.person);
  }

  yield* access.verifyActive;

  const receipt = yield* driver.commitAct({
    caller: access.caller,
    wake,
    revision: foreground.revision,
    command,
  });

  return yield* decodeReceipt(receipt);
});

const runAct = <I extends typeof ActOptions.Type>(
  action: typeof ActAction.Type,
  commandFor: (input: I) => typeof ForegroundCommand.Type
) =>
  useIphone(
    action,
    (driver, input: I, access) =>
      performAct(driver, input, commandFor(input), access),
    ({ verification }) =>
      verification === "PostMismatch" ? verification : "ok"
  );

export const launchApp = runAct(
  "launchApp",
  ({ app }: typeof LaunchAppInput.Type) =>
    ForegroundCommand.cases.LaunchApp.make({ app })
);

export const tapElement = runAct(
  "tapElement",
  ({ kind, label }: typeof TapElementInput.Type) =>
    ForegroundCommand.cases.TapElement.make({ kind, label })
);

export const pressButton = runAct<typeof HomeInput.Type>("pressButton", () =>
  ForegroundCommand.cases.Home.make({})
);

export const restoreForeground = runAct<typeof ActOptions.Type>(
  "restoreForeground",
  () => ForegroundCommand.cases.RestoreForeground.make({})
);
