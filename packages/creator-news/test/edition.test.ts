import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { buildNews } from "../src/index.js";
import {
  article,
  publication,
  snapshot,
  tag,
  version,
  video,
} from "./fixture.js";

const renderTitle = (title: string) =>
  buildNews(JSON.stringify([video, { ...article, title }]), publication);

it.effect.prop(
  "refuses the whole edition if any item has an extra field without returning its value",
  { suffix: Arbitrary.schema(Schema.String) },
  ({ suffix }) =>
    Effect.gen(function* rejectsExtra() {
      const result = yield* buildNews(
        JSON.stringify([
          video,
          { ...article, [`HIDDEN_KEY_${suffix}`]: "DO_NOT_COPY" },
        ]),
        publication
      ).pipe(Effect.flip);

      expect(result.reason).toBe("format");
      expect(result.message).toMatch(/snapshot row 2.*extra field/iu);
      expect(result.message + JSON.stringify(result)).not.toMatch(
        /DO_NOT_COPY|HIDDEN_KEY/u
      );
    })
);

it.effect.prop(
  "preserves joined emoji in public titles and refuses other invisible controls at the input row",
  {
    emoji: Arbitrary.schema(
      Schema.Literals(["👩‍💻", "👨‍👩‍👧", "🏴‍☠️", "👩🏽‍🚀", "🏳️‍⚧️", "❤️‍🔥"])
    ),
    control: Arbitrary.schema(
      Schema.Literals([
        "\u200B",
        "\u200C",
        "\u200D",
        "\u202A",
        "\u202B",
        "\u202C",
        "\u202D",
        "\u202E",
        "\u2066",
        "\u2067",
        "\u2068",
        "\u2069",
      ])
    ),
  },
  ({ emoji, control }) =>
    Effect.gen(function* checkTitle() {
      const title = `Pairing ${emoji} today`;
      const files = yield* renderTitle(title);
      expect(files.get("index.html")?.body).toContain(title);
      expect(files.get("feed.xml")?.body).toContain(title);

      for (const invalid of [
        `a${control}b`,
        `${emoji}${control}b`,
        `a${control}${emoji}`,
      ]) {
        const error = yield* renderTitle(invalid).pipe(Effect.flip);
        expect(error.message).toMatch(/snapshot row 2.*title.*control/iu);
      }
    })
);

it.effect(
  "refuses incomplete, malformed or unapproved input before rendering",
  () =>
    Effect.gen(function* rejectsInput() {
      const invalid = [
        "{",
        JSON.stringify({ items: [article] }),
        ...[
          { source: "x" },
          { source: "youtube" },
          { creator_slug: "lark" },
          { title: "" },
          { title: "First\nSecond" },
          { title: "First\u2028Second" },
          { title: "First\u2029Second" },
          { title: "Left\u202Eright" },
          { title: "x".repeat(221) },
          { published_at: "2026-02-29T03:00:00.000Z" },
          { published_at: "2026-02-02" },
          { url: "http://journal.example/notes/tools" },
          { url: "https://journal.example:443/notes/tools" },
          { url: "https://journal.example/notes/tools#part" },
          { url: "https://reader@journal.example/notes/tools" },
          { url: "https://journal.example.other.example/notes/tools" },
          { url: "https://journal.example/notes/other" },
          { url: "https://journal.example/notes/tools?next=other" },
          { url: "https://journal.example/old/../notes/tools" },
          { url: "data:text/plain,Example" },
        ].map((change) => JSON.stringify([video, { ...article, ...change }])),
        JSON.stringify([
          {
            ...tag,
            url: "https://code.example/other/loom/releases/tag/v1.2.3",
          },
        ]),
      ];

      for (const input of invalid) {
        const error = yield* buildNews(input, publication).pipe(Effect.flip);
        expect(error.reason).toMatch(/^(?:format|source)$/u);
      }
    })
);

it.effect(
  "reports the original field and rule without reflecting malformed values",
  () =>
    Effect.gen(function* locateInput() {
      for (const [change, rule] of [
        [{ source: "DO_NOT_COPY" }, /source.*blog/iu],
        [{ source: "youtube" }, /source.*approved/iu],
        [{ creator_slug: "unlisted" }, /creator_slug.*approved/iu],
        [{ url: "https://journal.example/DO_NOT_COPY" }, /url.*path/iu],
        [{ url: "http://journal.example/DO_NOT_COPY" }, /url.*https/iu],
        [{ published_at: "DO_NOT_COPY" }, /published_at.*utc/iu],
        [{ title: "a".repeat(221) }, /title.*220/iu],
      ] as const) {
        const error = yield* buildNews(
          JSON.stringify([video, tag, { ...article, ...change }]),
          publication
        ).pipe(Effect.flip);

        expect(error.message).toMatch(/snapshot row 3/iu);
        expect(error.message).toMatch(rule);
        expect(error.message + JSON.stringify(error)).not.toContain(
          "DO_NOT_COPY"
        );
      }

      const malformed = yield* buildNews('{"DO_NOT_COPY":', publication).pipe(
        Effect.flip
      );

      expect(malformed.message).toMatch(/JSON array/u);
      expect(malformed.message + JSON.stringify(malformed)).not.toContain(
        "DO_NOT_COPY"
      );
    })
);

