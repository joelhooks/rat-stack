import { Clock, Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  AmbiguousElement,
  ClassifiedPersonLocation,
  LocationFreshness,
  Unavailable,
} from "../../src/driver.js";
import type { IphoneDriverService, PersonLocation } from "../../src/driver.js";
import {
  filterPeopleMapText,
  matchesMapPin,
  matchesPeopleRow,
} from "../../src/people.js";

const attestedName = "Test Friend";

const unknown = ClassifiedPersonLocation.cases.Unknown.make({});

const now = LocationFreshness.cases.Now.make({});

const live = LocationFreshness.cases.Live.make({});

interface Pin {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly city: string;
}

const ownPin: Pin = {
  label: "Test Friend,Map pin",
  x: 0,
  y: 0,
  city: "Sampleton",
};

const otherPin: Pin = {
  label: "Test Friend Jr, Map pin",
  x: 60,
  y: 0,
  city: "Other Sample City",
};

export interface PeopleScene {
  readonly attestedName: string;
  readonly rows: readonly string[];
  readonly pins: readonly Pin[];
  readonly map: Omit<typeof PersonLocation.Type, "city" | "freshness">;
  readonly liveAfterMs?: number;
  readonly deadlineMs: number;
}

export const baseScene: PeopleScene = {
  attestedName,
  rows: [attestedName],
  pins: [ownPin],
  map: {
    region: "Cedar County",
    features: [{ label: "Fixture Library", distancePx: 24 }],
    streets: ["Example Avenue"],
    observedAt: 5000,
  },
  deadlineMs: 100,
};

const shared: PeopleScene = {
  ...baseScene,
  rows: ["Test Friend Jr", attestedName, "Sample Neighbor"],
  pins: [otherPin, { ...ownPin, label: "Test Friend, Map pin" }],
  map: {
    ...baseScene.map,
    streets: ["Jr Crescent", "Neighbor Street", "Example Avenue"],
  },
};

const absent: PeopleScene = {
  ...baseScene,
  rows: ["Test Friend Jr", "A Test Friend"],
};

const duplicate: PeopleScene = {
  ...baseScene,
  rows: [attestedName, attestedName],
};

const late: PeopleScene = { ...baseScene, liveAfterMs: 150 };

const near = { ...ownPin, x: 24, y: 32 };

export const peopleScenes = new Map<string, readonly PeopleScene[]>([
  ["shared-people-list", [shared]],
  [
    "canonically-equivalent-name",
    [
      {
        ...baseScene,
        attestedName: "Test Friénd",
        rows: ["Test Frie\u0301nd"],
        pins: [{ ...ownPin, label: "Test Frie\u0301nd, Map pin" }],
      },
    ],
  ],
  ["duplicate-person-rows", [duplicate]],
  ["no-matching-person-row", [absent]],
  [
    "other-person-pin-only",
    [
      {
        ...baseScene,
        rows: [attestedName, "Test Friend Jr"],
        pins: [otherPin],
      },
    ],
  ],
  ["coincident-person-pins", [{ ...baseScene, pins: [ownPin, ownPin] }]],
  ["nearby-person-pins", [{ ...baseScene, pins: [ownPin, near] }]],
  [
    "different-pin-cities",
    [{ ...baseScene, pins: [ownPin, { ...near, city: "Fableton" }] }],
  ],
  [
    "separated-person-pins",
    [{ ...baseScene, pins: [ownPin, { ...ownPin, x: 30, y: 30 }] }],
  ],
  ["away-without-pin", [{ ...baseScene, pins: [] }]],
  ["delayed-live", [{ ...baseScene, liveAfterMs: 50 }]],
  ["past-live-deadline", [late]],
  ["recover-after-unknown", [absent, baseScene]],
  ["recover-after-ambiguity", [duplicate, baseScene]],
  ["recover-after-deadline", [late, baseScene]],
  ["shortened-row-name", [{ ...baseScene, rows: ["Test Frien…"] }]],
  ["offscreen-attested-row", [{ ...baseScene, rows: [] }]],
  ["pin-without-visible-row", [{ ...baseScene, pins: [otherPin, ownPin] }]],
  [
    "other-name-in-region",
    [
      {
        ...baseScene,
        rows: [attestedName, "Sample Neighbor"],
        map: { ...baseScene.map, region: "Neighbor County" },
      },
    ],
  ],
  [
    "other-name-in-city",
    [
      {
        ...baseScene,
        rows: [attestedName, "Sample Neighbor"],
        pins: [{ ...ownPin, city: "Sample City" }],
      },
    ],
  ],
  [
    "numeric-and-emoji-names",
    [
      {
        ...baseScene,
        rows: [attestedName, "246-815", "🦄"],
        map: {
          ...baseScene.map,
          streets: ["815 Avenue", "🦄 Lane", "Example Avenue"],
        },
      },
    ],
  ],
]);

