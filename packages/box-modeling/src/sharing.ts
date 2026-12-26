import { Clock, Effect, Option } from "effect";

import { CENTRE, positionOf } from "./cage.js";
import type {
  boxAskContract,
  boxClaimContract,
  boxImportContract,
  boxNoteContract,
  boxShareSeamContract,
  boxWhoContract,
  Whereabouts,
} from "./contracts.js";
import { CannotDo, RegionClaimed } from "./failures.js";
import { Messenger } from "./messenger.js";
import { emptyModel, rebuild, sameOrigins } from "./model.js";
import type { Model } from "./model.js";
import { morphName } from "./morph.js";
import { halved } from "./moves.js";
import { lockedPoints } from "./names.js";
import { fromPart } from "./part.js";
import type { SavedPart } from "./part.js";
import { exactSpot, seamMates } from "./piece.js";
import { verticesOf } from "./select.js";
import type { Picked } from "./select.js";
import type { SharedState } from "./shared-model.js";
import { weightsName } from "./skin.js";
import { item, mean, roundVec, mirrorX } from "./vector.js";
import type { Vec3 } from "./vector.js";
import { Workbench } from "./workbench.js";
import type { Bench } from "./workbench.js";

type InputOf<C extends { readonly input: { readonly Type: unknown } }> =
  C["input"]["Type"];

type Facts = typeof SharedState.Type;

const refuse = (move: string, why: string) =>
  Effect.fail(new CannotDo({ move, why }));

const placesOf = (model: Model) =>
  new Map(
    model.points.map((id, vertex) => [id, positionOf(model.cage, vertex)])
  );

const middleOf = (
  places: ReadonlyMap<string, Vec3>,
  points: readonly string[]
) => {
  const found = points.flatMap((id) => {
    const place = places.get(id);

    return place === undefined ? [] : [place];
  });

  return found.length === 0 ? null : roundVec(mean(found));
};

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

const whereabouts = (
  open: Bench,
  facts: Facts,
  me: string,
  name: string,
  now: number
): typeof Whereabouts.Type => {
  const places = placesOf(open.model);

  const requests = Object.entries(facts.requests).map(([id, request]) => ({
    id,
    ...request,
  }));

  return {
    model: name,
    revision: open.revision,
    you: me,
    agents: Object.entries(facts.agents).map(
      ([agent, { seen, doing, place }]) => ({
        name: agent,
        doing,
        place,
        quietMinutes: minutes(now - seen),
      })
    ),
    regions: Object.entries(facts.claims).flatMap(([region, claim]) =>
      claim.until > now
        ? [
            {
              region,
              by: claim.by,
              points: claim.points.length,
              middle: middleOf(places, claim.points),
              endsInMinutes: minutes(claim.until - now),
              lentTo: claim.lentTo,
            },
          ]
        : []
    ),
    seams: Object.entries(facts.seams).map(([seam, { sides, agreed }]) => ({
      seam,
      sides,
      agreed: agreed.flatMap(({ by, until }) => (until > now ? [by] : [])),
    })),
    notes: Object.entries(facts.notes).flatMap(([note, one]) =>
      one.closedBy === null
        ? [
            {
              note,
              text: one.text,
              by: one.by,
              middle: middleOf(places, one.points),
              movedSince: one.points.some(
                (id) => (facts.points[id]?.changed ?? 0) > one.revision
              ),
            },
          ]
        : []
    ),
    askedOfYou: requests.flatMap(({ id, to, from, kind, about, closed }) =>
      to === me && closed === null ? [{ request: id, from, kind, about }] : []
    ),
    youAsked: requests.flatMap(({ id, to, from, kind, about, closed, sent }) =>
      from === me
        ? [
            {
              request: id,
              to,
              kind,
              about,
              told: sent,
              answer: closed?.answer ?? null,
            },
          ]
        : []
    ),
  };
};

const chosenPoints = Effect.fnUntraced(function* chosenPoints(
  on: readonly (typeof Picked.Type)[] | undefined
) {
  const bench = yield* Workbench;

  return yield* bench.reading((open, topology) =>
    Effect.gen(function* choose() {
      const selected = yield* bench.pick(open, topology, on);

      return {
        open,
        points: verticesOf(topology, selected).map((vertex) =>
          item(open.model.points, vertex)
        ),
      };
    })
  );
});

