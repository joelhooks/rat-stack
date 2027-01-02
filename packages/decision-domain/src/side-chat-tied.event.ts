import * as Domain from "@alchemy.run/domain";

import { SideChatRef, Timestamp } from "./values.ts";

export class SideChatTied extends Domain.Event("SideChatTied", {
  sideChatRef: SideChatRef,
  tiedAt: Timestamp,
}) {}
