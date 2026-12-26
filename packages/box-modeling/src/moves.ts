import { Effect, Match, Option } from "effect";
import { decode } from "fast-png";

import {
  countsOf,
  edgeOnCentre,
  emptyCage,
  onCentre,
  positionOf,
  ringThrough,
  topologyOf,
  withTwin,
} from "./cage.js";
import type { Cage, Topology, WalkEnd } from "./cage.js";
import { checkCage } from "./check.js";
import type {
  boxAddContract,
  boxBevelContract,
  boxCheckContract,
  boxCheckpointContract,
  boxCutContract,
  boxExtrudeContract,
  boxInsetContract,
  boxJoinContract,
  boxLookContract,
  boxMirrorContract,
  boxMoveContract,
  boxOpenContract,
  boxPlaceContract,
  boxReferenceContract,
  boxRemoveContract,
  boxSaveContract,
  boxSelectContract,
  boxTidyContract,
  boxSlideContract,
  boxUndoContract,
} from "./contracts.js";
import { EngineMove } from "./engine.js";
import {
  BadPicture,
  CannotDo,
  NoSuchCheckpoint,
  NothingThere,
} from "./failures.js";
import type { BoxFailure } from "./failures.js";
import { drawLook } from "./look.js";
import type { Mark } from "./look.js";
import { emptyModel, rebuild, sameOrigins } from "./model.js";
import type { Model } from "./model.js";
import { bothSides } from "./morph.js";
import { holdLocked, noNames } from "./names.js";
import { ownerOf } from "./outline.js";
import type { Trust } from "./outline.js";
import { fromPart, toPart } from "./part.js";
import type { SavedPart } from "./part.js";
import { pieceOf } from "./piece.js";
import { preparePlate, readable, subjectSpans, toPlane } from "./plate.js";
import type { Plate, PlateInput } from "./plate.js";
import {
  border,
  chainOf,
  convert,
  describePoint,
  grow,
  nearestOnEdge,
  nothing,
  verticesOf,
  Pick,
} from "./select.js";
import type { Point, Selected } from "./select.js";
import { build, halfOf, joinCages } from "./shapes.js";
import { settledWeights } from "./skin.js";
import {
  endPose,
  moveVertices,
  placeVertices,
  poseEnd,
  tidyVertices,
  slideLoop,
  stationsOf,
} from "./transform.js";
import type { Motion, Moved, Path, Refused } from "./transform.js";
import { distance, add, dot, item, round } from "./vector.js";
import { cameraOf } from "./view.js";
import { folded, foldPick, pairsOf, Workbench } from "./workbench.js";
import type { Bench } from "./workbench.js";

type InputOf<C extends { readonly input: { readonly Type: unknown } }> =
  C["input"]["Type"];

const refuse = (move: string, why: string) =>
  Effect.fail<typeof BoxFailure.Type>(new CannotDo({ move, why }));

const isStill = (motion: typeof Motion.Type) =>
  motion.by === undefined &&
  motion.out === undefined &&
  motion.turn === undefined &&
  motion.size === undefined;

const finish = (
  move: string,
  did: string,
  model: Model,
  selected: Selected,
  moved: Moved | Refused
) => {
  if ("why" in moved) {
    return refuse(move, moved.why);
  }

  const { cage, held } = holdLocked(model.names, model.cage, moved.cage);

  const furthest = Math.max(
    ...cage.positions.map((point, vertex) =>
      distance(point, positionOf(model.cage, vertex))
    )
  );

  if (furthest < 1e-6) {
    const locks = [...model.names].flatMap(([name, { locked, vertices }]) =>
      locked &&
      vertices.some(
        (vertex) =>
          distance(
            positionOf(moved.cage, vertex),
            positionOf(model.cage, vertex)
          ) > 1e-9
      )
        ? [`"${name}"`]
        : []
    );

    return refuse(
      move,
      held === 0
        ? "no point would move."
        : `all ${held} points it would move are locked, by ${locks.join(" and ")}. If that is a seam, box_seam moves it, once both sides agree. If not, unlock it first with box_name and lock: false.`
    );
  }

  return Effect.succeed({
    did,
    model: { ...model, cage, selected },
    furthest,
    notes: [
      ...moved.notes,
      ...(held > 0 ? [`${held} locked points stayed where they were`] : []),
    ],
  });
};

const isWhole = ({ cage }: Model) =>
  cage.positions.some(([x]) => x < 0 && !onCentre([x, 0, 0]));

export const halved = Effect.fnUntraced(function* halved(
  move: string,
  model: Model
) {
  const half = halfOf(model.cage);

  if (half === undefined) {
    return yield* refuse(
      move,
      "some faces cross the middle line. Cut a loop at x 0 and place it there first."
    );
  }

  const { model: next, lost } = rebuild(
    model,
    half,
    sameOrigins(half.positions.length, half.positions.length)
  );

  return { model: { ...next, mirror: true }, lost };
});

