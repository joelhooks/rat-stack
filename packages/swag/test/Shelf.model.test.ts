import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import { writeEnvelope } from "../src/Contact/ContactVaultMemory.ts";
import { Approve } from "../src/Shelf/Approve.command.ts";
import { Decline } from "../src/Shelf/Decline.command.ts";
import { MarkShipped } from "../src/Shelf/MarkShipped.command.ts";
import { RecordContactRead } from "../src/Shelf/RecordContactRead.command.ts";
import { ReleaseUnit } from "../src/Shelf/ReleaseUnit.command.ts";
import { SetCount } from "../src/Shelf/SetCount.command.ts";
import { SetShipTo } from "../src/Shelf/SetShipTo.command.ts";
import { Shelf } from "../src/Shelf/Shelf.aggregate.ts";
import { SHELF } from "../src/Shelf/Shelf.id.ts";
import { SubmitRequest } from "../src/Shelf/SubmitRequest.command.ts";
import {
  QueueReport,
  SwagQueue,
  SwagQueueLive,
} from "../src/Shelf/SwagQueue.query.ts";
import {
  RequestStatusReport,
  SwagRequestStatus,
  SwagRequestStatusLive,
} from "../src/Shelf/SwagRequestStatus.query.ts";
import {
  StockReport,
  SwagStock,
  SwagStockLive,
} from "../src/Shelf/SwagStock.query.ts";
import {
  Country,
  DAY_MILLIS,
  PENDING_DAYS,
  SHIPPED_RETENTION_DAYS,
  SWAG_SKUS,
} from "../src/Shelf/SwagValues.ts";
import { WithdrawRequest } from "../src/Shelf/WithdrawRequest.command.ts";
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

const skus = { 0: "shirt-m", 1: "shirt-l", 2: "hat-one-size" } as const;

const skuIndexes = [0, 1, 2] as const;

const SkuIndex = Schema.Literals(skuIndexes);

const index = (maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }));

const Place = Schema.Literals(["US", "CA"]);

const Step = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("count"),
    sku: SkuIndex,
    count: index(3),
  }),
  Schema.Struct({ op: Schema.Literal("shipTo"), to: Schema.Array(Place) }),
  Schema.Struct({
    op: Schema.Literal("submit"),
    request: index(5),
    email: index(3),
    address: index(2),
    source: index(1),
    sku: SkuIndex,
    place: Place,
  }),
  Schema.Struct({
    op: Schema.Literal("submit"),
    request: index(5),
    email: index(3),
    address: index(2),
    source: index(1),
    sku: SkuIndex,
    place: Schema.Literal("US"),
  }),
  Schema.Struct({
    op: Schema.Literal("submit"),
    request: index(5),
    email: index(3),
    address: index(2),
    source: index(1),
    sku: SkuIndex,
    place: Schema.Literal("US"),
  }),
  Schema.Struct({ op: Schema.Literal("approve"), request: index(5) }),
  Schema.Struct({ op: Schema.Literal("decline"), request: index(5) }),
  Schema.Struct({ op: Schema.Literal("ship"), request: index(5) }),
  Schema.Struct({ op: Schema.Literal("release"), request: index(5) }),
  Schema.Struct({
    op: Schema.Literal("withdraw"),
    request: index(5),
    right: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("advance"),
    hours: Schema.Literals([1, 24, 335, 336, 337, 721]),
  }),
  Schema.Struct({ op: Schema.Literal("drain") }),
  Schema.Struct({ op: Schema.Literal("read"), request: index(5) }),
]);

type SubmitStep = Extract<typeof Step.Type, { readonly op: "submit" }>;

const History = Schema.Array(Step).check(
  Schema.isMinLength(30),
  Schema.isMaxLength(80)
);

const opening: readonly (typeof Step.Type)[] = [
  { op: "shipTo", to: ["US"] },
  { op: "count", sku: 0, count: 2 },
  { op: "count", sku: 1, count: 1 },
  { op: "count", sku: 2, count: 2 },
];

const allStatuses = [
  "pending",
  "approved",
  "shipped",
  "declined",
  "expired",
  "withdrawn",
  "cancelled",
] as const;

type Status = (typeof allStatuses)[number];

interface ModelRequest {
  readonly sku: typeof SkuIndex.Type;
  readonly email: number;
  readonly address: number;
  readonly source: number;
  readonly receivedAt: number;
  status: Status;
  unitHeld: boolean;
  contactKept: boolean;
  purgeAt: number | null;
  addressHint: boolean;
}

