import type { Patch } from "./patch.js";
import {
  BuiltOn,
  MorphApproved,
  PointsLocked,
  RegionClaimed,
  SeamNeedsBoth,
  StaleRevision,
  VersionNeeded,
} from "./refusals.js";
import type {
  Before,
  Claim,
  Landed,
  SharedState,
  Speaker,
  Stamp,
} from "./shared-model.js";
import { weightsName } from "./skin.js";

type State = typeof SharedState.Type;

type StampOf = typeof Stamp.Type;

type Stamps = State["points"];

type Written = typeof Patch.Type;

type Who = typeof Speaker.Type;

export const partStamp = (name: string) => `part:${name}`;

export const layerStamp = (name: string) => `layer:${name}`;

const nameStamp = (name: string) => `name:${name}`;

export const SKELETON = "skeleton:";

export const SETTINGS = "settings:";

export const live = ({ until }: typeof Claim.Type, now: number) => until > now;

export const has = (stamps: Stamps, id: string) =>
  stamps[id] !== undefined && !stamps[id].gone;

export const didAt = (state: State, revision: number) =>
  Object.values(state.agents)
    .flatMap(({ moves }) => moves)
    .find((move) => move.revision === revision)?.did ?? "an earlier move";

const isNew = (id: string) => id.startsWith("+.");

const bornIn = (id: string) => Number(id.split(".")[0]);

const ownPoint = (id: string) => id.replace(/R$/u, "");

export const layersIn = (patch: Written) => [
  ...(patch.morphs ?? []).map(({ name, madeOn }) => ({ name, madeOn })),
  ...(patch.weights ?? []).map(({ part, madeOn }) => ({
    name: weightsName(part),
    madeOn,
  })),
];

export const footOf = (stamp: StampOf) => [
  ...stamp.corners,
  ...Object.values(stamp.joints ?? {}).flat(),
];

const isLayer = (id: string) => id.startsWith(layerStamp(""));

interface Step {
  readonly by: string;
  readonly changed: number;
  readonly withdraws?: true;
}

const stepsOf = ({
  past = [],
  by,
  changed,
  value,
}: StampOf): readonly Step[] => [
  ...past,
  { by, changed, ...(value === undefined ? undefined : { withdraws: true }) },
];

const latest = <A extends { readonly changed: number }>(all: readonly A[]) =>
  all.toSorted((a, b) => b.changed - a.changed)[0];

const forgets = ({ forgot = {} }: StampOf, since: number): readonly Step[] =>
  Object.entries(forgot).flatMap(([by, changed]) =>
    changed > since ? [{ by, changed }] : []
  );

const standingOf = (all: readonly Step[], since: number): readonly Step[] => {
  const steps: Step[] = [];

  for (const step of all) {
    const last = steps.at(-1);

    if (step.changed <= since) {
      continue;
    }

    if (
      step.withdraws === true &&
      last !== undefined &&
      last.withdraws === undefined
    ) {
      steps.pop();
    } else {
      steps.push(step);
    }
  }

  return steps;
};

const standingSteps = (stamp: StampOf, since: number) =>
  standingOf(stepsOf(stamp), since);

export const isAsItWas = (stamp: StampOf | undefined, since: number) =>
  stamp === undefined ||
  (standingSteps(stamp, since).length === 0 &&
    forgets(stamp, since).length === 0);

export const theirsSince = (
  stamp: StampOf | undefined,
  name: string,
  since: number
): Step | undefined => {
  if (stamp === undefined) {
    return undefined;
  }

  return (
    standingSteps(stamp, since).findLast(({ by }) => by !== name) ??
    latest(forgets(stamp, since).filter(({ by }) => by !== name))
  );
};

const valueOf = ({ value, changed }: Pick<StampOf, "value" | "changed">) =>
  value ?? changed;

const inPlaceAt = (stamp: StampOf, value: number, revision: number) => {
  const until = stepsOf(stamp).filter(({ changed }) => changed <= revision);

  return (
    value <= revision &&
    forgets(stamp, value).length === 0 &&
    standingOf(until, value).length === 0
  );
};

