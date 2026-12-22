export const MAX_REPLY_BYTES = 8192;

export type ReplyType =
  | "application/json"
  | "text/html; charset=utf-8"
  | "text/plain; charset=utf-8";

export interface ReplyParts {
  readonly body: string;
  readonly contentType: ReplyType;
  readonly status: number;
}

const encoder = new TextEncoder();

const guardHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

const notFoundParts: ReplyParts = {
  body: "",
  contentType: "text/plain; charset=utf-8",
  status: 404,
};

export const guardedReply = (parts: ReplyParts): Response => {
  const encoded = encoder.encode(parts.body);
  const oversized = encoded.length > MAX_REPLY_BYTES;
  const { contentType, status } = oversized ? notFoundParts : parts;

  return new Response(oversized || encoded.length === 0 ? null : encoded, {
    headers: { ...guardHeaders, "content-type": contentType },
    status,
  });
};

export const notFoundReply = (): Response => guardedReply(notFoundParts);
