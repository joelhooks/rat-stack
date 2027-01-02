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
import { as, openCard, tokens } from "./harness.ts";

const note = {
  target: "card-1",
  input: {
    body: "  Check the list.\nDon't send.  ",
    cardRevision: 0,
    idempotencyKey: "request-1",
    provenance: PersonTap.make({ receiptId: "tap-1", surface: "phone" }),
  },
};

workerd("notes").provider(
  "a note survives a Worker restart without a second event",
  (stack) =>
    Effect.gen(function* personNotes() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this runtime boundary closes them with orDie.
      const deploy = stack.deploy(DecisionWorker).pipe(Effect.orDie);

      const settings = {
        DECISION_PERSON_ACTION_TOKEN: tokens.personAction,
        DECISION_SWITCHBOARD_TOKEN: tokens.switchboard,
        DECISION_DESK_TOKENS: `press:${tokens.press},studio:${tokens.studio}`,
      };

      const { send, sockets } = yield* bootDecisions(
        deploy.pipe(
          configured({
            ...settings,
            DECISION_SIDE_CHAT_EDITS: "true",
            DECISION_SIDE_CHAT_CLOSE: "TRUE",
            DECISION_SIDE_CHAT_TIE: "TRUE",
          })
        )
      );

      const capabilities = "/person/capabilities";
      expect((yield* send(capabilities, as.person)).text).toBe(
        '{"personNotes":false,"sideChatAnswers":false,"sideChatEdits":true,"sideChatClose":false,"sideChatTie":false}'
      );
      expect((yield* send(capabilities, as.press)).status).toBe(403);
      const browser = yield* openSocket(`${sockets}/ws?since=0`, as.person);
      yield* browser.next;
      expect(
        (yield* send(
          "/switchboard/OpenDecision",
          as.switchboard,
          openCard(note.target)
        )).status
      ).toBe(200);
      expect(
        (yield* recordOf(yield* browser.next)).personNotes
      ).toBeUndefined();
      const path = "/person/NoteDecision";
      const first = yield* send(path, as.person, note);
      expect(first.status, first.text).toBe(200);
      const asleep = yield* browser.next;
      expect(nameOf(asleep)).toEqual(["DecisionSnoozed", 2, 0]);
      const frame = yield* browser.next;
      expect(nameOf(frame)).toEqual(["DecisionAnnotated", 3, 0]);
      const card = yield* recordOf(frame);
      const saved = yield* Effect.fromNullishOr(card.personNotes?.[0]);
      expect(saved.body).toBe(note.input.body);
      expect(card.withDesk).toEqual({
        noteId: saved.noteId,
        until: saved.at + 86_400_000,
      });
      expect(card.answer).toBeUndefined();
      expect(card.receipts).toEqual([]);

      const list = yield* send("/person/ListInbox", as.person, {
        input: { view: "snoozed" },
      });

      expect(list.text).toContain(saved.noteId);

      const restarted = yield* bootDecisions(
        deploy.pipe(
          configured({
            ...settings,
            DECISION_PERSON_NOTES: "true",
            DECISION_SIDE_CHAT_CLOSE: "true",
          })
        )
      );

      expect((yield* restarted.send(capabilities, as.person)).text).toBe(
        '{"personNotes":true,"sideChatAnswers":false,"sideChatEdits":false,"sideChatClose":true,"sideChatTie":false}'
      );
      const retry = yield* restarted.send(path, as.person, note);
      expect(retry.status, retry.text).toBe(200);
      expect(retry.text).toBe(first.text);

      const copy = yield* decodeColdExport(
        (yield* restarted.send("/export", as.switchboard)).text
      );

      expect(copy.cursor).toBe(3);
      expect(copy.cards[0]?.personNotes).toEqual([saved]);
      expect(
        (yield* restarted.send("/desk/ListInbox", as.press, {
          input: { view: "snoozed" },
        })).text
      ).toContain(saved.noteId);
      expect(
        (yield* restarted.send("/desk/ListInbox", as.studio, {
          input: { view: "snoozed" },
        })).text
      ).not.toContain(saved.noteId);
    }).pipe(Effect.scoped)
);
