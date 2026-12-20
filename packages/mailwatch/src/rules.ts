import type { Message, Reply } from "./ports.ts";

export const day = 86_400_000;

export const selectsInbound = (
  message: Pick<typeof Message.Type, "direction" | "from" | "subject">,
  senders: ReadonlySet<string>,
  terms: readonly string[] | undefined
) => {
  const address = message.from.toLowerCase();
  const separator = address.lastIndexOf("@");

  if (message.direction !== "inbound" || separator <= 0) {
    return false;
  }

  const domain = address.slice(separator + 1);

  const senderMatches =
    senders.has(address) ||
    senders.has(`@${domain}`) ||
    [...senders].some(
      (sender) => sender.startsWith("@*.") && domain.endsWith(sender.slice(2))
    );

  if (!senderMatches || terms === undefined) {
    return senderMatches;
  }

  const subject = message.subject.toLowerCase();

  return terms.some((term) => subject.includes(term));
};

export const dedupeKey = (
  message: Pick<typeof Message.Type, "messageId" | "threadId">
) => message.messageId;

export const sourceIsStale = (
  now: number,
  syncedAt: number | null,
  maxAge: number
) => syncedAt === null || now - syncedAt > maxAge;

export const inReplayWindow = (date: number, since: number, until: number) =>
  date >= since && date <= until;

export const replyOnTime = (
  reply: typeof Reply.Type,
  inbound: { readonly threadId: string; readonly date: number },
  window: number
) =>
  reply.direction === "outbound" &&
  reply.threadId === inbound.threadId &&
  reply.date > inbound.date &&
  reply.date <= inbound.date + window;

export const dueForBackstop = (
  inboundAt: number,
  syncedAt: number,
  now: number,
  window: number
) => Math.min(syncedAt, now) >= inboundAt + window;
