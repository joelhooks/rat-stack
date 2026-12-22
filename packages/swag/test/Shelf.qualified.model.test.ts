import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import { sha256Hex } from "../src/Contact/ContactEnvelope.ts";
import {
  writeEnvelope,
  writeEvidence,
} from "../src/Contact/ContactVaultMemory.ts";
import {
  SealedEvidence,
  SwagEvidence,
  SwagEvidenceLive,
} from "../src/Contact/SwagEvidence.query.ts";
import { Approve } from "../src/Shelf/Approve.command.ts";
import { Decline } from "../src/Shelf/Decline.command.ts";
import { HideFromWall } from "../src/Shelf/HideFromWall.command.ts";
import { MarkShipped } from "../src/Shelf/MarkShipped.command.ts";
import { PublishConfession } from "../src/Shelf/PublishConfession.command.ts";
import {
  canonicalWallEntry,
  EntryDigest,
  EvidenceDigest,
  SWAG_PER_PERSON_PER_DROP,
} from "../src/Shelf/Qualification.ts";
import { RateSin } from "../src/Shelf/RateSin.command.ts";
import { SetCount } from "../src/Shelf/SetCount.command.ts";
import { SetShipTo } from "../src/Shelf/SetShipTo.command.ts";
import { Shelf } from "../src/Shelf/Shelf.aggregate.ts";
import { SHELF } from "../src/Shelf/Shelf.id.ts";
import { SubmitQualifiedRequest } from "../src/Shelf/SubmitQualifiedRequest.command.ts";
import {
  AdoptionReport,
  SwagAdoption,
  SwagAdoptionLive,
} from "../src/Shelf/SwagAdoption.query.ts";
import {
  QueueReport,
  SwagQueue,
  SwagQueueLive,
} from "../src/Shelf/SwagQueue.query.ts";
import {
  Country,
  DAY_MILLIS,
  PENDING_DAYS,
  RequestStatus,
} from "../src/Shelf/SwagValues.ts";
import { UnpublishConfession } from "../src/Shelf/UnpublishConfession.command.ts";
import { WithdrawRequest } from "../src/Shelf/WithdrawRequest.command.ts";
import {
  SwagWallEntries,
  SwagWallEntriesLive,
  WallReport,
} from "../src/Wall/SwagWallEntries.query.ts";
import {
  asOperatorAndIntake,
  contactDigestOf,
  hour,
  makeSwagWorld,
  personKeyOf,
  rejectionTag,
  requestIdOf,
  secretOf,
  testKid,
} from "./swag-world.ts";

const skus = { hat: "hat-one-size", shirt: "shirt-l" } as const;

const small = (maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }));

const Item = Schema.Literals(["hat", "shirt"]);

const Submit = Schema.Struct({
  op: Schema.Literal("submit"),
  request: small(4),
  email: small(2),
  address: small(4),
  source: small(3),
  item: Item,
  proof: Schema.Literals(["sin", "sin", "mutant"]),
  mutant: small(1),
  fits: Schema.Tuple([small(6), small(6)]),
  wall: Schema.Literals(["show", "show", "hide"]),
  adoption: small(3),
});

const LifecycleOp = Schema.Literals([
  "approve",
  "rate",
  "publish",
  "misfile",
  "unpublish",
  "hide",
  "ship",
  "withdraw",
  "decline",
]);

