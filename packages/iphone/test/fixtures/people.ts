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
  readonly selectedPlaceAfterMs?: number | "never";
  readonly liveAfterMs?: number;
  readonly liveMapReads?: readonly [LiveMapRead, ...LiveMapRead[]];
  readonly spreadFeaturelessReads?: true;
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
    "selected-row-text-unchanged",
    [
      {
        ...baseScene,
        selectedPlace: "Juniper District, Sampleton",
        selectedPlaceAfterMs: "never",
      },
    ],
  ],
  [
    "selected-row-text-changes-to-invalid",
    [
      {
        ...baseScene,
        selectedPlace: "Sampleton,  Cedar County",
        selectedPlaceAfterMs: 30,
      },
    ],
  ],
  [
    "live-map-row-area-changes",
    [
      {
        ...liveMapScene(completeRead(0), {
          ...completeRead(1),
          rowPlace: "Alder District, Sampleton",
        }),
        selectedPlace: "Juniper District, Sampleton",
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
        rows: [attestedName, "Sample Neighbor"],
        liveAfterMs: 50,
        liveMapReads: [
          {
            afterMs: 0,
            streets: ["Example Avenue", "Loading Lane"],
            features: [],
            movingLabel: "North",
          },
          {
            afterMs: 10,
            streets: ["Example Avenue", "First Road"],
            features: [],
            movingLabel: "East",
          },
          {
            afterMs: 20,
            streets: ["Example Avenue", "Second Road"],
            features: [],
            movingLabel: "South",
          },
          {
            afterMs: 30,
            streets: ["Example Avenue", "Third Road"],
            features: [
              { label: "Fixture Library", distancePx: 35 },
              { label: "Model Park", distancePx: 41 },
              { label: "Model Museum", distancePx: 50 },
              { label: "Example Plaza", distancePx: 44 },
              { label: "Test Station", distancePx: 60 },
            ],
            movingLabel: "West",
          },
          {
            afterMs: 40,
            streets: ["Example Avenue", "Fixture Lane", "Neighbor Road"],
            features: [
              { label: "Model Park", distancePx: 19 },
              { label: "Test Station", distancePx: 55 },
              { label: "Fixture Library", distancePx: 12 },
              { label: "Example Plaza", distancePx: 19 },
              { label: "Model Museum", distancePx: 30 },
            ],
            movingLabel: "North",
          },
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
        selectedPlace: "Juniper District, Sampleton",
        liveMapReads: [
          {
            afterMs: 0,
            streets: ["Example Avenue", "Loading Lane"],
            features: [{ label: "Model Park", distancePx: 24 }],
            movingLabel: "North",
          },
          {
            afterMs: 20,
            streets: ["Example Avenue", "Middle Street"],
            features: [{ label: "Example Plaza", distancePx: 24 }],
            movingLabel: "East",
          },
          {
            afterMs: 40,
            streets: ["Example Avenue", "Latest Road"],
            rowPlace: "Alder District, Sampleton",
            movingLabel: "South",
          },
          {
            afterMs: 60,
            streets: ["Example Avenue", "Past Deadline Way"],
            rowPlace: "Birch District, Sampleton",
            movingLabel: "West",
          },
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
    "live-map-pairs-across-selected-text",
    [
      {
        ...liveMapScene(
          {
            ...completeRead(0),
            streets: ["Example Avenue", "Loading Road"],
            features: [],
          },
          ...Array.from({ length: 4 }, (_, i) => ({
            ...completeRead(i + 1),
            streets: ["Example Avenue", `Map Lane ${i + 1}`],
            features: [{ label: "Example Plaza", distancePx: 40 }],
          })),
          { ...completeRead(5), streets: ["Example Avenue", "Alder Road"] },
          { ...completeRead(6), streets: ["Example Avenue", "Fixture Lane"] }
        ),
        selectedPlace: "Juniper District, Sampleton",
        selectedPlaceAfterMs: 60,
      },
    ],
  ],
  [
    "live-map-spreads-featureless-reads",
    [
      {
        ...liveMapScene(
          { ...completeRead(0), features: [] },
          {
            ...completeRead(0),
            afterMs: 65,
            streets: ["Example Avenue", "Noise Lane"],
          },
          {
            ...completeRead(0),
            afterMs: 85,
            streets: ["Example Avenue", "Noise Road"],
          }
        ),
        rows: [attestedName, "Noise Neighbor"],
        spreadFeaturelessReads: true,
      },
    ],
  ],
  [
    "live-map-tree-cap-includes-pre-live",
    [
      {
        ...liveMapScene(
          halfRead(-5),
          halfRead(-4),
          halfRead(-3),
          halfRead(-2),
          halfRead(-1),
          completeRead(0),
          { ...completeRead(1), streets: ["Example Avenue", "Late Road"] }
        ),
        liveAfterMs: 50,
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
  frame: ReturnType<typeof mapFrame>,
  name: string,
  previousPins?: readonly string[]
) => {
  const { row } = frame;

  const pins = frame.pins
    .filter(({ label }) => matchesMapPin(label, name))
    .map(({ label }) => label);

  return row === null ||
    pins.length === 0 ||
    (previousPins !== undefined && !Equal.equals(previousPins, pins))
    ? Option.none()
    : Option.some({ row, pins });
};

const featureLabels = ({ features }: ReturnType<typeof mapFrame>) =>
  [...new Set(features.map(({ label }) => label))].toSorted();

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

const selectedArea = (
  place: string,
  city: string,
  unchangedPlaceAtDeadline?: string
) => {
  if (place === unchangedPlaceAtDeadline) {
    return Option.some("");
  }

  return placeParts(place).pipe(
    Option.filter(({ second }) => matchesPeopleRow(second, city)),
    Option.map(({ first }) => first)
  );
};

interface CapturedLabels {
  readonly streets: readonly string[];
  readonly features: (typeof PersonLocation.Type)["features"];
  readonly capturedAfterMs: number;
  readonly area: string;
  readonly stability: LabelStability;
}

const nearestFeatures = (features: (typeof PersonLocation.Type)["features"]) =>
  features
    .map((feature, order) => ({ feature, order }))
    .toSorted(
      (a, b) => a.feature.distancePx - b.feature.distancePx || a.order - b.order
    )
    .slice(0, 4)
    .map(({ feature }) => feature);

const captureLabels = (
  { streets, features }: ReturnType<typeof mapFrame>,
  area: string,
  capturedAfterMs: number
) => ({ streets, features: nearestFeatures(features), area, capturedAfterMs });

const maxRereads = 5;

const spreadMapLooks = function* spreadMapLooks(
  frames: readonly [LiveMapRead, ...LiveMapRead[]],
  deadlineMs: number
) {
  const quickIntervalMs = 10;
  let afterMs = 0;

  for (let look = 0; look <= maxRereads && afterMs <= deadlineMs; look += 1) {
    const sampleAt = afterMs;

    const frame =
      frames.findLast((candidate) => candidate.afterMs <= sampleAt) ??
      frames[0];

    yield { ...frame, afterMs };

    if (afterMs >= deadlineMs) {
      return;
    }

    if (look < maxRereads) {
      afterMs +=
        frame.features?.length === 0
          ? Math.ceil((deadlineMs - afterMs) / (maxRereads - look))
          : quickIntervalMs;
    }
  }
};

interface LiveTarget {
  readonly row: { readonly name: string; readonly place: string };
  readonly city: string;
  readonly unselectedPlace: string;
}

const placeAtLook = (
  scene: PeopleScene,
  target: LiveTarget,
  elapsed: number
) => {
  const pending =
    scene.selectedPlaceAfterMs === "never" ||
    elapsed < (scene.selectedPlaceAfterMs ?? 0);

  const waiting = pending && elapsed < scene.deadlineMs;

  return {
    waiting,
    row: {
      ...target.row,
      place: pending ? target.unselectedPlace : target.row.place,
    },
    unchangedPlaceAtDeadline:
      pending && !waiting ? target.unselectedPlace : undefined,
  };
};

const observeLiveMap = Effect.fnUntraced(function* observeLiveMap(
  scene: PeopleScene,
  frames: readonly [LiveMapRead, ...LiveMapRead[]],
  target: LiveTarget,
  recordTreeRead: () => void
): Effect.fn.Return<Option.Option<CapturedLabels>, IncompletePeopleTree> {
  let latest: Omit<CapturedLabels, "stability"> | undefined;
  let previousLabels: string[] = [];
  let targetPins: string[] | undefined;
  let lastReadMs = 0;
  let lastTreeIncomplete = false;
  let budgetedLooks = 0;

  const reads = scene.spreadFeaturelessReads
    ? spreadMapLooks(frames, scene.deadlineMs)
    : frames;

  for (const read of reads) {
    const capturedAfterMs = (scene.liveAfterMs ?? 0) + read.afterMs;

    if (budgetedLooks > maxRereads || capturedAfterMs > scene.deadlineMs) {
      break;
    }

    yield* TestClock.adjust(capturedAfterMs - lastReadMs);
    lastReadMs = capturedAfterMs;
    recordTreeRead();

    const place = placeAtLook(scene, target, capturedAfterMs);
    const frame = mapFrame(read, scene, place.row);

    if (frame.incomplete || !place.waiting) {
      budgetedLooks += 1;
    }

    if (frame.incomplete) {
      lastTreeIncomplete = true;
      previousLabels = [];
      continue;
    }

    lastTreeIncomplete = false;

    if (read.afterMs < 0) {
      continue;
    }

    const evidence = targetEvidence(frame, target.row.name, targetPins);

    if (Option.isNone(evidence)) {
      return Option.none();
    }

    const { row, pins } = evidence.value;
    targetPins = pins;
    const labels = featureLabels(frame);

    const settled = labels.length > 0 && Equal.equals(previousLabels, labels);

    previousLabels = labels;

    if (place.waiting) {
      continue;
    }

    const area = selectedArea(
      row.place,
      target.city,
      place.unchangedPlaceAtDeadline
    );

    if (Option.isNone(area)) {
      return Option.none();
    }

    const capture = captureLabels(frame, area.value, capturedAfterMs);

    if (settled) {
      return Option.some({ ...capture, stability: "settled" });
    }

    latest = capture;
  }

  if (budgetedLooks <= maxRereads) {
    yield* TestClock.adjust(scene.deadlineMs - lastReadMs);
  }

  if (lastTreeIncomplete) {
    return yield* new IncompletePeopleTree();
  }

  return latest === undefined
    ? Option.none()
    : Option.some({ ...latest, stability: "deadline" });
});

const withArea = (
  location: Omit<typeof PersonLocation.Type, "area">,
  area: string | undefined
) => (area === undefined || area === "" ? location : { ...location, area });

const selectedPlaceFor = Effect.fnUntraced(function* selectedPlaceFor(
  scene: PeopleScene,
  city: string,
  unselectedPlace: string
) {
  const place = scene.selectedPlace ?? `, ${city}`;

  if (scene.selectedPlaceAfterMs === undefined) {
    return place;
  }

  if (scene.selectedPlaceAfterMs === "never") {
    yield* TestClock.adjust(scene.deadlineMs);

    return unselectedPlace;
  }

  const selected = yield* waitForTransition(
    scene.deadlineMs,
    scene.selectedPlaceAfterMs,
    place
  );

  return Option.getOrElse(selected, () => unselectedPlace);
});

const readSelectedArea = Effect.fnUntraced(function* readSelectedArea(
  scene: PeopleScene,
  city: string,
  unselectedPlace: string,
  started: number
) {
  const place = yield* selectedPlaceFor(scene, city, unselectedPlace);

  const parsed =
    place === unselectedPlace ? Option.none() : selectedArea(place, city);

  if (Option.isSome(parsed)) {
    return parsed;
  }

  const observedAt = yield* Clock.currentTimeMillis;
  yield* TestClock.adjust(scene.deadlineMs - (observedAt - started));

  return place === unselectedPlace ? Option.some("") : Option.none();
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
  const unselectedPlace = readUnselectedPlace();
  const unselected = placeParts(unselectedPlace);

  if (Option.isNone(unselected) || unselected.value.first === "") {
    return unknown;
  }

  const { first: city, second: region } = unselected.value;
  const started = yield* Clock.currentTimeMillis;
  let area: string | undefined;

  if (select) {
    tapRow(index);

    if (scene.liveMapReads === undefined) {
      const observedArea = yield* readSelectedArea(
        scene,
        city,
        unselectedPlace,
        started
      );

      if (Option.isNone(observedArea)) {
        return unknown;
      }

      area = observedArea.value;
    }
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

  if (
    select &&
    scene.liveMapReads === undefined &&
    scene.liveAfterMs !== undefined
  ) {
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
      {
        row: { name, place: scene.selectedPlace ?? `, ${city}` },
        city,
        unselectedPlace,
      },
      recordTreeRead
    );

    if (Option.isNone(observed)) {
      return unknown;
    }

    const {
      streets: capturedStreets,
      features: capturedFeatures,
      capturedAfterMs,
      area: capturedArea,
      stability,
    } = observed.value;

    streets = capturedStreets;
    features = capturedFeatures;
    area = capturedArea;
    elapsed = capturedAfterMs;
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
