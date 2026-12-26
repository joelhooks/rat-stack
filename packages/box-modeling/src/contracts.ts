import type { AuthorizationSpec } from "@rat-stack/capability/authorize";
import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { Counts } from "./cage.js";
import { CheckReport, Feature } from "./check.js";
import { BoxFailure } from "./failures.js";
import { Landmark, LookOptions } from "./look.js";
import { OutlineGap, Trust } from "./outline.js";
import { MorphPoint } from "./patch.js";
import { PlateInput } from "./plate.js";
import { Kind, Pick, Point, Selection } from "./select.js";
import { Primitive } from "./shapes.js";
import { Skeleton } from "./skin.js";
import { Motion, Path, Shaping } from "./transform.js";
import { Vector } from "./vector.js";
import { PlateView } from "./view.js";

export const boxAuthorization = {
  action: "box.model",
  policyClass: "invoke",
  surfaces: ["mcp", "code-mode", "session"],
} as const satisfies AuthorizationSpec;

const strict = { strict: true } as const;

export const Picture = Schema.Struct({
  mediaType: Schema.Literal("image/png"),
  base64: Schema.String,
  file: Schema.NullOr(Schema.String),
});

export const ShortGap = Schema.Struct({
  view: PlateView,
  cageMm: Schema.NullOr(Schema.Finite),
  smoothMm: Schema.NullOr(Schema.Finite),
  missingMm: Schema.NullOr(Schema.Finite).annotate({
    description:
      "The other way round: how far the picture's outline is from the model's. Large when the picture shows something the model lacks.",
  }),
});

export const MoveReply = Schema.Struct({
  did: Schema.String,
  revision: Schema.Int,
  counts: Counts,
  added: Schema.Struct({ vertices: Schema.Int, faces: Schema.Int }),
  furthestMm: Schema.optionalKey(Schema.Finite),
  touched: Schema.optionalKey(
    Schema.Struct({
      points: Schema.Int,
      from: Vector,
      to: Vector,
      seam: Schema.Int.annotate({
        description: "How many of a neighbour's seam points moved along",
      }),
      furthest: Schema.Array(
        Schema.Struct({ id: Schema.String, mm: Schema.Finite })
      ),
      rest: Schema.Array(Schema.String).annotate({
        description: "The other touched points, up to 300 in all",
      }),
    }).annotate({
      description:
        "Every point whose place changed, soft falloff included. Claims, seams and stale checks look at all of these, not only the picked ones.",
    })
  ),
  selection: Schema.NullOr(Selection),
  gaps: Schema.Array(ShortGap),
  notes: Schema.Array(Schema.String),
  picture: Schema.optionalKey(Picture),
});

const On = Schema.optionalKey(
  Schema.Array(Pick).annotate({
    description:
      "What to act on, as one or more picks added together. Leave it out to use the current selection.",
  })
);

const quiet = {
  picture: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "false skips the picture. Use it only for a run of moves you will look at together.",
    })
  ),
};

const Millimetres = Schema.Finite.check(Schema.isGreaterThan(0));

const FileName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
).annotate({
  description: "Letters, numbers, dashes and underscores. A name, not a path.",
});

const MorphName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u)
);

const move = {
  authorization: boxAuthorization,
  annotations: strict,
  failure: BoxFailure,
  output: MoveReply,
};

export const boxOpenContract = defineContract("box_open", {
  ...move,
  description:
    "Start a new empty model, or open a saved one by name. Units are millimetres, +X is the subject's left, -Y the front, +Z up. The mirror is on for a new model, so you build the +X half.",
  input: Schema.Struct({
    name: Schema.optionalKey(FileName),
    part: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Go into one part of the open model. Picks, moves, pictures and checks then see only that part.",
      })
    ),
    morph: Schema.optionalKey(
      MorphName.annotate({
        description:
          "With part: go into one of its morphs, new or old. Moves then change only the morph's offsets, on both sides, and the part itself stays as it is.",
      })
    ),
    mirror: Schema.optionalKey(Schema.Boolean),
    levels: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })).annotate({
        description: "How many times the smooth preview subdivides. Default 2.",
      })
    ),
  }),
});