it.effect.prop(
  "combines a project version across registries, preserves both links, and keeps a different version",
  {
    patch: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 9999 }))
    ),
    reverse: Arbitrary.schema(Schema.Boolean),
    format: Arbitrary.schema(
      Schema.Literals(["minor", "patch", "build", "preview"])
    ),
  },
  ({ patch, reverse, format }) =>
    Effect.gen(function* releaseIdentity() {
      const value = {
        minor: `2.${patch}`,
        patch: `1.2.${patch}`,
        build: `1.2.3+${patch}`,
        preview: `1.2.3-rc.2+build.${patch}`,
      }[format];

      const next = {
        ...tag,
        url: `https://code.example/open/loom/releases/tag/v${encodeURIComponent(value)}`,
        title: `v${value}`,
        published_at: "2025-07-31T01:00:00.000Z",
      };

      const registry = {
        ...version,
        url: `https://registry.example/package/loom/v/${value}`,
      };

      const rows = [version, tag, next, version, registry];

      const files = yield* buildNews(
        JSON.stringify(reverse ? rows.toReversed() : rows),
        {
          ...publication,
          sources: [
            ...publication.sources,
            ...[next, registry].map((row) => ({
              creator: row.creator_slug,
              source: row.source,
              host: new URL(row.url).hostname,
              accepts: (path: string) => path === new URL(row.url).pathname,
              project: "Loom",
            })),
          ],
        }
      );

      const page = String(files.get("index.html")?.body ?? "");
      const atom = String(files.get("feed.xml")?.body ?? "");
      expect(page.match(/<article>/gu)).toHaveLength(2);
      expect(page.match(/>Loom 1\.2\.3</gu)).toHaveLength(1);
      expect(page).toContain(`>Loom ${value}</a>`);
      expect(atom.match(/<entry>/gu)).toHaveLength(2);
      expect(atom).toContain(`href="${version.url}"`);
      expect(atom).toContain(`href="${tag.url}"`);
      expect(atom).toContain(`href="${next.url}"`);
      expect(atom).toContain(`href="${registry.url}"`);
      expect(atom.indexOf(`href="${next.url}"`)).toBeLessThan(
        atom.indexOf(`href="${tag.url}"`)
      );
    })
);

it.effect(
  "keeps the same version separate across projects and distinguishes sample tags from releases",
  () =>
    Effect.gen(function* separateProjects() {
      const path = "/open/thread/releases/tag/thread%401.2.3";

      const other = {
        ...tag,
        title: "thread@1.2.3",
        url: `https://code.example${path}`,
      };

      const files = yield* buildNews(JSON.stringify([version, other, tag]), {
        ...publication,
        sources: [
          ...publication.sources,
          {
            creator: "river",
            author: "River",
            source: "github",
            host: "code.example",
            accepts: (candidate) => candidate === path,
            project: "Thread",
            sample: "tag",
          },
        ],
      });

      const page = String(files.get("releases.html")?.body ?? "");
      expect(page.match(/<article>/gu)).toHaveLength(2);
      expect(page).toContain(">Thread 1.2.3</a>");
      expect(page).toContain(">Loom 1.2.3</a>");
      expect(page).toContain("Sample tag");
      expect(page).toContain("Sample release");
      expect(files.get("project-Thread.html")?.body).toContain(other.url);
      expect(files.get("project-Thread.html")?.body).not.toContain(tag.url);
    })
);

it.effect(
  "keeps titles and query parameters as text in the reading and feed views",
  () =>
    Effect.gen(function* safeOutput() {
      const files = yield* buildNews(snapshot, publication);
      const page = String(files.get("index.html")?.body ?? "");
      const atom = String(files.get("feed.xml")?.body ?? "");

      for (const text of [page, atom]) {
        expect(text).toContain("Testing &lt;widgets&gt; &amp; other tools");
        expect(text).toContain("watch?v=editor&amp;lang=en");
        expect(text).not.toContain("<widgets>");
      }

      expect(page.indexOf("Testing")).toBeLessThan(page.indexOf(video.title));
      expect(page).toContain("Sample release");
      expect(atom).toContain("Loom 1.2.3 (sample)");
      expect(files.get("articles.html")?.body).not.toContain(video.title);
      expect(files.get("creator-lark.html")?.body).toContain(video.title);
      expect(files.get("creator-river.html")?.body).not.toContain(video.title);
      expect(files.get("project-Loom.html")?.body).toContain(tag.url);
      expect(files.get("project-Loom.html")?.body).not.toContain(article.url);
    })
);

it.effect(
  "a full rebuild removes missing entries from every section, including empty editions",
  () =>
    Effect.gen(function* emptyEdition() {
      const files = yield* buildNews("[]", publication);
      expect(files.get("index.html")?.body).toContain("No updates yet.");
      expect(files.get("feed.xml")?.body).not.toContain("<entry>");
      expect(files.has("project-Loom.html")).toBe(false);
      expect(files.has("videos.html")).toBe(false);
    })
);