export const openModel = Effect.fnUntraced(function* openModel(
  input: InputOf<typeof boxOpenContract>
) {
  const bench = yield* Workbench;
  const levels = input.levels ?? 2;

  if (input.part !== undefined) {
    return yield* bench.start(
      emptyModel(true, levels),
      "",
      true,
      input.part,
      input.morph
    );
  }

  if (input.name === undefined) {
    return yield* bench.start(
      emptyModel(input.mirror ?? true, levels),
      "Started an empty model",
      true
    );
  }

  const part = yield* bench.files.readModel(input.name);

  const found = Option.isSome(part)
    ? fromPart(part.value)
    : { ...(yield* bench.engine.open(input.name)), names: noNames };

  const { model } = rebuild(
    {
      ...emptyModel(input.mirror ?? found.mirror, levels),
      names: noNames,
    },
    found.cage,
    sameOrigins(0, found.cage.positions.length)
  );

  const opened: Model = { ...model, names: found.names };

  return yield* bench.start(
    opened.mirror && isWhole(opened)
      ? (yield* halved("Opening it with the mirror on", opened)).model
      : opened,
    `Opened ${input.name}`,
    false
  );
});

const readPlate = Effect.fnUntraced(function* readPlate(
  input: typeof PlateInput.Type
) {
  const bench = yield* Workbench;
  const bytes = yield* bench.files.readPicture(input.file);

  return yield* Effect.try({
    try: () => preparePlate(input, readable(decode(bytes))),
    catch: () =>
      new BadPicture({
        file: input.file,
        why: "it isn't a PNG this can read.",
      }),
  });
});

type ReferenceInput = InputOf<typeof boxReferenceContract>;

const nudgedOnce = (
  plate: Plate,
  { by, scale: growth = 1 }: NonNullable<ReferenceInput["nudge"]>[number]
): Plate => {
  const { right, up } = cameraOf(plate.view);
  const shift = [by?.x ?? 0, by?.y ?? 0, by?.z ?? 0] as const;
  const mmPerPixel = plate.mmPerPixel * growth;

  return {
    ...plate,
    mmPerPixel,
    origin: [
      plate.origin[0] - dot(shift, right) / mmPerPixel,
      plate.origin[1] + dot(shift, up) / mmPerPixel,
    ],
  };
};

const nudged = (plate: Plate, nudges: NonNullable<ReferenceInput["nudge"]>) => {
  let now = plate;

  for (const nudge of nudges) {
    now = nudge.view === plate.view ? nudgedOnce(now, nudge) : now;
  }

  return now;
};

const spotOf = (
  group: readonly { readonly axis: "x" | "y" | "z"; readonly value: number }[]
): typeof Point.Type => {
  const [first] = group;

  return first === undefined ? {} : { [first.axis]: first.value };
};

const marksOf = (plates: readonly Plate[]): readonly Mark[] =>
  plates.flatMap((plate) =>
    (plate.marks ?? []).map(({ name, pixel }) => ({
      name,
      view: plate.view,
      at: toPlane(plate, pixel[0], pixel[1]),
    }))
  );

const disagreementsOf = (
  marks: readonly Mark[],
  trust: readonly (typeof Trust.Type)[]
) => {
  const readings = marks.flatMap(({ name, view, at: spot }) => {
    const { right, up } = cameraOf(view);

    return ([right, up] as const).map((axis, index) => {
      const place = axis.findIndex((value) => value !== 0);

      return {
        name,
        view,
        axis: item(["x", "y", "z"] as const, place),
        value: item(spot, index) * item(axis, place),
      };
    });
  });

  const groups = new Map<string, typeof readings>();

  for (const reading of readings) {
    const key = `${reading.name}:${reading.axis}`;

    groups.set(key, [...(groups.get(key) ?? []), reading]);
  }

  return [...groups.values()]
    .flatMap((group) => {
      const [first] = group;
      const values = group.map(({ value }) => value);

      return first === undefined || group.length < 2
        ? []
        : [
            {
              name: first.name,
              axis: first.axis,
              mm: round(Math.max(...values) - Math.min(...values)),
              readings: group
                .map(({ view, value }) => `${view} ${round(value)}`)
                .join(", "),
              trusted: ownerOf(trust, first.axis, spotOf(group)) ?? null,
            },
          ];
    })
    .toSorted((a, b) => b.mm - a.mm);
};