export const boxReferenceContract = defineContract("box_reference", {
  authorization: boxAuthorization,
  annotations: strict,
  failure: BoxFailure,
  description:
    "Load or replace flat reference pictures, each with its own origin and scale, and named landmarks. Call it again to nudge one picture or to say which view wins where; what you leave out stays as it is. The reply says where the views disagree with each other, in millimetres. Pictures from an image model usually do.",
  input: Schema.Struct({
    plates: Schema.optionalKey(Schema.Array(PlateInput)),
    landmarks: Schema.optionalKey(Schema.Array(Landmark)),
    nudge: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          view: PlateView,
          by: Schema.optionalKey(Point),
          scale: Schema.optionalKey(Millimetres),
        })
      ).annotate({
        description:
          "Shift a loaded picture by some millimetres, or scale it about the world's 0, 0, 0, without touching the others.",
      })
    ),
    trust: Schema.optionalKey(Schema.Array(Trust)),
  }),
  output: Schema.Struct({
    plates: Schema.Array(
      Schema.Struct({
        view: PlateView,
        subject: Schema.String,
      })
    ),
    disagreements: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        axis: Schema.String,
        mm: Schema.Finite,
        readings: Schema.String,
        trusted: Schema.NullOr(PlateView),
      })
    ),
    picture: Picture,
  }),
});

export const boxAddContract = defineContract("box_add", {
  ...move,
  description:
    "Add a simple shape made only of quads. Usually once, at the start.",
  input: Schema.Struct({
    form: Primitive,
    at: Schema.optionalKey(Point),
    ...quiet,
  }),
});

export const boxSelectContract = defineContract("box_select", {
  ...move,
  annotations: { ...strict, idempotent: true },
  description:
    "Choose vertices, edges or faces, and see them lit up. Not an undo step.",
  input: Schema.Struct({
    on: Schema.Array(Pick),
    how: Schema.optionalKey(Schema.Literals(["replace", "add", "take_away"])),
    grow: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 }))
    ),
    border: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Turn chosen faces into the edges round them.",
      })
    ),
    as: Schema.optionalKey(Kind),
    ...quiet,
  }),
});

export const boxMoveContract = defineContract("box_move", {
  ...move,
  description:
    "Move, push out along the surface, turn or resize a selection, optionally with soft falloff. Points on the middle line stay on it while the mirror is on.",
  input: Schema.Struct({ on: On, ...Motion.fields, ...quiet }),
});

export const boxPlaceContract = defineContract("box_place", {
  ...move,
  description:
    "Put chosen points at exact coordinates read off the pictures. Leave out an axis to keep it. All of them make one undo step, so a whole loop can be fitted to an outline at once.",
  input: Schema.Struct({
    points: Schema.Array(Schema.Struct({ pick: Pick, to: Point })).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200)
    ),
    ...quiet,
  }),
});

export const boxTidyContract = defineContract("box_tidy", {
  ...move,
  description:
    "Tidy a selection: relax it, flatten it, round a loop into a circle, or space a loop's points evenly.",
  input: Schema.Struct({
    on: On,
    how: Shaping,
    amount: Schema.optionalKey(
      Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
    ),
    times: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))
    ),
    ...quiet,
  }),
});

export const boxExtrudeContract = defineContract("box_extrude", {
  ...move,
  description:
    "Pull new geometry out of chosen faces, or out of an open border's edges, and move the new part in the same step. Give `path` instead to pull a limb, finger or tail through several places, turning and tapering as it goes.",
  input: Schema.Struct({
    on: On,
    ...Motion.fields,
    path: Schema.optionalKey(Path),
    ...quiet,
  }),
});

export const boxInsetContract = defineContract("box_inset", {
  ...move,
  description:
    "Make a ring of faces inside the chosen faces. This is how an eye or a mouth gets its loops.",
  input: Schema.Struct({
    on: On,
    width: Millimetres,
    depth: Schema.optionalKey(Schema.Finite),
    ...quiet,
  }),
});

