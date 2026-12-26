/* oxlint-disable eslint/max-classes-per-file -- One aggregate with its commands, events and refusals; together they are the protocol. */
import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Schema } from "effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import {
  beforeOf,
  didAt,
  footOf,
  has,
  layersIn,
  layerStamp,
  live,
  objectionTo,
  SKELETON,
  stamped,
  touchedPoints,
  touchesOf,
} from "./commit-rule.js";
import { PartId, Patch } from "./patch.js";
import {
  AgentName,
  BuiltOn,
  Moment,
  MorphApproved,
  NotYours,
  PointsLocked,
  RegionClaimed,
  RegionName,
  SeamNeedsBoth,
  StaleRevision,
  Unknown,
  VersionNeeded,
} from "./refusals.js";
import { weightsName } from "./skin.js";
import { StoreFailure } from "./store-failures.js";
import { Vector } from "./vector.js";

export const ModelName = Schema.NonEmptyString.pipe(
  Schema.brand("BoxModeling/ModelName")
);

const Parts = Schema.Array(PartId);

export const Speaker = Schema.Struct({
  name: AgentName,
  directs: Schema.Boolean,
});

export class CurrentSpeaker extends Domain.RequestContext<CurrentSpeaker>()(
  "BoxModeling/CurrentSpeaker",
  Speaker
) {}

export class Unspoken extends Domain.Rejection(
  "Unspoken",
  {},
  { description: "The host didn't say who is speaking." }
) {}

export class RequireSpeaker extends RpcMiddleware.Service<
  RequireSpeaker,
  { provides: CurrentSpeaker }
>()("BoxModeling/RequireSpeaker", {
  error: Schema.Union([Unspoken, StoreFailure]),
}) {}

const Step = Schema.Struct({
  by: AgentName,
  changed: Schema.Natural,
  withdraws: Schema.optionalKey(Schema.Literal(true)),
});

export const Stamp = Schema.Struct({
  changed: Schema.Natural,
  owner: Schema.Natural,
  corners: Schema.Array(Schema.String),
  by: AgentName,
  gone: Schema.Boolean,
  part: Schema.optionalKey(Schema.String),
  hole: Schema.optionalKey(Schema.String),
  locked: Schema.optionalKey(AgentName),
  joints: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Array(Schema.String))
  ),
  holders: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ since: Schema.Natural, by: Schema.NullOr(AgentName) })
    )
  ),
  value: Schema.optionalKey(Schema.Natural),
  past: Schema.optionalKey(Schema.Array(Step)),
  forgot: Schema.optionalKey(Schema.Record(AgentName, Schema.Natural)),
});

export const Before = Schema.Struct({
  changed: Schema.Natural,
  owner: Schema.Natural,
  gone: Schema.optionalKey(Schema.Literal(true)),
  value: Schema.optionalKey(Schema.Natural),
  locked: Schema.optionalKey(AgentName),
});

const Morph = Schema.Struct({
  by: AgentName,
  checked: Schema.Natural,
  approvedBy: Schema.NullOr(AgentName),
  reopened: Schema.String,
});

const Stamps = Schema.Record(Schema.String, Stamp);

export const Landed = Schema.Struct({
  revision: Schema.Natural,
  did: Schema.String,
  before: Schema.Struct({
    points: Schema.Record(Schema.String, Schema.NullOr(Before)),
    faces: Schema.Record(Schema.String, Schema.NullOr(Before)),
    names: Schema.Record(Schema.String, Schema.NullOr(Before)),
    morphs: Schema.Record(Schema.String, Schema.NullOr(Morph)),
  }),
});

const Presence = Schema.Struct({
  seen: Moment,
  doing: Schema.String,
  place: Schema.NullOr(Vector),
  moves: Schema.Array(Landed),
});

export const Claim = Schema.Struct({
  by: AgentName,
  points: Parts,
  since: Moment,
  until: Moment,
  quietMs: Schema.Natural,
  lentTo: Schema.Array(AgentName),
  morph: Schema.optionalKey(Schema.String),
});

const Seam = Schema.Struct({
  points: Parts,
  sides: Schema.Tuple([AgentName, AgentName]),
  agreed: Schema.Array(Schema.Struct({ by: AgentName, until: Moment })),
});

const Note = Schema.Struct({
  by: AgentName,
  text: Schema.String,
  points: Parts,
  revision: Schema.Natural,
  closedBy: Schema.NullOr(AgentName),
});

const RequestKind = Schema.Literals(["region", "seam"]);