export const loadReferences = Effect.fnUntraced(function* loadReferences(
  input: ReferenceInput
) {
  const bench = yield* Workbench;
  const before = yield* bench.pictures;

  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
  const fresh = yield* Effect.forEach(input.plates ?? [], (plate) =>
    readPlate(plate)
  );

  const plates = new Map(
    [...before.plates.values(), ...fresh].map(
      (plate): readonly [Plate["view"], Plate] => [
        plate.view,
        nudged(plate, input.nudge ?? []),
      ]
    )
  );

  const loaded = [...plates.values()];
  const marks = marksOf(loaded);
  const landmarks = input.landmarks ?? before.landmarks;
  const trust = input.trust ?? before.trust;

  if (loaded.length === 0) {
    return yield* refuse("box_reference", "no pictures are loaded yet.");
  }

  const blind = trust.find(
    ({ axis, view }) =>
      !plates.has(view) ||
      Math.abs(item(cameraOf(view).forward, ["x", "y", "z"].indexOf(axis))) >
        0.99
  );

  if (blind !== undefined) {
    return yield* refuse(
      "box_reference",
      plates.has(blind.view)
        ? `the ${blind.view} picture can't show ${blind.axis}, so it can't win there.`
        : `it says the ${blind.view} picture wins on ${blind.axis}, but that picture isn't loaded.`
    );
  }

  yield* bench.setPictures({ plates, landmarks, marks, trust });

  const canvas = drawLook(
    {
      model: emptyModel(false, 0),
      surface: emptyCage,
      plates,
      landmarks,
      marks,
      trust,
      tint: { vertices: new Map(), faces: new Map() },
      heat: [],
    },
    { views: [...plates.keys()].slice(0, 4), styles: ["cage_outline"] },
    []
  );

  return {
    plates: loaded.map((plate) => ({
      view: plate.view,
      subject: subjectSpans(plate)
        .map(({ axis, min, max }) => `${axis} ${round(min)} to ${round(max)}`)
        .join(", "),
    })),
    disagreements: disagreementsOf(marks, trust),
    picture: yield* bench.toPicture(canvas, "plates"),
  };
});

export const addPrimitive = Effect.fnUntraced(function* addPrimitive(
  input: InputOf<typeof boxAddContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(input.picture, (model) => {
    const shift = [
      input.at?.x ?? 0,
      input.at?.y ?? 0,
      input.at?.z ?? 0,
    ] as const;

    const made = build(input.form);

    const placed: typeof Cage.Type = {
      ...made,
      positions: made.positions.map((point) => add(point, shift)),
    };

    const half = model.mirror ? halfOf(placed) : placed;

    if (half === undefined) {
      return refuse(
        "Adding that shape",
        "its faces cross the middle line. Give it an even number of segments across, or move it clear of x 0."
      );
    }

    if (half.faces.length === 0) {
      return refuse(
        "Adding that shape",
        "the mirror is on and the shape sits wholly on the -X side."
      );
    }

    const cage = joinCages(model.cage, half);
    const first = model.cage.faces.length;

    const { model: next } = rebuild(
      model,
      cage,
      sameOrigins(model.cage.positions.length, cage.positions.length),
      { kind: "faces", ids: half.faces.map((_, face) => first + face) }
    );

    return Effect.succeed({
      did: `Added a ${input.form._tag.toLowerCase()} of ${half.faces.length} faces${model.mirror ? " on the +X side" : ""}`,
      model: next,
    });
  });
});

export const selectParts = Effect.fnUntraced(function* selectParts(
  input: InputOf<typeof boxSelectContract>
) {
  const bench = yield* Workbench;

  return yield* bench.adjust(
    input.picture,
    Effect.fnUntraced(function* choose(open: Bench, topology: Topology) {
      const found = yield* bench.pick(open, topology, input.on);
      const before = convert(topology, open.model.selected, found.kind);
      const taken = new Set(found.ids);

      const joined: Selected = Match.value(input.how ?? "replace").pipe(
        Match.when("replace", () => found),
        Match.when("add", () => ({
          ...found,
          ids: [...new Set([...before.ids, ...found.ids])],
        })),
        Match.when("take_away", () => ({
          ...found,
          ids: before.ids.filter((id) => !taken.has(id)),
        })),
        Match.exhaustive
      );

      const grown =
        input.grow === undefined ? joined : grow(topology, joined, input.grow);

      const edged: Selected =
        input.border === true
          ? {
              kind: "edges",
              ids: border(topology, convert(topology, grown, "faces").ids),
            }
          : grown;

      const selected =
        input.as === undefined ? edged : convert(topology, edged, input.as);

      return {
        bench: { ...open, model: { ...open.model, selected } },
        change: {
          did: `Selected ${selected.ids.length} ${selected.kind}`,
          notes:
            selected.kind === "edges" && selected.ids.length > 0
              ? describeChain(topology, selected.ids)
              : [],
        },
      };
    })
  );
});

