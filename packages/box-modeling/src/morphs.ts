import { Effect, Match } from "effect";

import type {
  boxJudgeMorphContract,
  boxMorphsContract,
  boxPutMorphContract,
} from "./contracts.js";
import { CannotDo } from "./failures.js";
import { morphName } from "./morph.js";
import { morphGaps } from "./piece.js";
import { Workbench } from "./workbench.js";

type InputOf<C extends { readonly input: { readonly Type: unknown } }> =
  C["input"]["Type"];

const LISTED = 200;

const refuse = (why: string) =>
  Effect.fail(new CannotDo({ move: "The verdict", why }));

export const putMorph = Effect.fnUntraced(function* putMorph({
  morph,
  offsets,
  made_on: madeOn,
  replaces = madeOn,
  picture,
}: InputOf<typeof boxPutMorphContract>) {
  const bench = yield* Workbench;

  return yield* bench.putMorph(
    morph,
    new Map(offsets.map(({ id, by }) => [id, by])),
    madeOn,
    replaces,
    picture
  );
});

export const listMorphs = Effect.fnUntraced(function* listMorphs({
  points = false,
}: InputOf<typeof boxMorphsContract>) {
  const bench = yield* Workbench;
  const all = yield* bench.morphs();
  const { model, revision } = yield* bench.whole();
  const gapsOf = morphGaps(model);

  return {
    revision,
    morphs: all.map(({ part, morph, moving, fact, marks }) => {
      const facts = {
        morph,
        part,
        by: fact?.by ?? "nobody",
        points: moving,
        checkedOn: fact?.checked ?? 0,
        approvedBy: fact?.approvedBy ?? null,
        reopened: fact?.reopened ?? "",
        needsLook: marks.length,
        furthestMm: Math.max(0, ...marks.map(({ mm }) => mm)),
        because: [
          ...new Set(
            marks.map(({ by, revision: at }) => `version ${at}, ${by}`)
          ),
        ],
        seamGaps: part === null ? [] : gapsOf(part, morph),
      };

      return points
        ? {
            ...facts,
            marked: marks
              .slice(0, LISTED)
              .map(({ id, why, mm }) => ({ id, why, mm })),
          }
        : facts;
    }),
  };
});

interface Judged {
  readonly name: string;
  readonly label: string;
  readonly verdict: InputOf<typeof boxJudgeMorphContract>["verdict"];
  readonly why: string;
  readonly seen: number | undefined;
  readonly points: readonly string[];
  readonly unseen: readonly string[];
  readonly lookFirst: string;
  readonly where: string;
}

export const judged = Effect.fnUntraced(function* judged({
  name,
  label,
  verdict,
  why,
  seen: looked,
  points,
  unseen,
  lookFirst,
  where,
}: Judged) {
  if (verdict === "reopen" && why === "") {
    return yield* refuse("say why it should be opened again.");
  }

  if (verdict !== "reopen" && looked === undefined) {
    return yield* refuse(lookFirst);
  }

  if (verdict === "approve" && unseen.length > 0) {
    return yield* refuse(
      `still to look at, in this order: ${unseen.join("; and ")}. Each counts only with that morph alone at a share of 1, and only since ${where} last changed.`
    );
  }

  const seen = looked ?? 0;

  const { ledger } = yield* Workbench;

  const send = Match.value(verdict).pipe(
    Match.when("reopen", () => ledger.reopenMorph(name, why)),
    Match.when("approve", () => ledger.approveMorph(name, seen, points)),
    Match.when("still_right", () => ledger.checkMorph(name, seen)),
    Match.exhaustive
  );

  yield* send.pipe(
    Effect.catchTags({
      NotYours: ({ what, belongsTo }) =>
        refuse(`${what} belongs to ${belongsTo}.`),
      Unknown: ({ what }) => refuse(`there is no ${what}.`),
      StaleRevision: ({ by, did, revision }) =>
        refuse(
          `you looked at version ${seen}, and ${by} changed it in version ${revision} ("${did}"). Look again first.`
        ),
    })
  );

  const said = {
    reopen: `Reopened ${label}: ${why}`,
    approve: `Approved ${label} as it was at version ${seen}`,
    still_right: `${label} is right as it was at version ${seen}`,
  };

  return { did: said[verdict] };
});

export const judgeMorph = Effect.fnUntraced(function* judgeMorph({
  morph,
  part,
  verdict,
  why = "",
}: InputOf<typeof boxJudgeMorphContract>) {
  const bench = yield* Workbench;
  const { inside } = yield* bench.whole();
  const where = part ?? inside;
  const name = morphName(where, morph);
  const known = (yield* bench.morphs()).find((one) => one.name === name);

  if (known === undefined) {
    return yield* refuse(`${where ?? "this model"} has no morph ${morph}.`);
  }

  return yield* judged({
    name,
    label: morph,
    verdict,
    why,
    seen: known.seen,
    points: known.points,
    unseen: known.unseen,
    lookFirst: `look at it first, with box_look and mix {"${morph}": 1}.`,
    where: where ?? "the model",
  });
});
