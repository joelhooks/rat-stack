import { Context } from "effect";
import type { Effect } from "effect";

import type { DeliveryUnconfirmed } from "./delivery-unconfirmed.ts";
import type { DeliveryRequest, DeliveryReceipt } from "./ports.ts";

export class Delivery extends Context.Service<
  Delivery,
  {
    readonly send: (
      request: typeof DeliveryRequest.Type
    ) => Effect.Effect<typeof DeliveryReceipt.Type, DeliveryUnconfirmed>;
  }
>()("@rat-stack/mailwatch/delivery") {}
