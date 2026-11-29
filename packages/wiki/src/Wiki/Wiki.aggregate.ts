import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import {
  CommitBatch,
  RollbackToRevision,
  ValidateBatch,
  WikiRevisionPublished,
} from "./batch.ts";
import { Operator } from "./Operator.context.ts";
import {
  PageOrRevisionNotFound,
  RevisionConflict,
} from "./Rejections.rejection.ts";
import { checkCandidate } from "./WikiCompiler.ts";
import {
  applyChanges,
  applyRevision,
  readRevision,
  revisionDelta,
} from "./WikiEdits.ts";
import { emptyHead, WikiId, WikiState } from "./WikiValues.ts";

const sitePolicy = Effect.fn("wikiSitePolicy")(function* sitePolicy(
  site: string,
  expected: number,
  actual: number
) {
  if (expected !== actual) {
    return yield* new RevisionConflict({ expected, actual });
  }

  const { sites } = yield* Operator;
  const policy = Object.hasOwn(sites, site) ? sites[site] : undefined;

  if (policy === undefined) {
    return yield* new PageOrRevisionNotFound({ kind: "site", value: site });
  }

  return policy;
});

const readSnapshot = (
  checked: Effect.Success<ReturnType<typeof checkCandidate>>
) => ({
  titles: checked.readers.map(
    ({ page }) => [page.routePath, page.title] as const
  ),
  graph: checked.snapshot,
  backlinks: [...checked.backlinks].map(
    ([route, contexts]) => [route, [...contexts]] as const
  ),
});

const validateEdit = Effect.fn("validateWikiEdit")(function* validateEdit(
  state: typeof WikiState.Type,
  command: CommitBatch | ValidateBatch,
  site: string
) {
  const policy = yield* sitePolicy(
    site,
    command.expectedHeadRevision,
    state.head.revision
  );

  const candidate = yield* applyChanges(state.head, command.changes);
  const checked = yield* checkCandidate(candidate, policy);

  return { candidate, checked };
});

export class Wiki extends Domain.Aggregate(
  "Wiki",
  {
    id: WikiId,
    state: WikiState,
    initial: { head: emptyHead(), history: [] },
    commands: [ValidateBatch, CommitBatch, RollbackToRevision],
    decide: {
      ValidateBatch: Effect.fn("ValidateBatch")(
        function* validateBatch(state, command, context) {
          yield* validateEdit(state, command, context.id);

          return [];
        }
      ),
      CommitBatch: Effect.fn("CommitBatch")(
        function* commitBatch(state, command, context) {
          const { candidate, checked } = yield* validateEdit(
            state,
            command,
            context.id
          );

          const delta = revisionDelta(state.head, candidate, null);

          return [
            new WikiRevisionPublished({
              delta,
              read: readSnapshot(checked),
              warnings: checked.diagnostics,
            }),
          ];
        }
      ),
      RollbackToRevision: Effect.fn("RollbackToRevision")(
        function* rollbackToRevision(state, command, context) {
          const policy = yield* sitePolicy(
            context.id,
            command.expectedHeadRevision,
            state.head.revision
          );

          const restored = readRevision(state, command.revision);

          if (restored === undefined) {
            return yield* new PageOrRevisionNotFound({
              kind: "revision",
              value: String(command.revision),
            });
          }

          const candidate = { ...restored, revision: state.head.revision + 1 };

          const checked = yield* checkCandidate(candidate, policy);

          const delta = revisionDelta(state.head, candidate, command.revision);

          return [
            new WikiRevisionPublished({
              delta,
              read: readSnapshot(checked),
              warnings: checked.diagnostics,
            }),
          ];
        }
      ),
    },
    evolve: {
      WikiRevisionPublished: (state, { delta }) => ({
        head: applyRevision(state.head, delta),
        history: [...state.history, delta],
      }),
    },
    reply: {
      ValidateBatch: (state) => ({ headRevision: state.head.revision }),
    },
  },
  {
    description:
      "One public wiki per site. Every mutation validates the complete candidate before a revision is appended.",
  }
) {}
