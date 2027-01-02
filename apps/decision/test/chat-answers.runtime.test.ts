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

workerd("chat-answers").provider(
  "a used message cannot answer again after undo and a saved retry survives a disabled restart",
  (stack) =>
    Effect.gen(function* chat() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors at this boundary.
      const deploy = stack.deploy(DecisionWorker).pipe(Effect.orDie);

      const settings = {
        DECISION_PERSON_ACTION_TOKEN: tokens.personAction,
        DECISION_SWITCHBOARD_TOKEN: tokens.switchboard,
      };

      const target = "card-1";

      const enabled = deploy.pipe(
        configured({
          ...settings,
          DECISION_SIDE_CHAT_ANSWERS: "true",
          DECISION_SIDE_CHAT_TIE: "true",
        })
      );

      const { send, sockets } = yield* bootDecisions(enabled);
      expect((yield* send("/person/capabilities", as.person)).text).toContain(
        '"sideChatAnswers":true'
      );
      expect((yield* send("/person/capabilities", as.person)).text).toContain(
        '"sideChatTie":true'
      );
      expect(
        (yield* send(
          "/switchboard/OpenDecision",
          as.switchboard,
          openCard(target, {
            sideChatRef: undefined,
            need: "decision",
            guard: undefined,
            reversible: { value: true, why: "Restorable" },
          })
        )).status
      ).toBe(200);

      const copy = yield* decodeColdExport(
        (yield* send("/export", as.switchboard)).text
      );

      const card = yield* Effect.fromNullishOr(copy.cards[0]);

      const input = {
        tieSideChat: sideChatRef,
        cardRevision: card.cardRevision,
        contentDigest: card.contentDigest,
        values: { choice: "decline" },
        submissionKey: "chat-1",
        note: "pick for me",
        provenance: PersonTap.make({
          surface: "side-chat",
          receiptId: "receipt-1",
          saidInChat: {
            threadId: sideChatRef.threadId,
            messageId: "message-1",
            delegated: true,
          },
        }),
      };

      const path = "/person/SubmitDecision";
      expect(card.sideChatRef).toBeUndefined();

      const untied = yield* send(path, as.person, {
        target,
        input: { ...input, tieSideChat: undefined },
      });

      expect(untied.text).toContain("Incomplete");
      const first = yield* send(path, as.person, { target, input });
      expect(first.status, first.text).toBe(200);

      const resumed = yield* openSocket(
        `${sockets}/ws?since=${copy.cursor}`,
        as.person
      );

      const frame = yield* resumed.next;
      expect(nameOf(frame)).toEqual(["DecisionAnswered", copy.cursor + 1, 0]);
      expect((yield* recordOf(frame)).sideChatRef).toEqual(sideChatRef);

      const undo = yield* send("/person/UndoDecision", as.person, {
        target,
        input: { submissionKey: input.submissionKey },
      });

      expect(undo.status, undo.text).toBe(200);
      expect(nameOf(yield* resumed.next)).toEqual([
        "DecisionUndone",
        copy.cursor + 2,
        1,
      ]);

      const reopened = yield* decodeColdExport(
        (yield* send("/export", as.switchboard)).text
      );

      const latest = yield* Effect.fromNullishOr(reopened.cards[0]);

      const replay = yield* send(path, as.person, {
        target,
        input: {
          ...input,
          submissionKey: "chat-2",
          cardRevision: latest.cardRevision,
        },
      });

      expect(replay.text).toContain("SubmissionConflict");
      const saved = yield* send(path, as.person, { target, input });
      expect(saved.status, saved.text).toBe(200);
      expect(saved.text).toBe(undo.text);

      const off = yield* bootDecisions(
        deploy.pipe(configured({ ...settings, DECISION_SIDE_CHAT_TIE: "true" }))
      );

      expect((yield* off.send(path, as.person, { target, input })).text).toBe(
        saved.text
      );
      expect(
        (yield* off.send(path, as.person, {
          target,
          input: { ...input, submissionKey: "another" },
        })).text
      ).toContain("Chat answers are off");

      const disabled = yield* bootDecisions(
        deploy.pipe(
          configured({
            ...settings,
            DECISION_SIDE_CHAT_ANSWERS: "true",
            DECISION_SIDE_CHAT_TIE: "false",
          })
        )
      );

      expect(
        (yield* disabled.send("/person/capabilities", as.person)).text
      ).toContain('"sideChatTie":false');
      expect(
        (yield* disabled.send(path, as.person, { target, input })).text
      ).toBe(saved.text);

      const fresh = {
        ...input,
        submissionKey: "another",
        cardRevision: latest.cardRevision,
        provenance: PersonTap.make({
          surface: "side-chat",
          receiptId: "receipt-2",
          saidInChat: {
            threadId: sideChatRef.threadId,
            messageId: "message-2",
            delegated: false,
          },
        }),
      };

      expect(
        (yield* disabled.send(path, as.person, { target, input: fresh })).text
      ).toContain("Chat ties are off");

      const unchanged = yield* decodeColdExport(
        (yield* disabled.send("/export", as.switchboard)).text
      );

      expect(unchanged.cursor).toBe(reopened.cursor);
      expect(unchanged.cards).toEqual(reopened.cards);

      const legacy = yield* disabled.send(path, as.person, {
        target,
        input: { ...fresh, tieSideChat: undefined },
      });

      expect(legacy.status, legacy.text).toBe(200);
    })
);