const holeOf = (corners: readonly string[]) => corners.toSorted().join("|");

interface Touch {
  readonly table: "points" | "faces" | "names";
  readonly id: string;
  readonly gone: boolean;
  readonly corners: readonly string[];
  readonly part?: string;
  readonly hole?: string;
  readonly locked?: boolean;
  readonly joints?: Readonly<Record<string, readonly string[]>>;
}

const used = (
  before: readonly string[],
  points: readonly { readonly id: string; readonly keeps: boolean }[]
) => {
  const next = new Set(before);

  for (const { id, keeps } of points) {
    if (keeps) {
      next.add(id);
    } else {
      next.delete(id);
    }
  }

  return next;
};

const weightsTouch = (
  before: StampOf | undefined,
  { part, points }: NonNullable<Written["weights"]>[number]
): Touch => {
  const joints = new Map(
    Object.entries(before?.joints ?? {}).map(([joint, ids]) => [
      joint,
      new Set(ids),
    ])
  );

  for (const { id, was, now } of points) {
    for (const [joint] of was ?? []) {
      joints.get(joint)?.delete(id);
    }

    for (const [joint] of now ?? []) {
      joints.set(joint, (joints.get(joint) ?? new Set()).add(id));
    }
  }

  const held = [...joints].filter(([, ids]) => ids.size > 0);

  return {
    table: "names",
    id: layerStamp(weightsName(part)),
    gone: false,
    corners: [],
    joints: Object.fromEntries(held.map(([joint, ids]) => [joint, [...ids]])),
  };
};

const morphTouch = (
  before: StampOf | undefined,
  { name, points }: NonNullable<Written["morphs"]>[number]
): Touch => {
  const sides = used(
    before?.corners ?? [],
    points.map(({ id, now }) => ({
      id,
      keeps: now?.some((value) => value !== 0) === true,
    }))
  );

  return {
    table: "names",
    id: layerStamp(name),
    gone: false,
    corners: [...sides],
  };
};

export const touchesOf = (state: State, patch: Written): readonly Touch[] => [
  ...patch.points.map(({ id, now }) => ({
    table: "points" as const,
    id,
    gone: now === null,
    corners: [],
  })),
  ...patch.faces.map(({ id, was, now, part }) => ({
    table: "faces" as const,
    id,
    gone: now === null,
    corners: now ?? [],
    ...(now === null && was !== null ? { hole: holeOf(was) } : undefined),
    ...(part === undefined ? undefined : { part }),
  })),
  ...patch.names.map(({ name, now }) => ({
    table: "names" as const,
    id: nameStamp(name),
    gone: now === null,
    corners: now?.points ?? [],
    locked: now?.locked === true,
  })),
  ...(patch.parts ?? []).map(({ name, now }) => ({
    table: "names" as const,
    id: partStamp(name),
    gone: now === null,
    corners: [],
  })),
  ...(patch.morphs ?? []).map((one) =>
    morphTouch(state.names[layerStamp(one.name)], one)
  ),
  ...(patch.weights ?? []).map((one) =>
    weightsTouch(state.names[layerStamp(weightsName(one.part))], one)
  ),
  ...(patch.skeleton === undefined
    ? []
    : [
        {
          table: "names" as const,
          id: SKELETON,
          gone: patch.skeleton.now === null,
          corners: (patch.skeleton.now ?? []).map(({ name }) => name),
        },
      ]),
  ...(patch.settings === undefined
    ? []
    : [{ table: "names" as const, id: SETTINGS, gone: false, corners: [] }]),
];

const spoken = (id: string) => {
  const cut = id.indexOf(":");
  const [kind, name] = [id.slice(0, cut + 1), id.slice(cut + 1)];

  if (id.endsWith(weightsName(null))) {
    return `the weights of ${name.replace(/\/?:weights$/u, "") || "the model"}`;
  }

  return (
    {
      [nameStamp("")]: `the name ${name}`,
      [layerStamp("")]: `the morph ${name}`,
      [partStamp("")]: `the part ${name}`,
      [SKELETON]: "the skeleton",
      [SETTINGS]: "the model's settings",
    }[kind] ?? id
  );
};

