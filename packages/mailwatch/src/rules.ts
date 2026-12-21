import type { Message, Reply } from "./ports.ts";

export const day = 86_400_000;

export const matchesSelector = (
  address: string,
  selectors: ReadonlySet<string>
) => {
  const separator = address.lastIndexOf("@");

  if (separator <= 0) {
    return false;
  }

  const domain = address.slice(separator + 1);

  return (
    selectors.has(address) ||
    selectors.has(`@${domain}`) ||
    [...selectors].some(
      (selector) =>
        selector.startsWith("@*.") && domain.endsWith(selector.slice(2))
    )
  );
};

export const matchesSender = (
  message: Pick<typeof Message.Type, "direction" | "from">,
  senders: ReadonlySet<string>,
  excluded: ReadonlySet<string>
) => {
  const address = message.from.toLowerCase();

  return (
    message.direction === "inbound" &&
    matchesSelector(address, senders) &&
    !matchesSelector(address, excluded)
  );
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

export const replyByCheck = (
  reply: typeof Reply.Type,
  inbound: { readonly threadId: string; readonly date: number },
  checkedThrough: number
) =>
  reply.direction === "outbound" &&
  reply.threadId === inbound.threadId &&
  reply.date > inbound.date &&
  reply.date <= checkedThrough;

export const dueForBackstop = (
  inboundAt: number,
  syncedAt: number,
  now: number,
  window: number
) => Math.min(syncedAt, now) >= inboundAt + window;