const waitForLive = Effect.fnUntraced(function* waitForLive(
  deadlineMs: number,
  liveAfterMs: number
) {
  const transition = yield* Deferred.make<typeof live>();

  const producer = yield* Deferred.succeed(transition, live).pipe(
    Effect.delay(liveAfterMs),
    Effect.forkChild
  );

  const observed = yield* Deferred.await(transition).pipe(
    Effect.timeoutOption(deadlineMs),
    Effect.forkChild
  );

  yield* TestClock.adjust(Math.min(liveAfterMs, deadlineMs));
  const result = yield* Fiber.join(observed);
  yield* Fiber.interrupt(producer);

  return result;
});

const readScene = Effect.fnUntraced(function* readScene(
  scene: PeopleScene,
  select: boolean,
  selectedRows: number[]
) {
  const matches = [...scene.rows.entries()].filter(([, name]) =>
    matchesPeopleRow(name, scene.attestedName)
  );

  if (matches.length > 1) {
    return yield* new AmbiguousElement();
  }

  const [row] = matches;

  if (row === undefined) {
    return unknown;
  }

  const [index] = row;

  if (select) {
    selectedRows.push(index);
  }

  const matchingPins = scene.pins.filter(({ label }) =>
    matchesMapPin(label, scene.attestedName)
  );

  const [pin] = matchingPins;

  if (pin === undefined) {
    return unknown;
  }

  if (
    matchingPins.some((a) =>
      matchingPins.some(
        (b) => a.city !== b.city || Math.hypot(a.x - b.x, a.y - b.y) > 40
      )
    )
  ) {
    return yield* new AmbiguousElement();
  }

  let elapsed = 0;

  if (select && scene.liveAfterMs !== undefined) {
    const started = yield* Clock.currentTimeMillis;
    const ready = yield* waitForLive(scene.deadlineMs, scene.liveAfterMs);
    const ended = yield* Clock.currentTimeMillis;

    if (Option.isNone(ready)) {
      return unknown;
    }

    elapsed = ended - started;
  }

  const map = filterPeopleMapText(
    {
      ...scene.map,
      city: pin.city,
      freshness: select ? live : now,
      observedAt: scene.map.observedAt + elapsed,
    },
    scene.rows.filter((_, i) => i !== index)
  );

  return Option.match(map, {
    onNone: () => unknown,
    onSome: (location) =>
      ClassifiedPersonLocation.cases.Owned.make({
        owner: "person-a",
        location,
      }),
  });
});

export const openPeopleScene = (
  scenes: readonly PeopleScene[],
  driver: IphoneDriverService
) => {
  const selectedRows: number[] = [];
  const frames = [...scenes];
  let inPeople = false;

  const restore = Effect.sync(() => {
    inPeople = false;
  });

  const personLocation: IphoneDriverService["personLocation"] =
    Effect.fnUntraced(function* personLocation({ select }) {
      const scene = frames.shift();

      if (inPeople || scene === undefined) {
        return yield* new Unavailable();
      }

      inPeople = true;

      return yield* readScene(scene, select === true, selectedRows).pipe(
        Effect.ensuring(restore)
      );
    });

  const currentApp: IphoneDriverService["currentApp"] = Effect.fnUntraced(
    function* currentApp(input) {
      const app = yield* driver.currentApp(input);

      return inPeople ? { ...app, app: { bundleId: "test.people" } } : app;
    }
  );

  return {
    driver: { ...driver, personLocation, currentApp },
    selectedRows: Effect.sync(() => [...selectedRows]),
  };
};
