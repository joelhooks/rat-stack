import {
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Random,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Cage, positionOf } from "./cage.js";
import type { Edge } from "./cage.js";
import {
  Edited,
  EngineMove,
  ModelEngine,
  Opened,
  Saved,
  SaveOptions,
  SurfaceOptions,
} from "./engine.js";
import {
  EngineRefused,
  EngineTooSlow,
  EngineUnavailable,
  NameTaken,
} from "./failures.js";
import type { EngineFailure } from "./failures.js";
import { distance, item, lerp } from "./vector.js";
import type { Vec3 } from "./vector.js";

const SafePath = Schema.String.check(
  Schema.isPattern(/^\/[A-Za-z0-9._/-]{1,400}$/u)
);

export const BakuConfig = Schema.Struct({
  command: Schema.NonEmptyArray(Schema.String).annotate({
    description:
      "The program and its first arguments, already able to run Baku. The host owns this; no tool can change it.",
  }),
  folder: SafePath.annotate({
    description:
      "An absolute folder, on the machine where Baku runs, for saved models.",
  }),
  seconds: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 600 }))
  ),
});

const Job = Schema.TaggedUnion({
  Edit: { cage: Cage, move: EngineMove },
  Surface: { cage: Cage, options: SurfaceOptions },
  Save: { cage: Cage, options: SaveOptions },
  Open: { name: Schema.String },
});

const encodeJob = Schema.encodeEffect(Schema.fromJsonString(Job));

const Answer = Schema.fromJsonString(
  Schema.Struct({
    detail: Schema.optionalKey(
      Schema.Struct({ logs: Schema.Array(Schema.String) })
    ),
    error: Schema.optionalKey(
      Schema.Struct({ message: Schema.String, code: Schema.String })
    ),
  })
);

const decodeAnswer = Schema.decodeUnknownEffect(Answer);

const Tagged = Schema.Struct({
  cage: Cage,
  tags: Schema.Array(Schema.Int),
  vertices: Edited.fields.vertices,
  faces: Edited.fields.faces,
});

const decodeTagged = Schema.decodeUnknownEffect(Schema.fromJsonString(Tagged));

export interface Merge {
  readonly vertices: readonly number[];
  readonly reach: number;
}

const survivors = (
  before: typeof Cage.Type,
  after: typeof Cage.Type,
  known: readonly (number | null)[],
  { vertices, reach }: Merge
) => {
  const claimed = new Set(known);
  const gone = vertices.filter((vertex) => !claimed.has(vertex));

  const pairs = known
    .flatMap((origin, vertex) =>
      origin === null
        ? gone.map((old) => ({
            vertex,
            old,
            gap: distance(
              item(after.positions, vertex),
              item(before.positions, old)
            ),
          }))
        : []
    )
    .filter(({ gap }) => gap <= reach + 1e-3)
    .toSorted((a, b) => a.gap - b.gap);

  const found = new Map<number, number>();
  const used = new Set<number>();

  for (const { vertex, old } of pairs) {
    if (!found.has(vertex) && !used.has(old)) {
      found.set(vertex, old);
      used.add(old);
    }
  }

  return known.map((origin, vertex) => origin ?? found.get(vertex) ?? null);
};

const mergeOf = (move: typeof EngineMove.Type): Merge | undefined => {
  if (EngineMove.guards.MergeToMiddle(move)) {
    return { vertices: move.vertices, reach: Number.POSITIVE_INFINITY };
  }

  return EngineMove.guards.MergeClose(move)
    ? { vertices: move.vertices, reach: move.distance }
    : undefined;
};

export const originsOf = (
  before: typeof Cage.Type,
  { cage, tags, vertices }: typeof Tagged.Type,
  merge?: Merge
): readonly (number | null)[] => {
  const picked = new Set(vertices);
  const groups = new Map<number, number[]>();

  for (const [vertex, tag] of tags.entries()) {
    groups.set(tag, [...(groups.get(tag) ?? []), vertex]);
  }

  const origins = tags.map((): number | null => null);

  for (const [tag, group] of groups) {
    const old = before.positions[tag - 1];

    if (old !== undefined) {
      const still = group.filter(
        (vertex) => distance(item(cage.positions, vertex), old) < 1e-3
      );

      const home = still.find((vertex) => !picked.has(vertex)) ?? still[0];

      if (home !== undefined) {
        origins[home] = tag - 1;
      }
    }
  }

  return merge === undefined
    ? origins
    : survivors(before, cage, origins, merge);
};

const decodeCage = Schema.decodeUnknownEffect(Schema.fromJsonString(Cage));

