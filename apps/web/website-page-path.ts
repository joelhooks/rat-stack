import { Effect, Schema } from "effect";

class InvalidWebsitePagePath extends Schema.TaggedError<
  InvalidWebsitePagePath,
  { readonly brand: unique symbol }
>()("InvalidWebsitePagePath", { pathname: Schema.String }) {}

export const websitePagePath = Effect.fnUntraced(function* websitePagePath(
  pathname: string
) {
  const decoded = yield* Effect.try({
    catch: () => new InvalidWebsitePagePath({ pathname }),
    try: () => decodeURIComponent(pathname),
  });

  if (
    !decoded.startsWith("/") ||
    decoded.startsWith("//") ||
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return yield* new InvalidWebsitePagePath({ pathname });
  }

  return decoded.slice(1);
});