class Model {
  readonly counts: Record<typeof SkuIndex.Type, number> = { 0: 0, 1: 0, 2: 0 };
  readonly approved: Record<typeof SkuIndex.Type, number> = {
    0: 0,
    1: 0,
    2: 0,
  };
  readonly shipped: Record<typeof SkuIndex.Type, number> = { 0: 0, 1: 0, 2: 0 };
  readonly requests = new Map<number, ModelRequest>();
  shipTo = new Set<string>();
  now = 0;

  available(sku: typeof SkuIndex.Type) {
    return this.counts[sku] - this.approved[sku] - this.shipped[sku];
  }

  live(entry: ModelRequest): Status {
    return entry.status === "pending" &&
      entry.receivedAt + PENDING_DAYS * DAY_MILLIS <= this.now
      ? "expired"
      : entry.status;
  }

  pending(sku: typeof SkuIndex.Type) {
    return [...this.requests.values()].filter(
      (entry) => entry.sku === sku && this.live(entry) === "pending"
    ).length;
  }

  settle() {
    for (const entry of this.requests.values()) {
      if (entry.status === "pending" && this.live(entry) === "expired") {
        entry.status = "expired";
        entry.contactKept = false;
      }

      if (
        entry.status === "shipped" &&
        entry.purgeAt !== null &&
        entry.purgeAt <= this.now
      ) {
        entry.contactKept = false;
      }
    }
  }
}

const expectedSubmit = (model: Model, step: SubmitStep) => {
  if (model.requests.has(step.request)) {
    return "accepted";
  }

  if (!model.shipTo.has(step.place)) {
    return "NotShippingThere";
  }

  const available = model.available(step.sku);

  if (available <= 0 || model.pending(step.sku) >= 3 * available) {
    return "OutOfStock";
  }

  const entries = [...model.requests.values()];

  if (
    entries.some(
      (entry) =>
        entry.email === step.email &&
        (model.live(entry) === "pending" || model.live(entry) === "approved")
    )
  ) {
    return "AlreadyRequested";
  }

  let openAtAddress = 0;

  for (const entry of entries) {
    const status = model.live(entry);

    if (
      entry.address === step.address &&
      (status === "pending" || status === "approved")
    ) {
      openAtAddress += 1;
    }
  }

  if (openAtAddress >= 2) {
    return "AddressBusy";
  }

  return entries.filter(
    (entry) =>
      entry.source === step.source &&
      entry.status !== "withdrawn" &&
      entry.receivedAt > model.now - DAY_MILLIS
  ).length >= 3
    ? "SourceBusy"
    : "accepted";
};

const statusOf = (model: Model, request: number) => {
  const entry = model.requests.get(request);

  return entry === undefined ? undefined : model.live(entry);
};

const expectedTag = (model: Model) =>
  Match.type<typeof Step.Type>().pipe(
    Match.discriminatorsExhaustive("op")({
      count: (step) =>
        step.count < model.approved[step.sku] + model.shipped[step.sku]
          ? "CountBelowCommitted"
          : "accepted",
      shipTo: () => "accepted",
      submit: (step) => expectedSubmit(model, step),
      approve: (step) => {
        const entry = model.requests.get(step.request);
        const status = statusOf(model, step.request);

        if (status === "approved") {
          return "accepted";
        }

        if (entry === undefined || status !== "pending") {
          return "RequestNotFound";
        }

        return model.available(entry.sku) > 0 ? "accepted" : "OutOfStock";
      },
      decline: (step) =>
        statusOf(model, step.request) === "pending" ||
        statusOf(model, step.request) === "approved"
          ? "accepted"
          : "RequestNotFound",
      ship: (step) => {
        const entry = model.requests.get(step.request);
        const status = statusOf(model, step.request);

        if (
          status === "approved" ||
          (status === "cancelled" && entry?.unitHeld === true)
        ) {
          return "accepted";
        }

        return status === "pending" ? "NotApproved" : "RequestNotFound";
      },
      release: (step) => {
        const entry = model.requests.get(step.request);

        return entry?.status === "cancelled" && entry.unitHeld
          ? "accepted"
          : "RequestNotFound";
      },
      withdraw: (step) =>
        model.requests.has(step.request) && step.right
          ? "accepted"
          : "RequestNotFound",
      advance: () => "accepted",
      drain: () => "accepted",
      read: (step) =>
        model.requests.get(step.request)?.contactKept === true
          ? "accepted"
          : "RequestNotFound",
    })
  );