interface Concern {
  readonly id: string;
  readonly by: string;
  readonly changed: number;
}

const concern = (
  id: string,
  { by, changed }: { readonly by: string; readonly changed: number }
): Concern => ({ id, by, changed });

const blamed = (
  id: string,
  stamp: StampOf,
  name: string,
  since: number
): Concern => concern(id, theirsSince(stamp, name, since) ?? stamp);

interface Change {
  readonly state: State;
  readonly patch: Written;
  readonly touches: readonly Touch[];
}

const stampOf = ({ state }: Change, { table, id }: Touch) => state[table][id];

const goneIn = ({ patch }: Change) =>
  new Set(patch.points.flatMap(({ id, now }) => (now === null ? [id] : [])));

const missingGround = (change: Change): readonly Concern[] => {
  const { state, touches, patch } = change;

  const restored = new Set(
    patch.points.flatMap(({ id, now }) => (now === null ? [] : [id]))
  );

  const wanted = new Set([
    ...patch.faces.flatMap(({ now }) => now ?? []),
    ...patch.names.flatMap(({ now }) => now?.points ?? []),
  ]);

  const points = [...wanted].flatMap((id) => {
    const stamp = state.points[id];

    return stamp?.gone === true && !restored.has(id)
      ? [concern(id, stamp)]
      : [];
  });

  const bones =
    touches.find(({ id }) => id === SKELETON) ?? state.names[SKELETON];

  const known = new Set(bones?.gone === false ? bones.corners : []);
  const lost = goneIn(change);

  const alive = (id: string) =>
    restored.has(ownPoint(id)) ||
    (has(state.points, ownPoint(id)) && !lost.has(ownPoint(id)));

  const layers = [
    ...touches,
    ...Object.entries(state.names).flatMap(([id, stamp]) =>
      stamp.joints === undefined ||
      stamp.gone ||
      touches.some((touch) => touch.id === id)
        ? []
        : [{ id, joints: stamp.joints }]
    ),
  ];

  const loose = layers.flatMap(({ id, joints = {} }) =>
    Object.entries(joints).some(
      ([joint, ids]) => !known.has(joint) && ids.some(alive)
    )
      ? [id]
      : []
  );

  return [
    ...points,
    ...loose.map((id) => {
      const cause = patch.skeleton === undefined ? SKELETON : id;

      return concern(cause, state.names[cause] ?? { by: "nobody", changed: 0 });
    }),
  ];
};

const inPart = (name: string, parts: ReadonlySet<string>) =>
  [...parts].some(
    (part) =>
      name.startsWith(nameStamp(`${part}/`)) ||
      name.startsWith(layerStamp(`${part}/`))
  );

const standingOn = (change: Change) => {
  const { state, patch, touches } = change;
  const doomed = goneIn(change);

  const parts = new Set(
    (patch.parts ?? []).flatMap(({ name, now }) => (now === null ? [name] : []))
  );

  if (doomed.size === 0 && parts.size === 0) {
    return { firm: [], layers: [] };
  }

  const written = new Set(
    touches.flatMap(({ table, id }) => (table === "points" ? [] : [id]))
  );

  const standing = (["faces", "names"] as const).flatMap((table) =>
    Object.entries(state[table]).flatMap(([id, stamp]) =>
      !stamp.gone &&
      !written.has(id) &&
      ((table === "names" && inPart(id, parts)) ||
        (id !== SKELETON &&
          footOf(stamp).some((corner) => doomed.has(ownPoint(corner)))))
        ? [{ id, stamp }]
        : []
    )
  );

  return {
    firm: standing.filter(({ id }) => !isLayer(id)),
    layers: standing.filter(({ id }) => isLayer(id)),
  };
};

const placesOf = (corners: readonly string[]) => [
  `hole ${holeOf(corners)}`,
  ...corners.map(
    (corner, at) => `${corner}>${corners[(at + 1) % corners.length] ?? corner}`
  ),
];

