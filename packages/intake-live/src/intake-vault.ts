import type {
  ContactRef,
  IntakeVaultStub,
  SealedRow,
} from "@rat-stack/core/intake";
import { Context, Effect, Layer } from "effect";

export class IntakeVault extends Context.Service<
  IntakeVault,
  {
    readonly erase: (actor: ContactRef) => Effect.Effect<void>;
    readonly key: (
      actor: ContactRef,
      candidate: string
    ) => Effect.Effect<string>;
    readonly store: (
      actor: ContactRef,
      rows: readonly SealedRow[]
    ) => Effect.Effect<void>;
  }
>()("@rat-stack/intake-live/intake-vault/IntakeVault") {}

export const doIntakeVault = (stub: (actor: ContactRef) => IntakeVaultStub) =>
  Layer.succeed(IntakeVault, {
    erase: Effect.fn("IntakeVault.erase")(
      (...[actor]: Parameters<IntakeVault["Service"]["erase"]>) =>
        stub(actor).intakeErase()
    ),
    key: Effect.fn("IntakeVault.key")(
      (...[actor, candidate]: Parameters<IntakeVault["Service"]["key"]>) =>
        stub(actor).intakeKey(candidate)
    ),
    store: Effect.fn("IntakeVault.store")(
      (...[actor, rows]: Parameters<IntakeVault["Service"]["store"]>) =>
        stub(actor).intakeStore(rows)
    ),
  });