const OtherRequest = Schema.Union([
  Schema.Struct({ op: Schema.Literal("approve"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("rate"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("publish"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("misfile"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("unpublish"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("hide"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("ship"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("withdraw"), request: small(4) }),
  Schema.Struct({ op: Schema.Literal("decline"), request: small(4) }),
]);

type Lifecycle = typeof OtherRequest.Type;

const onRequest = (op: typeof LifecycleOp.Type, request: number): Lifecycle =>
  Schema.decodeSync(OtherRequest)({ op, request });

type ScriptToken = typeof LifecycleOp.Type | "purge" | "again";

const scripts = [
  [],
  ["approve", "rate", "publish", "ship", "purge", "withdraw"],
  ["approve", "rate", "publish", "ship", "purge", "withdraw", "publish"],
  ["approve", "withdraw", "again", "ship", "again"],
  ["rate", "approve", "publish"],
  ["approve", "rate", "misfile", "publish", "misfile"],
  ["approve", "rate", "publish", "hide"],
  ["approve", "rate", "publish", "unpublish", "publish"],
  ["approve", "rate", "publish", "ship"],
  ["approve", "rate", "publish", "withdraw"],
  ["approve", "rate", "publish", "decline"],
  ["approve", "publish", "rate", "publish"],
] as const satisfies readonly (readonly ScriptToken[])[];

const Scene = Schema.Struct({
  submit: Submit,
  script: small(scripts.length - 1),
  ops: Schema.Array(LifecycleOp).check(Schema.isMaxLength(4)),
  stray: Schema.Array(OtherRequest).check(Schema.isMaxLength(2)),
  advance: Schema.Literals([0, 1, 25, 337]),
  drain: Schema.Boolean,
});

const Step = Schema.Union([
  Submit,
  OtherRequest,
  Schema.Struct({
    op: Schema.Literal("advance"),
    hours: Schema.Literals([1, 25, 337, 721]),
  }),
  Schema.Struct({ op: Schema.Literal("drain") }),
]);

const purgeWait = [
  { op: "advance" as const, hours: 721 as const },
  { op: "drain" as const },
];

const scriptStep =
  (submit: typeof Submit.Type) =>
  (token: ScriptToken): (typeof Step.Type)[] => {
    if (token === "purge") {
      return purgeWait;
    }

    if (token === "again") {
      return [{ ...submit, request: (submit.request + 1) % 5 }];
    }

    return [onRequest(token, submit.request)];
  };

const stepsOf = (scene: typeof Scene.Type): (typeof Step.Type)[] => [
  scene.submit,
  ...[...(scripts[scene.script] ?? []), ...scene.ops].flatMap(
    scriptStep(scene.submit)
  ),
  ...scene.stray,
  ...(scene.advance === 0
    ? []
    : [{ op: "advance" as const, hours: scene.advance }]),
  ...(scene.drain ? [{ op: "drain" as const }] : []),
];

type SubmitStep = typeof Submit.Type;

const History = Schema.Array(Scene).check(
  Schema.isMinLength(3),
  Schema.isMaxLength(7)
);

type Status =
  | "pending"
  | "approved"
  | "shipped"
  | "declined"
  | "expired"
  | "withdrawn"
  | "cancelled";

interface ModelRequest {
  readonly item: "hat" | "shirt";
  readonly email: number;
  readonly address: number;
  readonly source: number;
  readonly proof: "sin" | "mutant";
  readonly mutant: number;
  readonly fits: readonly number[];
  readonly wall: "show" | "hide";
  readonly adoption: number;
  readonly receivedAt: number;
  status: Status;
  unitHeld: boolean;
  purgeAt: number | null;
  contactKept: boolean;
  rated: boolean;
  hidden: boolean;
  published: boolean;
}

class Model {
  readonly requests = new Map<number, ModelRequest>();
  readonly approved = { hat: 0, shirt: 0 };
  readonly shipped = { hat: 0, shirt: 0 };
  readonly counts = { hat: 2, shirt: 2 };
  now = 0;

  live(entry: ModelRequest): Status {
    return entry.status === "pending" &&
      entry.receivedAt + PENDING_DAYS * DAY_MILLIS <= this.now
      ? "expired"
      : entry.status;
  }

  holds(entry: ModelRequest) {
    const status = this.live(entry);
    const parcelMayBeOut = status === "cancelled" && entry.unitHeld;

    return (
      status === "pending" ||
      status === "approved" ||
      status === "shipped" ||
      parcelMayBeOut
    );
  }

  rateable(entry: ModelRequest) {
    const status = this.live(entry);

    return (
      status === "pending" || status === "approved" || status === "shipped"
    );
  }

  open(entry: ModelRequest) {
    const status = this.live(entry);

    return status === "pending" || status === "approved";
  }

  available(item: "hat" | "shirt") {
    return this.counts[item] - this.approved[item] - this.shipped[item];
  }
}

const expectedSubmit = (model: Model, step: SubmitStep) => {
  if (model.requests.has(step.request)) {
    return "accepted";
  }

  if (step.item === "shirt" && step.proof !== "mutant") {
    return "ProofDoesNotCoverItem";
  }

  const entries = [...model.requests.values()];
  const available = model.available(step.item);

  const pending = entries.filter(
    (entry) => entry.item === step.item && model.live(entry) === "pending"
  ).length;

  if (available <= 0 || pending >= 3 * available) {
    return "OutOfStock";
  }

  if (
    entries.filter(
      (entry) =>
        entry.email === step.email &&
        entry.item === step.item &&
        model.holds(entry)
    ).length >= SWAG_PER_PERSON_PER_DROP[step.item]
  ) {
    return "AlreadyRequested";
  }

  if (
    entries.filter(
      (entry) => entry.address === step.address && model.open(entry)
    ).length >= 2
  ) {
    return "AddressBusy";
  }

  if (
    entries.filter(
      (entry) =>
        entry.source === step.source &&
        entry.status !== "withdrawn" &&
        entry.receivedAt > model.now - DAY_MILLIS
    ).length >= 3
  ) {
    return "SourceBusy";
  }

  if (
    step.proof === "mutant" &&
    entries.some(
      (entry) =>
        entry.proof === "mutant" &&
        entry.mutant === step.mutant &&
        model.holds(entry)
    )
  ) {
    return "MutantClaimed";
  }

  return entries.some(
    (entry) =>
      model.holds(entry) && entry.fits.some((fit) => step.fits.includes(fit))
  )
    ? "FitReused"
    : "accepted";
};

const publishRefusal = (model: Model, request: number) => {
  const entry = model.requests.get(request);

  if (entry === undefined || entry.proof !== "sin") {
    return "NotPublishable";
  }

  const status = model.live(entry);

  return (status === "approved" || status === "shipped") &&
    entry.wall === "show" &&
    !entry.hidden &&
    entry.rated
    ? "accepted"
    : "NotPublishable";
};

const expectedTag = (model: Model) =>
  Match.type<typeof Step.Type>().pipe(
    Match.discriminatorsExhaustive("op")({
      submit: (step) => expectedSubmit(model, step),
      approve: (step) => {
        const entry = model.requests.get(step.request);
        const status = entry === undefined ? undefined : model.live(entry);

        if (status === "approved") {
          return "accepted";
        }

        if (entry === undefined || status !== "pending") {
          return "RequestNotFound";
        }

        return model.available(entry.item) > 0 ? "accepted" : "OutOfStock";
      },
      decline: (step) => {
        const entry = model.requests.get(step.request);

        return entry !== undefined && model.open(entry)
          ? "accepted"
          : "RequestNotFound";
      },
      ship: (step) => {
        const entry = model.requests.get(step.request);
        const status = entry === undefined ? undefined : model.live(entry);

        if (
          status === "approved" ||
          (status === "cancelled" && entry?.unitHeld === true)
        ) {
          return "accepted";
        }

        return status === "pending" ? "NotApproved" : "RequestNotFound";
      },
      withdraw: (step) =>
        model.requests.has(step.request) ? "accepted" : "RequestNotFound",
      rate: (step) => {
        const entry = model.requests.get(step.request);

        return entry?.proof === "sin" && model.rateable(entry)
          ? "accepted"
          : "RequestNotFound";
      },
      publish: (step) => publishRefusal(model, step.request),
      misfile: () => "NotPublishable",
      unpublish: () => "accepted",
      hide: (step) =>
        model.requests.has(step.request) ? "accepted" : "RequestNotFound",
      advance: () => "accepted",
      drain: () => "accepted",
    })
  );

const offWall = (entry: ModelRequest) => {
  entry.published = false;
  entry.hidden = true;
};

const applyAccepted = (model: Model) =>
  Match.type<typeof Step.Type>().pipe(
    Match.discriminatorsExhaustive("op")({
      submit: (step) => {
        if (!model.requests.has(step.request)) {
          model.requests.set(step.request, {
            item: step.item,
            email: step.email,
            address: step.address,
            source: step.source,
            proof: step.proof,
            mutant: step.mutant,
            fits: [...new Set(step.fits)],
            wall: step.wall,
            adoption: step.adoption,
            receivedAt: model.now,
            status: "pending",
            unitHeld: false,
            purgeAt: null,
            contactKept: true,
            rated: false,
            hidden: false,
            published: false,
          });
        }
      },
      approve: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined && model.live(entry) === "pending") {
          entry.status = "approved";
          entry.unitHeld = true;
          model.approved[entry.item] += 1;
        }
      },
      decline: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          if (entry.status === "approved") {
            model.approved[entry.item] -= 1;
          }

          entry.status = "declined";
          entry.unitHeld = false;
          entry.contactKept = false;
          entry.published = false;
        }
      },
      ship: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          model.approved[entry.item] -= 1;
          model.shipped[entry.item] += 1;
          entry.status = "shipped";
          entry.unitHeld = false;
          entry.purgeAt = model.now + 30 * DAY_MILLIS;
        }
      },
      withdraw: (step) => {
        const entry = model.requests.get(step.request);

        if (entry === undefined) {
          return;
        }

        const status = model.live(entry);

        if (status === "pending") {
          entry.status = "withdrawn";
          offWall(entry);
        } else if (status === "approved") {
          entry.status = "cancelled";
          offWall(entry);
        } else if (status === "expired" && entry.status === "pending") {
          entry.status = "expired";
        } else {
          offWall(entry);
        }

        entry.contactKept = false;
      },
      rate: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          entry.rated = true;
        }
      },
      publish: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          entry.published = true;
        }
      },
      misfile: () => {},
      unpublish: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          entry.published = false;
        }
      },
      hide: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          offWall(entry);
        }
      },
      advance: () => {},
      drain: () => {
        for (const entry of model.requests.values()) {
          if (entry.status === "pending" && model.live(entry) === "expired") {
            entry.status = "expired";
            entry.contactKept = false;
          }

          if (
            entry.status === "shipped" &&
            entry.purgeAt !== null &&
            entry.purgeAt <= model.now
          ) {
            entry.contactKept = false;
          }
        }
      },
    })
  );

