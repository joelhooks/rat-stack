import { Schema } from "effect";

export const GlossaryLinks = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      start: Schema.Int,
      end: Schema.Int,
      href: Schema.String,
    })
  )
);

export type GlossaryLinksValue = typeof GlossaryLinks.Type;

export const glossaryProse =
  <A>(
    links: GlossaryLinksValue | undefined,
    anchor: (label: string, href: string) => A
  ) =>
  (text: string) => {
    const parts: (string | A)[] = [];
    let cursor = 0;

    const spans =
      links !== undefined && Object.hasOwn(links, text)
        ? links[text]
        : undefined;

    for (const { start, end, href } of spans ?? []) {
      parts.push(
        text.slice(cursor, start),
        anchor(text.slice(start, end), href)
      );
      cursor = end;
    }

    parts.push(text.slice(cursor));

    return parts;
  };
