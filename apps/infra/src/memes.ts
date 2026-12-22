import * as Cloudflare from "@alchemy.run/cloudflare";
import MemesWorker, { MemeImages } from "@rat-stack/memes-server/memes-worker";
import { retain } from "alchemy/RemovalPolicy";
import { Effect } from "effect";

export interface TakedownMail {
  readonly address: Cloudflare.Email.Address;
  readonly routing: Cloudflare.Email.Routing;
  readonly stage: string;
}

export const memesTakedownMail = Effect.fnUntraced(function* memesTakedownMail({
  address,
  routing,
  stage,
}: TakedownMail) {
  if (stage !== "prod") {
    return;
  }

  yield* Cloudflare.Email.Rule("MemesTakedownForwardRule", {
    actions: [{ type: "forward", value: [address.email] }],
    enabled: true,
    matchers: [
      { field: "to", type: "literal", value: "memes-takedown@ratstack.sh" },
    ],
    name: "memes-takedown",
    zone: routing.zoneId,
  }).pipe(retain(stage === "prod"));
});

export const memesStack = Effect.fnUntraced(function* memesStack(
  stage: string
) {
  const images = yield* MemeImages;
  const worker = yield* MemesWorker.pipe(retain(stage === "prod"));

  return { memesUrl: worker.url, memeImageBucket: images.bucketName };
});
