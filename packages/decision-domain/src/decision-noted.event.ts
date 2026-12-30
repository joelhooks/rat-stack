import * as Domain from "@alchemy.run/domain";

import { PersonNote, WriteReceipt } from "./values.ts";

export class DecisionNoted extends Domain.Event("DecisionNoted", {
  note: PersonNote,
  write: WriteReceipt,
}) {}
