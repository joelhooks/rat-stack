import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import {
  Clock,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";
import { TestClock } from "effect/testing";

import {
  makeMcpClient,
  serverLayer,
} from "../../capability/test/mcp-harness.js";
import { fakeNow, fakePost, makeFakeX } from "../src/fake.js";
import {
  XAudit,
  XSessions,
  xPacingLayer,
  xReadSurfaces,
} from "../src/index.js";
import type { XAuditRecord } from "../src/index.js";
import { XReader } from "../src/ports.js";
import { RecentSpanMillis } from "../src/reads.js";

const member = "fixture-member";

const allowed = { authorization: member };

const surfaceNames = [
  "x_post",
  "x_posts",
  "x_reception",
  "x_search",
  "x_thread",
  "x_trends",
  "x_user",
];

const since = fakeNow - RecentSpanMillis;

const sandbox = layerSubprocess().pipe(Layer.provide(NodeServices.layer));

const setup = (
  clock: Clock.Clock,
  fake = makeFakeX(),
  guestClass = "external",
  revokeDuringRead = false
) => {
  let live = true;
  const records: (typeof XAuditRecord.Type)[] = [];
  const spans: Tracer.NativeSpan[] = [];

  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  const runtime = Layer.mergeAll(
    fake.layer,
    Layer.succeed(Clock.Clock, clock),
    Layer.succeed(XAudit, {
      record: Effect.fnUntraced(function* record(
        entry: typeof XAuditRecord.Type
      ) {
        records.push(entry);

        return yield* Effect.void;
      }),
    }),
    Layer.succeed(XSessions, {
      find: Effect.fnUntraced(function* find(caller: string) {
        if (caller === member && live) {
          return Option.some({
            principalClass: "shitrat-session",
            principal: "fixture-principal",
          });
        }

        if (caller.startsWith("guest-")) {
          return Option.some({
            principalClass: guestClass,
            principal: "fixture-principal",
          });
        }

        return yield* Effect.succeedNone;
      }),
    })
  );

  const reader = XReader.of({
    ...fake.reader,
    post: Effect.fn("Fixture.provider.post")(function* providerPost(id) {
      const value = yield* fake.reader.post(id);

      if (revokeDuringRead) {
        live = false;
      }

      return value;
    }),
  });

  const services = Layer.merge(runtime, Layer.succeed(XReader, reader));

  const surfaces = xReadSurfaces(({ authorization }) =>
    Effect.succeed(authorization)
  );

  const app = surfaces
    .mcp(serverLayer)
    .pipe(
      Layer.provide(services),
      Layer.provide(Layer.succeed(Tracer.Tracer, tracer))
    );

  return { app, records, spans, tracer, services, surfaces };
};

it.effect.prop(
  "unregistered or non-fleet sessions see zero tools on both caller surfaces",
  {
    id: Schema.Int,
    tier: Schema.Literals([
      "unknown",
      "external",
      "observer",
      "fleet-unverified",
    ]),
  },
  ({ id, tier }) =>
    Effect.gen(function* fence() {
      const { app, surfaces, services, records } = setup(
        yield* Clock.Clock,
        undefined,
        tier
      );

      const headers = {
        authorization: tier === "unknown" ? `unknown-${id}` : `guest-${id}`,
      };

      const mcp = yield* makeMcpClient(app, () => headers);
      const tools = yield* mcp["tools/list"]({});

      const declarations = yield* surfaces.codeMode
        .declarations(headers)
        .pipe(Effect.provide(services));

      expect(tools.tools).toEqual([]);
      expect(declarations).toBeUndefined();
      expect(records).toEqual([]);
    }),
  { arbitrary: { runs: 16 } }
);

it.effect(
  "fleet members get the seven reads, and code mode cannot reuse a revoked MCP session",
  () =>
    Effect.gen(function* fleet() {
      const { app, surfaces, services, records } = setup(
        yield* Clock.Clock,
        undefined,
        undefined,
        true
      );

      const mcp = yield* makeMcpClient(app, () => allowed);
      const tools = yield* mcp["tools/list"]({});

      const declarations = yield* surfaces.codeMode
        .declarations(allowed)
        .pipe(Effect.provide(services));

      expect(tools.tools.map(({ name }) => name).toSorted()).toEqual(
        surfaceNames
      );

      for (const name of surfaceNames) {
        expect(declarations).toContain(name);
      }

      const result = yield* mcp["tools/call"]({
        name: "x_post",
        arguments: { id: "101" },
      });

      expect(JSON.stringify(result)).toContain("Unauthorized");
      expect(JSON.stringify(result)).not.toContain(fakePost.text);
      expect(records).toMatchObject([
        {
          caller: member,
          action: "x_post",
          outcome: "Unauthorized",
          resultCount: 0,
        },
      ]);

      const denied = yield* Effect.flip(
        surfaces.codeMode
          .execute(allowed, {
            code: "return await tools.x_post({ id: '101' });",
          })
          .pipe(Effect.provide(services))
      );

      expect(denied).toHaveProperty("_tag", "AuthorizationDenied");
      expect((yield* mcp["tools/list"]({})).tools).toEqual([]);
      expect(
        yield* surfaces.codeMode
          .declarations(allowed)
          .pipe(Effect.provide(services))
      ).toBeUndefined();
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "a session reassigned during discovery does not inherit the previous principal's tools",
  () =>
    Effect.gen(function* reassigned() {
      const { surfaces } = setup(yield* Clock.Clock);
      let lookups = 0;

      const sessions = XSessions.of({
        find: Effect.fnUntraced(function* find() {
          lookups += 1;

          return yield* Effect.succeedSome({
            principalClass: "shitrat-session",
            principal: lookups === 1 ? "first-principal" : "second-principal",
          });
        }),
      });

      const view = yield* surfaces.codeMode
        .declarations(allowed)
        .pipe(Effect.provideService(XSessions, sessions));

      expect(view).toBeUndefined();
    })
);

it.effect(
  "MCP and Code Mode reach the same trends lookup and share the caller budget",
  () =>
    Effect.gen(function* pacedTrends() {
      yield* TestClock.setTime(fakeNow);

      const { app, records, services, surfaces } = setup(yield* Clock.Clock);

      const pacing = yield* Layer.build(
        xPacingLayer({ perMinute: 1, perDay: 1, maxWaitMs: 0 })
      );

      const mcp = yield* makeMcpClient(
        app.pipe(Layer.provide(Layer.succeedContext(pacing))),
        () => allowed
      );

      const trends = yield* mcp["tools/call"]({
        name: "x_trends",
        arguments: { location: 123 },
      });

      expect(JSON.stringify(trends)).toContain('"Model trains"');

      const code = 'return await tools.x_trends({ location: "worldwide" });';

      const execution = yield* Effect.result(
        surfaces.codeMode
          .execute(allowed, { code })
          .pipe(Effect.provide(services), Effect.provideContext(pacing))
      );

      expect(JSON.stringify(execution)).toContain("RateLimited");
      expect(records.map(({ action, outcome }) => [action, outcome])).toEqual([
        ["x_trends", "ok"],
        ["x_trends", "RateLimited"],
      ]);
    }).pipe(Effect.provide(sandbox))
);

const recorded = (span: Tracer.NativeSpan) => ({
  name: span.name,
  attributes: [...span.attributes],
  exit: Predicate.isTagged(span.status, "Ended") ? span.status.exit : null,
});

it.effect.prop(
  "provider credentials do not reach MCP results, spans or audit records",
  {
    marker: Schema.Int.check(
      Schema.isBetween({ minimum: 10_000_000, maximum: 99_999_999 })
    ),
    kind: Schema.Literals(["text", "expanded URL", "summary"]),
  },
  ({ marker, kind }) =>
    Effect.gen(function* privateOutput() {
      yield* TestClock.setTime(fakeNow);

      const secret = `syntheticCanary${marker}`;

      const post =
        kind === "expanded URL"
          ? {
              ...fakePost,
              entities: {
                urls: [
                  {
                    expanded_url: `https://example.test/?access%5ftoken=${secret}`,
                  },
                ],
              },
            }
          : { ...fakePost, text: `Authorization: Bearer ${secret}` };

      const fake =
        kind === "summary"
          ? makeFakeX({ summary: `password=${secret}` })
          : makeFakeX({ posts: [post] });

      const { app, records, spans } = setup(yield* Clock.Clock, fake);
      const mcp = yield* makeMcpClient(app, () => allowed);

      const call =
        kind === "summary"
          ? { name: "x_thread", arguments: { id: "101", since } }
          : { name: "x_post", arguments: { id: "101" } };

      const output = yield* mcp["tools/call"](call);

      expect(JSON.stringify(output)).toContain("Unavailable");
      expect(
        JSON.stringify([output, records, spans.map(recorded)])
      ).not.toContain(secret);
      expect(records).toMatchObject([
        { action: call.name, outcome: "Unavailable", resultCount: 0 },
      ]);
    }),
  { arbitrary: { runs: 16 } }
);

it.effect(
  "429s and successful reads each give one content-free receipt and never impose a local quota",
  () =>
    Effect.gen(function* rateLimit() {
      yield* TestClock.setTime(fakeNow);

      const { app, services, surfaces, tracer, spans, records } = setup(
        yield* Clock.Clock
      );

      const mcp = yield* makeMcpClient(app, () => allowed);
      const query = "synthetic-rate-limit";

      const mcpResult = yield* mcp["tools/call"]({
        name: "x_search",
        arguments: { query, since },
      });

      expect(JSON.stringify(mcpResult)).toContain("RateLimited");
      expect(JSON.stringify(mcpResult)).toContain(String(fakeNow + 60_000));

      const code = 'return await tools.x_post({ id: "101" });';

      const codeResult = yield* surfaces.codeMode
        .execute(allowed, { code })
        .pipe(
          Effect.provide(services),
          Effect.withTracer(tracer),
          Effect.annotateSpans({ "inherited-content": fakePost.text })
        );

      expect(codeResult.result).toMatchObject({
        post: { id: "101", text: fakePost.text },
      });
      expect(records).toEqual([
        {
          caller: member,
          action: "x_search",
          time: fakeNow,
          outcome: "RateLimited",
          resultCount: 0,
        },
        {
          caller: member,
          action: "x_post",
          time: fakeNow,
          outcome: "ok",
          resultCount: 1,
        },
      ]);

      const audit = spans.map(recorded);

      expect(
        audit.map(({ name, attributes }) => ({ name, attributes }))
      ).toEqual([
        { name: "X.read.audit", attributes: [["outcome", "RateLimited"]] },
        { name: "X.read.audit", attributes: [["outcome", "ok"]] },
      ]);
      expect(audit[0]?.exit).toHaveProperty("_tag", "Failure");
      expect(JSON.stringify(audit)).not.toContain(query);
      expect(JSON.stringify(audit)).not.toContain(fakePost.text);
      expect(JSON.stringify(audit)).not.toContain(member);
    }).pipe(Effect.provide(sandbox))
);
