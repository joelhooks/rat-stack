import * as Cloudflare from "@alchemy.run/cloudflare";
import type { SealedRow, TicketBinding } from "@rat-stack/core/intake";
import { InterestStore, runInterestMachine } from "@rat-stack/core/interest";
import type { CaptureRequest, InterestRecord } from "@rat-stack/core/interest";
import type { JoinCellStorage } from "@rat-stack/core/join-interest";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { Context } from "effect";
import * as Effect from "effect/Effect";

import InterestIndex from "./interest-index-durable-object.js";
import { joinContactCell } from "./join-contact-cell.js";

export const nativeJoinStorage = (
  state: Cloudflare.DurableObjectState["Service"],
  runtime: Context.Context<RuntimeContext>
): JoinCellStorage => {
  const storage = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
    effect.pipe(Effect.provideContext(runtime));

  return {
    transaction: (body) =>
      storage(
        state.storage
          .transaction((tx) =>
            body({
              get: (key) => storage(tx.get(key)),
              put: (key, value) => storage(tx.put(key, value)),
              delete: (key) => storage(tx.delete(key)),
              setAlarm: (at) => storage(tx.setAlarm(at)),
              deleteAlarm: () => storage(tx.deleteAlarm()),
            })
          )
          .pipe(Effect.orDie)
      ),
  };
};

const RECORD_KEY = "record";

const TICKET_KEY = "ticket";

const INTAKE_KEY = "intake-key";

const INTAKE_STATEMENT_PREFIX = "intake-statement:";

interface TicketHold {
  readonly expiresAt: number;
  readonly submissionId: string;
}

export default class Interest extends Cloudflare.DurableObject<Interest>()(
  "Interest",
  Effect.gen(function* makeInterest() {
    const index = yield* InterestIndex;
    const state = yield* Cloudflare.DurableObjectState;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
    return Effect.gen(function* makeInstance() {
      const runtime = yield* Effect.context<RuntimeContext>();

      const store = {
        load: state.storage
          .get<InterestRecord>(RECORD_KEY)
          .pipe(Effect.provideContext(runtime)),
        save: (record: InterestRecord) =>
          state.storage
            .put(RECORD_KEY, record)
            .pipe(Effect.provideContext(runtime)),
      };

      const run = (
        address: string,
        command: "confirm" | "mailFailed" | "register",
        capture?: CaptureRequest
      ) =>
        runInterestMachine(address, command, capture).pipe(
          Effect.provideService(InterestStore, store)
        );

      const storage = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
        effect.pipe(Effect.provideContext(runtime));

      const bindTicket = Effect.fn("InterestDurableObject.bindTicket")(
        function* bindTicket(submissionId: string, expiresAt: number) {
          const held = yield* storage(
            state.storage.get<TicketHold>(TICKET_KEY)
          );

          if (held === undefined) {
            yield* storage(
              state.storage.put(TICKET_KEY, { expiresAt, submissionId })
            );

            return "first" satisfies TicketBinding;
          }

          return held.submissionId === submissionId ? "same" : "other";
        }
      );

      const intakeKey = Effect.fn("InterestDurableObject.intakeKey")(
        function* intakeKey(candidate: string) {
          const held = yield* storage(state.storage.get<string>(INTAKE_KEY));

          if (held !== undefined) {
            return held;
          }

          yield* storage(state.storage.put(INTAKE_KEY, candidate));

          return candidate;
        }
      );

      const intakeStore = Effect.fn("InterestDurableObject.intakeStore")(
        function* intakeStore(rows: readonly SealedRow[]) {
          for (const row of rows) {
            const key = `${INTAKE_STATEMENT_PREFIX}${row.id}`;
            const held = yield* storage(state.storage.get<string>(key));

            if (held === undefined) {
              yield* storage(state.storage.put(key, row.sealed));
            }
          }
        }
      );

      return {
        bindTicket,
        confirm: (address: string) => run(address, "confirm"),
        forget: () =>
          state.storage.delete(RECORD_KEY).pipe(Effect.provideContext(runtime)),
        intakeErase: () => storage(state.storage.deleteAll()),
        intakeKey,
        intakeRead: () =>
          Effect.all({
            key: storage(state.storage.get<string>(INTAKE_KEY)),
            rows: storage(
              state.storage.list<string>({ prefix: INTAKE_STATEMENT_PREFIX })
            ).pipe(
              Effect.map((entries) =>
                [...entries].map(([id, sealed]) => ({
                  id: id.slice(INTAKE_STATEMENT_PREFIX.length),
                  sealed,
                }))
              )
            ),
          }),
        intakeStore,
        ...joinContactCell(
          nativeJoinStorage(state, runtime),
          (id, seq, wanted) =>
            index.getByName("index").applyPending(id, seq, wanted)
        ),
        mailFailed: (address: string) => run(address, "mailFailed"),
        register: (address: string, capture?: CaptureRequest) =>
          run(address, "register", capture),
      };
    });
  })
) {}
