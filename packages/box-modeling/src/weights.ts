import { Effect, Option } from "effect";

import type {
  boxJudgeWeightsContract,
  boxPutSkeletonContract,
  boxPutWeightsContract,
  boxWeightsContract,
} from "./contracts.js";
import { CannotDo } from "./failures.js";
import { judged } from "./morphs.js";
import { weightGaps } from "./piece.js";
import { weightsName } from "./skin.js";
import { Workbench } from "./workbench.js";

type InputOf<C extends { readonly input: { readonly Type: unknown } }> =
  C["input"]["Type"];

const LISTED = 200;

export const putSkeleton = Effect.fnUntraced(function* putSkeleton({
  joints,
  made_on: madeOn,
}: InputOf<typeof boxPutSkeletonContract>) {
  const bench = yield* Workbench;

  return yield* bench.putSkeleton(joints, madeOn);
});

export const putWeights = Effect.fnUntraced(function* putWeights({
  name,
  made_on: given,
  replaces,
  keep_others: keepOthers = false,
}: InputOf<typeof boxPutWeightsContract>) {
  const bench = yield* Workbench;
  const found = yield* bench.files.readModel(name);
  const { weights, version } = Option.getOrUndefined(found) ?? {};
  const madeOn = given ?? version;

  return weights === undefined
    ? yield* new CannotDo({
        move: "box_put_weights",
        why: `there is no saved file ${name} with weights in it.`,
      })
    : yield* bench.putWeights(
        new Map(Object.entries(weights)),
        madeOn,
        replaces ?? madeOn,
        keepOthers
      );
});

export const listWeights = Effect.fnUntraced(function* listWeights({
  points = false,
}: InputOf<typeof boxWeightsContract>) {
  const bench = yield* Workbench;
  const all = yield* bench.weighted();
  const { model, revision } = yield* bench.whole();

  return {
    revision,
    joints: model.skeleton?.length ?? 0,
    parts: all.map(({ part, weights, unweighted, blended, fact, marks }) => {
      const facts = {
        part,
        by: fact?.by ?? "nobody",
        points: weights.size,
        unweighted,
        blended,
        checkedOn: fact?.checked ?? 0,
        approvedBy: fact?.approvedBy ?? null,
        needsLook: marks.length,
        because: [
          ...new Set(
            marks.map(({ by, revision: at }) => `version ${at}, ${by}`)
          ),
        ],
        seamsApart: part === null ? [] : weightGaps(model, part),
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

export const judgeWeights = Effect.fnUntraced(function* judgeWeights({
  part,
  verdict,
  why = "",
}: InputOf<typeof boxJudgeWeightsContract>) {
  const bench = yield* Workbench;
  const { inside } = yield* bench.whole();
  const where = part ?? inside;
  const name = weightsName(where);
  const known = (yield* bench.weighted()).find((one) => one.name === name);

  return known === undefined
    ? yield* new CannotDo({
        move: "The verdict",
        why: `${where ?? "this model"} has no weights.`,
      })
    : yield* judged({
        name,
        label: `the weights of ${where ?? "the model"}`,
        verdict,
        why,
        seen: known.seen,
        points: known.points,
        unseen: [],
        lookFirst: "look at a pose first, with box_look and pose.",
        where: where ?? "the model",
      });
});
