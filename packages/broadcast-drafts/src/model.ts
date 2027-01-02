import * as Domain from "@alchemy.run/domain";
import { Effect, Layer, Schema as S } from "effect";

import { Draft } from "./aggregate.ts";
import { Caller } from "./caller.ts";
import { approvals, system, writes } from "./commands.ts";
import { DraftStorage } from "./ports.ts";
import { RequireCaller } from "./require-caller.ts";
import { Key, Refused, State, Version } from "./values.ts";

const read = { middleware: [RequireCaller], rejects: [Refused] } as const;

export const GetDraft = Domain.Query("GetDraft", {
  ...read,
  input: { id: Key },
  success: State,
});

export const GetVersion = Domain.Query("GetVersion", {
  ...read,
  input: { id: Key, version: S.Natural },
  success: Version,
});

export const ListDrafts = Domain.Query("ListDrafts", {
  ...read,
  input: {},
  success: S.Array(Key),
});

const draft = GetDraft.toLayer(
  Effect.gen(function* getDraft() {
    const drafts = yield* Draft;

    return Effect.fn("BroadcastDrafts.get")(function* get({ id }) {
      yield* Caller;
      const state = yield* drafts.get(id);

      if (!state.versions.length) {
        return yield* new Refused({ current: 0, reason: "No such draft" });
      }

      return state;
    });
  })
);

const version = GetVersion.toLayer(
  Effect.gen(function* getVersion() {
    const drafts = yield* Draft;

    return Effect.fn("BroadcastDrafts.version")(function* get({
      id,
      version: number,
    }) {
      yield* Caller;
      const { versions } = yield* drafts.get(id);

      return (
        versions[number - 1] ??
        (yield* new Refused({
          current: versions.length,
          reason: "No such version",
        }))
      );
    });
  })
);

const list = ListDrafts.toLayer(
  Effect.gen(function* listDrafts() {
    const store = yield* DraftStorage;

    return Effect.fn("BroadcastDrafts.list")(function* listIds() {
      yield* Caller;

      return yield* store.ids;
    });
  })
);

export class BroadcastDrafts extends Domain.Model("BroadcastDrafts", {
  aggregates: [Draft],
  queries: [GetDraft, GetVersion, ListDrafts],
  views: [],
  policies: [],
  projections: [],
}) {}

export const handlers = Layer.mergeAll(draft, version, list);

const base = {
  model: BroadcastDrafts,
  views: [],
  streams: [],
  queries: ["GetDraft", "GetVersion", "ListDrafts"],
} as const;

export const ReadApi = Domain.Api("DraftReadApi", { ...base, commands: [] });

export const AgentApi = Domain.Api("DraftAgentApi", {
  ...base,
  commands: writes,
});

export const ApprovalApi = Domain.Api("DraftApprovalApi", {
  ...base,
  commands: approvals,
  queries: [],
});

export const AppApi = Domain.Api("DraftAppApi", { ...base, commands: system });