interface Placed {
  readonly id: string;
  readonly stamp: StampOf | undefined;
  readonly value: number;
  readonly comes: boolean;
}

const stoodTogether = (faces: readonly Placed[]) => {
  const latestOf = Math.max(...faces.map(({ value }) => value));

  return faces.every(
    ({ stamp, value }) =>
      stamp !== undefined && inPlaceAt(stamp, value, latestOf)
  );
};

const crowdedSince = (
  { state, patch }: Change,
  { name }: Who,
  { base, undoes }: Kind
): readonly Concern[] => {
  const wrote = new Set(patch.faces.map(({ id }) => id));
  const places = new Map<string, Placed[]>();

  for (const { id, now } of patch.faces) {
    const was = undoes?.before.faces[id];

    for (const place of placesOf(now ?? [])) {
      if (now !== null) {
        places.set(place, [
          ...(places.get(place) ?? []),
          {
            id,
            stamp: state.faces[id],
            value: was === undefined || was === null ? 0 : valueOf(was),
            comes: true,
          },
        ]);
      }
    }
  }

  if (places.size === 0) {
    return [];
  }

  for (const [id, stamp] of Object.entries(state.faces)) {
    if (!stamp.gone && !wrote.has(id)) {
      for (const place of placesOf(stamp.corners)) {
        places
          .get(place)
          ?.push({ id, stamp, value: valueOf(stamp), comes: false });
      }
    }
  }

  return [...places.values()].flatMap((faces) =>
    undoes !== null && stoodTogether(faces)
      ? []
      : faces.flatMap(({ id, stamp, comes }) =>
          comes ||
          stamp === undefined ||
          (undoes === null && isAsItWas(stamp, base))
            ? []
            : [blamed(id, stamp, name, undoes?.revision ?? base)]
        )
  );
};

const locksOn = ({ state, patch }: Change) => {
  const moved = new Set(
    patch.points.flatMap(({ id, was }) => (was === null ? [] : [id]))
  );

  return Object.entries(state.names).flatMap(([id, stamp]) => {
    const points = stamp.gone
      ? []
      : stamp.corners.filter((point) => moved.has(point));

    return stamp.locked === undefined || points.length === 0
      ? []
      : [{ id, stamp, by: stamp.locked, points }];
  });
};

const layersUnder = ({ state, patch }: Pick<Change, "state" | "patch">) => {
  const turned = new Set((patch.parts ?? []).map(({ name }) => name));

  return Object.entries(state.names).filter(
    ([id, stamp]) =>
      isLayer(id) &&
      !stamp.gone &&
      (inPart(id, turned) ||
        (patch.settings !== undefined && !id.includes("/")))
  );
};

const underneath = (
  { state, patch }: Change,
  since: number,
  name: string
): readonly Concern[] => {
  const turned = new Set((patch.parts ?? []).map(({ name: part }) => part));

  if (patch.settings === undefined && turned.size === 0) {
    return [];
  }

  const faces = Object.entries(state.faces).filter(([, { part }]) =>
    part === undefined ? patch.settings !== undefined : turned.has(part)
  );

  const corners = new Set(faces.flatMap(([, face]) => face.corners));

  return [
    ...faces,
    ...[...corners].flatMap((id) => {
      const stamp = state.points[id];

      return stamp === undefined ? [] : [[id, stamp] as const];
    }),
    ...layersUnder({ state, patch }).filter(([, stamp]) =>
      footOf(stamp).some((point) => point !== ownPoint(point))
    ),
  ].flatMap(([id, stamp]) => {
    const theirs = theirsSince(stamp, name, since);

    return theirs === undefined ? [] : [concern(id, theirs)];
  });
};

const openedHoles = ({ state, patch }: Change) => {
  const filled = new Set(
    patch.faces.flatMap(({ was, now }) =>
      was === null && now !== null ? [holeOf(now)] : []
    )
  );

  return filled.size === 0
    ? []
    : Object.entries(state.faces).flatMap(([id, stamp]) =>
        stamp.hole !== undefined && filled.has(stamp.hole)
          ? [{ id, stamp }]
          : []
      );
};

