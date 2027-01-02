import { expect } from "@effect/vitest";
import { decodeColdExport } from "@rat-stack/decision-domain/cold-export";
import { PersonTap } from "@rat-stack/decision-domain/values";
import { Effect } from "effect";

import DecisionWorker from "../src/decision-worker.ts";
import {
  bootDecisions,
  configured,
  nameOf,
  openSocket,
  recordOf,
  workerd,
} from "./boot.ts";
import { as, openCard, sideChatRef, tokens } from "./harness.ts";

const provenance = PersonTap.make({
  surface: "side-chat",
  receiptId: "receipt",
  saidInChat: {
    threadId: sideChatRef.threadId,
    messageId: "message",
    delegated: false,
  },
});

workerd("chat-edits").provider(
  "a guarded withdrawal delivers its note before deletion even across a reconnect",
  (stack) =>
    Effect.gen(function* withdrawal() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors at this boundary.
      const deploy = stack.deploy(DecisionWorker).pipe(Effect.orDie);

      const settings = {
        DECISION_PERSON_ACTION_TOKEN: tokens.personAction,
        DECISION_SWITCHBOARD_TOKEN: tokens.switchboard,
        DECISION_SIDE_CHAT_EDITS: "true",
        DECISION_SIDE_CHAT_CLOSE: "true",
        DECISION_SIDE_CHAT_TIE: "true",
      };

      const { send, sockets } = yield* bootDecisions(
        deploy.pipe(configured(settings))
      );

      expect((yield* send("/person/capabilities", as.person)).text).toContain(
        '"sideChatEdits":true,"sideChatClose":true'
      );
      const target = "card-1";
      const browser = yield* openSocket(`${sockets}/ws?since=0`, as.person);
      yield* browser.next;
      expect(
        (yield* send(
          "/switchboard/OpenDecision",
          as.switchboard,
          openCard(target, { sideChatRef: undefined })
        )).status
      ).toBe(200);
      const card = yield* recordOf(yield* browser.next);
      const body = "Cancel this request.";

      const edit = {
        target,
        input: {
          provenance,
          tieSideChat: sideChatRef,
          note: body,
          cardRevision: card.cardRevision,
          contentDigest: card.contentDigest,
          contentChangedAt: card.contentChangedAt,
          patch: { title: "Changed" },
        },
      };

      expect(
        (yield* send("/person/EditDecision", as.person, edit)).text
      ).toContain("Guarded cards");
      const path = "/person/NoteDecision";

      const close = {
        target,
        input: {
          body,
          cardRevision: card.cardRevision,
          contentChangedAt: card.contentChangedAt,
          close: true,
          tieSideChat: sideChatRef,
          idempotencyKey: "close",
          provenance,
        },
      };

      const missingTime = yield* send(path, as.person, {
        target,
        input: { ...close.input, contentChangedAt: undefined },
      });

      expect(missingTime.status, missingTime.text).toBe(409);
      expect(missingTime.text).toContain("SubmissionConflict");
      const result = yield* send(path, as.person, close);
      expect(result.status, result.text).toBe(200);
      const frame = yield* browser.next;
      expect(nameOf(frame)).toEqual(["DecisionAnnotated", 2, 1]);
      const noted = yield* recordOf(frame);
      expect(noted.personNotes?.[0]).toMatchObject({
        body,
        withdrawn: true,
        withdrawalNotice:
          "Closed without approval. Nothing may be sent, paid or signed.",
      });
      expect(noted.ownerDesk).toBe("press");
      expect(noted.answer).toBeUndefined();

      const rejoined = yield* openSocket(
        `${sockets}/ws?since=${frame.cursor}`,
        as.person
      );

      const deletion = yield* rejoined.next;
      expect(nameOf(deletion)).toEqual(["DecisionClosed", 3, 0]);
      expect(deletion).toMatchObject({ deletedId: target });
      expect(yield* browser.next).toEqual(deletion);
      expect((yield* send(path, as.person, close)).text).toBe(result.text);

      const exported = yield* decodeColdExport(
        (yield* send("/export", as.switchboard)).text
      );

      expect(exported.cursor).toBe(3);
      expect(exported.cards[0]?.closing).toMatchObject({
        withdrawn: true,
        reason: "covered",
        quote: body,
      });
      expect(exported.cards[0]?.receipts).toEqual([]);
      const next = "card-2";
      expect(
        (yield* send(
          "/switchboard/OpenDecision",
          as.switchboard,
          openCard(next, {
            guard: undefined,
            need: "decision",
            sideChatRef: undefined,
          })
        )).status
      ).toBe(200);
      const fresh = yield* recordOf(yield* browser.next);

      const input = {
        ...edit.input,
        contentDigest: fresh.contentDigest,
        contentChangedAt: fresh.contentChangedAt,
      };

      for (const choices of [
        [...fresh.choices, { value: "extra", label: "Added" }],
        [{ ...fresh.choices[0], label: "Changed" }, ...fresh.choices.slice(1)],
      ]) {
        const refused = yield* send("/person/EditDecision", as.person, {
          target: next,
          input: { ...input, patch: { title: "Changed", choices } },
        });

        expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
      }

      const readExport = Effect.fnUntraced(function* readExport() {
        return yield* decodeColdExport(
          (yield* send("/export", as.switchboard)).text
        );
      });

      const snapshot = yield* readExport();

      const seen = yield* Effect.fromNullishOr(
        snapshot.cards.find(({ id }) => id === next)
      );

      const personEditsSeen = seen.personEdits?.length ?? 0;

      const accepted = yield* send("/person/EditDecision", as.person, {
        target: next,
        input,
      });

      expect(accepted.status, accepted.text).toBe(200);
      const edited = yield* recordOf(yield* browser.next);
      expect(edited.personEdits?.[0]?.note).toBe(body);
      expect(edited.sideChatRef).toEqual(sideChatRef);
      const afterEdit = yield* readExport();
      const triage = "/switchboard/TriageDecision";
      const bucket = edited.bucket === "urgent" ? "waiting" : "urgent";

      for (const patch of [
        { bucket },
        { bucket, title: seen.title },
        { why: "Different context" },
      ]) {
        const refused = yield* send(triage, as.switchboard, {
          target: next,
          input: { patch, personEditsSeen },
        });

        expect(refused.status, refused.text).toBe(409);
        expect(refused.text).toContain("SubmissionConflict");
        expect(refused.text).toContain(edited.title);
      }

      const unchanged = yield* readExport();
      expect(unchanged.cursor).toBe(afterEdit.cursor);
      expect(unchanged.cards).toEqual(afterEdit.cards);

      const moved = yield* send(triage, as.switchboard, {
        target: next,
        input: {
          patch: { bucket },
          personEditsSeen: edited.personEdits?.length,
        },
      });

      expect(moved.status, moved.text).toBe(200);
      const placed = yield* recordOf(yield* browser.next);
      expect(placed).toMatchObject({ bucket, title: edited.title });

      const restored = yield* send("/person/TakeBackEdit", as.person, {
        target: next,
        input: {
          cardRevision: placed.cardRevision,
          contentDigest: placed.contentDigest,
          contentChangedAt: placed.contentChangedAt,
          provenance: PersonTap.make({
            surface: "side-chat",
            receiptId: "restore",
            saidInChat: {
              threadId: sideChatRef.threadId,
              messageId: "restore",
              delegated: false,
            },
          }),
          note: "Put it back",
          editMessageId: "message",
        },
      });

      expect(restored.status, restored.text).toBe(200);
      const takenBack = yield* recordOf(yield* browser.next);
      expect(takenBack).toMatchObject({ bucket, title: seen.title });
      expect(takenBack.personEdits?.[1]?.takesBack).toBe("message");
      const saved = yield* readExport();
      expect(saved.version).toBe(1);
      expect(saved.cards.find(({ id }) => id === next)).toEqual(takenBack);

      const held = yield* send(triage, as.switchboard, {
        target: next,
        input: { patch: { title: "Overwrite" }, personEditsSeen: 1 },
      });

      expect(held.status, held.text).toBe(409);

      const legacy = yield* send(triage, as.switchboard, {
        target: next,
        input: { patch: { why: "New context" } },
      });

      expect(legacy.status, legacy.text).toBe(200);
      const last = yield* recordOf(yield* browser.next);
      expect(last.why).toBe("New context");

      const off = yield* bootDecisions(
        deploy.pipe(
          configured({ ...settings, DECISION_SIDE_CHAT_TIE: "false" })
        )
      );

      expect((yield* off.send(path, as.person, close)).text).toBe(result.text);

      const retry = yield* off.send("/person/EditDecision", as.person, {
        target: next,
        input,
      });

      expect(retry.status, retry.text).toBe(200);
      expect(retry.text).toContain(last.why);

      const unbound = "card-3";

      const opened = yield* off.send(
        "/switchboard/OpenDecision",
        as.switchboard,
        openCard(unbound, {
          need: "decision",
          guard: undefined,
          sideChatRef: undefined,
        })
      );

      expect(opened.status, opened.text).toBe(200);

      const before = yield* decodeColdExport(
        (yield* off.send("/export", as.switchboard)).text
      );

      const candidate = yield* Effect.fromNullishOr(
        before.cards.find(({ id }) => id === unbound)
      );

      const seenNow = {
        cardRevision: candidate.cardRevision,
        contentChangedAt: candidate.contentChangedAt,
        contentDigest: candidate.contentDigest,
      };

      const refusedEdit = yield* off.send("/person/EditDecision", as.person, {
        target: unbound,
        input: { ...input, ...seenNow },
      });

      expect(refusedEdit.text).toContain("Chat ties are off");

      const refusedClose = yield* off.send(path, as.person, {
        target: unbound,
        input: {
          ...close.input,
          cardRevision: candidate.cardRevision,
          contentChangedAt: candidate.contentChangedAt,
        },
      });

      expect(refusedClose.text).toContain("Chat ties are off");

      const after = yield* decodeColdExport(
        (yield* off.send("/export", as.switchboard)).text
      );

      expect(after.cards).toEqual(before.cards);
      expect(after.cursor).toBe(before.cursor);
    })
);
