import { Context, Effect, Layer } from "effect";

import { Resource } from "./resource.js";

export class ReadAccess extends Context.Service<ReadAccess, number>()(
  "@rat-stack/core/test/fixtures/layer-composition/read-access/ReadAccess"
) {
  static readonly layer = Layer.effect(
    this,
    Resource.pipe(Effect.map((resource) => resource.id))
  );
}