const replacedFrom = (
  change: Change,
  since: number,
  name: string
): readonly Concern[] =>
  [
    ...change.touches.map((touch) => ({
      id: touch.id,
      stamp: stampOf(change, touch),
    })),
    ...standingOn(change).layers,
    ...openedHoles(change),
  ].flatMap(({ id, stamp }) => {
    const theirs = theirsSince(stamp, name, since);

    return theirs === undefined ? [] : [concern(id, theirs)];
  });

const cornersOf = (patch: Written) =>
  patch.faces.flatMap(({ was, now }) => [...(was ?? []), ...(now ?? [])]);

const renamed = ({ was, now }: Written["names"][number]) => {
  const old = was?.points ?? [];
  const next = now?.points ?? [];

  if (was?.locked !== now?.locked) {
    return [...old, ...next];
  }

  const [before, after] = [new Set(old), new Set(next)];

  return [
    ...old.filter((id) => !after.has(id)),
    ...next.filter((id) => !before.has(id)),
  ];
};

export const touchedPoints = (patch: Written) =>
  new Set(
    [
      ...patch.points.map(({ id }) => id),
      ...cornersOf(patch),
      ...patch.names.flatMap(renamed),
    ].filter((id) => !isNew(id))
  );

const trespass = ({ state, patch }: Change, speaker: Who, now: number) => {
  const touched = touchedPoints(patch);
  const changing = new Set(layersIn(patch).map(({ name }) => name));

  const wall = Object.entries(state.claims).find(
    ([, claim]) =>
      live(claim, now) &&
      claim.by !== speaker.name &&
      !claim.lentTo.includes(speaker.name) &&
      (claim.morph === undefined
        ? claim.points.some((id) => touched.has(id))
        : changing.has(claim.morph))
  );

  const [region, claim] = wall ?? [];

  return region === undefined || claim === undefined || speaker.directs
    ? undefined
    : new RegionClaimed({ region, by: claim.by, until: claim.until });
};

const approvedBlock = ({ state, patch }: Change) =>
  layersIn(patch).flatMap(({ name }) => {
    const by = state.morphs[name]?.approvedBy ?? null;

    return by === null ? [] : [new MorphApproved({ morph: name, by })];
  })[0];

const willingSides = (state: State, now: number) =>
  Object.entries(state.seams).map(([seam, { points, sides, agreed }]) => {
    const willing = new Set(
      agreed.flatMap(({ by, until }) => (until > now ? [by] : []))
    );

    return {
      seam,
      points: new Set(points),
      waitingFor: sides.filter((side) => !willing.has(side)),
    };
  });

export interface Kind {
  readonly blind: boolean;
  readonly base: number;
  readonly undoes: typeof Landed.Type | null;
  readonly replaces: number | undefined;
}

const newSince = ({ patch }: Change, { undoes, replaces }: Kind) =>
  new Set(
    patch.points.flatMap(({ id, now }) => {
      const since = undoes === null ? replaces : undoes.revision - 1;

      return now === null && since !== undefined && bornIn(id) > since
        ? [id]
        : [];
    })
  );

const seamBlock = (change: Change, speaker: Who, now: number, kind: Kind) => {
  const mine = newSince(change, kind);

  const moved = change.patch.points.flatMap(({ id }) =>
    mine.has(id) ? [] : [id]
  );

  const waiting = willingSides(change.state, now).find(
    ({ points, waitingFor }) =>
      waitingFor.length > 0 && moved.some((id) => points.has(id))
  );

  return speaker.directs || waiting === undefined
    ? undefined
    : new SeamNeedsBoth({ seam: waiting.seam, waitingFor: waiting.waitingFor });
};

const lockBlock = (change: Change, speaker: Who, kind: Kind) => {
  const shared = new Set(
    Object.values(change.state.seams).flatMap(({ points }) => points)
  );

  const held = locksOn(change).find(
    ({ by, points }) =>
      by !== speaker.name && !points.every((id) => shared.has(id))
  );

  return speaker.directs || held === undefined || kind.undoes !== null
    ? undefined
    : new PointsLocked({
        lock: held.id.slice(nameStamp("").length),
        by: held.by,
      });
};