const decodeSaved = Schema.decodeUnknownEffect(Schema.fromJsonString(Saved));

const decodeOpened = Schema.decodeUnknownEffect(Schema.fromJsonString(Opened));

export const programFor = (source: string, root: string, job: string) =>
  [
    `const job = JSON.parse(${JSON.stringify(job)});`,
    `const root = ${JSON.stringify(root)};`,
    source,
  ].join("\n");

const MAX_OUTPUT = 64 * 1024 * 1024;

const MAX_COMPLAINT = 64 * 1024;

const sameCage = (one: typeof Cage.Type, two: typeof Cage.Type) =>
  one.positions.length === two.positions.length &&
  one.faces.length === two.faces.length &&
  one.positions.every(
    (point, vertex) => distance(point, positionOf(two, vertex)) < 1e-3
  );

const idsIn = (move: typeof EngineMove.Type, cage: typeof Cage.Type) => {
  const vertices = cage.positions.length;
  const faces = cage.faces.length;

  const pairs = (edges: readonly Edge[]) => {
    const known = new Set(
      cage.faces.flatMap((face) =>
        face.map((a, corner) => {
          const b = item(face, (corner + 1) % face.length);

          return a < b ? `${a}:${b}` : `${b}:${a}`;
        })
      )
    );

    return edges.every(([a, b]) =>
      known.has(a < b ? `${a}:${b}` : `${b}:${a}`)
    );
  };

  return (
    (!("faces" in move) || move.faces.every((id) => id < faces)) &&
    (!("vertices" in move) || move.vertices.every((id) => id < vertices)) &&
    (!("edges" in move) || pairs(move.edges)) &&
    (!("rungs" in move) || pairs(move.rungs))
  );
};

export const placeCuts = (
  before: typeof Cage.Type,
  after: typeof Edited.Type,
  rungs: readonly Edge[],
  shares: readonly number[]
): typeof Edited.Type | undefined => {
  const fresh = new Set(
    after.origins.flatMap((origin, vertex) => (origin === null ? [vertex] : []))
  );

  const positions: Vec3[] = [...after.cage.positions];
  const vertices: number[] = [];

  for (const [a, b] of rungs) {
    const from = item(before.positions, a);
    const to = item(before.positions, b);

    for (const [step, share] of shares.entries()) {
      const made = lerp(from, to, (step + 1) / (shares.length + 1));

      const [best] = [...fresh]
        .map((vertex) => ({
          vertex,
          gap: distance(item(after.cage.positions, vertex), made),
        }))
        .toSorted((one, two) => one.gap - two.gap);

      if (best === undefined || best.gap > 1e-2) {
        return undefined;
      }

      fresh.delete(best.vertex);
      positions[best.vertex] = lerp(from, to, share);
      vertices.push(best.vertex);
    }
  }

  return fresh.size === 0
    ? {
        cage: { ...after.cage, positions },
        origins: after.origins,
        vertices,
        faces: [],
      }
    : undefined;
};

const unavailable = (why: string) => new EngineUnavailable({ why });

const readProgram = Effect.gen(function* readProgram() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const target = yield* path.fromFileUrl(
    new URL("../engine/baku-program.js", import.meta.url)
  );

  return yield* files.readFileString(target);
}).pipe(Effect.orDie);

const noClash = <A>(
  effect: Effect.Effect<A, typeof EngineFailure.Type | NameTaken>
) =>
  effect.pipe(
    Effect.catchTag("NameTaken", ({ model }) =>
      Effect.fail(new EngineRefused({ why: `${model} is taken.` }))
    )
  );

const garbled = ({ message }: Schema.SchemaError) =>
  unavailable(`its answer didn't make sense. ${message.slice(0, 200)}`);

