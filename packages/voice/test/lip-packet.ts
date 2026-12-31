import { Schema } from "effect";

export const Packet = Schema.fromJsonString(
  Schema.Struct({
    to: Schema.String,
    line: Schema.String,
    n: Schema.Int,
    hop: Schema.Int,
    loud: Schema.String,
    words: Schema.optionalKey(
      Schema.Array(
        Schema.Tuple([Schema.Int, Schema.Int, Schema.Array(Schema.Unknown)])
      )
    ),
    end: Schema.optionalKey(Schema.Literal(1)),
  })
);

const read = Schema.decodeSync(Packet);

export const readPacket = (data: Uint8Array) =>
  read(Buffer.from(data).toString());