const staleSince = (
  change: Change,
  base: number,
  reads: Readonly<Record<Touch["table"], readonly string[]>>
) => {
  const { state } = change;

  const looked = [
    ...change.touches.map((touch) => ({
      id: touch.id,
      stamp: stampOf(change, touch),
    })),
    ...(["points", "faces", "names"] as const).flatMap((table) =>
      reads[table].map((id) => ({ id, stamp: state[table][id] }))
    ),
  ];

  return looked.flatMap(({ id, stamp }) =>
    stamp !== undefined && stamp.changed > base ? [concern(id, stamp)] : []
  );
};

const builtOn = (
  change: Change,
  { name }: Who,
  { revision }: typeof Landed.Type
) => [
  ...change.touches.flatMap((touch) => {
    const stamp = stampOf(change, touch);

    return stamp !== undefined && stamp.owner !== revision
      ? [blamed(touch.id, stamp, name, revision)]
      : [];
  }),
  ...standingOn(change).layers.flatMap(({ id, stamp }) => {
    const theirs = theirsSince(stamp, name, revision);

    return theirs === undefined ? [] : [concern(id, theirs)];
  }),
  ...underneath(change, revision, name),
];

const lockedSince = (change: Change, name: string, since: number) =>
  locksOn(change).flatMap(({ id, stamp }) =>
    !isAsItWas(stamp, since) && !change.touches.some((touch) => touch.id === id)
      ? [blamed(id, stamp, name, since)]
      : []
  );

const layersSince = (change: Change, since: number) =>
  layersUnder(change).flatMap(([id, stamp]) =>
    stamp.changed > since ? [concern(id, stamp)] : []
  );

const versionBlock = (change: Change, { name }: Who, { blind }: Kind) => {
  const [theirs] = change.touches.flatMap((touch) => {
    const stamp = stampOf(change, touch);
    const last = theirsSince(stamp, name, 0);

    return blind &&
      (isLayer(touch.id) || touch.id === SKELETON) &&
      stamp?.gone === false &&
      last !== undefined
      ? [{ id: touch.id, last }]
      : [];
  });

  return theirs === undefined
    ? undefined
    : new VersionNeeded({
        what: spoken(theirs.id),
        by: theirs.last.by,
        revision: theirs.last.changed,
      });
};

export const objectionTo = (
  state: State,
  patch: Written,
  reads: Parameters<typeof staleSince>[2],
  speaker: Who,
  now: number,
  kind: Kind
) => {
  const change: Change = { state, patch, touches: touchesOf(state, patch) };
  const { base, undoes, replaces } = kind;
  const since = undoes === null ? base : undoes.revision;

  const concerns = [
    ...missingGround(change),
    ...standingOn(change).firm.map(({ id, stamp }) =>
      blamed(id, stamp, speaker.name, since)
    ),
    ...crowdedSince(change, speaker, kind),
    ...lockedSince(change, speaker.name, since),
    ...(undoes === null
      ? [...staleSince(change, base, reads), ...layersSince(change, base)]
      : builtOn(change, speaker, undoes)),
    ...(replaces === undefined
      ? []
      : [
          ...replacedFrom(change, replaces, speaker.name),
          ...underneath(change, replaces, speaker.name),
        ]),
  ];

  const first = latest(concerns);

  if (first !== undefined) {
    const { by, changed } = first;
    const did = didAt(state, changed);

    return undoes === null
      ? new StaleRevision({
          by,
          did,
          revision: changed,
          parts: [...new Set(concerns.map(({ id }) => spoken(id)))].slice(
            0,
            20
          ),
        })
      : new BuiltOn({ by, did, revision: changed });
  }

  return (
    versionBlock(change, speaker, kind) ??
    approvedBlock(change) ??
    trespass(change, speaker, now) ??
    lockBlock(change, speaker, kind) ??
    seamBlock(change, speaker, now, kind)
  );
};

