import { Context, Layer, Result, Schema } from "effect";
import {
  action,
  rendererFor,
  SpecSchema,
  specStream,
} from "json-render-effect-ui";
import type { RenderError } from "json-render-effect-ui";

const decode = Schema.decodeUnknownResult(SpecSchema);

const renderTree = <A>(
  input: Schema.Json,
  ui: {
    readonly treeResult: (
      spec: typeof SpecSchema.Type
    ) => Result.Result<A, RenderError>;
  }
) => Result.flatMap(decode(input), (spec) => ui.treeResult(spec));

const service = { rendererFor, action, renderTree, specStream };

export class JsonRender extends Context.Service<JsonRender, typeof service>()(
  "@rat-stack/json-render-effect-ui/JsonRender"
) {
  static readonly layer = Layer.succeed(JsonRender)(service);
}
