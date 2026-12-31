import type { AudioFrame, ReplyOutcome } from "./contracts.js";
import { tagRouter } from "./expressive-tags.js";

export interface ReplyText {
  readonly id: number;
  captions: string;
  readonly words: (typeof AudioFrame.Type.words)[number][];
}

const clean = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

export const heardText = (
  reply: ReplyText,
  { replyId, playedMs, outcome }: typeof ReplyOutcome.Type
) => {
  if (reply.id !== replyId || !Number.isFinite(playedMs) || playedMs <= 0) {
    return "";
  }

  if (outcome === "finished") {
    return clean(reply.captions);
  }

  const prefix: string[] = [];
  let previousEnd = 0;

  for (const { text, startTime, endTime } of reply.words) {
    if (
      startTime === undefined ||
      endTime === undefined ||
      !Number.isFinite(startTime) ||
      !Number.isFinite(endTime) ||
      startTime < previousEnd ||
      endTime <= startTime ||
      endTime > playedMs / 1000
    ) {
      break;
    }

    prefix.push(text);
    previousEnd = endTime;
  }

  return clean(tagRouter("eleven_flash_v2_5").push(prefix.join(" ")).captions);
};
