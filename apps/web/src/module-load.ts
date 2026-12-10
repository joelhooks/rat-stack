import { Schema } from "effect";

export class ModuleLoadFailed extends Schema.TaggedError<
  ModuleLoadFailed,
  { readonly brand: unique symbol }
>()("ModuleLoadFailed", {
  cause: Schema.Defect(),
  module: Schema.String,
}) {}

export const moduleLoadFailed =
  (module: string) =>
  (cause: unknown): ModuleLoadFailed =>
    new ModuleLoadFailed({ cause, module });
