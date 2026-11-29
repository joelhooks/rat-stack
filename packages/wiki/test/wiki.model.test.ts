import { Story } from "@alchemy.run/domain/Story";
import { expect, it } from "@effect/vitest";
import { Effect, Match, Option, Result, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  CommitBatch,
  RollbackToRevision,
  ValidateBatch,
} from "../src/Wiki/batch.ts";
import type { WikiRevisionPublished } from "../src/Wiki/batch.ts";
import { WikiIndexStore } from "../src/Wiki/Index/WikiIndexStore.ts";
import { wikiIndexMemory } from "../src/Wiki/Index/WikiMemory.ts";
import { Operator } from "../src/Wiki/Operator.context.ts";
import { Wiki } from "../src/Wiki/Wiki.aggregate.ts";
import { WikiModel } from "../src/Wiki/Wiki.model.ts";
import { WikiHistory } from "../src/Wiki/WikiHistory.view.ts";
import { DeletePage } from "../src/Wiki/WikiValues.ts";
import type { WikiSource } from "../src/Wiki/WikiValues.ts";
import {
  actor,
  handlers,
  site,
  upsert,
  wiki,
  world,
} from "./wiki-test-world.ts";

const actions = Arbitrary.schema(
  Schema.Array(
    Schema.Struct({
      action: Schema.Literals([
        "pair",
        "invalid-pair",
        "source",
        "link",
        "unlink",
        "delete",
        "validate",
        "restore",
        "stale",
      ]),
      salt: Schema.Natural.check(Schema.isLessThan(1000)),
    })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(18))
);

const rebuild = Story.make(WikiModel, { layer: handlers });

const sourceRoute = "/wiki/source";

const callerRoute = "/wiki/caller";

const link = "Read the [claim](/wiki/source#claim).";

const authored = ({ sourcePath, text }: typeof WikiSource.Type) => ({
  sourcePath,
  text,
});

type ModelPages = Readonly<Record<string, typeof WikiSource.Type>>;

const batchPlan = (
  action:
    | "pair"
    | "invalid-pair"
    | "source"
    | "link"
    | "unlink"
    | "delete"
    | "validate"
    | "stale",
  salt: number,
  before: ModelPages
) =>
  Match.value(action).pipe(
    Match.when("pair", () => {
      const claim = upsert("source", `Claim version ${salt}. {#claim}`);
      const caller = upsert("caller", link);

      return {
        changes: [caller, claim],
        after: {
          ...before,
          [sourceRoute]: authored(claim),
          [callerRoute]: authored(caller),
        },
        rejection: null,
      };
    }),
    Match.when("invalid-pair", () => ({
      changes: [
        upsert("source", `Claim version ${salt}. {#claim}`),
        upsert("caller", "Unserved [route](/wiki/missing)."),
      ],
      after: before,
      rejection: "WikiValidationRejected",
    })),
    Match.when("source", () => {
      const page = upsert("source", `Claim version ${salt}. {#claim}`);

      return {
        changes: [page],
        after: { ...before, [sourceRoute]: authored(page) },
        rejection: null,
      };
    }),
    Match.when("delete", () => {
      const { [sourceRoute]: removed, ...after } = before;
      const changes = [DeletePage.make({ route: sourceRoute })];

      if (removed === undefined) {
        return { changes, after, rejection: "PageOrRevisionNotFound" };
      }

      const staysLinked =
        before[callerRoute]?.text.includes(sourceRoute) === true;

      return {
        changes,
        after,
        rejection: staysLinked ? "WikiValidationRejected" : null,
      };
    }),
    Match.orElse((remaining) => {
      const page = upsert(
        "caller",
        remaining === "unlink" ? `Unlinked version ${salt}.` : link
      );

      const missing =
        remaining !== "unlink" && !Object.hasOwn(before, sourceRoute);

      const plan = {
        changes: [page],
        after: { ...before, [callerRoute]: authored(page) },
      };

      if (remaining === "stale") {
        return { ...plan, rejection: "RevisionConflict" };
      }

      return { ...plan, rejection: missing ? "WikiValidationRejected" : null };
    })
  );

