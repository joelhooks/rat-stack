import { Clock, Deferred, Effect, Equal, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  AmbiguousElement,
  ClassifiedPersonLocation,
  IncompletePeopleTree,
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
  readonly simulatedCity?: string;
}

const ownPin: Pin = {
  label: "Test Friend,Map pin",
  x: 0,
  y: 0,
};

const otherPin: Pin = {
  label: "Test Friend Jr, Map pin",
  x: 60,
  y: 0,
};

interface LiveMapRead {
  readonly afterMs: number;
  readonly streets: readonly string[];
  readonly movingLabel: string;
  readonly hideTargetPin?: true;
  readonly rowPlace?: string | null;
  readonly features?: (typeof PersonLocation.Type)["features"];
  readonly incomplete?: true;
}

type LabelStability = "settled" | "deadline";

export interface PeopleScene {
  readonly attestedName: string;
  readonly rows: readonly string[];
  readonly pins: readonly Pin[];
  readonly map: Omit<
    typeof PersonLocation.Type,
    "city" | "region" | "area" | "freshness"
  >;
  readonly unselectedPlace: string;
  readonly selectedPlace?: string;
  readonly startsSelected?: true;
  readonly selectedPlaceAfterMs?: number;
  readonly liveAfterMs?: number;
  readonly liveMapReads?: readonly [LiveMapRead, ...LiveMapRead[]];
  readonly deadlineMs: number;
}

