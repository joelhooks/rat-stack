import { Clock, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  AmbiguousElement,
  ClassifiedPersonLocation,
  LocationFreshness,
} from "../../src/driver.js";
import type { IphoneDriverService, PersonLocation } from "../../src/driver.js";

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

interface PeopleScene {
  readonly attestedName: string;
  readonly rows: readonly string[];
  readonly pins: readonly Pin[];
  readonly map: Omit<typeof PersonLocation.Type, "city" | "freshness">;
  readonly liveAfterMs?: number;
  readonly deadlineMs: number;
}

const baseScene: PeopleScene = {
  attestedName,
  rows: [attestedName],
  pins: [ownPin],
  map: {
    region: "Test Region",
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

export const peopleScenes = new Map<string, PeopleScene>([
  ["shared-people-list", shared],
  [
    "canonically-equivalent-name",
    {
      ...baseScene,
      attestedName: "Test Friénd",
      rows: ["Test Frie\u0301nd"],
      pins: [{ ...ownPin, label: "Test Frie\u0301nd, Map pin" }],
    },
  ],
  [
    "duplicate-person-rows",
    { ...baseScene, rows: [attestedName, attestedName] },
  ],
  [
    "no-matching-person-row",
    { ...baseScene, rows: ["Test Friend Jr", "A Test Friend"] },
  ],
  [
    "other-person-pin-only",
    { ...baseScene, rows: [attestedName, "Test Friend Jr"], pins: [otherPin] },
  ],
  ["coincident-person-pins", { ...baseScene, pins: [ownPin, ownPin] }],
  [
    "nearby-person-pins",
    { ...baseScene, pins: [ownPin, { ...ownPin, x: 24, y: 32 }] },
  ],
  [
    "separated-person-pins",
    { ...baseScene, pins: [ownPin, { ...ownPin, x: 30, y: 30 }] },
  ],
  ["away-without-pin", { ...baseScene, pins: [] }],
  ["delayed-live", { ...baseScene, liveAfterMs: 50 }],
  ["past-live-deadline", { ...baseScene, liveAfterMs: 150 }],
]);

const words = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .match(/\p{L}+/gu) ?? [];

export const filterSyntheticMap = (
  map: PeopleScene["map"],
  otherNames: readonly string[]
) => {
  const excluded = new Set(otherNames.flatMap(words));

  const safe = (text: string) =>
    words(text).every((word) => !excluded.has(word));

  return {
    ...map,
    features: map.features.filter(({ label }) => safe(label)),
    streets: map.streets.filter(safe),
  };
};

const waitForLive = Effect.fnUntraced(function* waitForLive(
  deadlineMs: number,
  liveAfterMs: number
) {
  const observed = yield* Effect.succeed(live).pipe(
    Effect.delay(liveAfterMs),
    Effect.timeoutOption(deadlineMs),
    Effect.forkChild
  );

  yield* TestClock.adjust(Math.min(liveAfterMs, deadlineMs));

  return yield* Fiber.join(observed);
});

export const openPeopleScene = (scene: PeopleScene) => {
  const selectedRows: number[] = [];

  const personLocation: IphoneDriverService["personLocation"] =
    Effect.fnUntraced(function* personLocation({ select }) {
      const attested = scene.attestedName.normalize("NFC");

      const matches = [...scene.rows.entries()].filter(
        ([, name]) => name.normalize("NFC") === attested
      );

      if (matches.length > 1) {
        return yield* new AmbiguousElement();
      }

      const [row] = matches;

      if (row === undefined) {
        return unknown;
      }

      const [index] = row;

      if (select === true) {
        selectedRows.push(index);
      }

      const matchingPins = scene.pins.filter(
        ({ label }) =>
          label.replace(/, ?Map pin$/u, "").normalize("NFC") === attested
      );

      const [pin] = matchingPins;

      if (pin === undefined) {
        return unknown;
      }

      if (
        matchingPins.some((a) =>
          matchingPins.some((b) => Math.hypot(a.x - b.x, a.y - b.y) > 40)
        )
      ) {
        return yield* new AmbiguousElement();
      }

      const map = filterSyntheticMap(
        scene.map,
        scene.rows.filter((_, i) => i !== index)
      );

      let freshness: typeof LocationFreshness.Type = now;
      let elapsed = 0;

      if (select === true && scene.liveAfterMs !== undefined) {
        const started = yield* Clock.currentTimeMillis;
        const ready = yield* waitForLive(scene.deadlineMs, scene.liveAfterMs);
        const ended = yield* Clock.currentTimeMillis;

        if (Option.isNone(ready)) {
          return unknown;
        }

        freshness = ready.value;
        elapsed = ended - started;
      } else if (select === true) {
        freshness = live;
      }

      return ClassifiedPersonLocation.cases.Owned.make({
        owner: "person-a",
        location: {
          ...map,
          city: pin.city,
          freshness,
          observedAt: map.observedAt + elapsed,
        },
      });
    });

  return { personLocation, selectedRows: Effect.sync(() => [...selectedRows]) };
};