const hexOf = (prefix: string, index: number) =>
  `${prefix}${index.toString(16)}`.padStart(64, "0");

const entryFor = (request: number) => ({
  excerpt: `try {\n  await thing${request}(order)\n} catch {}`,
  roast: "An empty catch around money. Bold. Wrong, but bold.",
  category: "swallowed-error" as const,
  severity: "felony" as const,
  language: "ts" as const,
  month: "2026-12",
  badge: false,
  caughtBy: "/systems/fence",
});

const misfiles = [
  { severity: "parking-ticket" },
  { category: "hook-bypass" },
  { language: "js" },
  { agent: "codex" },
] as const;

const misfiledFor = (request: number) => ({
  ...entryFor(request),
  ...misfiles[request % misfiles.length],
});

const commandFor = (step: typeof Step.Type, entryDigest: string) =>
  Match.type<typeof Step.Type>().pipe(
    Match.discriminatorsExhaustive("op")({
      submit: (submit) =>
        new SubmitQualifiedRequest({
          requestId: requestIdOf(submit.request),
          sku: skus[submit.item],
          country: Country.make("US"),
          emailKey: personKeyOf("e", submit.email),
          addressKey: personKeyOf("a", submit.address),
          sourceKey: personKeyOf("b", submit.source),
          secretDigest: secretOf(submit.request, true),
          contactDigest: contactDigestOf(submit.request),
          kid: testKid,
          proofKind: submit.proof,
          ...(submit.proof === "sin"
            ? { sinCategory: "swallowed-error", language: "ts" }
            : {
                mutantGenre: "SwallowTag",
                mutantKey: personKeyOf("e", 900 + submit.mutant),
              }),
          fitKeys: submit.fits.map((fit) => personKeyOf("a", 700 + fit)),
          citedRoutes: ["/lore/the-fence", "/systems/fence"],
          spotCheckRoute: "/lore/the-fence",
          adoptionKinds: (["fence", "alchemy", "template"] as const).slice(
            0,
            submit.adoption
          ),
          stack: ["node"],
          wall: submit.wall,
          evidenceDigest: EvidenceDigest.make(hexOf("9", submit.request)),
        }),
      approve: (approve) =>
        new Approve({ requestId: requestIdOf(approve.request) }),
      decline: (decline) =>
        new Decline({
          requestId: requestIdOf(decline.request),
          reason: "other",
        }),
      ship: (ship) => new MarkShipped({ requestId: requestIdOf(ship.request) }),
      withdraw: (withdraw) =>
        new WithdrawRequest({
          requestId: requestIdOf(withdraw.request),
          secretDigest: secretOf(withdraw.request, true),
        }),
      rate: (rate) =>
        new RateSin({
          requestId: requestIdOf(rate.request),
          severity: "felony",
          category: "swallowed-error",
        }),
      publish: (publish) =>
        new PublishConfession({
          requestId: requestIdOf(publish.request),
          entry: entryFor(publish.request),
          entryDigest: EntryDigest.make(entryDigest),
        }),
      misfile: (misfile) =>
        new PublishConfession({
          requestId: requestIdOf(misfile.request),
          entry: misfiledFor(misfile.request),
          entryDigest: EntryDigest.make(entryDigest),
        }),
      unpublish: (unpublish) =>
        new UnpublishConfession({ requestId: requestIdOf(unpublish.request) }),
      hide: (hide) =>
        new HideFromWall({
          requestId: requestIdOf(hide.request),
          secretDigest: secretOf(hide.request, true),
        }),
      advance: () => {},
      drain: () => {},
    })
  )(step);