export const baseScene: PeopleScene = {
  attestedName,
  rows: [attestedName],
  pins: [ownPin],
  map: {
    features: [{ label: "Fixture Library", distancePx: 24 }],
    streets: ["Example Avenue"],
    observedAt: 5000,
  },
  unselectedPlace: "Sampleton, Cedar County",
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

const halfRead = (index: number): LiveMapRead => ({
  afterMs: index * 10,
  streets: ["Partial Road"],
  movingLabel: `Pan ${index}`,
  incomplete: true,
});

const completeRead = (index: number): LiveMapRead => ({
  afterMs: index * 10,
  streets: ["Example Avenue"],
  movingLabel: `Pan ${index}`,
});

const liveMapScene = (
  ...liveMapReads: [LiveMapRead, ...LiveMapRead[]]
): PeopleScene => ({ ...baseScene, liveMapReads });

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
    [
      {
        ...baseScene,
        pins: [
          { ...ownPin, simulatedCity: "Sampleton" },
          { ...near, simulatedCity: "Fableton" },
        ],
      },
    ],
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
        unselectedPlace: "Sampleton, Neighbor County",
      },
    ],
  ],
  [
    "other-name-in-city",
    [
      {
        ...baseScene,
        rows: [attestedName, "Sample Neighbor"],
        unselectedPlace: "Sample City, Cedar County",
      },
    ],
  ],
  [
    "selected-row-area-city",
    [{ ...baseScene, selectedPlace: "Juniper District, Sampleton" }],
  ],
  [
    "unselected-row-hides-area",
    [{ ...baseScene, selectedPlace: "Juniper District, Sampleton" }],
  ],
  ["selected-row-no-area", [{ ...baseScene, selectedPlace: " , Sampleton" }]],
  [
    "selected-row-other-name-in-area",
    [
      {
        ...baseScene,
        rows: [attestedName, "Sample Neighbor"],
        selectedPlace: "Neighbor District, Sampleton",
      },
    ],
  ],
  [
    "selected-row-city-mismatch",
    [{ ...baseScene, selectedPlace: "Juniper District, Fableton" }],
  ],
  ["selected-row-opens-card-on-retap", [baseScene, baseScene]],
  [
    "people-starts-selected",
    [
      {
        ...baseScene,
        startsSelected: true,
        selectedPlace: "Juniper District, Sampleton",
      },
    ],
  ],
  [
    "selected-row-nfc-city",
    [
      {
        ...baseScene,
        unselectedPlace: "Caféton, Cedar County",
        selectedPlace: "Juniper District, Cafe\u0301ton",
      },
    ],
  ],
  [
    "row-place-extra-parts",
    [{ ...baseScene, unselectedPlace: "Sampleton, Cedar County, Fableland" }],
  ],
  [
    "selected-row-place-extra-parts",
    [{ ...baseScene, selectedPlace: "Juniper District, Sampleton, Fableland" }],
  ],
  [
    "row-place-missing-region",
    [{ ...baseScene, unselectedPlace: "Sampleton," }],
  ],
  [
    "selected-row-area-code",
    [{ ...baseScene, selectedPlace: "Gate 746291, Sampleton" }],
  ],
  [
    "selected-row-text-delayed",
    [
      {
        ...baseScene,
        selectedPlace: "Juniper District, Sampleton",
        selectedPlaceAfterMs: 30,
      },
    ],
  ],
  [
    "selected-row-text-past-deadline",
    [
      {
        ...baseScene,
        selectedPlace: "Juniper District, Sampleton",
        selectedPlaceAfterMs: 120,
      },
    ],
  ],
  [
    "live-map-row-city-changes",
    [
      liveMapScene(completeRead(0), {
        ...completeRead(1),
        rowPlace: ", Fableton",
      }),
    ],
  ],
  [
    "live-map-row-disappears",
    [liveMapScene(completeRead(0), { ...completeRead(1), rowPlace: null })],
  ],
  [
    "live-map-tree-gap",
    [
      liveMapScene(
        completeRead(0),
        halfRead(1),
        completeRead(2),
        completeRead(3)
      ),
    ],
  ],
  [
    "live-map-tree-short-deadline",
    [
      {
        ...liveMapScene(halfRead(0), halfRead(1), completeRead(2)),
        deadlineMs: 15,
      },
    ],
  ],
  [
    "live-map-tree-last-incomplete",
    [
      {
        ...liveMapScene(completeRead(0), halfRead(1), completeRead(2)),
        deadlineMs: 15,
      },
    ],
  ],
  [
    "live-map-tree-alternates",
    [
      liveMapScene(
        completeRead(0),
        halfRead(1),
        completeRead(2),
        halfRead(3),
        completeRead(4),
        halfRead(5),
        completeRead(6),
        completeRead(7)
      ),
    ],
  ],
  [
    "live-map-settles-during-motion",
    [
      {
        ...baseScene,
        liveAfterMs: 50,
        liveMapReads: [
          { afterMs: 0, streets: ["Loading Lane"], movingLabel: "North" },
          {
            afterMs: 10,
            streets: ["Example Avenue", "Fixture Lane"],
            features: [{ label: "Loading Plaza", distancePx: 40 }],
            movingLabel: "East",
          },
          {
            afterMs: 20,
            streets: ["Fixture Lane", "Example Avenue"],
            features: [{ label: "Fixture Library", distancePx: 35 }],
            movingLabel: "South",
          },
          {
            afterMs: 30,
            streets: ["Example Avenue", "Fixture Lane"],
            features: [{ label: "Fixture Library", distancePx: 12 }],
            movingLabel: "West",
          },
          { afterMs: 40, streets: ["Late Road"], movingLabel: "North" },
        ],
      },
    ],
  ],
  [
    "live-map-label-deadline",
    [
      {
        ...baseScene,
        liveAfterMs: 50,
        liveMapReads: [
          { afterMs: 0, streets: ["Loading Lane"], movingLabel: "North" },
          { afterMs: 20, streets: ["Middle Street"], movingLabel: "East" },
          { afterMs: 40, streets: ["Latest Road"], movingLabel: "South" },
          { afterMs: 60, streets: ["Past Deadline Way"], movingLabel: "West" },
        ],
      },
    ],
  ],
  [
    "live-map-loses-target-pin",
    [
      {
        ...baseScene,
        pins: [ownPin, otherPin],
        liveMapReads: [
          { afterMs: 0, streets: ["Example Avenue"], movingLabel: "North" },
          {
            afterMs: 10,
            streets: ["Example Avenue"],
            movingLabel: "East",
            hideTargetPin: true,
          },
        ],
      },
    ],
  ],
  [
    "live-map-tree-recovers",
    [
      {
        ...baseScene,
        liveMapReads: [
          halfRead(0),
          halfRead(1),
          halfRead(2),
          halfRead(3),
          { afterMs: 40, streets: ["Example Avenue"], movingLabel: "South" },
          { afterMs: 50, streets: ["Example Avenue"], movingLabel: "West" },
        ],
      },
    ],
  ],
  [
    "live-map-tree-stays-incomplete",
    [
      {
        ...baseScene,
        liveMapReads: [
          halfRead(0),
          ...Array.from({ length: 6 }, (_, i) => halfRead(i + 1)),
        ],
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

const waitForTransition = Effect.fnUntraced(function* waitForTransition<A>(
  deadlineMs: number,
  afterMs: number,
  value: A
) {
  const transition = yield* Deferred.make<A>();

  const producer = yield* Deferred.succeed(transition, value).pipe(
    Effect.delay(afterMs),
    Effect.forkChild
  );

  const observed = yield* Deferred.await(transition).pipe(
    Effect.timeoutOption(deadlineMs),
    Effect.forkChild
  );

  yield* TestClock.adjust(Math.min(afterMs, deadlineMs));
  const result = yield* Fiber.join(observed);
  yield* Fiber.interrupt(producer);

  return result;
});

const mapFrame = (
  read: LiveMapRead,
  scene: PeopleScene,
  row: { readonly name: string; readonly place: string }
) => ({
  row:
    read.rowPlace === null
      ? null
      : { ...row, place: read.rowPlace ?? row.place },
  pins: scene.pins
    .filter(
      ({ label }) => !read.hideTargetPin || !matchesMapPin(label, row.name)
    )
    .map((pin) => ({ ...pin, x: pin.x + read.afterMs })),
  chrome: { label: read.movingLabel, x: read.afterMs },
  streets: read.streets,
  features: read.features ?? scene.map.features,
  incomplete: read.incomplete === true,
});

const targetEvidence = (
  { row, pins }: ReturnType<typeof mapFrame>,
  name: string
) => ({
  row,
  pins: pins
    .filter(({ label }) => matchesMapPin(label, name))
    .map(({ label }) => label),
});

const mapLabels = ({ streets, features }: ReturnType<typeof mapFrame>) => ({
  streets: [...new Set(streets)].toSorted(),
  features: [...new Set(features.map(({ label }) => label))].toSorted(),
});

interface CapturedLabels {
  readonly streets: readonly string[];
  readonly features: (typeof PersonLocation.Type)["features"];
  readonly capturedAfterMs: number;
  readonly stability: LabelStability;
}

const observeLiveMap = Effect.fnUntraced(function* observeLiveMap(
  scene: PeopleScene,
  reads: readonly [LiveMapRead, ...LiveMapRead[]],
  row: { readonly name: string; readonly place: string },
  budgetMs: number,
  recordTreeRead: () => void
): Effect.fn.Return<Option.Option<CapturedLabels>, IncompletePeopleTree> {
  const maxRereads = 5;

  let latest:
    | { frame: ReturnType<typeof mapFrame>; capturedAfterMs: number }
    | undefined;

  let lastReadMs = 0;
  let lastTreeIncomplete = false;
  let readCount = 0;

  for (const read of reads) {
    if (readCount > maxRereads || read.afterMs > budgetMs) {
      break;
    }

    yield* TestClock.adjust(read.afterMs - lastReadMs);
    lastReadMs = read.afterMs;
    readCount += 1;
    recordTreeRead();

    const frame = mapFrame(read, scene, row);

    if (frame.incomplete) {
      lastTreeIncomplete = true;
      continue;
    }

    const evidence = targetEvidence(frame, row.name);

    if (
      evidence.row === null ||
      !matchesPeopleRow(evidence.row.place, row.place) ||
      evidence.pins.length === 0 ||
      (latest !== undefined &&
        !Equal.equals(
          targetEvidence(latest.frame, row.name).pins,
          evidence.pins
        ))
    ) {
      return Option.none();
    }

    if (
      !lastTreeIncomplete &&
      latest !== undefined &&
      Equal.equals(mapLabels(latest.frame), mapLabels(frame))
    ) {
      return Option.some({
        streets: frame.streets,
        features: frame.features,
        capturedAfterMs: read.afterMs,
        stability: "settled",
      });
    }

    latest = { frame, capturedAfterMs: read.afterMs };
    lastTreeIncomplete = false;
  }

  if (readCount <= maxRereads || !lastTreeIncomplete) {
    yield* TestClock.adjust(budgetMs - lastReadMs);
  }

  if (lastTreeIncomplete || latest === undefined) {
    return yield* new IncompletePeopleTree();
  }

  return Option.some({
    streets: latest.frame.streets,
    features: latest.frame.features,
    capturedAfterMs: latest.capturedAfterMs,
    stability: "deadline",
  });
});

const withArea = (
  location: Omit<typeof PersonLocation.Type, "area">,
  area: string | undefined
) => (area === undefined || area === "" ? location : { ...location, area });

const placeParts = (place: string) => {
  const parts = place.split(",").map((part) => part.trim());
  const [first, second] = parts;

  return parts.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    second !== ""
    ? Option.some({ first, second })
    : Option.none();
};

const selectedPlaceFor = Effect.fnUntraced(function* selectedPlaceFor(
  scene: PeopleScene,
  city: string
) {
  const place = scene.selectedPlace ?? `, ${city}`;

  return scene.selectedPlaceAfterMs === undefined
    ? Option.some(place)
    : yield* waitForTransition(
        scene.deadlineMs,
        scene.selectedPlaceAfterMs,
        place
      );
});

const readScene = Effect.fnUntraced(function* readScene(
  scene: PeopleScene,
  select: boolean,
  tapRow: (index: number) => void,
  readUnselectedPlace: () => string,
  labelStability: LabelStability[],
  recordTreeRead: () => void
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

  const [index, name] = row;
  const unselected = placeParts(readUnselectedPlace());

  if (Option.isNone(unselected) || unselected.value.first === "") {
    return unknown;
  }

  const { first: city, second: region } = unselected.value;
  const started = yield* Clock.currentTimeMillis;
  let area: string | undefined;
  let place = scene.unselectedPlace;

  if (select) {
    tapRow(index);

    const selected = yield* selectedPlaceFor(scene, city);

    if (Option.isNone(selected)) {
      return unknown;
    }

    place = selected.value;

    const parts = placeParts(place);

    if (Option.isNone(parts) || !matchesPeopleRow(parts.value.second, city)) {
      return unknown;
    }

    area = parts.value.first;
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
        (b) =>
          a.simulatedCity !== b.simulatedCity ||
          Math.hypot(a.x - b.x, a.y - b.y) > 40
      )
    )
  ) {
    return yield* new AmbiguousElement();
  }

  const afterPlace = yield* Clock.currentTimeMillis;

  if (select && scene.liveAfterMs !== undefined) {
    const ready = yield* waitForTransition(
      Math.max(0, scene.deadlineMs - (afterPlace - started)),
      Math.max(0, scene.liveAfterMs - (afterPlace - started)),
      live
    );

    if (Option.isNone(ready)) {
      return unknown;
    }
  }

  const liveAt = yield* Clock.currentTimeMillis;
  let elapsed = liveAt - started;
  let { streets, features } = scene.map;

  if (select && scene.liveMapReads !== undefined) {
    const observed = yield* observeLiveMap(
      scene,
      scene.liveMapReads,
      { name, place },
      scene.deadlineMs - elapsed,
      recordTreeRead
    );

    if (Option.isNone(observed)) {
      return unknown;
    }

    const {
      streets: capturedStreets,
      features: capturedFeatures,
      capturedAfterMs,
      stability,
    } = observed.value;

    streets = capturedStreets;
    features = capturedFeatures;
    elapsed += capturedAfterMs;
    labelStability.push(stability);
  }

  const map = filterPeopleMapText(
    withArea(
      {
        ...scene.map,
        city,
        region,
        streets,
        features,
        freshness: select ? live : now,
        observedAt: scene.map.observedAt + elapsed,
      },
      select ? area : undefined
    ),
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
  const labelStability: LabelStability[] = [];
  const frames = [...scenes];
  let peopleTabTaps = 0;
  let treeReads = 0;

  const recordTreeRead = () => {
    treeReads += 1;
  };

  let screen: "origin" | "people" | "selected" | "card" = "origin";

  const tapRow = () => {
    screen = screen === "selected" ? "card" : "selected";
  };

  const selectRow = (index: number) => {
    selectedRows.push(index);
    tapRow();
  };

  const tapPeopleTab = () => {
    peopleTabTaps += 1;
    screen = "people";
  };

  const restore = Effect.sync(() => {
    if (screen === "selected") {
      tapPeopleTab();
    }

    if (screen === "people") {
      screen = "origin";
    }
  });

  const personLocation: IphoneDriverService["personLocation"] =
    Effect.fnUntraced(function* personLocation({ select }) {
      const scene = frames.shift();

      if (screen !== "origin" || scene === undefined) {
        return yield* new Unavailable();
      }

      screen = scene.startsSelected ? "selected" : "people";

      if (scene.startsSelected) {
        tapPeopleTab();
      }

      const readUnselectedPlace = () =>
        screen === "selected"
          ? (scene.selectedPlace ?? "")
          : scene.unselectedPlace;

      return yield* readScene(
        scene,
        select === true,
        selectRow,
        readUnselectedPlace,
        labelStability,
        recordTreeRead
      ).pipe(Effect.ensuring(restore));
    });

  const currentApp: IphoneDriverService["currentApp"] = Effect.fnUntraced(
    function* currentApp(input) {
      const app = yield* driver.currentApp(input);

      return screen === "origin"
        ? app
        : { ...app, app: { bundleId: "test.people" } };
    }
  );

  return {
    driver: { ...driver, personLocation, currentApp },
    selectedRows: Effect.sync(() => [...selectedRows]),
    peopleTabTaps: Effect.sync(() => peopleTabTaps),
    treeReads: Effect.sync(() => treeReads),
    labelStability: Effect.sync(() => [...labelStability]),
  };
};
