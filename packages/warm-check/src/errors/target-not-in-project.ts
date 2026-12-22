import { Schema } from "effect";

export class TargetNotInProject extends Schema.TaggedError<
  TargetNotInProject,
  { readonly brand: unique symbol }
>()("TargetNotInProject", { target: Schema.String }) {
  override get message() {
    return `No tsconfig includes \`${this.target}\`. Nothing was checked. Fix: add it to a tsconfig \`include\`, or check another file.`;
  }
}
