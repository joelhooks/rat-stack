import { make } from "@alchemy.run/domain/InMemory";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { arm, mailwatchModel, tickWatch } from "@rat-stack/mailwatch";
import type { DeliveryRequest } from "@rat-stack/mailwatch";
import { fakeDelivery } from "@rat-stack/mailwatch/testing";
import { Effect, Layer } from "effect";
import * as TestClock from "effect/testing/TestClock";

import { gmailMirrorSources } from "../src/index.ts";
import { makeMirror } from "./fixture.ts";

const account = "inbox@example.test";

const sender = "billing@example.test";

const day = 86_400_000;

const watch = {
  id: "billing",
  owner: "sample/desk",
  senders: [sender, "@vendor.test"],
  sources: [account],
  replyWithinMs: day,
};

const now = 20_000 * day;

it.effect(
  "through the cartridge, late arrivals fire once, domains match, blank senders and our own mail never fire",
  () =>
    Effect.gen(function* throughCartridge() {
      const mirror = yield* makeMirror([account]);
      const requests: (typeof DeliveryRequest.Type)[] = [];

      const delivery = fakeDelivery((request) =>
        Effect.sync(() => {
          requests.push(request);

          return { id: `receipt-${requests.length}` };
        })
      );

      yield* Effect.gen(function* lateArrival() {
        yield* TestClock.setTime(now);
        mirror.add(account, {
          id: "known",
          date: now - 3_600_000,
          from: `Billing <${sender}>`,
        });
        mirror.fresh(account, now);
        yield* arm(watch);

        mirror.add(account, {
          id: "late",
          thread: "t-late",
          date: now - 365 * day,
          from: `"Billing" <BILLING@example.test>`,
        });
        mirror.add(account, {
          id: "answered",
          thread: "t-answered",
          date: now - 300 * day,
          from: sender,
        });
        mirror.add(account, {
          id: "our-reply",
          thread: "t-answered",
          date: now - 300 * day + 3_600_000,
          from: account,
          labels: "SENT TRASH",
        });
        mirror.add(account, {
          id: "self",
          date: now,
          from: sender,
          labels: "SENT INBOX",
        });
        mirror.add(account, {
          id: "draft",
          date: now,
          from: sender,
          labels: "DRAFT",
        });
        mirror.add(account, {
          id: "vendor",
          thread: "t-vendor",
          date: now,
          from: "Alerts <ALERTS@Vendor.Test>",
        });
        mirror.add(account, {
          id: "no-sender",
          thread: "t-no-sender",
          date: now,
          from: "Mailer Daemon",
        });
        mirror.add(account, {
          id: "stranger",
          date: now,
          from: "someone@example.test",
        });
        mirror.fresh(account, now + 60_000);
        yield* TestClock.setTime(now + 60_000);

        yield* tickWatch(watch.id, account);
        expect(requests.map(({ fireId }) => fireId)).toEqual([
          JSON.stringify(["billing", "Inbound", "late"]),
          JSON.stringify(["billing", "Inbound", "answered"]),
          JSON.stringify(["billing", "Inbound", "vendor"]),
          JSON.stringify(["billing", "Unanswered", "late"]),
        ]);
        expect(new Set(requests.map(({ to }) => to))).toEqual(
          new Set([watch.owner])
        );

        mirror.relabel(account, "late", "INBOX IMPORTANT");
        mirror.relabel(account, "known", "INBOX STARRED");
        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);
        expect(requests).toHaveLength(4);

        mirror.add(account, {
          id: "after-blank",
          thread: "t-after-blank",
          date: now + 60_000,
          from: sender,
        });
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ fireId }) => fireId).at(-1)).toBe(
          JSON.stringify(["billing", "Inbound", "after-blank"])
        );
        expect(requests).toHaveLength(5);
      }).pipe(
        Effect.provide(
          mailwatchModel.pipe(Layer.provide(make({ manual: true }).layer))
        ),
        Effect.provide([
          gmailMirrorSources({ root: mirror.root, accounts: [account] }),
          delivery,
        ])
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
