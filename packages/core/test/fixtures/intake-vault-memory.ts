import { Effect, Ref } from "effect";

import type {
  ContactRef,
  IntakeVaultStub,
  SealedRow,
} from "../../src/intake.js";

interface HeldContact {
  readonly key: string;
  readonly rows: ReadonlyMap<string, string>;
}

interface MemoryVaultStub extends IntakeVaultStub {
  readonly intakeRead: () => Effect.Effect<{
    readonly key: string | undefined;
    readonly rows: readonly SealedRow[];
  }>;
}

export const makeMemoryIntakeVault = Effect.gen(
  function* makeMemoryIntakeVault() {
    const held = yield* Ref.make(new Map<ContactRef, HeldContact>());

    const vault = (actor: ContactRef): MemoryVaultStub => ({
      intakeErase: () =>
        Ref.update(held, (contacts) => {
          const next = new Map(contacts);
          next.delete(actor);

          return next;
        }),
      intakeKey: (candidate) =>
        Ref.modify(held, (contacts): [string, Map<ContactRef, HeldContact>] => {
          const existing = contacts.get(actor);

          if (existing !== undefined) {
            return [existing.key, contacts];
          }

          return [
            candidate,
            new Map(contacts).set(actor, { key: candidate, rows: new Map() }),
          ];
        }),
      intakeRead: () =>
        Ref.get(held).pipe(
          Effect.map((contacts) => {
            const existing = contacts.get(actor);

            return {
              key: existing?.key,
              rows: [...(existing?.rows ?? [])].map(([id, sealed]) => ({
                id,
                sealed,
              })),
            };
          })
        ),
      intakeStore: (rows) =>
        Ref.update(held, (contacts) => {
          const existing = contacts.get(actor);

          if (existing === undefined) {
            return contacts;
          }

          const stored = new Map(existing.rows);

          for (const row of rows) {
            if (!stored.has(row.id)) {
              stored.set(row.id, row.sealed);
            }
          }

          return new Map(contacts).set(actor, { ...existing, rows: stored });
        }),
    });

    return { contents: Ref.get(held), vault } as const;
  }
);