export const boxCutContract = defineContract("box_cut", {
  ...move,
  description:
    "Cut new edge loops. Point at the spot on an edge where the new loop should cross, like clicking it. It runs across quads until they stop, and the reply says why it stopped.",
  input: Schema.Struct({
    at: Point,
    cuts: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))
    ),
    even: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Cut halfway along instead of where you pointed.",
      })
    ),
    ...quiet,
  }),
});

export const boxSlideContract = defineContract("box_slide", {
  ...move,
  description:
    "Slide an edge loop along the surface towards a point, by a share of the way to the next loop.",
  input: Schema.Struct({
    on: On,
    towards: Point,
    share: Schema.Finite.check(
      Schema.isBetween({ minimum: 0.01, maximum: 0.95 })
    ),
    ...quiet,
  }),
});

export const boxBevelContract = defineContract("box_bevel", {
  ...move,
  description:
    "Replace chosen edges with a band of faces. On a loop this makes two loops, which holds a corner sharp when smoothed.",
  input: Schema.Struct({
    on: On,
    width: Millimetres,
    segments: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))
    ),
    ...quiet,
  }),
});

export const boxJoinContract = defineContract("box_join", {
  ...move,
  description:
    "bridge: faces between two open loops. fill: close an open loop with a grid of quads. cap: close it with one face. merge_middle: all chosen points become one. merge_close: join points nearer than a distance.",
  input: Schema.Struct({
    on: On,
    how: Schema.Literals([
      "bridge",
      "fill",
      "cap",
      "merge_middle",
      "merge_close",
    ]),
    cuts: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 16 }))
    ),
    distance: Schema.optionalKey(Millimetres),
    ...quiet,
  }),
});

export const boxRemoveContract = defineContract("box_remove", {
  ...move,
  annotations: { ...strict, destructive: true },
  description:
    "delete cuts faces out and leaves a hole. dissolve takes edges or points away and joins the faces round them.",
  input: Schema.Struct({
    on: On,
    how: Schema.Literals(["delete", "dissolve"]),
    ...quiet,
  }),
});

export const boxMirrorContract = defineContract("box_mirror", {
  ...move,
  description:
    "Turn the mirror off to make the other half real, before anything one-sided. Turn it on to throw away the -X half and mirror the +X one.",
  input: Schema.Struct({ mirror: Schema.Boolean, ...quiet }),
});

export const boxCheckpointContract = defineContract("box_checkpoint", {
  ...move,
  annotations: { ...strict, idempotent: true },
  description: "Name the model as it is now, to come back to with box_undo.",
  input: Schema.Struct({ name: Schema.String }),
});

export const boxUndoContract = defineContract("box_undo", {
  ...move,
  description:
    "Take back the last moves, or go back to a named checkpoint. Every move is exactly one step.",
  input: Schema.Struct({
    steps: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))
    ),
    to: Schema.optionalKey(Schema.String),
    ...quiet,
  }),
});

export const boxNameContract = defineContract("box_name", {
  ...move,
  annotations: { ...strict, idempotent: true },
  description:
    "Name a loop (as a ring, kept in order) or a set of points (as a group). Names follow the model through later moves and are saved with it. Locked points can't be moved or removed.",
  input: Schema.Struct({
    name: Schema.String,
    on: On,
    as: Schema.optionalKey(Schema.Literals(["ring", "group"])),
    lock: Schema.optionalKey(Schema.Boolean),
    ...quiet,
  }),
});

export const boxSeamContract = defineContract("box_seam", {
  ...move,
  description:
    "Fit a loop exactly onto agreed seam points, in their order, then name and lock it. The loop needs the same number of points. With the mirror on, give the whole seam and its +X half is used.",
  input: Schema.Struct({
    name: Schema.String,
    on: On,
    points: Schema.Array(Vector).check(
      Schema.isMinLength(3),
      Schema.isMaxLength(256)
    ),
    lock: Schema.optionalKey(Schema.Boolean),
    ...quiet,
  }),
});

