import { Effect, Layer, Match, Schema } from "effect";

import {
  ActObservation,
  ActReceipt,
  DismissAlert,
  ForegroundCommand,
  ClassifiedPersonLocation,
  IphoneDriver,
  Locked,
  SystemAlert,
  Unavailable,
} from "./driver.js";
import type {
  ActCommit,
  ClassifiedApp,
  ClassifiedElements,
  PersonLocationInput,
  DriverFailure,
  IphoneDriverService,
  ReadInput,
  Screenshot,
} from "./driver.js";

export interface FakePhone {
  readonly locked: boolean;
  readonly screenshot: typeof Screenshot.Type;
  readonly elements: typeof ClassifiedElements.Type;
  readonly currentApp: typeof ClassifiedApp.Type;
  readonly failure?: DriverFailure;
  readonly alerts?: readonly Omit<
    typeof ActObservation.cases.Alert.Type,
    "revision" | "_tag"
  >[];
  readonly location?: typeof ClassifiedPersonLocation.Type;
  readonly selectedLocation?: typeof ClassifiedPersonLocation.Type;
  readonly repaintsTargetAfterInspection?: true;
  readonly transport?: {
    readonly atomic: false;
    readonly confirmsEffect: boolean;
  };
}

const isDismissAlert = Schema.is(DismissAlert);

export const makeFakePhone = (phone: FakePhone) => {
  const calls: (keyof IphoneDriverService)[] = [];
  let { locked } = phone;
  let foreground = phone.currentApp;
  let revision = 0;
  let repaintPending = phone.repaintsTargetAfterInspection === true;
  const alerts = [...(phone.alerts ?? [])];
  const actAttempts: (typeof ActCommit.Type.command)[] = [];
  const actCommands: (typeof ActCommit.Type.command)[] = [];
  const restorePoints = new Map<string, typeof ClassifiedApp.Type>();

  const read = <A>(action: keyof IphoneDriverService, value: A) =>
    Effect.fnUntraced(function* readFixture(input: typeof ReadInput.Type) {
      if (phone.failure !== undefined) {
        return yield* phone.failure;
      }

      if (locked && input.wake !== true) {
        return yield* new Locked();
      }

      if (locked) {
        calls.push("unlock");
        locked = false;
      }

      calls.push(action);

      return value;
    });

  const disabled = (action: keyof IphoneDriverService) =>
    Effect.fnUntraced(function* refuseAct() {
      calls.push(action);

      return yield* new Unavailable();
    });

  const commitAct = Effect.fnUntraced(function* commitAct(
    input: typeof ActCommit.Type
  ) {
    actAttempts.push(input.command);

    yield* read("commitAct", null)(input);

    if (input.revision !== String(revision)) {
      return yield* new Unavailable();
    }

    const { caller, command } = input;
    const [alert] = alerts;
    const prior = foreground;

    const requireUnblocked = Effect.fnUntraced(function* requireUnblocked(
      result: typeof ClassifiedApp.Type
    ) {
      if (alert !== undefined) {
        return yield* new SystemAlert({ kind: alert.kind });
      }

      return result;
    });

    const changed = yield* Match.valueTags(command, {
      DismissAlert: ({ kind, button }) => {
        if (alert?.kind !== kind || !alert.buttons.includes(button)) {
          return Effect.fail(new Unavailable());
        }

        alerts.shift();

        return Effect.succeed(prior);
      },
      RestoreForeground: () => {
        if (alert !== undefined) {
          return Effect.fail(new SystemAlert({ kind: alert.kind }));
        }

        const saved = restorePoints.get(caller);

        if (saved === undefined) {
          return Effect.fail(new Unavailable());
        }

        return Effect.succeed(saved);
      },
      Home: () =>
        requireUnblocked({ ...prior, app: { bundleId: "test.home" } }),
      LaunchApp: ({ app }) =>
        requireUnblocked({ ...prior, app: { bundleId: app } }),
      TapElement: () => requireUnblocked(prior),
    });

    revision += 1;
    foreground = changed;
    actCommands.push(command);

    const { transport } = phone;

    if (transport?.confirmsEffect === false) {
      foreground = prior;

      return ActReceipt.make({ accepted: true, verification: "PostMismatch" });
    }

    if (ForegroundCommand.guards.RestoreForeground(command)) {
      restorePoints.delete(caller);
    } else if (!isDismissAlert(command) && !restorePoints.has(caller)) {
      restorePoints.set(caller, prior);
    }

    return ActReceipt.make({
      accepted: true,
      verification: transport?.atomic === false ? "PostVerified" : "Atomic",
    });
  });

  const driver = IphoneDriver.of({
    status: Effect.fnUntraced(function* status() {
      calls.push("status");

      if (phone.failure !== undefined) {
        return yield* phone.failure;
      }

      return { locked };
    }),
    screenshot: read("screenshot", phone.screenshot),
    elements: read("elements", phone.elements),
    currentApp: Effect.fnUntraced(function* currentApp(
      input: typeof ReadInput.Type
    ) {
      return yield* read("currentApp", foreground)(input);
    }),
    listApps: read("listApps", [phone.currentApp]),
    tap: disabled("tap"),
    tapElement: disabled("tapElement"),
    longPress: disabled("longPress"),
    swipe: disabled("swipe"),
    typeText: disabled("typeText"),
    pressButton: disabled("pressButton"),
    launchApp: disabled("launchApp"),
    terminateApp: disabled("terminateApp"),
    openUrl: disabled("openUrl"),
    unlock: disabled("unlock"),
    batch: disabled("batch"),
    inspectAct: Effect.fnUntraced(function* inspectAct(input) {
      const [alert] = alerts;

      const state =
        alert === undefined
          ? ActObservation.cases.Foreground.make({
              revision: String(revision),
              candidates: phone.elements,
            })
          : ActObservation.cases.Alert.make({
              revision: String(revision),
              ...alert,
            });

      const observation = yield* read("inspectAct", state)(input);

      if (repaintPending && input.target !== undefined) {
        repaintPending = false;
        revision += 1;
      }

      return observation;
    }),
    commitAct,
    personLocation: Effect.fnUntraced(function* personLocation(
      input: typeof PersonLocationInput.Type
    ) {
      const [alert] = alerts;

      const location =
        input.select === true ? phone.selectedLocation : phone.location;

      const result = yield* read<typeof ClassifiedPersonLocation.Type>(
        "personLocation",
        location ?? ClassifiedPersonLocation.cases.Unknown.make({})
      )(input);

      if (alert !== undefined) {
        return yield* new SystemAlert({ kind: alert.kind });
      }

      return result;
    }),
  });

  return {
    driver,
    calls,
    actAttempts,
    actCommands,
    lock: Effect.sync(() => {
      locked = true;
    }),
    layer: Layer.succeed(IphoneDriver, driver),
  };
};