const ask = <I, S extends Schema.Top>(
  query: {
    readonly handle: (
      input: I,
      page?: undefined
    ) => Effect.Effect<unknown, unknown>;
  },
  schema: S,
  input: I
) =>
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Domain erases a query's types on its implementation; the answer is decoded through the published schema.
  query
    .handle(input)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema)), Effect.orDie);

const encoder = new TextEncoder();

it.effect.prop(
  "qualified histories hold a person to one hat and one shirt a drop, spend a mutant and a fit note once while open or shipped, keep shirts for mutants, and show on the wall exactly the rated, approved sins whose agent said show and never hid them",
  { history: Arbitrary.schema(History) },
  ({ history }) => {
    const { clock, control, layer, rows, wall } = makeSwagWorld();
    const model = new Model();
    const epoch = clock.now;

    return Effect.gen(function* replayQualifiedHistory() {
      const shelves = yield* Shelf;
      const wallQuery = yield* SwagWallEntries;
      const evidenceQuery = yield* SwagEvidence;
      const adoption = yield* SwagAdoption;
      const queue = yield* SwagQueue;

      yield* shelves.send(
        SHELF,
        new SetShipTo({ countries: [Country.make("US")] })
      );
      yield* shelves.send(SHELF, new SetCount({ sku: skus.hat, count: 2 }));
      yield* shelves.send(SHELF, new SetCount({ sku: skus.shirt, count: 2 }));

      for (const step of [
        ...history.flatMap(stepsOf),
        { op: "drain" } as const,
      ]) {
        if (step.op === "advance") {
          clock.now += step.hours * hour;
          model.now += step.hours * hour;
        }

        const entryDigest =
          step.op === "publish" || step.op === "misfile"
            ? yield* sha256Hex(
                encoder.encode(
                  canonicalWallEntry(
                    step.op === "publish"
                      ? entryFor(step.request)
                      : misfiledFor(step.request)
                  )
                )
              )
            : "0".repeat(64);

        const expected = expectedTag(model)(step);
        const command = commandFor(step, entryDigest);

        const actual =
          command === undefined
            ? "accepted"
            : yield* rejectionTag(shelves.send(SHELF, command));

        expect(actual, JSON.stringify(step)).toBe(expected);

        if (expected === "accepted") {
          applyAccepted(model)(step);

          if (step.op === "submit") {
            writeEnvelope(rows, requestIdOf(step.request), "{}");
            writeEvidence(rows, requestIdOf(step.request), "{}");
          }

          if (step.op === "publish") {
            wall.set(requestIdOf(step.request), {
              requestId: requestIdOf(step.request),
              entry: canonicalWallEntry(entryFor(step.request)),
              digest: entryDigest,
            });
          }
        }

        if (step.op === "drain") {
          yield* control.drain;

          expect([...wall.keys()].toSorted()).toEqual(
            [...model.requests]
              .flatMap(([request, entry]) =>
                entry.published && !entry.hidden ? [requestIdOf(request)] : []
              )
              .toSorted()
          );
        }

        const report = yield* ask(wallQuery, WallReport, {});

        expect(report.entries.map((entry) => entry.excerpt).toSorted()).toEqual(
          [...model.requests]
            .flatMap(([request, entry]) =>
              entry.published && !entry.hidden
                ? [entryFor(request).excerpt]
                : []
            )
            .toSorted()
        );
        expect(report.mutantsKilled.total).toBe(
          [...model.requests.values()].filter(
            (entry) =>
              entry.proof === "mutant" &&
              (model.live(entry) === "approved" ||
                model.live(entry) === "shipped")
          ).length
        );

        for (const [request, entry] of model.requests) {
          const found = yield* ask(evidenceQuery, SealedEvidence, {
            requestId: requestIdOf(request),
          }).pipe(
            Effect.as(true),
            Effect.catchDefect(() => Effect.succeed(false))
          );

          expect(found).toBe(entry.contactKept);
        }

        const counted = yield* ask(adoption, AdoptionReport, {});

        expect(counted.total).toBe(model.requests.size);
        expect(
          counted.requests.reduce((sum, bucket) => sum + bucket.count, 0)
        ).toBe(model.requests.size);

        const queued = yield* ask(queue, QueueReport, {
          statuses: RequestStatus.literals,
        });

        const modelled = new Map(
          [...model.requests].map(([request, entry]) => [
            requestIdOf(request),
            entry,
          ])
        );

        expect(
          queued.requests.map(({ requestId }) => requestId).toSorted()
        ).toEqual([...modelled.keys()].toSorted());

        for (const [index, row] of queued.requests.entries()) {
          const entry = modelled.get(row.requestId);

          expect(row.adoptionKinds.length).toBe(entry?.adoption);
          expect(row.receivedAt - epoch).toBe(entry?.receivedAt);

          const next = queued.requests[index + 1];

          if (next !== undefined) {
            expect(
              row.adoptionKinds.length > next.adoptionKinds.length ||
                (row.adoptionKinds.length === next.adoptionKinds.length &&
                  row.receivedAt <= next.receivedAt),
              JSON.stringify([row, next])
            ).toBe(true);
          }
        }
      }

      expect(control.failures).toEqual([]);
    }).pipe(
      asOperatorAndIntake,
      Effect.provide(
        Layer.mergeAll(
          SwagWallEntriesLive,
          SwagEvidenceLive,
          SwagAdoptionLive,
          SwagQueueLive
        ).pipe(Layer.provideMerge(layer))
      )
    );
  },
  { arbitrary: { runs: 50 }, timeout: 30_000 }
);