export const boxLookContract = defineContract("box_look", {
  authorization: boxAuthorization,
  failure: BoxFailure,
  annotations: { ...strict, readOnly: true },
  description:
    "Look at the model over the reference pictures, with millimetre rulers. Moves after this repeat the same views and zoom in their small picture.",
  input: LookOptions,
  output: Schema.Struct({
    revision: Schema.Int,
    gaps: Schema.Array(OutlineGap),
    notes: Schema.Array(Schema.String),
    picture: Picture,
  }),
});

export const boxCheckContract = defineContract("box_check", {
  authorization: boxAuthorization,
  failure: BoxFailure,
  annotations: { ...strict, readOnly: true },
  description:
    "Check the topology: faces that aren't quads, poles, open borders, clean rings round named spots, symmetry, the thinnest place, and where the surface passes through itself. In the picture, blue dots join 3 edges, red 5, purple more, and red faces need fixing.",
  input: Schema.Struct({
    rings: Schema.optionalKey(Schema.Array(Feature)),
  }),
  output: Schema.Struct({
    revision: Schema.Int,
    ...CheckReport.fields,
    picture: Picture,
  }),
});

export const Whereabouts = Schema.Struct({
  model: Schema.String,
  revision: Schema.Int,
  you: Schema.String,
  agents: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      doing: Schema.String,
      place: Schema.NullOr(Vector),
      quietMinutes: Schema.Int,
    })
  ),
  regions: Schema.Array(
    Schema.Struct({
      region: Schema.String,
      by: Schema.String,
      points: Schema.Int,
      middle: Schema.NullOr(Vector),
      endsInMinutes: Schema.Int,
      lentTo: Schema.Array(Schema.String),
    })
  ),
  seams: Schema.Array(
    Schema.Struct({
      seam: Schema.String,
      sides: Schema.Array(Schema.String),
      agreed: Schema.Array(Schema.String),
    })
  ),
  notes: Schema.Array(
    Schema.Struct({
      note: Schema.String,
      text: Schema.String,
      by: Schema.String,
      middle: Schema.NullOr(Vector),
      movedSince: Schema.Boolean,
    })
  ),
  askedOfYou: Schema.Array(
    Schema.Struct({
      request: Schema.String,
      from: Schema.String,
      kind: Schema.String,
      about: Schema.String,
    })
  ),
  youAsked: Schema.Array(
    Schema.Struct({
      request: Schema.String,
      to: Schema.String,
      kind: Schema.String,
      about: Schema.String,
      told: Schema.Boolean,
      answer: Schema.NullOr(Schema.String),
    })
  ),
});

const share = {
  authorization: boxAuthorization,
  annotations: strict,
  failure: BoxFailure,
  output: Schema.Struct({ did: Schema.String }),
};

const Short = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120)
);

const PartName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
);

export const boxWhoContract = defineContract("box_who", {
  ...share,
  annotations: { ...strict, readOnly: true },
  description:
    "Who is in this model, where and doing what, with their regions, the seams, open notes, and requests to and from you.",
  input: Schema.Struct({
    answered: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Also list your requests that already have an answer.",
      })
    ),
  }),
  output: Whereabouts,
});

export const boxClaimContract = defineContract("box_claim", {
  ...share,
  description:
    "Claim a part of a shared model so nobody else changes it while you work. It grows with your moves, and ends after the quiet minutes (20 unless you say).",
  input: Schema.Struct({
    region: Short,
    on: On,
    weights: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Claim the part's weights instead of its points.",
      })
    ),
    quietMinutes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 }))
    ),
  }),
});

export const boxNoteContract = defineContract("box_note", {
  ...share,
  description:
    "Pin a note to a place on the model, for whoever works there. It moves with the mesh until someone closes it.",
  input: Schema.Struct({
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
    on: On,
  }),
});

export const boxShareSeamContract = defineContract("box_share_seam", {
  ...share,
  description:
    "Make chosen points a seam between two agents. After that it moves only while both agree, or for the director.",
  input: Schema.Struct({
    seam: Short,
    on: On,
    sides: Schema.Tuple([Schema.NonEmptyString, Schema.NonEmptyString]),
    add: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Add these points to the seam, for the support loops beside it, instead of replacing the ones it has.",
      })
    ),
  }),
});

