import { Effect, Schema } from "effect";

import type { Selection } from "./edition.js";
import { publicLink } from "./snapshot.js";
import type { Publication } from "./snapshot.js";

export interface CardBrief {
  readonly publication: string;
  readonly date: string;
  readonly headline: string;
  readonly release: string | undefined;
  readonly editor: string | undefined;
}

export interface NewsCard {
  readonly baseUrl: string;
  readonly render: (brief: CardBrief) => Promise<{
    readonly png: Uint8Array<ArrayBuffer>;
    readonly digest: string;
  }>;
}

export interface ShareCard {
  readonly baseUrl: string;
  readonly filename: string;
  readonly alt: string;
  readonly png: Uint8Array<ArrayBuffer>;
}

export class InvalidShareCard extends Schema.TaggedError<
  InvalidShareCard,
  { readonly brand: unique symbol }
>()("InvalidShareCard", { reason: Schema.Literals(["base", "image"]) }) {
  override get message() {
    return this.reason === "base"
      ? "The public site needs a canonical HTTPS directory URL."
      : "The edition needs a 1200×630 PNG share card.";
  }
}

export const buildCard = Effect.fn("CreatorNews.card")(function* buildCard(
  card: NewsCard,
  { name, editor, updated }: Publication,
  lead?: Selection
) {
  const { baseUrl } = card;

  if (!publicLink(baseUrl) || !baseUrl.endsWith("/") || baseUrl.includes("?")) {
    return yield* new InvalidShareCard({ reason: "base" });
  }

  const publication = `${name} News`;
  const date = updated.slice(0, 10);

  const headline =
    lead?.entry.headline ?? "Creator updates and project releases";

  const release =
    lead?.story.kind === "Releases" && lead.story.headline !== headline
      ? lead.story.headline
      : undefined;

  const brief = {
    publication,
    date,
    headline,
    editor,
    release,
  };

  const { png, digest } = yield* Effect.tryPromise({
    try: () => card.render(brief),
    catch: () => new InvalidShareCard({ reason: "image" }),
  });

  if (png.byteLength < 33 || !/^[a-f0-9]{64}$/u.test(digest)) {
    return yield* new InvalidShareCard({ reason: "image" });
  }

  return {
    baseUrl,
    filename: `share-${digest}.png`,
    alt: [`${publication}, ${date}`, release, headline]
      .filter(Boolean)
      .join(" · "),
    png,
  } satisfies ShareCard;
});
