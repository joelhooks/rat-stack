import { StreamCursor } from "@rat-stack/decision-domain/inbox-stream";
import { Option, Schema, Stream } from "effect";

const decodeCursor = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ cursor: StreamCursor }))
);

export const sseFrame = (frame: string) => {
  const id = decodeCursor(frame).pipe(
    Option.map(({ cursor }) => `id: ${String(cursor)}\n`),
    Option.getOrElse(() => "")
  );

  return `${id}data: ${frame}\n\n`;
};

export const sseKeepAlive = Stream.tick("20 seconds").pipe(
  Stream.map(() => ": keepalive\n\n")
);