export const boxAskContract = defineContract("box_ask", {
  ...share,
  annotations: { ...strict, openWorld: true },
  description:
    "Ask the agent who holds a region for it, or ask the other side of a seam to let it move. They get a message with the place and a picture.",
  input: Schema.Struct({
    kind: Schema.Literals(["region", "seam"]),
    about: Short,
    why: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  }),
});

export const boxImportContract = defineContract("box_import", {
  ...move,
  description:
    "Add a saved file to the open model as a new part, and go into it. Each part keeps its own points, names and mirror. Seam rings that coincide with a neighbour's move together from then on.",
  input: Schema.Struct({
    name: FileName,
    part: PartName,
    mirror: Schema.optionalKey(Schema.Boolean),
    ...quiet,
  }),
});

const Marked = Schema.Struct({
  id: Schema.String,
  why: Schema.Literals(["moved", "new", "gone", "joint"]),
  mm: Schema.Finite,
});

export const boxPutMorphContract = defineContract("box_put_morph", {
  ...move,
  description:
    "Put in a morph for the part you are in: a named face, mouth or ear pose as offsets from the model, point by point. It replaces an older one by that name.",
  input: Schema.Struct({
    morph: MorphName,
    offsets: Schema.Array(Schema.Struct({ id: MorphPoint, by: Vector })).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20_000)
    ),
    made_on: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The model's version the offsets were made on, if it isn't the newest. Later changes under them are marked, and somebody else's later version of the morph isn't overwritten. Left out, marks stay until its owner has looked.",
      })
    ),
    replaces: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The version of these you looked at, if it is newer than made_on. What others changed in them after it stops this.",
      })
    ),
    ...quiet,
  }),
});

export const boxPutMeshContract = defineContract("box_put_mesh", {
  ...move,
  description:
    'Put a saved file in place of the part you are in, such as one re-cut by a script. Its ids list names each point: an old name keeps that point\'s history, morphs and claims, and "new" makes a new point. It is one move, so one undo takes it back.',
  input: Schema.Struct({
    name: FileName,
    made_on: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The model's version the file was made on. A file from box_save says it itself. The file is refused if somebody else has changed what it would replace since then.",
      })
    ),
    ...quiet,
  }),
});

export const boxPutSkeletonContract = defineContract("box_put_skeleton", {
  ...share,
  description:
    "Put in the skeleton the weights refer to, parents before children. Points that follow a joint whose rest changed are marked.",
  input: Schema.Struct({
    made_on: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The version of the skeleton these joints were worked out from. If somebody else has changed it since, they aren't overwritten. Needed when the skeleton there now is somebody else's.",
      })
    ),
    joints: Skeleton.check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  }),
});

export const boxPutWeightsContract = defineContract("box_put_weights", {
  ...share,
  description:
    "Put in skin weights for the part you are in, from the weights list in a saved file: for each point, up to 4 joints and how strongly each pulls. Painting and computing them belongs in other tools.",
  input: Schema.Struct({
    name: FileName,
    made_on: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The model's version they were made on, if the file doesn't say. Later changes under them are marked, and somebody else's later weights aren't overwritten. Marks stay until its owner has looked.",
      })
    ),
    replaces: Schema.optionalKey(
      Schema.Natural.annotate({
        description:
          "The version of these you looked at, if it is newer than made_on. What others changed in them after it stops this.",
      })
    ),
    keep_others: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Change only the points in the file, and leave the part's other weights as they are.",
      })
    ),
  }),
  output: Schema.Struct({
    did: Schema.String,
    unweighted: Schema.Int,
    blended: Schema.Int.annotate({
      description:
        "Points without weights of their own, blended from their neighbours",
    }),
  }),
});

