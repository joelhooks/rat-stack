import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { OperatorOrigin } from "@rat-stack/core/operator-origin";
import { sha256Hex } from "@rat-stack/swag/Contact/ContactEnvelope";
import { PrivateJwk } from "@rat-stack/swag/Contact/ContactSeal";
import { openCommittedEvidence } from "@rat-stack/swag/Contact/EvidenceOperator";
import {
  EntryDigest,
  Severity,
  SinCategory,
  WallEntry,
  canonicalWallEntry,
} from "@rat-stack/swag/Shelf/Qualification";
import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";
import { RequestId } from "@rat-stack/swag/Shelf/SwagValues";
import { SwagOperatorApi } from "@rat-stack/swag/SwagOperatorApi.api";
import {
  Config,
  Console,
  DateTime,
  Effect,
  FileSystem,
  Match,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  NotOnTheWall,
  OpenedEvidence,
  adoptionMarkdown,
  reviewMarkdown,
  wallEntryOf,
} from "./swag-operator-sheets.ts";

const USAGE = [
  "Swag operator. People run this; agents never do, and nothing it prints goes to a model.",
  "",
  "  swag:operator <origin> queue",
  "  swag:operator <origin> review <requestId> <private-keys.json>",
  "  swag:operator <origin> rate <requestId> <parking-ticket|misdemeanor|felony> <category>",
  "  swag:operator <origin> publish <requestId> <excerpt-file> <roast> [badge]",
  "  swag:operator <origin> unpublish <requestId>",
  "  swag:operator <origin> adoption",
  "",
  "SWAG_OPERATOR_TOKEN holds the operator bearer token.",
].join("\n");

const PrivateKeys = Schema.fromJsonString(
  Schema.Record(Schema.String, PrivateJwk)
);

const Command = Schema.Union([
  Schema.Struct({ action: Schema.Literal("queue") }),
  Schema.Struct({
    action: Schema.Literal("review"),
    requestId: RequestId,
    keysFile: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("rate"),
    requestId: RequestId,
    severity: Severity,
    category: SinCategory,
  }),
  Schema.Struct({
    action: Schema.Literal("publish"),
    requestId: RequestId,
    excerptFile: Schema.NonEmptyString,
    roast: Schema.String,
    badge: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("unpublish"), requestId: RequestId }),
  Schema.Struct({ action: Schema.Literal("adoption") }),
]);

const commandOf = (argv: readonly string[]) => {
  const [action, requestId, third, fourth, fifth] = argv;

  return {
    action,
    requestId,
    keysFile: third,
    severity: third,
    excerptFile: third,
    category: fourth,
    roast: fourth,
    badge: fifth === "badge",
  };
};

const operatorApi = Effect.fnUntraced(function* connect(origin: string) {
  const token = yield* Config.Redacted("SWAG_OPERATOR_TOKEN");

  return yield* SwagOperatorApi.clientHttp(`${origin}/operator`).pipe(
    Effect.provideServiceEffect(
      HttpClient.HttpClient,
      Effect.gen(function* withBearer() {
        const client = yield* HttpClient.HttpClient;

        return HttpClient.mapRequest(
          client,
          HttpClientRequest.bearerToken(token)
        );
      })
    ),
    Effect.provide(FetchHttpClient.layer)
  );
});

type OperatorApi = Effect.Success<ReturnType<typeof operatorApi>>;

const queueEntry = (api: OperatorApi, requestId: typeof RequestId.Type) =>
  api.SwagQueue({ statuses: ["pending", "approved", "shipped"] }).pipe(
    Effect.map((report) =>
      report.requests.find((entry) => entry.requestId === requestId)
    ),
    Effect.flatMap(Effect.fromNullishOr)
  );