const applyAccepted = (model: Model) =>
  Match.type<typeof Step.Type>().pipe(
    Match.discriminatorsExhaustive("op")({
      count: (step) => {
        model.counts[step.sku] = step.count;
      },
      shipTo: (step) => {
        model.shipTo = new Set(step.to);
      },
      submit: (step) => {
        if (!model.requests.has(step.request)) {
          const sharing = [...model.requests.values()].filter(
            (entry) =>
              entry.address === step.address &&
              (model.live(entry) === "pending" ||
                model.live(entry) === "approved")
          );

          for (const entry of sharing) {
            entry.addressHint = true;
          }

          model.requests.set(step.request, {
            sku: step.sku,
            email: step.email,
            address: step.address,
            source: step.source,
            receivedAt: model.now,
            status: "pending",
            unitHeld: false,
            contactKept: true,
            purgeAt: null,
            addressHint: sharing.length > 0,
          });
        }
      },
      approve: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined && model.live(entry) === "pending") {
          entry.status = "approved";
          entry.unitHeld = true;
          model.approved[entry.sku] += 1;
        }
      },
      decline: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          if (entry.status === "approved") {
            model.approved[entry.sku] -= 1;
          }

          entry.status = "declined";
          entry.unitHeld = false;
          entry.contactKept = false;
        }
      },
      ship: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          model.approved[entry.sku] -= 1;
          model.shipped[entry.sku] += 1;
          entry.status = "shipped";
          entry.unitHeld = false;
          entry.purgeAt = model.now + SHIPPED_RETENTION_DAYS * DAY_MILLIS;
        }
      },
      release: (step) => {
        const entry = model.requests.get(step.request);

        if (entry !== undefined) {
          model.approved[entry.sku] -= 1;
          entry.unitHeld = false;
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
        }

        if (status === "approved") {
          entry.status = "cancelled";
        }

        if (status === "expired") {
          entry.status = "expired";
        }

        entry.contactKept = false;
      },
      advance: () => {},
      drain: () => {
        model.settle();
      },
      read: () => {},
    })
  );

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

const commandFor = Match.type<typeof Step.Type>().pipe(
  Match.discriminatorsExhaustive("op")({
    count: (step) => new SetCount({ sku: skus[step.sku], count: step.count }),
    shipTo: (step) =>
      new SetShipTo({ countries: step.to.map((to) => Country.make(to)) }),
    submit: (step) =>
      new SubmitRequest({
        requestId: requestIdOf(step.request),
        sku: skus[step.sku],
        country: Country.make(step.place),
        emailKey: personKeyOf("e", step.email),
        addressKey: personKeyOf("a", step.address),
        sourceKey: personKeyOf("b", step.source),
        secretDigest: secretOf(step.request, true),
        contactDigest: contactDigestOf(step.request),
        kid: testKid,
      }),
    approve: (step) => new Approve({ requestId: requestIdOf(step.request) }),
    decline: (step) =>
      new Decline({ requestId: requestIdOf(step.request), reason: "other" }),
    ship: (step) => new MarkShipped({ requestId: requestIdOf(step.request) }),
    release: (step) =>
      new ReleaseUnit({ requestId: requestIdOf(step.request) }),
    withdraw: (step) =>
      new WithdrawRequest({
        requestId: requestIdOf(step.request),
        secretDigest: secretOf(step.request, step.right),
      }),
    advance: () => {},
    drain: () => {},
    read: (step) =>
      new RecordContactRead({ requestId: requestIdOf(step.request) }),
  })
);