const Request = Schema.Struct({
  kind: RequestKind,
  about: RegionName,
  from: AgentName,
  to: AgentName,
  revision: Schema.Natural,
  sent: Schema.Boolean,
  closed: Schema.NullOr(
    Schema.Struct({
      by: AgentName,
      answer: Schema.Literals(["yes", "no", "withdrawn"]),
    })
  ),
});

export const SharedState = Schema.Struct({
  revision: Schema.Natural,
  points: Stamps,
  faces: Stamps,
  names: Stamps,
  agents: Schema.Record(Schema.String, Presence),
  claims: Schema.Record(Schema.String, Claim),
  seams: Schema.Record(Schema.String, Seam),
  notes: Schema.Record(Schema.String, Note),
  requests: Schema.Record(Schema.String, Request),
  morphs: Schema.Record(Schema.String, Morph),
});

export const RULES = 7;

type State = typeof SharedState.Type;

const Reads = Schema.Struct({
  points: Parts,
  faces: Parts,
  names: Schema.Array(Schema.String),
});

class MoveLanded extends Domain.Event("MoveLanded", {
  revision: Schema.Natural,
  by: AgentName,
  did: Schema.String,
  patch: Patch,
  undoes: Schema.NullOr(Schema.Natural),
  place: Schema.NullOr(Vector),
  at: Moment,
  replaces: Schema.optionalKey(Schema.Natural),
}) {}

export class CommitMove extends Domain.Command(
  "CommitMove",
  {
    target: ModelName,
    input: {
      base: Schema.Natural,
      did: Schema.String,
      patch: Patch,
      reads: Reads,
      undoes: Schema.NullOr(Schema.Natural),
      place: Schema.NullOr(Vector),
      replaces: Schema.optionalKey(
        Schema.Natural.annotate({
          description:
            "The move puts back something made on this older version. What others changed since then stops it.",
        })
      ),
      blind: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "The sender can't say which version its layers were made on, so it may only replace its own.",
        })
      ),
    },
    events: [MoveLanded],
    rejects: [
      StaleRevision,
      RegionClaimed,
      SeamNeedsBoth,
      BuiltOn,
      MorphApproved,
      PointsLocked,
      VersionNeeded,
      Unknown,
    ],
    reply: { revision: Schema.Natural },
    middleware: [RequireSpeaker],
  },
  {
    description:
      "Internal: only the modelling tools send it, because they work out for themselves what the move read and changed.",
  }
) {}

class RegionTaken extends Domain.Event("RegionTaken", {
  region: RegionName,
  claim: Claim,
}) {}

export class ClaimRegion extends Domain.Command(
  "ClaimRegion",
  {
    target: ModelName,
    input: {
      region: RegionName,
      points: Parts,
      morph: Schema.optionalKey(Schema.String),
      quietMinutes: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 240 })
      ),
    },
    events: [RegionTaken],
    rejects: [RegionClaimed, Unknown],
    middleware: [RequireSpeaker],
  },
  {
    description:
      "Claim a part of the model. Others can look, but not change it. It grows with your moves and ends after the quiet time.",
  }
) {}

class RegionReleased extends Domain.Event("RegionReleased", {
  region: RegionName,
  by: AgentName,
}) {}

