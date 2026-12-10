import { Schema } from "effect";

export class PrerenderTargetCollision extends Schema.TaggedError<
  PrerenderTargetCollision,
  { readonly brand: unique symbol }
>()("PrerenderTargetCollision", {
  first: Schema.String,
  second: Schema.String,
  target: Schema.String,
}) {
  override get message() {
    return `Prerendered routes ${this.first} and ${this.second} both write ${this.target}/index.html. Pages are written in parallel, so the file would keep whichever write lands last, and a case-insensitive disk merges paths that differ only in case. Fix: give one route its own path in \`apps/web/src/server/reader-pages.ts\`.`;
  }
}
