import { Schema } from "effect";

export const BindingFailure = Schema.TaggedUnion({
  MissingRuntime: {},
  InvalidEnvironment: {},
  MissingPreviewCommit: {},
  ForwardFailed: {},
});

export class WebsiteBindingError extends Schema.TaggedError<
  WebsiteBindingError,
  { readonly brand: unique symbol }
>()("WebsiteBindingError", {
  cause: Schema.Defect(),
  reason: BindingFailure,
}) {
  override get message() {
    return BindingFailure.match(this.reason, {
      MissingRuntime: () =>
        "Website bindings require the Cloudflare Worker runtime",
      InvalidEnvironment: () =>
        "Website requires BACKEND and a valid optional PREVIEW_COMMIT binding",
      MissingPreviewCommit: () =>
        "Preview responses require the full deployed commit binding",
      ForwardFailed: () =>
        "RpcBackend forwarding failed; inspect the private service binding",
    });
  }
}