const showQueue = (api: OperatorApi) =>
  api
    .SwagQueue({ statuses: ["pending", "approved"] })
    .pipe(
      Effect.flatMap((report) =>
        Console.log(
          report.requests
            .map((entry) =>
              [
                entry.requestId,
                entry.sku,
                entry.status,
                entry.proofKind ?? "legacy",
                entry.sinCategory ?? entry.mutantGenre ?? "",
                entry.severity ?? "unrated",
                `wall:${entry.wall ?? "unsaid"}`,
                `adoption:${entry.adoptionKinds.length}`,
              ].join("\t")
            )
            .join("\n")
        )
      )
    );

const review = Effect.fnUntraced(function* reviewRequest(
  api: OperatorApi,
  requestId: typeof RequestId.Type,
  keysFile: string
) {
  const fs = yield* FileSystem.FileSystem;
  const entry = yield* queueEntry(api, requestId);
  const sealed = yield* api.SwagEvidence({ requestId });

  const keys = yield* fs
    .readFileString(keysFile)
    .pipe(Effect.flatMap(Schema.decodeEffect(PrivateKeys)));

  const plaintext = yield* openCommittedEvidence(
    new Map(Object.entries(keys)),
    sealed
  );

  const evidence = yield* Schema.decodeEffect(OpenedEvidence)(plaintext);

  return yield* Console.log(reviewMarkdown(entry, evidence));
});

const publish = Effect.fnUntraced(function* publishEntry(
  api: OperatorApi,
  command: {
    readonly requestId: typeof RequestId.Type;
    readonly excerptFile: string;
    readonly roast: string;
    readonly badge: boolean;
  }
) {
  const fs = yield* FileSystem.FileSystem;
  const entry = yield* queueEntry(api, command.requestId);
  const excerpt = yield* fs.readFileString(command.excerptFile);
  const month = DateTime.formatIso(yield* DateTime.now).slice(0, 7);

  const written = wallEntryOf(entry, {
    excerpt,
    roast: command.roast,
    badge: command.badge,
    month,
  });

  const wallEntry = yield* Schema.is(NotOnTheWall)(written)
    ? Effect.fail(written)
    : Schema.decodeUnknownEffect(WallEntry)(written);

  const digest = yield* sha256Hex(
    new TextEncoder().encode(canonicalWallEntry(wallEntry))
  );

  yield* api.PublishConfession(SHELF, {
    requestId: command.requestId,
    entry: wallEntry,
    entryDigest: EntryDigest.make(digest),
  });

  return yield* Console.log(
    `Published ${command.requestId}:\n\n${canonicalWallEntry(wallEntry)}`
  );
});

const run = (api: OperatorApi, command: typeof Command.Type) =>
  Match.value(command).pipe(
    Match.discriminatorsExhaustive("action")({
      queue: () => showQueue(api),
      review: ({ requestId, keysFile }) => review(api, requestId, keysFile),
      rate: ({ requestId, severity, category }) =>
        api
          .RateSin(SHELF, { requestId, severity, category })
          .pipe(
            Effect.andThen(
              Console.log(`Rated ${requestId} ${severity} (${category}).`)
            )
          ),
      publish: (publishing) => publish(api, publishing),
      unpublish: ({ requestId }) =>
        api
          .UnpublishConfession(SHELF, { requestId })
          .pipe(Effect.andThen(Console.log(`Unpublished ${requestId}.`))),
      adoption: () =>
        api
          .SwagAdoption({})
          .pipe(
            Effect.flatMap((report) => Console.log(adoptionMarkdown(report)))
          ),
    })
  );

const program = Effect.gen(function* swagOperator() {
  const [origin, ...rest] = process.argv.slice(2);

  const command = yield* Schema.decodeUnknownEffect(Command)(
    commandOf(rest)
  ).pipe(Effect.tapError(() => Console.error(USAGE)));

  const api = yield* operatorApi(
    yield* Schema.decodeUnknownEffect(OperatorOrigin)(origin)
  );

  return yield* run(api, command);
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

NodeRuntime.runMain(program);
