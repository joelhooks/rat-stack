import type { LoreEdgeKind } from "@rat-stack/lore/build";
import { headingSlug } from "@rat-stack/lore/wiki-compiler";
import { Data, Predicate } from "effect";

type ReviewStanding = Data.TaggedEnum<{
  Exploring: { readonly question: string };
  Trying: { readonly trial: string };
  Adopted: { readonly decision: string };
  Established: { readonly evidence: string };
  Reconsidering: { readonly concern: string };
  Retired: { readonly replacement: string };
}>;

const Standing = Data.taggedEnum<ReviewStanding>();

export const reasonFor = Standing.$match({
  Exploring: ({ question }) => question,
  Trying: ({ trial }) => trial,
  Adopted: ({ decision }) => decision,
  Established: ({ evidence }) => evidence,
  Reconsidering: ({ concern }) => concern,
  Retired: ({ replacement }) => replacement,
});

const revision = "aadba6b62f7948851a6b76259b358e2fdcb4678d";

const source = (path: string) =>
  `https://github.com/joelhooks/rat-stack/blob/${revision}/${path}`;

interface Evidence {
  readonly slug: string;
  readonly group: "implementation" | "test" | "rule" | "source";
  readonly url: string;
}

interface Connection {
  readonly kind: Exclude<LoreEdgeKind, "link" | "citation" | "mention">;
  readonly label: string;
  readonly target: `/${string}` | Evidence;
}

export interface Review {
  readonly home?: true;
  readonly route: `/${string}`;
  readonly reviewed: string;
  readonly standing: ReviewStanding;
  readonly question: string;
  readonly connections: readonly Connection[];
}

const parser = {
  group: "implementation",
  slug: "code/search-kinds",
  url: source("apps/site/src/search-request.ts#L22-L48"),
} as const;

