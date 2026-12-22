import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

export const memesTakedownMail = (_mail: {
  readonly address: Cloudflare.Email.Address;
  readonly routing: Cloudflare.Email.Routing;
  readonly stage: string;
}) => Effect.void;

export const memesStack = (_stage: string) => Effect.succeed({});
