import * as Domain from "@alchemy.run/domain";

import { ADDRESS_LIMIT } from "./SwagValues.ts";

export class AddressBusy extends Domain.Rejection(
  "AddressBusy",
  {},
  {
    httpApiStatus: 409,
    description: `This address already has ${ADDRESS_LIMIT} pending or approved requests. One address holds at most ${ADDRESS_LIMIT} open requests, so a household can share it but throwaway emails cannot fill the queue. Fix: wait until one closes, or withdraw one with \`WithdrawRequest\`.`,
  }
) {}