export const bakuEngine = (config: typeof BakuConfig.Type) =>
  Layer.effect(
    ModelEngine,
    Effect.gen(function* makeBakuEngine() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const program = yield* readProgram;
      const turnstile = yield* Semaphore.make(1);
      const started = { yes: false };
      const [command, ...first] = config.command;
      const seconds = config.seconds ?? 60;
      const tag = yield* Random.nextIntBetween(0, 2 ** 48);
      const session = `box-${tag.toString(36)}`;

      const launch = Effect.fnUntraced(
        function* launch(args: readonly string[], input: string) {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              command,
              [...first, "--session", session, ...args],
              {
                stdin: Stream.make(input).pipe(Stream.encodeText),
                forceKillAfter: Duration.seconds(2),
              }
            )
          );

          const [output, complaint] = yield* Effect.all(
            [
              handle.stdout.pipe(
                Stream.decodeText,
                Stream.runFoldEffect(
                  () => "",
                  (all: string, part) =>
                    all.length + part.length > MAX_OUTPUT
                      ? Effect.fail(
                          unavailable("it sent back more than 64 MB.")
                        )
                      : Effect.succeed(all + part)
                )
              ),
              handle.stderr.pipe(
                Stream.decodeText,
                Stream.runFold(
                  () => "",
                  (all: string, part) => `${all}${part}`.slice(-MAX_COMPLAINT)
                )
              ),
              handle.exitCode,
            ],
            { concurrency: 3 }
          );

          return { output, complaint };
        },
        Effect.scoped,
        Effect.catchTag("PlatformError", ({ message }) =>
          Effect.fail(unavailable(message))
        )
      );

      yield* Effect.addFinalizer(() =>
        started.yes
          ? launch(["session.shutdown"], "").pipe(
              Effect.timeoutOption(Duration.seconds(20)),
              Effect.ignore
            )
          : Effect.void
      );

      const run = Effect.fn("BakuEngine.run")(
        function* run(
          job: typeof Job.Type
        ): Effect.fn.Return<string, typeof EngineFailure.Type | NameTaken> {
          const text = yield* encodeJob(job).pipe(Effect.orDie);

          started.yes = true;

          const { output, complaint } = yield* launch(
            [
              "script",
              "-",
              "--root",
              config.folder,
              "--detail",
              "--timeout_ms",
              String(seconds * 1000),
              "--max_output_bytes",
              String(MAX_OUTPUT),
            ],
            programFor(program, config.folder, text)
          );

          const answer = yield* decodeAnswer(
            output.trim() === "" ? complaint : output
          ).pipe(
            Effect.mapError(() =>
              unavailable(
                complaint.trim().slice(0, 300) || "it sent back no answer."
              )
            )
          );

          const { detail, error } = answer;

          if (error !== undefined) {
            const [, why] = error.message.split("BOX_REFUSED ");

            if (error.message.includes("BOX_NAME_TAKEN")) {
              return yield* new NameTaken({
                model: Job.guards.Save(job) ? job.options.name : "",
              });
            }

            return yield* new EngineRefused({
              why: (why ?? error.message).split("\n", 1).join(""),
            });
          }

          const last = detail?.logs.at(-1);

          return last ?? (yield* unavailable("it finished without an answer."));
        },
        Effect.timeoutOption(Duration.seconds(seconds)),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new EngineTooSlow({ seconds })),
            onSome: Effect.succeed,
          })
        ),
        turnstile.withPermits(1)
      );

      return ModelEngine.of({
        edit: Effect.fn("BakuEngine.edit")(function* edit(cage, move) {
          if (!idsIn(move, cage)) {
            return yield* new EngineRefused({
              why: "the move names a part the model doesn't have.",
            });
          }

          const text = yield* noClash(run(Job.cases.Edit.make({ cage, move })));

          const tagged = yield* decodeTagged(text).pipe(
            Effect.mapError(garbled)
          );

          if (sameCage(cage, tagged.cage)) {
            return yield* new EngineRefused({
              why: "Blender ran it, but it changes nothing here.",
            });
          }

          const edited: typeof Edited.Type = {
            cage: tagged.cage,
            vertices: tagged.vertices,
            faces: tagged.faces,
            origins: originsOf(cage, tagged, mergeOf(move)),
          };

          if (!EngineMove.guards.Cut(move)) {
            return edited;
          }

          const placed = placeCuts(cage, edited, move.rungs, move.shares);

          return (
            placed ??
            (yield* new EngineRefused({
              why: "the cut didn't land on the edges it was given.",
            }))
          );
        }),
        surface: Effect.fn("BakuEngine.surface")(
          function* surface(cage, options) {
            const text = yield* noClash(
              run(Job.cases.Surface.make({ cage, options }))
            );

            return yield* decodeCage(text).pipe(Effect.mapError(garbled));
          }
        ),
        save: Effect.fn("BakuEngine.save")(function* save(cage, options) {
          const text = yield* run(Job.cases.Save.make({ cage, options }));

          return yield* decodeSaved(text).pipe(Effect.mapError(garbled));
        }),
        open: Effect.fn("BakuEngine.open")(function* open(name) {
          const text = yield* noClash(run(Job.cases.Open.make({ name })));

          return yield* decodeOpened(text).pipe(Effect.mapError(garbled));
        }),
      });
    })
  );
