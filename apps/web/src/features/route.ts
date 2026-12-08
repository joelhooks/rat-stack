import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const AppRoute = UiSchema.TaggedEnum({
  NotFound: { path: Schema.String },
  Read: { id: Schema.String },
  Search: { q: Schema.OptionFromNullOr(Schema.String) },
});

export const docsSearchUrl = (query: string) =>
  `/search?${new URLSearchParams({ q: query })}`;

export const parseRoute = (href: string) => {
  try {
    const { pathname, searchParams } = new URL(href);

    if (pathname !== "/search" && pathname !== "/search/") {
      return AppRoute.NotFound({ path: pathname });
    }

    const id = searchParams.getAll("id").at(-1);

    return id === undefined
      ? AppRoute.Search({
          q: Option.fromNullishOr(
            searchParams.getAll("q").at(-1) ??
              searchParams.getAll("query").at(-1)
          ),
        })
      : AppRoute.Read({ id });
  } catch {
    return AppRoute.NotFound({ path: href });
  }
};