const describeChain = (topology: Topology, edges: readonly number[]) => {
  const chain = chainOf(topology, edges);

  if (chain === undefined) {
    return ["These edges don't make one unbroken line"];
  }

  return [
    chain.closed
      ? "This is one closed loop"
      : `This is one open line from (${item(chain.vertices, 0) === undefined ? "" : positionOf(topology.cage, item(chain.vertices, 0)).map(round).join(", ")}) to (${positionOf(
          topology.cage,
          item(chain.vertices, chain.vertices.length - 1)
        )
          .map(round)
          .join(", ")})`,
  ];
};

export const moveParts = Effect.fnUntraced(function* moveParts(
  input: InputOf<typeof boxMoveContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      if (isStill(input)) {
        return yield* refuse(
          "The move",
          "it says nothing about how to move. Give by, out, turn or size."
        );
      }

      const selected = yield* bench.pick(open, topology, input.on);
      const vertices = verticesOf(topology, selected);

      return yield* finish(
        "The move",
        `Moved ${selected.ids.length} ${selected.kind}`,
        model,
        selected,
        moveVertices(topology, vertices, input, model.mirror)
      );
    })
  );
});

export const placePoints = Effect.fnUntraced(function* placePoints(
  input: InputOf<typeof boxPlaceContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      const placements = yield* Effect.forEach(
        // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
        input.points,
        Effect.fnUntraced(function* one({ pick, to }) {
          const found = yield* bench.pick(open, topology, [pick]);

          const crosses =
            "at" in pick && pick.at.x !== undefined && pick.at.x < 0;

          return {
            vertices: verticesOf(topology, found),
            to: crosses ? folded(to, model.mirror) : to,
          };
        })
      );

      const seen = new Map<number, number>();

      for (const [index, { vertices }] of placements.entries()) {
        for (const vertex of vertices) {
          const earlier = seen.get(vertex);

          if (earlier !== undefined) {
            return yield* refuse(
              "Placing points",
              `items ${earlier + 1} and ${index + 1} both picked the point at (${positionOf(model.cage, vertex).map(round).join(", ")}).`
            );
          }

          seen.set(vertex, index);
        }
      }

      const selected: Selected = { kind: "vertices", ids: [...seen.keys()] };

      return yield* finish(
        "Placing points",
        `Placed ${seen.size} points`,
        model,
        selected,
        placeVertices(model.cage, placements, model.mirror)
      );
    })
  );
});

export const tidy = Effect.fnUntraced(function* tidy(
  input: InputOf<typeof boxTidyContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const selected = yield* bench.pick(open, topology, input.on);
      const vertices = verticesOf(topology, selected);
      const edges = convert(topology, selected, "edges").ids;
      let { cage } = model;
      let moved: Moved | Refused = { cage, furthest: 0, notes: [] };

      for (let time = 0; time < (input.times ?? 1); time += 1) {
        moved = tidyVertices(
          topologyOf(cage),
          vertices,
          edges,
          input.how,
          input.amount ?? 1,
          model.mirror
        );

        if ("why" in moved) {
          break;
        }

        ({ cage } = moved);
      }

      return yield* finish(
        `box_tidy ${input.how}`,
        `Shaped ${vertices.length} points: ${input.how}`,
        model,
        selected,
        moved
      );
    })
  );
});

const ringOf = (topology: Topology, end: Selected, mirrorOn: boolean) => {
  const edges =
    end.kind === "faces"
      ? topology.edges.flatMap((_, edge) => {
          const inside = item(topology.edgeFaces, edge).filter((face) =>
            end.ids.includes(face)
          ).length;

          return inside === 1 && !(mirrorOn && edgeOnCentre(topology, edge))
            ? [edge]
            : [];
        })
      : end.ids;

  return chainOf(topology, edges);
};

