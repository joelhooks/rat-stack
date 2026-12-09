import { expect, it } from "@effect/vitest";
import { Effect, Layer, Predicate, Redacted, Schema } from "effect";
import type { JsonSchema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { IntakeTicket, PAGE_TICKET_SOURCE } from "../src/intake-ticket.js";
import { suggestionTicketSource } from "../src/suggest.js";
import {
  requestSwagContract,
  swagRequestContract,
} from "../src/swag-contracts.js";
import {
  addressHintKey,
  SWAG_ALREADY_REQUESTED,
  SWAG_BUSY,
  SWAG_NOT_SHIPPING_THERE,
  SWAG_OFFLINE,
  SWAG_OUT_OF_STOCK,
  SWAG_REQUEST_NOT_FOUND,
  SWAG_TICKET_REFUSED,
  personEmail,
  requestSwag,
  SWAG_REVIEW,
  swagAlreadyRequested,
  swagBusy,
  SwagDesk,
  SwagGate,
  swagNotShippingThere,
  swagOffline,
  swagOutOfStock,
  swagRequest,
  swagRequestNotFound,
  swagStock,
  swagTicketSource,
} from "../src/swag.js";
import type { PreparedSwagRequest } from "../src/swag.js";
import { fenceMessage } from "./fixtures/fence-message.js";

const Scenario = Schema.Struct({
  tickets: Schema.Boolean,
  desk: Schema.Boolean,
  gate: Schema.Literals(["allowed", "limited", "unavailable"]),
  ticket: Schema.Literals(["swag", "suggest", "page", "forged"]),
  outcome: Schema.Literals([
    "accepted",
    "SwagOutOfStock",
    "SwagNotShippingThere",
    "SwagAlreadyRequested",
    "SwagBusy",
    "SwagOffline",
    "defect",
  ]),
});

const failures = {
  SwagOutOfStock: swagOutOfStock,
  SwagNotShippingThere: swagNotShippingThere,
  SwagAlreadyRequested: swagAlreadyRequested,
  SwagBusy: swagBusy,
  SwagOffline: swagOffline,
} as const;

const input = (ticket: string) => ({
  item: "shirt" as const,
  size: "l" as const,
  email: Redacted.make("Canary.Person+swag@GoogleMail.com"),
  shipTo: {
    name: Redacted.make("Canary Name"),
    line1: Redacted.make("1 Canary Street"),
    city: Redacted.make("Canaryville"),
    postalCode: Redacted.make("97201-1234"),
    country: "US",
  },
  ticket,
});

const expectedOf = (scenario: typeof Scenario.Type) => {
  if (!scenario.tickets || !scenario.desk) {
    return "SwagOffline";
  }

  if (scenario.gate !== "allowed") {
    return scenario.gate === "limited" ? "SwagBusy" : "SwagOffline";
  }

  if (scenario.ticket !== "swag") {
    return "SwagTicketRefused";
  }

  return scenario.outcome === "defect" ? "SwagOffline" : scenario.outcome;
};

it.effect.prop(
  "requestSwag spends a ticket only on a working desk, takes only swag tickets, and turns any crash into SwagOffline",
  { scenario: Arbitrary.schema(Scenario) },
  ({ scenario }) =>
    Effect.gen(function* runRequestSwag() {
      const tickets = yield* Effect.provide(
        Effect.service(IntakeTicket),
        IntakeTicket.testLayer
      );

      const verified: string[] = [];
      const submitted: PreparedSwagRequest[] = [];

      const ticket =
        scenario.ticket === "forged"
          ? "forged"
          : yield* tickets.mint(
              {
                swag: swagTicketSource,
                suggest: suggestionTicketSource,
                page: PAGE_TICKET_SOURCE,
              }[scenario.ticket]
            );

      const desk = {
        available: scenario.desk,
        stock: () => Effect.die("unused"),
        bindingOf: (prepared: PreparedSwagRequest) =>
          Effect.succeed(`bound:${prepared.item}:${prepared.size}`),
        submit: (prepared: PreparedSwagRequest) => {
          submitted.push(prepared);

          if (scenario.outcome === "defect") {
            return Effect.die("desk crashed");
          }

          return scenario.outcome === "accepted"
            ? Effect.succeed({
                requestId: "swag_0123456789abcdef0123456789abcdef",
                secret: "c".repeat(64),
              })
            : Effect.fail(failures[scenario.outcome]());
        },
        status: () => Effect.die("unused"),
      };

      const watchedTickets = Layer.succeed(IntakeTicket, {
        ...tickets,
        verify: Effect.fn("IntakeTicket.verify")(
          (
            ...[value, id, expectation]: Parameters<
              IntakeTicket["Service"]["verify"]
            >
          ) =>
            Effect.sync(() => verified.push(id)).pipe(
              Effect.andThen(tickets.verify(value, id, expectation))
            )
        ),
      });

      const outcome = yield* requestSwag.handler(input(ticket)).pipe(
        Effect.provideService(SwagDesk, desk),
        Effect.provideService(SwagGate, {
          allow: () => Effect.succeed(scenario.gate),
        }),
        (effect) =>
          scenario.tickets ? Effect.provide(effect, watchedTickets) : effect,
        Effect.match({
          onFailure: (failure) => failure._tag,
          onSuccess: (receipt) => receipt,
        })
      );

      const expected = expectedOf(scenario);

      if (expected === "accepted") {
        expect(outcome).toEqual({
          requestId: "swag_0123456789abcdef0123456789abcdef",
          secret: "c".repeat(64),
          status: "pending",
          message: SWAG_REVIEW,
        });
      } else {
        expect(outcome).toBe(expected);
      }

      const reachedTicket =
        scenario.tickets && scenario.desk && scenario.gate === "allowed";

      expect(verified.length).toBe(reachedTicket ? 1 : 0);
      expect(submitted.length).toBe(
        reachedTicket && scenario.ticket === "swag" ? 1 : 0
      );

      for (const prepared of submitted) {
        expect(Redacted.value(prepared.person)).toBe("canaryperson@gmail.com");
        expect(JSON.stringify(prepared)).not.toContain("Canary");
      }
    }),
  { arbitrary: { runs: 200 } }
);

it.effect("swagRequest with the desk offline answers SwagOffline", () =>
  Effect.gen(function* offlineStatus() {
    const outcome = yield* Effect.flip(
      swagRequest.handler({
        requestId: "swag_0123456789abcdef0123456789abcdef",
        secret: Redacted.make("c".repeat(64)),
      })
    );

    expect(outcome._tag).toBe("SwagOffline");
  })
);

it.effect.prop(
  "without tickets, swagStock and swagRequest answer offline before touching an available desk",
  {
    tickets: Schema.Boolean,
    tool: Schema.Literals(["stock", "status"]),
  },
  ({ tickets, tool }) =>
    Effect.gen(function* ticketsGateEveryTool() {
      const reached: string[] = [];

      const desk = {
        available: true,
        stock: () =>
          Effect.sync(() => reached.push("stock")).pipe(
            Effect.as({ items: [], shipsTo: [] })
          ),
        bindingOf: () => Effect.die("unused"),
        submit: () => Effect.die("unused"),
        status: () =>
          Effect.sync(() => reached.push("status")).pipe(
            Effect.andThen(Effect.fail(swagRequestNotFound()))
          ),
      };

      const call =
        tool === "stock"
          ? swagStock.handler({}).pipe(Effect.asVoid)
          : swagRequest
              .handler({
                requestId: "swag_0123456789abcdef0123456789abcdef",
                secret: Redacted.make("c".repeat(64)),
              })
              .pipe(Effect.asVoid);

      const outcome = yield* call.pipe(
        Effect.provideService(SwagDesk, desk),
        Effect.provideService(SwagGate, {
          allow: () => Effect.succeed("allowed" as const),
        }),
        (effect) =>
          tickets ? Effect.provide(effect, IntakeTicket.testLayer) : effect,
        Effect.match({
          onFailure: (failure) => failure._tag,
          onSuccess: () => "ok",
        })
      );

      expect(reached).toEqual(tickets ? [tool] : []);
      expect(outcome === "SwagOffline").toBe(!tickets);
    })
);

const Local = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]{1,8}(?:\.[a-z0-9]{1,8}){0,2}$/u)
);

