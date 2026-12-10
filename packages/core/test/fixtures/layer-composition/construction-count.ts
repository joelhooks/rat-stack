import { Context, Layer, Ref } from "effect";

export class ConstructionCount extends Context.Service<
  ConstructionCount,
  Ref.Ref<number>
>()(
  "@rat-stack/core/test/fixtures/layer-composition/construction-count/ConstructionCount"
) {
  static readonly layer = Layer.effect(this, Ref.make(0));
}