const extrudeAlong = Effect.fnUntraced(function* extrudeAlong(
  bench: Workbench["Service"],
  model: Model,
  end: Selected,
  path: typeof Path.Type
) {
  const topology = topologyOf(model.cage);
  const ring = ringOf(topology, end, model.mirror);

  if (ring === undefined) {
    return yield* refuse(
      "The extrude",
      "a path needs an end with one unbroken border."
    );
  }

  const pose = endPose(topology, ring.vertices, ring.vertices, model.mirror);

  const [first] = path;

  const ahead = dot(pose.facing, [
    (first?.to.x ?? pose.middle[0]) - pose.middle[0],
    (first?.to.y ?? pose.middle[1]) - pose.middle[1],
    (first?.to.z ?? pose.middle[2]) - pose.middle[2],
  ]);

  const start =
    ahead < 0
      ? {
          ...pose,
          facing: [-pose.facing[0], -pose.facing[1], -pose.facing[2]] as const,
        }
      : pose;

  let now: Model = { ...model, selected: end };
  let from = start;
  let notes: readonly string[] = [];

  for (const station of stationsOf(start, path)) {
    const here = topologyOf(now.cage);

    const grown: Model = yield* bench.edit(
      now,
      end.kind === "faces"
        ? EngineMove.cases.ExtrudeFaces.make({ faces: now.selected.ids })
        : EngineMove.cases.ExtrudeEdges.make({
            edges: pairsOf(here, now.selected.ids),
          }),
      "The extrude",
      end.kind
    );

    const moved = poseEnd(
      grown.cage,
      verticesOf(topologyOf(grown.cage), grown.selected),
      from,
      station,
      model.mirror
    );

    now = { ...grown, cage: moved.cage };
    from = { middle: station.middle, facing: station.facing };
    ({ notes } = moved);
  }

  return {
    did: `Extruded through ${path.length} places`,
    model: now,
    notes,
  };
});

export const extrudeParts = Effect.fnUntraced(function* extrudeParts(
  input: InputOf<typeof boxExtrudeContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      if (isStill(input) === (input.path === undefined)) {
        return yield* refuse(
          "The extrude",
          "it needs to know where to go. Give by, out, turn or size, or give a path, but not both."
        );
      }

      const found = yield* bench.pick(open, topology, input.on);

      const faces =
        found.kind === "faces"
          ? found.ids
          : convert(topology, found, "faces").ids;

      const edges = convert(topology, found, "edges").ids;
      const useFaces = found.kind !== "edges" && faces.length > 0;

      if (
        !useFaces &&
        (edges.length === 0 ||
          edges.some((edge) => item(topology.edgeFaces, edge).length !== 1))
      ) {
        return yield* refuse(
          "The extrude",
          "it needs whole faces, or edges on an open border."
        );
      }

      if (input.path !== undefined) {
        return yield* extrudeAlong(
          bench,
          model,
          useFaces
            ? { kind: "faces", ids: faces }
            : { kind: "edges", ids: edges },
          input.path
        );
      }

      const command: typeof EngineMove.Type = useFaces
        ? EngineMove.cases.ExtrudeFaces.make({ faces })
        : EngineMove.cases.ExtrudeEdges.make({
            edges: pairsOf(topology, edges),
          });

      const did = `Extruded ${useFaces ? `${faces.length} faces` : `${edges.length} edges`}`;

      const grown = yield* bench.edit(
        model,
        command,
        did,
        useFaces ? "faces" : "edges"
      );

      const after = topologyOf(grown.cage);

      return yield* finish(
        "The extrude",
        did,
        grown,
        grown.selected,
        moveVertices(
          after,
          verticesOf(after, grown.selected),
          input,
          model.mirror
        )
      );
    })
  );
});

export const insetFaces = Effect.fnUntraced(function* insetFaces(
  input: InputOf<typeof boxInsetContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const { ids } = yield* bench.pickAs(
        open,
        topology,
        input.on,
        "faces",
        "An inset"
      );

      const did = `Inset ${ids.length} faces by ${input.width} mm`;

      const borders = ids
        .flatMap((face) => [...item(topology.faceEdges, face)])
        .filter((edge) => item(topology.edgeFaces, edge).length === 1);

      const middle = borders.some((edge) => edgeOnCentre(topology, edge));
      const others = borders.some((edge) => !edgeOnCentre(topology, edge));

      return {
        did,
        model: yield* bench.edit(
          model,
          EngineMove.cases.Inset.make({
            faces: ids,
            width: input.width,
            depth: input.depth ?? 0,
            fromBorders: !(model.mirror && middle),
          }),
          did,
          "faces"
        ),
        notes:
          model.mirror && middle && others
            ? [
                "These faces touch the middle line and an open border, so the open border side wasn't inset",
              ]
            : [],
      };
    })
  );
});

const whyStopped = {
  closed: "it closed on itself",
  centre: "the middle line",
  boundary: "an open border",
  pole: "a pole",
  "not-a-quad": "a face that isn't a quad",
} as const satisfies Record<typeof WalkEnd.Type, string>;

