import { Effect, Option } from "effect";

import { isPublicHttpsUrl } from "./public-host.js";
import { SUGGESTION_SOURCE_MAX_LENGTH } from "./suggestion-source-unreachable.js";

export const SOURCE_PROBE_MAX_REDIRECTS = 3;

export const SOURCE_PROBE_CONCURRENCY = 2;

export interface HopResponse {
  readonly status: number;
  readonly location: string | undefined;
}

export type HopVerdict =
  | { readonly kind: "resolves" }
  | { readonly kind: "missing" }
  | { readonly kind: "refused" }
  | { readonly kind: "redirect"; readonly url: string };

const redirectStatuses: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

const missingStatuses: ReadonlySet<number> = new Set([404, 410]);

export const judgeHop = (
  current: string,
  response: HopResponse
): HopVerdict => {
  if (redirectStatuses.has(response.status)) {
    if (
      response.location === undefined ||
      !URL.canParse(response.location, current)
    ) {
      return { kind: "refused" };
    }

    const next = new URL(response.location, current).href;

    return isPublicHttpsUrl(next) && next.length <= SUGGESTION_SOURCE_MAX_LENGTH
      ? { kind: "redirect", url: next }
      : { kind: "refused" };
  }

  return response.status >= 500 ||
    response.status < 200 ||
    missingStatuses.has(response.status)
    ? { kind: "missing" }
    : { kind: "resolves" };
};

export const walkRedirects = <E, R>(
  start: string,
  hop: (url: string) => Effect.Effect<HopResponse, E, R>,
  maxRedirects: number = SOURCE_PROBE_MAX_REDIRECTS
): Effect.Effect<Option.Option<string>, E, R> => {
  const step = (
    url: string,
    redirects: number
  ): Effect.Effect<Option.Option<string>, E, R> =>
    isPublicHttpsUrl(url)
      ? hop(url).pipe(
          Effect.flatMap((response) => {
            const verdict = judgeHop(url, response);

            if (verdict.kind !== "redirect") {
              return Effect.succeed(
                verdict.kind === "resolves" ? Option.some(url) : Option.none()
              );
            }

            return redirects >= maxRedirects
              ? Effect.succeed(Option.none())
              : step(verdict.url, redirects + 1);
          })
        )
      : Effect.succeed(Option.none());

  return step(start, 0);
};