const tellThem = Effect.fnUntraced(function* tellThem(
  request: string,
  picture: string | null,
  why: string
) {
  const bench = yield* Workbench;
  const messenger = yield* Messenger;
  const { ledger } = bench;
  const facts = yield* ledger.facts;
  const known = facts.requests[request];
  const open = yield* bench.whole();

  if (known === undefined || known.sent || known.closed !== null) {
    return true;
  }

  const { kind, about, to } = known;

  const points =
    kind === "region"
      ? (facts.claims[about]?.points ?? [])
      : (facts.seams[about]?.points ?? []);

  const spot = middleOf(placesOf(open.model), points);

  const answer =
    kind === "region"
      ? "Say yes with ReleaseRegion or LendRegion, or no with DeclineRequest."
      : "Say yes with AgreeSeam, or no with DeclineRequest.";

  const sent = yield* messenger
    .send({
      to,
      from: ledger.agent,
      request,
      summary:
        kind === "region"
          ? `May I work in "${about}"?`
          : `May the seam "${about}" move?`,
      body: `${why === "" ? "" : `${why}\n\n`}${answer} The request is ${request}.`,
      model: ledger.name,
      revision: open.revision,
      place: spot === null ? about : `${about}, near (${spot.join(", ")}) mm`,
      picture,
    })
    .pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    );

  if (sent) {
    yield* ledger.confirmSent(request);
  }

  return sent;
});

export const who = Effect.fnUntraced(function* who({
  answered = false,
}: InputOf<typeof boxWhoContract>) {
  const bench = yield* Workbench;
  const { ledger } = bench;

  const waiting = Object.entries((yield* ledger.facts).requests).flatMap(
    ([id, { from, sent, closed }]) =>
      from === ledger.agent && !sent && closed === null ? [id] : []
  );

  for (const request of waiting) {
    yield* tellThem(request, null, "");
  }

  const open = yield* bench.whole();
  const facts = yield* ledger.facts;
  const now = yield* Clock.currentTimeMillis;

  const all = whereabouts(open, facts, ledger.agent, ledger.name, now);

  return answered
    ? all
    : {
        ...all,
        youAsked: all.youAsked.filter(({ answer }) => answer === null),
      };
});

export const claimRegion = Effect.fnUntraced(function* claimRegion({
  region,
  on,
  weights = false,
  quietMinutes,
}: InputOf<typeof boxClaimContract>) {
  const bench = yield* Workbench;
  const place = yield* bench.whole();

  const layer =
    place.morph === null ? undefined : morphName(place.inside, place.morph);

  const morph = weights ? weightsName(place.inside) : layer;

  if (morph !== undefined) {
    yield* bench.ledger.claim(region, [], quietMinutes ?? 20, morph).pipe(
      Effect.catchTags({
        RegionClaimed: (clash) =>
          Effect.fail(
            new RegionClaimed({
              region: clash.region,
              by: clash.by,
              until: clash.until,
              picture: null,
            })
          ),
        Unknown: () =>
          refuse(
            "box_claim",
            weights
              ? `${place.inside ?? "this model"} has no weights yet.`
              : `there is no morph ${layer ?? ""} yet.`
          ),
      })
    );

    return {
      did: `Claimed ${region}: ${morph}, until ${quietMinutes ?? 20} quiet minutes pass`,
    };
  }

  const { open, points: chosen } = yield* chosenPoints(on);
  const seams = lockedPoints(open.model.names);

  const held = new Set(
    [...seams].map((vertex) => item(open.model.points, vertex))
  );

  const points = chosen.filter((id) => !held.has(id));

  yield* bench.ledger.claim(region, points, quietMinutes ?? 20).pipe(
    Effect.catchTags({
      RegionClaimed: (clash) =>
        Effect.fail(
          new RegionClaimed({
            region: clash.region,
            by: clash.by,
            until: clash.until,
            picture: null,
          })
        ),
      Unknown: ({ what }) => refuse("box_claim", `there is no ${what}.`),
    })
  );

  return {
    did: `Claimed ${region}: ${points.length} points, until ${quietMinutes ?? 20} quiet minutes pass`,
  };
});

const NOTE_TRIES = 20;