export const cutLoops = Effect.fnUntraced(function* cutLoops(
  input: InputOf<typeof boxCutContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(model: Model, topology: Topology) {
      const target = foldPick(
        Pick.cases.Loop.make({ at: input.at }),
        model.mirror
      );

      const point = "at" in target ? target.at : input.at;
      const spot = nearestOnEdge(topology, point);

      if (spot === undefined) {
        return yield* new NothingThere({
          looked: `an edge at ${describePoint(point)}`,
        });
      }

      const ring = ringThrough(topology, spot.edge);

      if (ring.faces.length === 0 || ring.ends.includes("not-a-quad")) {
        return yield* refuse(
          "The cut",
          "it would run into a face that isn't a quad. Make that a quad first."
        );
      }

      const cuts = input.cuts ?? 1;
      const [a, b] = item(topology.edges, spot.edge);

      const lead = ring.rungs.find(
        ([from, to]) => (from === a && to === b) || (from === b && to === a)
      );

      const share = lead?.[0] === a ? spot.share : 1 - spot.share;

      const shares =
        cuts === 1 && input.even !== true
          ? [Math.min(0.95, Math.max(0.05, share))]
          : Array.from({ length: cuts }, (_, step) => (step + 1) / (cuts + 1));

      const did = `Cut ${cuts === 1 ? "a loop" : `${cuts} loops`} across ${ring.faces.length} faces`;
      const [from, to] = ring.ends;

      return {
        did,
        model: yield* bench.edit(
          model,
          EngineMove.cases.Cut.make({ rungs: ring.rungs, shares }),
          did,
          "edges"
        ),
        notes: [
          from === "closed"
            ? "The cut runs all the way round"
            : `The cut runs from ${whyStopped[from]} to ${whyStopped[to]}`,
        ],
      };
    })
  );
});

export const slideEdges = Effect.fnUntraced(function* slideEdges(
  input: InputOf<typeof boxSlideContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const selected = yield* bench.pickAs(
        open,
        topology,
        input.on,
        "edges",
        "A slide"
      );

      return yield* finish(
        "The slide",
        `Slid ${selected.ids.length} edges towards ${describePoint(input.towards)}`,
        model,
        selected,
        slideLoop(
          topology,
          selected.ids,
          folded(input.towards, model.mirror),
          input.share,
          model.mirror
        )
      );
    })
  );
});

export const bevelEdges = Effect.fnUntraced(function* bevelEdges(
  input: InputOf<typeof boxBevelContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const { ids } = yield* bench.pickAs(
        open,
        topology,
        input.on,
        "edges",
        "A bevel"
      );

      const did = `Bevelled ${ids.length} edges by ${input.width} mm`;

      return {
        did,
        model: yield* bench.edit(
          model,
          EngineMove.cases.Bevel.make({
            edges: pairsOf(topology, ids),
            width: input.width,
            segments: input.segments ?? 1,
          }),
          did,
          "faces"
        ),
      };
    })
  );
});

const sewHalf = (
  cage: typeof Cage.Type,
  line: readonly number[]
): typeof Cage.Type => {
  const last = line.length - 1;
  const added: number[][] = [];

  for (let step = 0; step < last - step; step += 1) {
    const corners = [
      item(line, step),
      item(line, last - step),
      item(line, last - step - 1),
      item(line, step + 1),
    ];

    if (step + 1 <= last - step - 1) {
      added.push([...new Set(corners)]);
    }
  }

  return { ...cage, faces: [...cage.faces, ...added] };
};

const facingOut = (
  topology: Topology,
  cage: typeof Cage.Type,
  first: number
): typeof Cage.Type => {
  const face = cage.faces[first];

  if (face === undefined) {
    return cage;
  }

  const agrees = face.every((a, corner) => {
    const b = item(face, (corner + 1) % face.length);
    const edge = topology.edgeBetween(a, b);

    const beside =
      edge === undefined ? undefined : item(topology.edgeFaces, edge)[0];

    if (beside === undefined) {
      return true;
    }

    const other = item(topology.cage.faces, beside);

    return item(other, (other.indexOf(a) + 1) % other.length) !== b;
  });

  return agrees
    ? cage
    : {
        ...cage,
        faces: cage.faces.map((one, id) =>
          id < first ? one : one.toReversed()
        ),
      };
};

const joinCommand = (
  input: InputOf<typeof boxJoinContract>,
  topology: Topology,
  selected: Selected
): typeof EngineMove.Type => {
  const edges = pairsOf(topology, convert(topology, selected, "edges").ids);
  const vertices = verticesOf(topology, selected);

  return Match.value(input.how).pipe(
    Match.when("bridge", (): typeof EngineMove.Type =>
      EngineMove.cases.Bridge.make({
        edges,
        cuts: input.cuts ?? 0,
      })
    ),
    Match.when("fill", (): typeof EngineMove.Type =>
      EngineMove.cases.Fill.make({ edges })
    ),
    Match.when("cap", (): typeof EngineMove.Type =>
      EngineMove.cases.Cap.make({ edges })
    ),
    Match.when("merge_middle", (): typeof EngineMove.Type =>
      EngineMove.cases.MergeToMiddle.make({
        vertices,
      })
    ),
    Match.when("merge_close", (): typeof EngineMove.Type =>
      EngineMove.cases.MergeClose.make({
        vertices,
        distance: input.distance ?? 0.1,
      })
    ),
    Match.exhaustive
  );
};