const Tag = Schema.String.check(Schema.isPattern(/^[a-z0-9]{0,6}$/u));

it.prop(
  "one person's email variants share a key, and distinct people keep distinct keys",
  {
    local: Arbitrary.schema(Local),
    other: Arbitrary.schema(Local),
    tag: Arbitrary.schema(Tag),
    upper: Schema.Boolean.pipe(Arbitrary.schema),
  },
  ({ local, other, tag, upper }) => {
    const shout = (value: string) => (upper ? value.toUpperCase() : value);
    const gmail = personEmail(`${local}@gmail.com`);

    expect(
      personEmail(shout(`${local.replaceAll(".", "")}+${tag}@googlemail.com`))
    ).toBe(gmail);
    expect(personEmail(` ${shout(`${local}+${tag}@example.com`)} `)).toBe(
      personEmail(`${local}@example.com`)
    );
    expect(personEmail(personEmail(`${local}@example.com`))).toBe(
      personEmail(`${local}@example.com`)
    );

    if (local !== other) {
      expect(personEmail(`${other}@example.com`)).not.toBe(
        personEmail(`${local}@example.com`)
      );
    }

    if (local.replaceAll(".", "") !== other.replaceAll(".", "")) {
      expect(personEmail(`${other}@gmail.com`)).not.toBe(gmail);
    }
  }
);

it("an address hint ignores case, punctuation, street-word spelling and a ZIP+4", () => {
  expect(
    addressHintKey({
      line1: "12 North Main Street.",
      city: "Portland",
      postalCode: "97201-1234",
      country: "US",
    })
  ).toBe(
    addressHintKey({
      line1: "12 n main st",
      city: "PORTLAND",
      postalCode: "97201",
      country: "US",
    })
  );
});

it("every swag refusal says what failed, why, and the next call", () => {
  for (const message of [
    SWAG_OFFLINE,
    SWAG_BUSY,
    SWAG_TICKET_REFUSED,
    SWAG_OUT_OF_STOCK,
    SWAG_NOT_SHIPPING_THERE,
    SWAG_ALREADY_REQUESTED,
    SWAG_REQUEST_NOT_FOUND,
  ]) {
    expect(fenceMessage(message)).toBeDefined();
  }
});

const undescribed = (node: JsonSchema.JsonSchema, path: string): string[] =>
  Predicate.hasProperty(node, "properties") &&
  Predicate.isObject(node.properties)
    ? Object.entries(node.properties).flatMap(([key, child]) =>
        Predicate.isObject(child)
          ? [
              ...(Predicate.hasProperty(child, "description")
                ? []
                : [`${path}.${key}`]),
              ...undescribed(child, `${path}.${key}`),
            ]
          : [`${path}.${key}`]
      )
    : [];

it("describes every field an agent fills in, sealed ones included", () => {
  for (const contract of [requestSwagContract, swagRequestContract]) {
    const { schema } = Schema.toJsonSchemaDocument(contract.input);

    expect(undescribed(schema, contract.name)).toEqual([]);
  }
});