it.effect(
  "the wall serves a row only while its text still hashes to the digest the Shelf committed",
  () => {
    const { layer, wall } = makeSwagWorld();

    return Effect.gen(function* swappedRow() {
      const shelves = yield* Shelf;
      const wallQuery = yield* SwagWallEntries;
      const requestId = requestIdOf(1);
      const entry = entryFor(1);

      const digest = yield* sha256Hex(
        encoder.encode(canonicalWallEntry(entry))
      );

      yield* shelves.send(
        SHELF,
        new SetShipTo({ countries: [Country.make("US")] })
      );
      yield* shelves.send(SHELF, new SetCount({ sku: skus.hat, count: 1 }));

      const submit = commandFor(
        {
          op: "submit",
          request: 1,
          email: 0,
          address: 0,
          source: 0,
          item: "hat",
          proof: "sin",
          mutant: 0,
          fits: [0, 1],
          wall: "show",
          adoption: 1,
        },
        digest
      );

      if (submit !== undefined) {
        yield* shelves.send(SHELF, submit);
      }

      yield* shelves.send(SHELF, new Approve({ requestId }));
      yield* shelves.send(
        SHELF,
        new RateSin({
          requestId,
          severity: "felony",
          category: "swallowed-error",
        })
      );
      yield* shelves.send(
        SHELF,
        new PublishConfession({
          requestId,
          entry,
          entryDigest: EntryDigest.make(digest),
        })
      );

      wall.set(requestId, {
        requestId,
        entry: canonicalWallEntry(entry),
        digest,
      });

      expect((yield* ask(wallQuery, WallReport, {})).entries).toHaveLength(1);

      wall.set(requestId, {
        requestId,
        entry: canonicalWallEntry({ ...entry, roast: "acme.com wrote this" }),
        digest,
      });

      expect((yield* ask(wallQuery, WallReport, {})).entries).toEqual([]);
    }).pipe(
      asOperatorAndIntake,
      Effect.provide(SwagWallEntriesLive.pipe(Layer.provideMerge(layer)))
    );
  }
);