it.effect.prop(
  "command histories match the independent model and rebuild from the event stream",
  { actions },
  ({ actions: steps }) => {
    const { layer, control } = world();

    return Effect.gen(function* checkHistoryModel() {
      const commands = yield* Wiki;
      const histories = yield* WikiHistory;
      const index = yield* WikiIndexStore;
      const reference: ModelPages[] = [{}];
      const events: WikiRevisionPublished[] = [];
      let before: ModelPages = {};

      const witness = [
        { action: "pair", salt: 0 },
        { action: "invalid-pair", salt: 1 },
        { action: "delete", salt: 0 },
        { action: "restore", salt: 0 },
        { action: "restore", salt: 1 },
      ] as const;

      for (const { action, salt } of [...witness, ...steps]) {
        const expectedHeadRevision = reference.length - 1;
        const check = action === "validate";
        let after = before;
        let rejection: string | null = null;
        let outcome;

        if (action === "restore") {
          const revision = salt % reference.length;
          after = reference[revision] ?? {};
          outcome = yield* Effect.result(
            commands.send(
              site,
              new RollbackToRevision({ expectedHeadRevision, revision })
            )
          );
        } else {
          const plan = batchPlan(action, salt, before);
          ({ after, rejection } = plan);

          const input = {
            expectedHeadRevision:
              action === "stale"
                ? expectedHeadRevision + 1
                : expectedHeadRevision,
            changes: plan.changes,
          };

          outcome = yield* Effect.result(
            commands.send(
              site,
              check ? new ValidateBatch(input) : new CommitBatch(input)
            )
          );
        }

        if (Result.isFailure(outcome)) {
          expect(outcome.failure._tag).toBe(rejection);
        } else if (check) {
          expect(rejection).toBeNull();
          expect(outcome.success.events).toEqual([]);
          expect(outcome.success.reply).toEqual({
            headRevision: expectedHeadRevision,
          });
        } else {
          expect(rejection).toBeNull();
          expect(outcome.success.events).toHaveLength(1);
          before = after;
          reference.push(after);
          events.push(...outcome.success.events);
        }

        yield* control.drain;
        expect(control.failures).toEqual([]);
        const state = yield* commands.get(site);
        expect(state.head.pages).toEqual(before);
        expect(state.history.map(({ revision }) => revision)).toEqual(
          Array.from(
            { length: reference.length - 1 },
            (_, offset) => offset + 1
          )
        );
        expect(state.head.revision).toBe(reference.length - 1);

        const projected = yield* index.get(site);
        expect(projected?.head.pages ?? {}).toEqual(before);

        const callerLinks =
          before[callerRoute]?.text.includes(sourceRoute) === true;

        if (callerLinks) {
          expect(before[sourceRoute]?.text).toContain("{#claim}");
        }

        expect(
          projected?.backlinks.get(sourceRoute)?.has(callerRoute) ?? false
        ).toBe(callerLinks);

        for (const event of events) {
          yield* index.record(site, event);
        }

        expect(yield* index.get(site)).toEqual(projected);
      }

      const live = yield* index.get(site);

      yield* Effect.gen(function* replayFreshIndex() {
        const fresh = yield* WikiIndexStore;

        expect(yield* fresh.get(site)).toBeUndefined();

        for (const event of events) {
          yield* fresh.record(site, event);
        }

        expect(yield* fresh.get(site)).toEqual(live);
      }).pipe(Effect.provide(wikiIndexMemory()));

      if (events.length > 0) {
        const persisted = Option.getOrThrow(yield* histories.get(wiki));
        expect(persisted.revisions.map(({ revision }) => revision)).toEqual(
          reference.slice(1).map((_, offset) => offset + 1)
        );
        yield* rebuild(
          Story.provide(Operator, actor),
          Story.given(wiki, ...events),
          Story.view(WikiHistory, wiki, persisted)
        );
      }
    }).pipe(Effect.provideService(Operator, actor), Effect.provide(layer));
  },
  { arbitrary: { runs: 50 } }
);