export const boxWeightsContract = defineContract("box_weights", {
  ...share,
  annotations: { ...strict, readOnly: true },
  description:
    "Which parts have weights, whose they are, and which points need a fresh look because the model or a joint changed. box_save writes the weights themselves.",
  input: Schema.Struct({
    points: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Also list the marked points, up to 200 for each part.",
      })
    ),
  }),
  output: Schema.Struct({
    revision: Schema.Int,
    joints: Schema.Int,
    parts: Schema.Array(
      Schema.Struct({
        part: Schema.NullOr(Schema.String),
        by: Schema.String,
        points: Schema.Int,
        unweighted: Schema.Int,
        blended: Schema.Int,
        checkedOn: Schema.Int,
        approvedBy: Schema.NullOr(Schema.String),
        needsLook: Schema.Int,
        because: Schema.Array(Schema.String),
        marked: Schema.optionalKey(Schema.Array(Marked)),
        seamsApart: Schema.Array(
          Schema.Struct({
            with: Schema.String,
            points: Schema.Int,
            theyHaveIt: Schema.Boolean,
          })
        ).annotate({
          description:
            "Seam points whose weights differ from the neighbour's, so the seam would open in a pose",
        }),
      })
    ),
  }),
});

export const boxJudgeWeightsContract = defineContract("box_judge_weights", {
  ...share,
  description:
    "Say a part's weights are still right, which clears their marks; approve them, for the director; or reopen approved ones with a reason. Look at a pose first.",
  input: Schema.Struct({
    part: Schema.optionalKey(PartName),
    verdict: Schema.Literals(["still_right", "approve", "reopen"]),
    why: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  }),
});

export const boxMorphsContract = defineContract("box_morphs", {
  ...share,
  annotations: { ...strict, readOnly: true },
  description:
    "Every morph, whose it is, whether it's approved, and which of its points need a fresh look because the model changed under them.",
  input: Schema.Struct({
    points: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Also list the marked points, up to 200 for each morph.",
      })
    ),
  }),
  output: Schema.Struct({
    revision: Schema.Int,
    morphs: Schema.Array(
      Schema.Struct({
        morph: Schema.String,
        part: Schema.NullOr(Schema.String),
        by: Schema.String,
        points: Schema.Int,
        checkedOn: Schema.Int,
        approvedBy: Schema.NullOr(Schema.String),
        reopened: Schema.String,
        needsLook: Schema.Int,
        furthestMm: Schema.Finite,
        because: Schema.Array(Schema.String),
        marked: Schema.optionalKey(Schema.Array(Marked)),
        seamGaps: Schema.Array(
          Schema.Struct({
            with: Schema.String,
            mm: Schema.Finite,
            theyHaveIt: Schema.Boolean,
          })
        ).annotate({
          description:
            "How far this morph's seam rings end up from the neighbour's under the same morph. theyHaveIt false means the neighbour has no such morph, so its ring stays where it is.",
        }),
      })
    ),
  }),
});

export const boxJudgeMorphContract = defineContract("box_judge_morph", {
  ...share,
  description:
    "Say a morph still looks right, which clears its marks; approve it, for the director; or reopen an approved one with a reason. Look at it first. The host can ask for certain views, in order, of the rest pose and the morph alone, before an approval.",
  input: Schema.Struct({
    morph: MorphName,
    part: Schema.optionalKey(
      PartName.annotate({
        description:
          "Whose morph, when you aren't inside that part, such as after a joined look.",
      })
    ),
    verdict: Schema.Literals(["still_right", "approve", "reopen"]),
    why: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  }),
});

export const boxSaveContract = defineContract("box_save", {
  authorization: boxAuthorization,
  annotations: strict,
  failure: BoxFailure,
  description:
    "Save the cage with its names as .json and .obj, in millimetres. Optionally also a .blend with live mirror and subdivision, and the smoothed surface as .glb, both in metres. Replacing keeps the old .json in the `earlier` folder. Every move is also kept in `autosave`.",
  input: Schema.Struct({
    name: FileName,
    every_part: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Save every part to its own file, called name-part, at one revision.",
      })
    ),
    blend: Schema.optionalKey(Schema.Boolean),
    glb: Schema.optionalKey(Schema.Boolean),
    replace: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    revision: Schema.Int,
    files: Schema.Array(Schema.String),
  }),
});