const replayAgainstModel = (history: readonly (typeof Step.Type)[]) => {
  const { clock, control, rows, layer } = makeSwagWorld();
  const model = new Model();

  return Effect.gen(function* replayShelfHistory() {
    const shelves = yield* Shelf;
    const queue = yield* SwagQueue;
    const stock = yield* SwagStock;
    const statusReport = yield* SwagRequestStatus;

    for (const step of [...opening, ...history, { op: "drain" } as const]) {
      if (step.op === "advance") {
        clock.now += step.hours * hour;
        model.now += step.hours * hour;
      }

      const expected = expectedTag(model)(step);
      const command = commandFor(step);

      const actual =
        command === undefined
          ? "accepted"
          : yield* rejectionTag(shelves.send(SHELF, command));

      expect(actual).toBe(expected);

      if (expected === "accepted") {
        applyAccepted(model)(step);
      }

      if (step.op === "submit" && expected === "accepted") {
        writeEnvelope(
          rows,
          requestIdOf(step.request),
          `sealed-${step.request}`
        );
      }

      if (step.op === "drain") {
        yield* control.drain;
      }

      const state = yield* shelves.get(SHELF);

      for (const position of skuIndexes) {
        const sku = skus[position];
        const count = state.counts[sku] ?? 0;
        const approved = state.approved[sku] ?? 0;
        const shipped = state.shipped[sku] ?? 0;

        expect(approved + shipped).toBeLessThanOrEqual(count);
        expect({ count, approved, shipped }).toEqual({
          count: model.counts[position],
          approved: model.approved[position],
          shipped: model.shipped[position],
        });
      }

      for (const [request, entry] of model.requests) {
        const id = requestIdOf(request);
        const stored = state.requests[id];

        expect({
          status: stored?.status,
          unitHeld: stored?.unitHeld,
          contactKept: stored?.contactKept,
          addressHint: stored?.duplicateAddressHint,
        }).toEqual({
          status: entry.status,
          unitHeld: entry.unitHeld,
          contactKept: entry.contactKept,
          addressHint: entry.addressHint,
        });

        if (step.op === "drain") {
          expect(rows.envelopes.has(id)).toBe(entry.contactKept);
        }

        const report = yield* ask(statusReport, RequestStatusReport, {
          requestId: id,
          secretDigest: secretOf(request, true),
        });

        expect(report.status).toBe(model.live(entry));
      }

      const stocked = yield* ask(stock, StockReport, {});

      expect(stocked.shipTo).toEqual([...model.shipTo].toSorted());
      expect(
        Object.fromEntries(
          stocked.stock.map((line) => [line.sku, line.available])
        )
      ).toEqual(
        Object.fromEntries(
          SWAG_SKUS.map((sku) => {
            const position = skuIndexes.find(
              (candidate) => skus[candidate] === sku
            );

            return [
              sku,
              position === undefined
                ? 0
                : Math.max(0, model.available(position)),
            ];
          })
        )
      );

      const listed = yield* ask(queue, QueueReport, {
        statuses: allStatuses,
      });

      expect(
        Object.fromEntries(
          listed.requests.map((listing) => [listing.requestId, listing.status])
        )
      ).toEqual(
        Object.fromEntries(
          [...model.requests].map(([request, entry]) => [
            requestIdOf(request),
            model.live(entry),
          ])
        )
      );
      expect(Object.keys(state.requests).length).toBe(model.requests.size);
    }

    expect(control.failures).toEqual([]);
  }).pipe(
    asOperatorAndIntake,
    Effect.provide(
      Layer.mergeAll(SwagQueueLive, SwagRequestStatusLive, SwagStockLive).pipe(
        Layer.provideMerge(layer)
      )
    )
  );
};

it.effect.prop(
  "shelf histories never oversell, follow the request lifecycle, expire pending requests at 14 days whether or not the alarm has fired, keep an address only while it is needed, flag shared addresses, cap open requests per address, and report the stock the model expects",
  { history: Arbitrary.schema(History) },
  ({ history }) => replayAgainstModel(history),
  { arbitrary: { runs: 100 }, timeout: 30_000 }
);

const SourceVisit = Schema.Struct({
  email: index(3),
  address: index(2),
  sku: SkuIndex,
  after: Schema.Literals(["withdraw", "approve", "wait"]),
});

const SourceDay = Schema.Array(SourceVisit).check(
  Schema.isMinLength(4),
  Schema.isMaxLength(6)
);

const afterVisit = (request: number) =>
  Match.type<typeof SourceVisit.Type.after>().pipe(
    Match.when("withdraw", (): typeof Step.Type => ({
      op: "withdraw",
      request,
      right: true,
    })),
    Match.when("approve", (): typeof Step.Type => ({ op: "approve", request })),
    Match.when("wait", (): typeof Step.Type => ({ op: "advance", hours: 1 })),
    Match.exhaustive
  );

const sourceDaySteps = (
  day: typeof SourceDay.Type
): readonly (typeof Step.Type)[] =>
  day.flatMap((visit, request) => [
    {
      op: "submit" as const,
      request,
      email: visit.email,
      address: visit.address,
      source: 0,
      sku: visit.sku,
      place: "US" as const,
    },
    afterVisit(request)(visit.after),
  ]);

