import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { Cage } from "./cage.js";
import type { EngineFailure, NameTaken } from "./failures.js";

const VertexId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const EdgePairs = Schema.Array(Schema.Tuple([VertexId, VertexId]));

const FaceIds = Schema.Array(VertexId);

export const EngineMove = Schema.TaggedUnion({
  ExtrudeFaces: { faces: FaceIds },
  ExtrudeEdges: { edges: EdgePairs },
  Inset: {
    faces: FaceIds,
    width: Schema.Finite,
    depth: Schema.Finite,
    fromBorders: Schema.Boolean,
  },
  Bevel: { edges: EdgePairs, width: Schema.Finite, segments: Schema.Int },
  Cut: { rungs: EdgePairs, shares: Schema.Array(Schema.Finite) },
  Bridge: { edges: EdgePairs, cuts: Schema.Int },
  Fill: { edges: EdgePairs },
  Cap: { edges: EdgePairs },
  MergeToMiddle: { vertices: Schema.Array(VertexId) },
  MergeClose: { vertices: Schema.Array(VertexId), distance: Schema.Finite },
  DissolveEdges: { edges: EdgePairs },
  DissolveVertices: { vertices: Schema.Array(VertexId) },
  DeleteFaces: { faces: FaceIds },
});

export const Edited = Schema.Struct({
  cage: Cage,
  origins: Schema.Array(Schema.NullOr(VertexId)),
  vertices: Schema.Array(VertexId),
  faces: FaceIds,
});

export const SurfaceOptions = Schema.Struct({
  mirror: Schema.Boolean,
  levels: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
});

export const SaveOptions = Schema.Struct({
  ...SurfaceOptions.fields,
  name: Schema.String,
  replace: Schema.Boolean,
  glb: Schema.Boolean,
});

export const Saved = Schema.Struct({ files: Schema.Array(Schema.String) });

export const Opened = Schema.Struct({ cage: Cage, mirror: Schema.Boolean });

export class ModelEngine extends Context.Service<
  ModelEngine,
  {
    readonly edit: (
      cage: typeof Cage.Type,
      move: typeof EngineMove.Type
    ) => Effect.Effect<typeof Edited.Type, typeof EngineFailure.Type>;
    readonly surface: (
      cage: typeof Cage.Type,
      options: typeof SurfaceOptions.Type
    ) => Effect.Effect<typeof Cage.Type, typeof EngineFailure.Type>;
    readonly save: (
      cage: typeof Cage.Type,
      options: typeof SaveOptions.Type
    ) => Effect.Effect<
      typeof Saved.Type,
      typeof EngineFailure.Type | NameTaken
    >;
    readonly open: (
      name: string
    ) => Effect.Effect<typeof Opened.Type, typeof EngineFailure.Type>;
  }
>()("@rat-stack/box-modeling/engine/ModelEngine") {}
