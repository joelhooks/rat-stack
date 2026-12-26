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
  Effect.fail(new CannotDo({ move: "box_judge_morph", why }));

export const putMorph = Effect.fnUntraced(function* putMorph({
  morph,
  offsets,
  made_on: madeOn,
  picture,
}: InputOf<typeof boxPutMorphContract>) {
  const bench = yield* Workbench;

  return yield* bench.putMorph(
    morph,
    new Map(offsets.map(({ id, by }) => [id, by])),
    madeOn,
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

  if (verdict === "reopen" && why === "") {
    return yield* refuse("say why it should be opened again.");
  }

  if (verdict !== "reopen" && known.seen === undefined) {
    return yield* refuse(
      `look at it first, with box_look and mix {"${morph}": 1}.`
    );
  }

  if (verdict === "approve" && known.unseen.length > 0) {
    return yield* refuse(
      `still to look at, in this order: ${known.unseen.join("; and ")}. Each counts only with that morph alone at a share of 1, and only since ${where ?? "the model"} last changed.`
    );
  }

  const seen = known.seen ?? 0;

  const send = Match.value(verdict).pipe(
    Match.when("reopen", () => bench.ledger.reopenMorph(name, why)),
    Match.when("approve", () => bench.ledger.approveMorph(name, seen)),
    Match.when("still_right", () => bench.ledger.checkMorph(name, seen)),
    Match.exhaustive
  );

  yield* send.pipe(
    Effect.catchTags({
      NotYours: ({ what, belongsTo }) =>
        refuse(`${what} belongs to ${belongsTo}.`),
      Unknown: ({ what }) => refuse(`there is no ${what}.`),
    })
  );

  const said = {
    reopen: `Reopened ${morph}: ${why}`,
    approve: `Approved ${morph} as it was at version ${seen}`,
    still_right: `${morph} is right as it was at version ${seen}`,
  };

  return { did: said[verdict] };
});