it.effect.prop(
  "within one day, a source's withdrawn requests leave its allowance for new ones",
  { day: Arbitrary.schema(SourceDay) },
  ({ day }) => replayAgainstModel(sourceDaySteps(day)),
  { arbitrary: { runs: 100 } }
);

const Lapse = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
  overHours: Schema.Literals([0, 1, 24]),
});

const submitFor = (request: number, email: number) =>
  new SubmitRequest({
    requestId: requestIdOf(request),
    sku: skus[0],
    country: Country.make("US"),
    emailKey: personKeyOf("e", email),
    addressKey: personKeyOf("a", request),
    sourceKey: personKeyOf("b", request),
    secretDigest: secretOf(request, true),
    contactDigest: contactDigestOf(request),
    kid: testKid,
  });

it.effect.prop(
  "a lapsed request frees its queue slot and its requester at 14 days, before its alarm fires",
  { lapse: Arbitrary.schema(Lapse) },
  ({ lapse }) => {
    const { clock, layer } = makeSwagWorld();

    const queued = Array.from(
      { length: 3 * lapse.count },
      (_, position) => position
    );

    const latecomer = queued.length;

    return Effect.gen(function* lapseBeforeTheAlarm() {
      const shelves = yield* Shelf;

      yield* shelves.send(
        SHELF,
        new SetShipTo({ countries: [Country.make("US")] })
      );
      yield* shelves.send(
        SHELF,
        new SetCount({ sku: skus[0], count: lapse.count })
      );

      for (const request of queued) {
        expect(
          yield* rejectionTag(shelves.send(SHELF, submitFor(request, request)))
        ).toBe("accepted");
      }

      expect(
        yield* rejectionTag(
          shelves.send(SHELF, submitFor(latecomer, latecomer))
        )
      ).toBe("OutOfStock");

      clock.now += (PENDING_DAYS * 24 + lapse.overHours) * hour;

      expect(
        yield* rejectionTag(shelves.send(SHELF, submitFor(latecomer, 0)))
      ).toBe("accepted");
    }).pipe(asOperatorAndIntake, Effect.provide(layer));
  },
  { arbitrary: { runs: 30 } }
);

const Race = Schema.Struct({
  count: index(5),
  requests: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
});

it.effect.prop(
  "concurrent approvals for one size spend exactly the free units",
  { race: Arbitrary.schema(Race) },
  ({ race }) => {
    const { layer } = makeSwagWorld();
    const { 1: sku } = skus;

    return Effect.gen(function* raceForTheLastLarge() {
      const shelves = yield* Shelf;

      yield* shelves.send(
        SHELF,
        new SetShipTo({ countries: [Country.make("US")] })
      );
      yield* shelves.send(SHELF, new SetCount({ sku, count: race.count }));

      const indexes = Array.from(
        { length: race.requests },
        (_, request) => request
      );

      // oxlint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      const submitted = yield* Effect.forEach(indexes, (request) =>
        rejectionTag(
          shelves.send(
            SHELF,
            new SubmitRequest({
              requestId: requestIdOf(request),
              sku,
              country: Country.make("US"),
              emailKey: personKeyOf("e", request),
              addressKey: personKeyOf("a", request),
              sourceKey: personKeyOf("b", request),
              secretDigest: secretOf(request, true),
              contactDigest: contactDigestOf(request),
              kid: testKid,
            })
          )
        ).pipe(Effect.map((outcome) => ({ outcome, request })))
      );

      const queued = submitted.filter(({ outcome }) => outcome === "accepted");

      expect(queued.length).toBe(
        race.count === 0 ? 0 : Math.min(race.requests, 3 * race.count)
      );

      // oxlint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      const approvals = yield* Effect.forEach(
        queued,
        ({ request }) =>
          rejectionTag(
            shelves.send(
              SHELF,
              new Approve({ requestId: requestIdOf(request) })
            )
          ),
        { concurrency: "unbounded" }
      );

      expect(approvals.filter((outcome) => outcome === "accepted").length).toBe(
        Math.min(race.count, queued.length)
      );
      expect(
        approvals
          .filter((outcome) => outcome !== "accepted")
          .every((outcome) => outcome === "OutOfStock")
      ).toBe(true);

      const state = yield* shelves.get(SHELF);

      expect(state.approved[sku] ?? 0).toBeLessThanOrEqual(race.count);
    }).pipe(asOperatorAndIntake, Effect.provide(layer));
  },
  { arbitrary: { runs: 60 } }
);