const optionalsOf = ({ part, joints, hole }: Touch) => ({
  ...(hole === undefined ? undefined : { hole }),
  ...(part === undefined ? undefined : { part }),
  ...(joints === undefined ? undefined : { joints }),
});

const KEPT = 12;

interface Move {
  readonly revision: number;
  readonly by: string;
  readonly replaces: number | undefined;
}

const pastOf = (last: StampOf | undefined) => {
  if (last === undefined) {
    return {};
  }

  const steps = stepsOf(last);

  const forgot = {
    ...last.forgot,
    ...Object.fromEntries(
      steps.slice(0, -KEPT).map(({ by, changed }) => [by, changed])
    ),
  };

  return {
    past: steps.slice(-KEPT),
    ...(steps.length > KEPT || last.forgot !== undefined
      ? { forgot }
      : undefined),
  };
};

const holderOf = (
  { locked }: Touch,
  last: StampOf | undefined,
  { by, replaces }: Move
) => {
  const holding = last?.gone === false ? last.locked : undefined;

  const then =
    replaces === undefined
      ? undefined
      : last?.holders?.findLast(({ since }) => since <= replaces)?.by;

  return locked === true ? (then ?? holding ?? by) : undefined;
};

const lockedBy = (
  last: StampOf | undefined,
  locked: string | undefined,
  since: number
) => {
  const holders = last?.holders ?? [];

  const turns =
    (holders.at(-1)?.by ?? undefined) === locked
      ? holders
      : [...holders, { since, by: locked ?? null }];

  return {
    ...(locked === undefined ? undefined : { locked }),
    ...(turns.length === 0 ? undefined : { holders: turns }),
  };
};

const undoneStamp = (
  touch: Touch,
  last: StampOf | undefined,
  before: typeof Before.Type | null | undefined,
  { revision, by }: Move
): StampOf => ({
  changed: revision,
  owner: before?.owner ?? revision,
  corners: touch.corners,
  by,
  gone:
    touch.gone ||
    (isLayer(touch.id) &&
      (before === null || before === undefined || before.gone === true)),
  value: before === undefined || before === null ? 0 : valueOf(before),
  ...optionalsOf(touch),
  ...pastOf(last),
  ...lockedBy(
    last,
    touch.locked === true ? (before?.locked ?? by) : undefined,
    revision
  ),
});

const madeStamp = (
  touch: Touch,
  last: StampOf | undefined,
  move: Move
): StampOf => ({
  changed: move.revision,
  owner: move.revision,
  corners: touch.corners,
  by: move.by,
  gone: touch.gone,
  ...optionalsOf(touch),
  ...pastOf(last),
  ...lockedBy(last, holderOf(touch, last, move), move.revision),
});

export const stamped = (
  state: State,
  touches: readonly Touch[],
  move: Move,
  undone: typeof Landed.Type | undefined
) => {
  const next = {
    points: { ...state.points },
    faces: { ...state.faces },
    names: { ...state.names },
  };

  for (const touch of touches) {
    const { table, id } = touch;
    const last = state[table][id];

    next[table][id] =
      undone === undefined
        ? madeStamp(touch, last, move)
        : undoneStamp(touch, last, undone.before[table][id], move);
  }

  return next;
};

const keptOf = (stamp: StampOf | undefined): typeof Before.Type | null => {
  if (stamp === undefined) {
    return null;
  }

  const { changed, owner, gone, value, locked } = stamp;

  return {
    changed,
    owner,
    ...(gone ? { gone } : undefined),
    ...(value === undefined ? undefined : { value }),
    ...(locked === undefined ? undefined : { locked }),
  };
};

export const beforeOf = (state: State, touches: readonly Touch[]) => {
  const pick = (table: Touch["table"]) =>
    Object.fromEntries(
      touches.flatMap((touch) =>
        touch.table === table
          ? [[touch.id, keptOf(state[table][touch.id])] as const]
          : []
      )
    );

  return { points: pick("points"), faces: pick("faces"), names: pick("names") };
};
