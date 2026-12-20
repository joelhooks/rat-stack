import { Effect, Layer } from "effect";

import { IphoneDriver, Locked, Unavailable } from "./driver.js";
import type {
  ClassifiedApp,
  ClassifiedElements,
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
}

export const makeFakePhone = (phone: FakePhone) => {
  const calls: (keyof IphoneDriverService)[] = [];
  let { locked } = phone;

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
    currentApp: read("currentApp", phone.currentApp),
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
  });

  return {
    driver,
    calls,
    lock: Effect.sync(() => {
      locked = true;
    }),
    layer: Layer.succeed(IphoneDriver, driver),
  };
};