export const joinParts = Effect.fnUntraced(function* joinParts(
  input: InputOf<typeof boxJoinContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const selected = yield* bench.pick(open, topology, input.on);

      const merges =
        input.how === "merge_middle" || input.how === "merge_close";

      const edges = convert(topology, selected, "edges").ids;

      if (
        !merges &&
        (edges.length === 0 ||
          edges.some((edge) => item(topology.edgeFaces, edge).length !== 1))
      ) {
        return yield* refuse(
          `box_join ${input.how}`,
          "it needs edges on an open border. Pick one with Rim."
        );
      }

      const chain = chainOf(topology, edges);

      const ends =
        chain === undefined || chain.closed
          ? []
          : [
              item(chain.vertices, 0),
              item(chain.vertices, chain.vertices.length - 1),
            ];

      const isHalf =
        model.mirror &&
        ends.length === 2 &&
        ends.every((vertex) => onCentre(positionOf(model.cage, vertex)));

      const did = `Joined with ${input.how.replace("_", " ")}`;

      if (input.how === "fill" && isHalf && chain !== undefined) {
        const first = model.cage.faces.length;

        const cage = facingOut(
          topology,
          sewHalf(model.cage, chain.vertices),
          first
        );

        return {
          did: `${did} straight across to the middle line`,
          model: rebuild(
            model,
            cage,
            sameOrigins(cage.positions.length, cage.positions.length),
            {
              kind: "faces",
              ids: cage.faces.flatMap((_, face) =>
                face >= first ? [face] : []
              ),
            }
          ).model,
        };
      }

      if (input.how === "fill" && (chain === undefined || !chain.closed)) {
        return yield* refuse(
          "box_join fill",
          "it needs one closed loop, or a half loop with both ends on the middle line."
        );
      }

      const next = yield* bench.edit(
        model,
        joinCommand(input, topology, selected),
        did,
        merges ? "vertices" : "faces"
      );

      const gone = model.cage.positions.length - next.cage.positions.length;

      return {
        did,
        model: next,
        notes: merges ? [`${gone} points were merged away`] : [],
      };
    })
  );
});

export const removeParts = Effect.fnUntraced(function* removeParts(
  input: InputOf<typeof boxRemoveContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const selected = yield* bench.pick(open, topology, input.on);

      if (input.how === "delete") {
        const doomed =
          selected.kind === "faces"
            ? selected.ids
            : [
                ...new Set(
                  selected.kind === "edges"
                    ? selected.ids.flatMap((edge) => [
                        ...item(topology.edgeFaces, edge),
                      ])
                    : selected.ids.flatMap((vertex) => [
                        ...item(topology.vertexFaces, vertex),
                      ])
                ),
              ];

        const did = `Deleted ${doomed.length} faces`;

        return {
          did,
          model: yield* bench.edit(
            model,
            EngineMove.cases.DeleteFaces.make({ faces: doomed }),
            did,
            "nothing"
          ),
        };
      }

      const did = `Dissolved ${selected.ids.length} ${selected.kind}`;

      const command: typeof EngineMove.Type =
        selected.kind === "vertices"
          ? EngineMove.cases.DissolveVertices.make({ vertices: selected.ids })
          : EngineMove.cases.DissolveEdges.make({
              edges: pairsOf(
                topology,
                convert(topology, selected, "edges").ids
              ),
            });

      return { did, model: yield* bench.edit(model, command, did, "nothing") };
    })
  );
});

export const setMirror = Effect.fnUntraced(function* setMirror(
  input: InputOf<typeof boxMirrorContract>
) {
  const bench = yield* Workbench;

  return yield* bench.change(input.picture, (model) => {
    if (input.mirror === model.mirror) {
      return refuse(
        "box_mirror",
        `the mirror is already ${model.mirror ? "on" : "off"}.`
      );
    }

    if (!input.mirror) {
      const whole = withTwin(model.cage);

      return Effect.succeed({
        movesLocked: true,
        did: "Turned the mirror off and made the other half real",
        model: {
          ...rebuild(
            model,
            whole,
            sameOrigins(model.cage.positions.length, whole.positions.length)
          ).model,
          mirror: false,
        },
        notes: ["From here on, a change to one side stays on that side"],
      });
    }

    return halved("box_mirror", model).pipe(
      Effect.map(({ model: next, lost }) => ({
        movesLocked: true,
        did: "Turned the mirror on and kept the +X half",
        model: next,
        notes: lost.map(
          ({ name: ring, count }) =>
            `${ring} lost its ${count} points on the -X side`
        ),
      }))
    );
  });
});