export const reviews: readonly Review[] = [
  {
    home: true,
    route: "/skills/effect-style",
    reviewed: "2026-12-12",
    question: "How do I stop comparing error messages?",
    standing: Standing.Adopted({
      decision:
        "Give each failure its own tag when the caller needs to respond differently. Match on the tag so an edit to the message can’t break recovery.",
    }),
    connections: [
      {
        kind: "demonstrated-by",
        label: "See how search tells an unknown filter from two valid filters",
        target: parser,
      },
      {
        kind: "enforced-by",
        label: "Inspect the check for errors that carry only a message",
        target: {
          group: "rule",
          slug: "rule/tagged-error-no-message-only",
          url: source("scripts/oxlint-plugin-patterns.ts#L2024-L2205"),
        },
      },
      {
        kind: "verified-by",
        label: "See the examples the linter accepts and rejects",
        target: {
          group: "test",
          slug: "test/tagged-errors",
          url: source("packages/core/test/patterns-rule.test.ts#L76-L112"),
        },
      },
      {
        kind: "explained-by",
        label: "Find out when the caller can recover",
        target: "/lore/error-model",
      },
      {
        kind: "inspired-by",
        label: "Read Devin Jameson’s original Effect traits",
        target: {
          group: "source",
          slug: "source/effect-traits",
          url: "https://github.com/devinjameson/effect-traits/tree/967bd26ec0ec8dd4cc24d4c206287d4a00081d5d",
        },
      },
      {
        kind: "inspired-by",
        label: "Explore Devin Jameson’s work",
        target: "/all-stars/devinjameson",
      },
    ],
  },
  {
    route: "/lore/error-model",
    reviewed: "2026-12-12",
    question: "How do I handle errors in Effect?",
    standing: Standing.Adopted({
      decision:
        "Search returns UnknownSearchKind for a typo and lists the valid filters. SeveralSearchKinds tells you to run a separate search for each kind.",
    }),
    connections: [
      {
        kind: "demonstrated-by",
        label: "Compare the two failure tags in the search parser",
        target: parser,
      },
      {
        kind: "demonstrated-by",
        label: "Follow each tag to its HTTP response",
        target: {
          group: "implementation",
          slug: "code/search-handler",
          url: source("apps/site/src/app.ts#L737-L780"),
        },
      },
      {
        kind: "verified-by",
        label:
          "Check the behavior for unknown, repeated and conflicting filters",
        target: {
          group: "test",
          slug: "test/search-kinds",
          url: source("apps/site/test/worker.test.ts#L1578-L1618"),
        },
      },
      {
        kind: "explained-by",
        label: "Decide which failures deserve separate tags",
        target: "/skills/effect-style",
      },
    ],
  },
  {
    route: "/systems/auth",
    reviewed: "2026-12-12",
    question: "When should different failures look the same?",
    standing: Standing.Adopted({
      decision:
        "An expired session and a missing session both ask the user to sign in. Returning Unauthenticated keeps the details private.",
    }),
    connections: [
      {
        kind: "exception-to",
        label: "Compare this exception with the rule for distinct failure tags",
        target: "/skills/effect-style",
      },
      {
        kind: "demonstrated-by",
        label: "See why the auth boundary exposes only Unauthenticated",
        target: {
          group: "implementation",
          slug: "code/unauthenticated",
          url: source("packages/auth/src/unauthenticated.ts#L3-L9"),
        },
      },
    ],
  },
  {
    route: "/skills/durability",
    reviewed: "2026-12-12",
    question: "What do I do when a Worker hangs?",
    standing: Standing.Adopted({
      decision:
        "Check which request started the work. If another request waits on it, the first request can end before the second gets its result.",
    }),
    connections: [
      {
        kind: "explained-by",
        label: "Trace a stalled request to the scope that owns its waiter",
        target: "/systems/durability",
      },
      {
        kind: "explained-by",
        label: "Check what a timeout actually stops",
        target: "/lore/timeouts-bound-waiting",
      },
    ],
  },
  {
    route: "/lore/layer-constructor-pattern",
    reviewed: "2026-12-12",
    question: "What belongs in a Layer?",
    standing: Standing.Adopted({
      decision:
        "The file inspector captures the file system once. Callers then supply just the path.",
    }),
    connections: [
      {
        kind: "demonstrated-by",
        label: "Follow the file system into FileInspector.inspect",
        target: {
          group: "implementation",
          slug: "code/file-inspector",
          url: source("packages/core/src/file-inspector.ts#L35-L59"),
        },
      },
      {
        kind: "explained-by",
        label: "See how a service captures its dependencies",
        target: "/lore/services-capture-dependencies",
      },
    ],
  },
  {
    home: true,
    route: "/lore/model-based-testing",
    reviewed: "2026-12-12",
    question: "How do I test a state machine?",
    standing: Standing.Adopted({
      decision:
        "Exercise transitions with concrete events. Include a history where a pending operation fails or gets cancelled.",
    }),
    connections: [
      {
        kind: "verified-by",
        label: "See how the file inspector tests success and failure",
        target: {
          group: "test",
          slug: "test/inspect-machine",
          url: source("packages/core/test/inspect-machine.model.test.ts"),
        },
      },
      {
        kind: "related-topic",
        label: "Check what happens if a crash lands between two writes",
        target: "/skills/model-a-protocol",
      },
      {
        kind: "explained-by",
        label: "Choose which behavior needs an independent model",
        target: "/skills/test-behaviour",
      },
    ],
  },
  {
    home: true,
    route: "/skills/model-a-protocol",
    reviewed: "2026-12-12",
    question: "How can a crash lose a write?",
    standing: Standing.Established({
      evidence:
        "Our intake model found a gap between saving a record and indexing it for delivery. We now check what can happen if the process stops between those calls.",
    }),
    connections: [
      {
        kind: "demonstrated-by",
        label: "Read the intake model and its assumptions",
        target: {
          group: "implementation",
          slug: "code/intake-model",
          url: source("packages/core/spec/README.md"),
        },
      },
      {
        kind: "verified-by",
        label:
          "See the test that expects a counterexample when a guard is missing",
        target: {
          group: "test",
          slug: "test/intake-model",
          url: source("packages/core/test/join-intake-spec.test.ts"),
        },
      },
      {
        kind: "explained-by",
        label:
          "See how Leslie Lamport describes a program as a set of possible behaviors",
        target: "/tube/leslie-lamport-thinking-above-the-code",
      },
      {
        kind: "demonstrated-by",
        label: "Watch Hillel Wayne find a concurrency bug with TLA+",
        target: "/tube/tackling-concurrency-bugs-with-tla",
      },
      {
        kind: "explained-by",
        label: "Compare atomicity and isolation with Martin Kleppmann",
        target:
          "/tube/transactions-myths-surprises-opportunities-martin-kleppmann",
      },
      {
        kind: "related-topic",
        label: "Explore Matt Carey’s work on the everystate model checker",
        target: "/all-stars/mattzcarey",
      },
    ],
  },
  {
    home: true,
    route: "/skills/uncomplect",
    reviewed: "2026-12-12",
    question: "How do I separate tangled responsibilities?",
    standing: Standing.Adopted({
      decision:
        "Ask what has to change together. A new command or agent tool should reuse the action that already does the work.",
    }),
    connections: [
      {
        kind: "inspired-by",
        label: "Watch Rich Hickey distinguish simple from familiar",
        target: "/tube/simple-made-easy-rich-hickey-2011",
      },
      {
        kind: "related-topic",
        label:
          "Watch Rich Hickey work through a hard design problem away from the keyboard",
        target: "/tube/hammock-driven-development-rich-hickey",
      },
      {
        kind: "demonstrated-by",
        label: "Follow one capability from the command line to an agent tool",
        target: "/lore/one-capability-every-surface",
      },
    ],
  },
];

