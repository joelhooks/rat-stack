import { Effect, Match, Result, Schema } from "effect";

import { ReadInput, ScreenshotInput } from "./driver.js";
import type { IphoneDriverService } from "./driver.js";

export {
  IphoneActionVectors,
  runIphoneActionVectors,
} from "./action-conformance.js";

export type {
  IphoneActionVector,
  IphoneActionVectorFixture,
  IphoneActionVectorHost,
} from "./action-conformance.js";

const ObservationSchema = Schema.Struct({
  failure: Schema.optionalKey(
    Schema.Literals([
      "Locked",
      "Disconnected",
      "DeveloperModeOff",
      "Unavailable",
    ])
  ),
  value: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ locked: Schema.Boolean }),
      Schema.TaggedStruct("SensitiveSheet", {}),
      Schema.TaggedStruct("Unverified", {}),
    ])
  ),
  tag: Schema.optionalKey(Schema.Literal("Verified")),
  visibility: Schema.optionalKey(
    Schema.Literals(["NonPersonal", "Owned", "Unknown"])
  ),
  elementVisibility: Schema.optionalKey(
    Schema.Literals(["NonPersonal", "Owned", "Unknown"])
  ),
  owner: Schema.optionalKey(Schema.String),
  captureCount: Schema.optionalKey(Schema.Int),
  unlockCount: Schema.optionalKey(Schema.Int),
  imageCount: Schema.optionalKey(Schema.Int),
});

const shared = {
  id: Schema.String,
  fixture: Schema.String,
  expect: ObservationSchema,
};

const ReadVector = Schema.Union([
  Schema.Struct({ ...shared, method: Schema.Literal("status") }),
  Schema.Struct({
    ...shared,
    method: Schema.Literal("screenshot"),
    input: ScreenshotInput,
  }),
  Schema.Struct({
    ...shared,
    method: Schema.Literal("elements"),
    input: ReadInput,
  }),
  Schema.Struct({
    ...shared,
    method: Schema.Literal("currentApp"),
    input: ReadInput,
  }),
]);

export type IphoneReadVector = typeof ReadVector.Type;

export const IphoneReadVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(ReadVector),
});

export interface IphoneVectorFixture<R = never> {
  readonly driver: IphoneDriverService;
  readonly observe: Effect.Effect<
    { readonly captureCount: number; readonly unlockCount: number },
    never,
    R
  >;
}

type Observation = typeof ObservationSchema.Type;

const inspect = Effect.fnUntraced(function* inspect(
  vector: IphoneReadVector,
  driver: IphoneDriverService
): Effect.fn.Return<Observation> {
  const attempt = Match.value(vector).pipe(
    Match.when({ method: "status" }, () =>
      Effect.map(driver.status(), (value): Observation => ({ value }))
    ),
    Match.when({ method: "screenshot" }, ({ input }) =>
      Effect.map(driver.screenshot(input), (result): Observation =>
        Match.valueTags(result, {
          SensitiveSheet: (value) => ({
            value,
            imageCount: Number(Object.hasOwn(value, "image")),
          }),
          Unverified: (value) => ({
            value,
            imageCount: Number(Object.hasOwn(value, "image")),
          }),
          Verified: ({ visibility, image }): Observation => ({
            tag: "Verified",
            visibility: visibility._tag,
            imageCount: Number(image.base64.length > 0),
          }),
        })
      )
    ),
    Match.when({ method: "elements" }, ({ input }) =>
      Effect.map(driver.elements(input), ({ elements }): Observation => {
        const first = elements[0]?.visibility;

        if (first === undefined) {
          return {};
        }

        return Match.valueTags(first, {
          NonPersonal: (): Observation => ({
            elementVisibility: "NonPersonal",
          }),
          Unknown: (): Observation => ({ elementVisibility: "Unknown" }),
          Owned: ({ owner }): Observation => ({
            elementVisibility: "Owned",
            owner,
          }),
        });
      })
    ),
    Match.when({ method: "currentApp" }, ({ input }) =>
      Effect.as(driver.currentApp(input), {})
    ),
    Match.exhaustive
  );

  const result = yield* Effect.result(attempt);

  return Result.isFailure(result)
    ? { failure: result.failure._tag }
    : result.success;
});

export const runIphoneReadVectors = Effect.fn("Iphone.conformance.run")(
  function* runIphoneReadVectors<E, R, R2>(
    vectors: typeof IphoneReadVectors.Type,
    open: (
      vector: IphoneReadVector
    ) => Effect.Effect<IphoneVectorFixture<R2>, E, R>
  ) {
    const ids = new Set<string>();

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector(vector) {
        const duplicate = ids.has(vector.id);
        ids.add(vector.id);
        const { driver, observe } = yield* open(vector);
        const output = yield* inspect(vector, driver);
        const counters = yield* observe;
        const actual: Observation = { ...output, ...counters };

        const failures = Object.entries(vector.expect).flatMap(
          ([key, expected]) => {
            const observed = Object.entries(actual).find(
              ([name]) => name === key
            )?.[1];

            return JSON.stringify(observed) === JSON.stringify(expected)
              ? []
              : [key];
          }
        );

        return {
          id: vector.id,
          failures: duplicate ? ["duplicate id", ...failures] : failures,
        };
      }),
      { concurrency: 1 }
    );
  }
);
