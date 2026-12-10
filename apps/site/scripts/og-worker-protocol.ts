import { Schema } from "effect";

export const OgCardStep = Schema.Literals(["input", "svg", "png"]);

export class OgCardFailed extends Schema.TaggedError<
  OgCardFailed,
  { readonly brand: unique symbol }
>()("OgCardFailed", {
  cause: Schema.Defect(),
  routePath: Schema.Option(Schema.String),
  step: OgCardStep,
}) {}

export const OgWorkerCause = Schema.Struct({
  message: Schema.String,
  name: Schema.String,
  stack: Schema.optionalKey(Schema.String),
});

export const OgWorkerMessage = Schema.Union([
  Schema.Struct({
    index: Schema.Int,
    kind: Schema.Literal("card"),
    png: Schema.Uint8Array,
    routePath: Schema.String,
  }),
  Schema.Struct({
    cause: OgWorkerCause,
    kind: Schema.Literal("failed"),
    routePath: Schema.optionalKey(Schema.String),
    step: OgCardStep,
  }),
  Schema.Struct({ kind: Schema.Literal("done") }),
]);

export type OgWorkerReply = typeof OgWorkerMessage.Type;

export const serializeOgCause = (cause: unknown): typeof OgWorkerCause.Type => {
  if (cause instanceof Error) {
    return cause.stack === undefined
      ? { message: cause.message, name: cause.name }
      : { message: cause.message, name: cause.name, stack: cause.stack };
  }

  return { message: String(cause), name: "NonError" };
};

export const reviveOgCause = (cause: typeof OgWorkerCause.Type) => {
  const error = new Error(cause.message);
  error.name = cause.name;

  if (cause.stack !== undefined) {
    error.stack = cause.stack;
  }

  return error;
};
