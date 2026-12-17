import { Schema } from "effect";

export class ProbeRequestFailed extends Schema.TaggedError<
  ProbeRequestFailed,
  { readonly brand: unique symbol }
>()("ProbeRequestFailed", { method: Schema.String, path: Schema.String }) {
  override get message() {
    return `Probe ${this.method} ${this.path} got no HTTP response. The origin or its tunnel did not answer. Fix: check the hostname and the connector service, then rerun \`probe.ts\`.`;
  }
}