export const saveCheckpoint = Effect.fnUntraced(function* saveCheckpoint({
  name,
}: InputOf<typeof boxCheckpointContract>) {
  const bench = yield* Workbench;

  return yield* bench.adjust(false, (open) =>
    Effect.succeed({
      bench: {
        ...open,
        checkpoints: new Map(open.checkpoints).set(name, open.model),
        keptOn: new Map(open.keptOn).set(name, open.revision),
      },
      change: { did: `Saved checkpoint ${name}` },
    })
  );
});

export const undoMoves = Effect.fnUntraced(function* undoMoves(
  input: InputOf<typeof boxUndoContract>
) {
  const bench = yield* Workbench;
  const { to } = input;

  if (to === undefined) {
    return yield* bench.rewind(input.steps ?? 1, input.picture);
  }

  return yield* bench.change(input.picture, (_model, _topology, open) => {
    const saved = open.checkpoints.get(to);

    return saved === undefined
      ? Effect.fail(
          new NoSuchCheckpoint({
            wanted: to,
            known: [...open.checkpoints.keys()].join(", ") || "none",
          })
        )
      : Effect.succeed({
          did: `Went back to checkpoint ${to}`,
          movesLocked: true,
          replaces: open.keptOn.get(to) ?? 0,
          goesBack: true,
          model: { ...saved, selected: nothing },
        });
  });
});

export const lookAt = Effect.fnUntraced(function* lookAt(
  input: InputOf<typeof boxLookContract>
) {
  const bench = yield* Workbench;

  return yield* bench.look(input);
});

export const checkModel = Effect.fnUntraced(function* checkModel(
  input: InputOf<typeof boxCheckContract>
) {
  const bench = yield* Workbench;
  const open = yield* bench.current();
  const { model, revision } = open;

  if (countsOf(model.cage).faces === 0) {
    return yield* refuse("The check", "the model is empty.");
  }

  const joins = model.mirror && model.cage.positions.some(onCentre);
  const scene = yield* bench.sceneOf({ ...model, mirror: joins });

  const { report, tint } = checkCage(
    model.cage,
    scene.surface,
    model.mirror,
    (input.rings ?? []).map(({ name, at: spot }) => {
      const loop = foldPick(Pick.cases.Loop.make({ at: spot }), model.mirror);

      return { name, at: "at" in loop ? loop.at : spot };
    })
  );

  const canvas = drawLook(
    { ...scene, tint, model: { ...model, selected: nothing } },
    { ...open.look, styles: ["cage"] },
    []
  );

  return {
    revision,
    ...report,
    picture: yield* bench.toPicture(canvas, "check"),
  };
});

const withWeights = (
  whole: Model,
  part: string | null,
  saved: typeof SavedPart.Type
): typeof SavedPart.Type => {
  const stored = whole.weights.get(part);

  return stored === undefined
    ? saved
    : {
        ...saved,
        weights: Object.fromEntries(
          settledWeights(bothSides(pieceOf(whole, part)), stored)
        ),
      };
};

export const saveModel = Effect.fnUntraced(function* saveModel(
  input: InputOf<typeof boxSaveContract>
) {
  const bench = yield* Workbench;

  const everything = yield* bench.whole();

  if (input.every_part === true && everything.model.parts.size > 0) {
    const { model, revision } = everything;

    const files = yield* Effect.forEach(model.parts.keys(), (part) =>
      bench.files.writeModel(
        `${input.name}-${part}`,
        withWeights(model, part, {
          ...toPart(pieceOf(model, part)),
          version: revision,
        }),
        input.replace ?? false
      )
    );

    const loose = pieceOf(model, null);

    const rest =
      loose.cage.faces.length === 0
        ? []
        : yield* bench.files.writeModel(
            `${input.name}-in-no-part`,
            withWeights(model, null, { ...toPart(loose), version: revision }),
            input.replace ?? false
          );

    return { revision, files: [...files.flat(), ...rest] };
  }

  const { model, revision } = yield* bench.current();

  if (countsOf(model.cage).faces === 0) {
    return yield* refuse("Saving", "the model is empty.");
  }

  const { cage, mirror: twin, levels } = model;

  const whole = yield* bench.whole();

  const saved = yield* bench.files.writeModel(
    input.name,
    withWeights(whole.model, whole.inside, {
      ...toPart(model),
      version: revision,
    }),
    input.replace ?? false
  );

  if (input.blend !== true && input.glb !== true) {
    return { revision, files: saved };
  }

  const { files } = yield* bench.engine.save(cage, {
    name: input.name,
    mirror: twin,
    levels,
    replace: input.replace ?? false,
    glb: input.glb ?? false,
  });

  return { revision, files: [...saved, ...files] };
});