export const pinNote = Effect.fnUntraced(function* pinNote({
  text,
  on,
}: InputOf<typeof boxNoteContract>) {
  const { ledger } = yield* Workbench;
  const { points } = yield* chosenPoints(on);
  const first = Object.keys((yield* ledger.facts).notes).length + 1;

  for (let number = first; number < first + NOTE_TRIES; number += 1) {
    const note = `note-${number}`;

    yield* ledger
      .pin(note, text, points)
      .pipe(
        Effect.catchTag("Unknown", ({ what }) =>
          refuse("box_note", `there is no ${what}.`)
        )
      );
    const pinned = (yield* ledger.facts).notes[note];

    if (pinned?.by === ledger.agent && pinned.text === text) {
      return { did: `Pinned ${note} to ${points.length} points` };
    }
  }

  return yield* refuse(
    "box_note",
    "too many others are pinning notes right now. Try again."
  );
});

export const shareSeam = Effect.fnUntraced(function* shareSeam({
  seam,
  on,
  sides,
  add = false,
}: InputOf<typeof boxShareSeamContract>) {
  const bench = yield* Workbench;
  const { points: chosen } = yield* chosenPoints(on);
  const { model: whole } = yield* bench.whole();
  const { seams, points: known } = yield* bench.ledger.facts;

  const already = add
    ? (seams[seam]?.points ?? []).filter((id) => known[id]?.gone === false)
    : [];

  const points = [...new Set([...already, ...seamMates(whole, chosen)])];

  yield* bench.ledger.declareSeam(seam, points, sides).pipe(
    Effect.catchTags({
      Unknown: ({ what }) => refuse("box_share_seam", `there is no ${what}.`),
      NotYours: ({ belongsTo }) =>
        refuse(
          "box_share_seam",
          `${seam} is already a seam, and only ${belongsTo} can change it.`
        ),
    })
  );

  return {
    did: `${seam} is now a seam of ${points.length} points between ${sides.join(" and ")}`,
  };
});

export const askFor = Effect.fnUntraced(function* askFor({
  kind,
  about,
  why,
}: InputOf<typeof boxAskContract>) {
  const bench = yield* Workbench;
  const { ledger } = bench;
  const open = yield* bench.whole();
  const { requests } = yield* ledger.facts;
  const first = [kind, about, ledger.agent, open.revision].join(":");
  let request = first;

  for (
    let again = 2;
    (requests[request]?.closed ?? null) !== null;
    again += 1
  ) {
    request = `${first}:${again}`;
  }

  yield* ledger
    .ask(request, kind, about)
    .pipe(
      Effect.catchTag("Unknown", ({ what }) =>
        refuse("box_ask", `there is no ${what} that someone else holds.`)
      )
    );
  const picture = yield* bench.keptPicture("asked");
  const told = yield* tellThem(request, picture, why ?? "");

  return {
    did: told
      ? `Asked about ${about}. box_who shows the answer.`
      : `Saved the request about ${about}, but the message wasn't confirmed. box_who tries again.`,
  };
});

const skinOf = ({ ids = [], verts, weights }: typeof SavedPart.Type) =>
  weights === undefined
    ? undefined
    : new Map(
        ids.flatMap((id, vertex) => {
          const point = item(verts, vertex);
          const [own, twin] = [weights[id], weights[`${id}R`]];

          return [
            ...(own === undefined ? [] : [[exactSpot(point), own] as const]),
            ...(twin === undefined
              ? []
              : [[exactSpot(mirrorX(point)), twin] as const]),
          ];
        })
      );

export const importPart = Effect.fnUntraced(function* importPart(
  input: InputOf<typeof boxImportContract>
) {
  const bench = yield* Workbench;
  const found = yield* bench.files.readModel(input.name);

  if (Option.isNone(found)) {
    return yield* refuse(
      "box_import",
      `there is no saved model ${input.name}.`
    );
  }

  const part = fromPart(found.value);
  const { model: whole } = yield* bench.whole();

  const { model } = rebuild(
    emptyModel(input.mirror ?? part.mirror, whole.levels),
    part.cage,
    sameOrigins(0, part.cage.positions.length)
  );

  const added = { ...model, names: part.names };

  return yield* bench.addPart(
    input.part,
    added.mirror && part.cage.positions.some(([x]) => x < -CENTRE)
      ? (yield* halved("Adding it with the mirror on", added)).model
      : added,
    `Added ${input.part}: ${part.cage.faces.length} faces`,
    input.picture,
    skinOf(found.value)
  );
});
