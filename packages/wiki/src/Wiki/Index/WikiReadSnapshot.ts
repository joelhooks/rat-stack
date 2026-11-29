import { LoreGraphSnapshotSchema } from "@rat-stack/lore";
import { Schema } from "effect";

export const WikiReadSnapshot = Schema.Struct({
  titles: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  graph: LoreGraphSnapshotSchema,
  backlinks: Schema.Array(
    Schema.Tuple([
      Schema.String,
      Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    ])
  ),
});
