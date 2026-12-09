import * as Domain from "@alchemy.run/domain";

import { RequestId } from "./SwagValues.ts";

export class ContactForgotten extends Domain.Event("ContactForgotten", {
  requestId: RequestId,
}) {}