const topicRoutes = new Map([
  ["effect", "/lore/effect-basics"],
  [
    "cloudflare",
    "/lore/workers-answer-requests-durable-objects-own-named-state",
  ],
  [
    "durable-objects",
    "/lore/workers-answer-requests-durable-objects-own-named-state",
  ],
  ["alchemy", "/lore/infrastructure-as-effects"],
  ["xstate", "/lore/lifecycles-are-machines"],
  ["foldkit", "/lore/cafe-stack"],
  ["effect-ui", "/systems/web"],
  ["d1", "/systems/database"],
  ["lint", "/systems/fence"],
  ["schema", "/lore/schemas-define-the-boundary"],
  ["mcp", "/systems/agent-front-door"],
  ["typescript", "/lore/production-grade-typescript"],
  ["agents", "/lore/agent-source-first-workflow"],
]);

export const byTopic = (from: string, topic: string) => {
  const to = topicRoutes.get(topic);

  return to === undefined ? [] : [{ from, kind: "related-topic" as const, to }];
};

export const reviewLink = ({ route, question }: Review) =>
  `${route}#${headingSlug(question)}`;

export const homeReviews = reviews.filter((review) => review.home === true);

const byRoute = new Map<string, Review>(
  reviews.map((review) => [review.route, review])
);

export const reviewFor = (route: string) => byRoute.get(route);

const destination = (target: Connection["target"]) => {
  if (!Predicate.isString(target)) {
    return target.url;
  }

  const review = reviewFor(target);

  return review === undefined ? target : reviewLink(review);
};

export const gardenMarkdown = (route: string) => {
  const review = reviewFor(route);

  if (review === undefined) {
    return "";
  }

  const links = review.connections.map(
    ({ label, target }) => `- [${label}](${destination(target)})`
  );

  const exceptions = reviews.flatMap((entry) =>
    entry.connections.some(
      ({ kind, target }) => kind === "exception-to" && target === route
    )
      ? [`- [${entry.question}](${reviewLink(entry)})`]
      : []
  );

  return [
    "",
    "",
    `## ${review.question}`,
    "",
    `**${review.standing._tag}** · Reviewed ${review.reviewed}`,
    "",
    reasonFor(review.standing),
    "",
    ...links,
    ...exceptions,
    "",
  ].join("\n");
};