export class ReleaseRegion extends Domain.Command(
  "ReleaseRegion",
  {
    target: ModelName,
    input: { region: RegionName },
    events: [RegionReleased],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Give up a region, and say yes to anyone waiting for it." }
) {}

class RegionLent extends Domain.Event("RegionLent", {
  region: RegionName,
  by: AgentName,
  to: AgentName,
}) {}

export class LendRegion extends Domain.Command(
  "LendRegion",
  {
    target: ModelName,
    input: { region: RegionName, to: AgentName },
    events: [RegionLent],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Let one other agent work in your region too." }
) {}

class SeamDeclared extends Domain.Event("SeamDeclared", {
  seam: RegionName,
  points: Parts,
  sides: Schema.Tuple([AgentName, AgentName]),
}) {}

export class DeclareSeam extends Domain.Command(
  "DeclareSeam",
  {
    target: ModelName,
    input: {
      seam: RegionName,
      points: Parts,
      sides: Schema.Tuple([AgentName, AgentName]),
    },
    events: [SeamDeclared],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Mark points as a seam between two agents." }
) {}

class SeamAgreed extends Domain.Event("SeamAgreed", {
  seam: RegionName,
  by: AgentName,
  until: Moment,
}) {}

export class AgreeSeam extends Domain.Command(
  "AgreeSeam",
  {
    target: ModelName,
    input: {
      seam: RegionName,
      minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 })),
    },
    events: [SeamAgreed],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  {
    description:
      "Agree that a seam may move, for a while. It moves only while both sides agree.",
  }
) {}

class RequestOpened extends Domain.Event("RequestOpened", {
  request: Schema.NonEmptyString,
  kind: RequestKind,
  about: RegionName,
  from: AgentName,
  to: AgentName,
}) {}

export class AskFor extends Domain.Command(
  "AskFor",
  {
    target: ModelName,
    input: {
      request: Schema.NonEmptyString,
      kind: RequestKind,
      about: RegionName,
    },
    events: [RequestOpened],
    rejects: [Unknown],
    middleware: [RequireSpeaker],
  },
  {
    description:
      "Ask for a region, or for a seam to move. The other agent gets a message, and answers by lending, releasing or agreeing.",
  }
) {}

class RequestSent extends Domain.Event("RequestSent", {
  request: Schema.NonEmptyString,
}) {}

export class ConfirmSent extends Domain.Command("ConfirmSent", {
  target: ModelName,
  input: { request: Schema.NonEmptyString },
  events: [RequestSent],
  middleware: [RequireSpeaker],
}) {}

class RequestDeclined extends Domain.Event("RequestDeclined", {
  request: Schema.NonEmptyString,
  by: AgentName,
  answer: Schema.Literals(["no", "withdrawn"]),
}) {}

export class DeclineRequest extends Domain.Command(
  "DeclineRequest",
  {
    target: ModelName,
    input: { request: Schema.NonEmptyString },
    events: [RequestDeclined],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Say no to a request, or withdraw your own." }
) {}

class NotePinned extends Domain.Event("NotePinned", {
  note: Schema.NonEmptyString,
  by: AgentName,
  text: Schema.String,
  points: Parts,
}) {}

export class PinNote extends Domain.Command(
  "PinNote",
  {
    target: ModelName,
    input: {
      note: Schema.NonEmptyString,
      text: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(1000)
      ),
      points: Parts,
    },
    events: [NotePinned],
    rejects: [Unknown],
    middleware: [RequireSpeaker],
  },
  {
    description: "Pin a note to points. It moves with them until it's closed.",
  }
) {}

class NoteClosed extends Domain.Event("NoteClosed", {
  note: Schema.NonEmptyString,
  by: AgentName,
}) {}

export class CloseNote extends Domain.Command(
  "CloseNote",
  {
    target: ModelName,
    input: { note: Schema.NonEmptyString },
    events: [NoteClosed],
    rejects: [Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Close a note that has been dealt with." }
) {}

class AgentCheckedIn extends Domain.Event("AgentCheckedIn", {
  agent: AgentName,
  doing: Schema.String,
  place: Schema.NullOr(Vector),
  at: Moment,
}) {}

export class CheckIn extends Domain.Command(
  "CheckIn",
  {
    target: ModelName,
    input: { doing: Schema.String, place: Schema.NullOr(Vector) },
    events: [AgentCheckedIn],
    middleware: [RequireSpeaker],
  },
  { description: "Say you're here and what you're doing." }
) {}

class MorphChecked extends Domain.Event("MorphChecked", {
  morph: Schema.String,
  by: AgentName,
  revision: Schema.Natural,
}) {}

export class CheckMorph extends Domain.Command(
  "CheckMorph",
  {
    target: ModelName,
    input: { morph: Schema.String, seen: Schema.Natural },
    events: [MorphChecked],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Say a morph still looks right on the version you saw." }
) {}

class MorphSettled extends Domain.Event("MorphSettled", {
  morph: Schema.String,
  by: AgentName,
  revision: Schema.Natural,
}) {}

export class ApproveMorph extends Domain.Command(
  "ApproveMorph",
  {
    target: ModelName,
    input: { morph: Schema.String, seen: Schema.Natural, points: Parts },
    events: [MorphSettled],
    rejects: [NotYours, StaleRevision, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "For the director: approve a morph, so nobody changes it." }
) {}

class MorphReopened extends Domain.Event("MorphReopened", {
  morph: Schema.String,
  by: AgentName,
  why: Schema.NonEmptyString,
}) {}

export class ReopenMorph extends Domain.Command(
  "ReopenMorph",
  {
    target: ModelName,
    input: { morph: Schema.String, why: Schema.NonEmptyString },
    events: [MorphReopened],
    rejects: [NotYours, Unknown],
    middleware: [RequireSpeaker],
  },
  { description: "Open an approved morph again, and say why." }
) {}

type Written = typeof Patch.Type;

const isNew = (id: string) => id.startsWith("+.");

const pairsOf = (corners: readonly string[]) =>
  corners.map((corner, at) =>
    [corner, corners[(at + 1) % corners.length] ?? corner].toSorted().join("|")
  );

const numbered = (patch: Written, revision: number): Written => {
  const settle = (id: string) => (isNew(id) ? `${revision}${id.slice(1)}` : id);

  const all = (ids: readonly string[] | null) =>
    ids === null ? null : ids.map(settle);

  return {
    ...patch,
    points: patch.points.map((one) => ({ ...one, id: settle(one.id) })),
    faces: patch.faces.map((face) => ({
      ...face,
      id: settle(face.id),
      was: all(face.was),
      now: all(face.now),
    })),
    names: patch.names.map(({ name, was, now }) => ({
      name,
      was: was === null ? null : { ...was, points: was.points.map(settle) },
      now: now === null ? null : { ...now, points: now.points.map(settle) },
    })),
    ...(patch.morphs === undefined
      ? undefined
      : {
          morphs: patch.morphs.map((one) => ({
            ...one,
            points: one.points.map((point) => ({
              ...point,
              id: settle(point.id),
            })),
          })),
        }),
    ...(patch.weights === undefined
      ? undefined
      : {
          weights: patch.weights.map((one) => ({
            ...one,
            points: one.points.map((point) => ({
              ...point,
              id: settle(point.id),
            })),
          })),
        }),
  };
};

const dated = (state: State, patch: Written, base: number): Written => {
  const first = <Layer extends { readonly madeOn?: number }>(
    layer: Layer,
    name: string
  ) =>
    state.morphs[name] === undefined && layer.madeOn === undefined
      ? { ...layer, madeOn: base }
      : layer;

  return {
    ...patch,
    ...(patch.morphs === undefined
      ? undefined
      : { morphs: patch.morphs.map((one) => first(one, one.name)) }),
    ...(patch.weights === undefined
      ? undefined
      : {
          weights: patch.weights.map((one) =>
            first(one, weightsName(one.part))
          ),
        }),
  };
};

const linksOf = (faces: readonly (readonly string[] | null)[]) =>
  new Set(faces.flatMap((corners) => pairsOf(corners ?? [])));

const wayAcross = (
  from: string,
  to: string,
  fresh: ReadonlySet<string>,
  beside: ReadonlyMap<string, readonly string[]>
) => {
  let paths: (readonly string[])[] = [[]];
  const met = new Set<string>();

  for (let steps = 0; steps <= fresh.size; steps += 1) {
    const next: (readonly string[])[] = [];

    for (const path of paths) {
      for (const id of beside.get(path.at(-1) ?? from) ?? []) {
        if (id === to && path.length > 0) {
          return path;
        }

        if (fresh.has(id) && !met.has(id)) {
          met.add(id);
          next.push([...path, id]);
        }
      }
    }

    paths = next;
  }

  return [];
};

const bornOnSeams = (
  seams: State["seams"],
  { faces }: Written,
  fresh: readonly string[]
): State["seams"] => {
  if (fresh.length === 0) {
    return seams;
  }

  const now = linksOf(faces.map((face) => face.now));

  const cut = [...linksOf(faces.map(({ was }) => was))].filter(
    (link) => !now.has(link)
  );

  const beside = new Map<string, string[]>();

  for (const link of now) {
    const [a = "", b = ""] = link.split("|");

    beside.set(a, [...(beside.get(a) ?? []), b]);
    beside.set(b, [...(beside.get(b) ?? []), a]);
  }

  return Object.fromEntries(
    Object.entries(seams).map(([name, seam]) => {
      const held = new Set(seam.points);

      const born = cut.flatMap((link) => {
        const [a = "", b = ""] = link.split("|");

        return held.has(a) && held.has(b)
          ? wayAcross(a, b, new Set(fresh), beside)
          : [];
      });

      return [
        name,
        born.length === 0
          ? seam
          : { ...seam, points: [...new Set([...seam.points, ...born])] },
      ];
    })
  );
};

const MOVES_KEPT = 200;

const agentIn = (state: State, name: string): typeof Presence.Type =>
  state.agents[name] ?? { seen: 0, doing: "", place: null, moves: [] };

const without = <A>(record: Readonly<Record<string, A>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

const closing = (
  state: State,
  test: (request: typeof Request.Type) => boolean,
  by: string
) =>
  Object.fromEntries(
    Object.entries(state.requests).map(([id, request]) => [
      id,
      request.closed === null && test(request)
        ? { ...request, closed: { by, answer: "yes" as const } }
        : request,
    ])
  );

const missing = (state: State, points: readonly string[]) =>
  points.find((id) => !has(state.points, id));

export class SharedModel extends Domain.Aggregate("SharedModel", {
  id: ModelName,
  state: SharedState,
  initial: {
    revision: 0,
    points: {},
    faces: {},
    names: {},
    agents: {},
    claims: {},
    seams: {},
    notes: {},
    requests: {},
    morphs: {},
  },
  commands: [
    CommitMove,
    ClaimRegion,
    ReleaseRegion,
    LendRegion,
    DeclareSeam,
    AgreeSeam,
    AskFor,
    ConfirmSent,
    DeclineRequest,
    PinNote,
    CloseNote,
    CheckIn,
    CheckMorph,
    ApproveMorph,
    ReopenMorph,
  ],
  decide: {
    CommitMove: Effect.fnUntraced(function* decideCommit(
      state,
      move,
      { now: moment }
    ) {
      const now = DateTime.toEpochMillis(moment);
      const speaker = yield* CurrentSpeaker;
      const { base, did, reads, undoes, place, replaces, blind = false } = move;
      const patch = dated(state, move.patch, base);
      const mine = agentIn(state, speaker.name).moves;
      const target = mine.at(-1);

      if (undoes !== null && target?.revision !== undoes) {
        return yield* new Unknown({
          what: `a move ${undoes} of yours to undo`,
        });
      }

      const refusal = objectionTo(state, patch, reads, speaker, now, {
        base,
        undoes: undoes === null ? null : (target ?? null),
        replaces,
        blind,
      });

      if (refusal !== undefined) {
        return yield* refusal;
      }

      const revision = state.revision + 1;

      return [
        new MoveLanded({
          revision,
          by: speaker.name,
          did,
          patch: numbered(patch, revision),
          undoes,
          place,
          at: now,
          ...(replaces === undefined ? undefined : { replaces }),
        }),
      ];
    }),
    ClaimRegion: Effect.fnUntraced(function* decideClaim(
      state,
      { region, points, quietMinutes, morph },
      { now: moment }
    ) {
      const now = DateTime.toEpochMillis(moment);
      const speaker = yield* CurrentSpeaker;
      const absent = missing(state, points);

      if (morph !== undefined && state.morphs[morph] === undefined) {
        return yield* new Unknown({ what: `morph ${morph}` });
      }

      if (
        absent !== undefined ||
        (points.length === 0 && morph === undefined)
      ) {
        return yield* new Unknown({
          what: `point ${absent ?? "(none given)"}`,
        });
      }

      const wanted = new Set(points);

      const clash = Object.entries(state.claims).find(
        ([name, claim]) =>
          live(claim, now) &&
          claim.by !== speaker.name &&
          (name === region ||
            (claim.morph === morph &&
              (morph !== undefined ||
                claim.points.some((id) => wanted.has(id)))))
      );

      if (clash !== undefined) {
        const [name, { by, until }] = clash;

        return yield* new RegionClaimed({ region: name, by, until });
      }

      return [
        new RegionTaken({
          region,
          claim: {
            by: speaker.name,
            points,
            since: now,
            until: now + quietMinutes * 60_000,
            quietMs: quietMinutes * 60_000,
            lentTo: [],
            ...(morph === undefined ? undefined : { morph }),
          },
        }),
      ];
    }),
    ReleaseRegion: Effect.fnUntraced(function* decideRelease(
      state,
      { region }
    ) {
      const speaker = yield* CurrentSpeaker;
      const claim = state.claims[region];

      if (claim === undefined) {
        return yield* new Unknown({ what: `region ${region}` });
      }

      return claim.by === speaker.name || speaker.directs
        ? [new RegionReleased({ region, by: speaker.name })]
        : yield* new NotYours({
            what: `region ${region}`,
            belongsTo: claim.by,
          });
    }),
    LendRegion: Effect.fnUntraced(function* decideLend(state, { region, to }) {
      const speaker = yield* CurrentSpeaker;
      const claim = state.claims[region];

      if (claim === undefined) {
        return yield* new Unknown({ what: `region ${region}` });
      }

      return claim.by === speaker.name || speaker.directs
        ? [new RegionLent({ region, by: speaker.name, to })]
        : yield* new NotYours({
            what: `region ${region}`,
            belongsTo: claim.by,
          });
    }),
    DeclareSeam: Effect.fnUntraced(function* decideSeam(
      state,
      { seam, points, sides }
    ) {
      const speaker = yield* CurrentSpeaker;
      const known = state.seams[seam];
      const absent = missing(state, points);

      if (absent !== undefined || points.length === 0) {
        return yield* new Unknown({
          what: `point ${absent ?? "(none given)"}`,
        });
      }

      return speaker.directs || known === undefined
        ? [new SeamDeclared({ seam, points, sides })]
        : yield* new NotYours({
            what: `seam ${seam}`,
            belongsTo: "the director",
          });
    }),
    AgreeSeam: Effect.fnUntraced(function* decideAgree(
      state,
      { seam, minutes },
      { now: moment }
    ) {
      const now = DateTime.toEpochMillis(moment);
      const speaker = yield* CurrentSpeaker;
      const known = state.seams[seam];

      if (known === undefined) {
        return yield* new Unknown({ what: `seam ${seam}` });
      }

      return known.sides.includes(speaker.name)
        ? [
            new SeamAgreed({
              seam,
              by: speaker.name,
              until: now + minutes * 60_000,
            }),
          ]
        : yield* new NotYours({
            what: `seam ${seam}`,
            belongsTo: known.sides.join(" and "),
          });
    }),
    AskFor: Effect.fnUntraced(function* decideAsk(
      state,
      { request, kind, about },
      { now: moment }
    ) {
      const now = DateTime.toEpochMillis(moment);
      const speaker = yield* CurrentSpeaker;
      const claim = state.claims[about];
      const seam = state.seams[about];

      const others = (seam?.sides ?? []).filter(
        (side) => side !== speaker.name
      );

      const willing = new Set(
        (seam?.agreed ?? []).flatMap(({ by, until }) =>
          until > now ? [by] : []
        )
      );

      const holder =
        claim !== undefined && live(claim, now) && claim.by !== speaker.name
          ? claim.by
          : undefined;

      const to =
        kind === "region"
          ? holder
          : (others.find((side) => !willing.has(side)) ?? others[0]);

      if (to === undefined) {
        return yield* new Unknown({ what: `${kind} ${about}` });
      }

      const known = state.requests[request];

      return known?.closed === null && known.to === to
        ? []
        : [
            new RequestOpened({
              request,
              kind,
              about,
              from: speaker.name,
              to,
            }),
          ];
    }),
    ConfirmSent: (state, { request }) =>
      state.requests[request]?.sent === false
        ? [new RequestSent({ request })]
        : [],
    DeclineRequest: Effect.fnUntraced(function* decideDecline(
      state,
      { request }
    ) {
      const speaker = yield* CurrentSpeaker;
      const known = state.requests[request];

      if (known === undefined || known.closed !== null) {
        return yield* new Unknown({ what: `open request ${request}` });
      }

      if (known.from === speaker.name) {
        return [
          new RequestDeclined({
            request,
            by: speaker.name,
            answer: "withdrawn",
          }),
        ];
      }

      return known.to === speaker.name || speaker.directs
        ? [new RequestDeclined({ request, by: speaker.name, answer: "no" })]
        : yield* new NotYours({
            what: `request ${request}`,
            belongsTo: known.to,
          });
    }),
    PinNote: Effect.fnUntraced(function* decidePin(
      state,
      { note, text, points }
    ) {
      const speaker = yield* CurrentSpeaker;
      const absent = missing(state, points);

      if (absent !== undefined || points.length === 0) {
        return yield* new Unknown({
          what: `point ${absent ?? "(none given)"}`,
        });
      }

      return state.notes[note] === undefined
        ? [new NotePinned({ note, by: speaker.name, text, points })]
        : [];
    }),
    CloseNote: Effect.fnUntraced(function* decideClose(state, { note }) {
      const speaker = yield* CurrentSpeaker;

      return state.notes[note]?.closedBy === null
        ? [new NoteClosed({ note, by: speaker.name })]
        : yield* new Unknown({ what: `open note ${note}` });
    }),
    CheckMorph: Effect.fnUntraced(function* decideCheckMorph(
      state,
      { morph, seen }
    ) {
      const speaker = yield* CurrentSpeaker;
      const known = state.morphs[morph];

      if (known === undefined || seen > state.revision) {
        return yield* new Unknown({
          what: `morph ${morph} at version ${seen}`,
        });
      }

      return known.by === speaker.name || speaker.directs
        ? [new MorphChecked({ morph, by: speaker.name, revision: seen })]
        : yield* new NotYours({
            what: `morph ${morph}`,
            belongsTo: known.by,
          });
    }),
    ApproveMorph: Effect.fnUntraced(function* decideApprove(
      state,
      { morph, seen, points }
    ) {
      const speaker = yield* CurrentSpeaker;

      if (state.morphs[morph] === undefined || seen > state.revision) {
        return yield* new Unknown({
          what: `morph ${morph} at version ${seen}`,
        });
      }

      const layer = state.names[layerStamp(morph)];

      const cut = morph.indexOf("/");
      const home = cut === -1 ? null : morph.slice(0, cut);

      const under = new Set([
        ...points,
        ...(layer === undefined ? [] : footOf(layer)).map((id) =>
          id.replace(/R$/u, "")
        ),
      ]);

      const [since] = [
        layer,
        ...(morph.endsWith(weightsName(null)) ? [state.names[SKELETON]] : []),
        ...[...under].map((id) => state.points[id]),
        ...Object.values(state.faces).filter(
          ({ part = null }) => part === home
        ),
      ]
        .flatMap((stamp) =>
          stamp !== undefined && stamp.changed > seen ? [stamp] : []
        )
        .toSorted((a, b) => b.changed - a.changed);

      if (since !== undefined) {
        return yield* new StaleRevision({
          by: since.by,
          did: didAt(state, since.changed),
          revision: since.changed,
          parts: [morph],
        });
      }

      return speaker.directs
        ? [new MorphSettled({ morph, by: speaker.name, revision: seen })]
        : yield* new NotYours({
            what: `approving ${morph}`,
            belongsTo: "the director",
          });
    }),
    ReopenMorph: Effect.fnUntraced(function* decideReopen(
      state,
      { morph, why }
    ) {
      const speaker = yield* CurrentSpeaker;
      const known = state.morphs[morph];

      if (known === undefined || known.approvedBy === null) {
        return yield* new Unknown({ what: `approved morph ${morph}` });
      }

      return known.by === speaker.name || speaker.directs
        ? [new MorphReopened({ morph, by: speaker.name, why })]
        : yield* new NotYours({
            what: `morph ${morph}`,
            belongsTo: known.by,
          });
    }),
    CheckIn: Effect.fnUntraced(function* decideCheckIn(
      _state,
      { doing, place },
      { now: moment }
    ) {
      const now = DateTime.toEpochMillis(moment);
      const { name } = yield* CurrentSpeaker;

      return [new AgentCheckedIn({ agent: name, doing, place, at: now })];
    }),
  },
  evolve: {
    MoveLanded: (
      state,
      { revision, by, did, patch, undoes, place, at, replaces }
    ) => {
      const agent = agentIn(state, by);
      const touches = touchesOf(state, patch);

      const undone =
        undoes === null
          ? undefined
          : agent.moves.find((move) => move.revision === undoes);

      const landed: typeof Landed.Type = {
        revision,
        did,
        before: {
          ...beforeOf(state, touches),
          morphs: Object.fromEntries(
            layersIn(patch).map(({ name }) => [
              name,
              state.morphs[name] ?? null,
            ])
          ),
        },
      };

      const fresh = patch.points.flatMap(({ id }) =>
        id.startsWith(`${revision}.`) ? [id] : []
      );

      const near = touchedPoints(patch);

      return {
        ...state,
        revision,
        ...stamped(state, touches, { revision, by, replaces }, undone),
        morphs: Object.fromEntries(
          Object.entries({
            ...state.morphs,
            ...Object.fromEntries(
              layersIn(patch).map(({ name, madeOn }) => [
                name,
                undone === undefined
                  ? {
                      by: state.morphs[name]?.by ?? by,
                      checked:
                        madeOn ?? state.morphs[name]?.checked ?? revision,
                      approvedBy: null,
                      reopened: state.morphs[name]?.reopened ?? "",
                    }
                  : (undone.before.morphs[name] ?? null),
              ])
            ),
          }).flatMap(([name, morph]) => (morph === null ? [] : [[name, morph]]))
        ),
        seams: bornOnSeams(state.seams, patch, fresh),
        agents: {
          ...state.agents,
          [by]: {
            seen: at,
            doing: did,
            place,
            moves:
              undoes === null
                ? [...agent.moves, landed].slice(-MOVES_KEPT)
                : agent.moves.filter((move) => move.revision !== undoes),
          },
        },
        claims: Object.fromEntries(
          Object.entries(state.claims).map(([region, claim]) => {
            const lent = claim.lentTo.includes(by);

            if (!live(claim, at) || (claim.by !== by && !lent)) {
              return [region, claim];
            }

            const grows = claim.points.some((id) => near.has(id));

            return [
              region,
              {
                ...claim,
                until: claim.by === by ? at + claim.quietMs : claim.until,
                points: grows ? [...claim.points, ...fresh] : claim.points,
              },
            ];
          })
        ),
      };
    },
    MorphChecked: (state, { morph, revision }) => {
      const known = state.morphs[morph];

      return known === undefined
        ? state
        : {
            ...state,
            morphs: {
              ...state.morphs,
              [morph]: { ...known, checked: revision },
            },
          };
    },
    MorphSettled: (state, { morph, by, revision }) => {
      const known = state.morphs[morph];

      return known === undefined
        ? state
        : {
            ...state,
            morphs: {
              ...state.morphs,
              [morph]: { ...known, checked: revision, approvedBy: by },
            },
          };
    },
    MorphReopened: (state, { morph, why }) => {
      const known = state.morphs[morph];

      return known === undefined
        ? state
        : {
            ...state,
            morphs: {
              ...state.morphs,
              [morph]: { ...known, approvedBy: null, reopened: why },
            },
          };
    },
    RegionTaken: (state, { region, claim }) => ({
      ...state,
      claims: { ...state.claims, [region]: claim },
    }),
    RegionReleased: (state, { region, by }) => ({
      ...state,
      claims: without(state.claims, region),
      requests: closing(
        state,
        ({ kind, about }) => kind === "region" && about === region,
        by
      ),
    }),
    RegionLent: (state, { region, by, to }) => {
      const claim = state.claims[region];

      return claim === undefined
        ? state
        : {
            ...state,
            claims: {
              ...state.claims,
              [region]: {
                ...claim,
                lentTo: [...new Set([...claim.lentTo, to])],
              },
            },
            requests: closing(
              state,
              ({ kind, about, from }) =>
                kind === "region" && about === region && from === to,
              by
            ),
          };
    },
    SeamDeclared: (state, { seam, points, sides }) => ({
      ...state,
      seams: { ...state.seams, [seam]: { points, sides, agreed: [] } },
    }),
    SeamAgreed: (state, { seam, by, until }) => {
      const known = state.seams[seam];

      return known === undefined
        ? state
        : {
            ...state,
            seams: {
              ...state.seams,
              [seam]: {
                ...known,
                agreed: [
                  ...known.agreed.filter((one) => one.by !== by),
                  { by, until },
                ],
              },
            },
            requests: closing(
              state,
              ({ kind, about, to }) =>
                kind === "seam" && about === seam && to === by,
              by
            ),
          };
    },
    RequestOpened: (state, { request, kind, about, from, to }) => ({
      ...state,
      requests: {
        ...state.requests,
        [request]: {
          kind,
          about,
          from,
          to,
          revision: state.revision,
          sent: false,
          closed: null,
        },
      },
    }),
    RequestSent: (state, { request }) => {
      const known = state.requests[request];

      return known === undefined
        ? state
        : {
            ...state,
            requests: {
              ...state.requests,
              [request]: { ...known, sent: true },
            },
          };
    },
    RequestDeclined: (state, { request, by, answer }) => {
      const known = state.requests[request];

      return known === undefined
        ? state
        : {
            ...state,
            requests: {
              ...state.requests,
              [request]: { ...known, closed: { by, answer } },
            },
          };
    },
    NotePinned: (state, { note, by, text, points }) => ({
      ...state,
      notes: {
        ...state.notes,
        [note]: { by, text, points, revision: state.revision, closedBy: null },
      },
    }),
    NoteClosed: (state, { note, by }) => {
      const known = state.notes[note];

      return known === undefined
        ? state
        : {
            ...state,
            notes: { ...state.notes, [note]: { ...known, closedBy: by } },
          };
    },
    AgentCheckedIn: (state, { agent, doing, place, at }) => ({
      ...state,
      claims: Object.fromEntries(
        Object.entries(state.claims).map(([region, claim]) => [
          region,
          claim.by === agent && live(claim, at)
            ? { ...claim, until: at + claim.quietMs }
            : claim,
        ])
      ),
      agents: {
        ...state.agents,
        [agent]: { ...agentIn(state, agent), seen: at, doing, place },
      },
    }),
  },
  reply: {
    CommitMove: ({ revision }) => ({ revision }),
  },
}) {}

export const SharedModels = Domain.Model("SharedModels", {
  aggregates: [SharedModel],
});

export const SharedApi = Domain.Api(
  "model",
  {
    model: SharedModels,
    commands: [
      "ReleaseRegion",
      "LendRegion",
      "AgreeSeam",
      "DeclineRequest",
      "CloseNote",
      "CheckIn",
    ],
    views: [],
    streams: [],
    queries: [],
  },
  {
    description:
      "How agents share one model: regions, seams, requests, notes and presence. Moves come from the modelling tools.",
  }
);
