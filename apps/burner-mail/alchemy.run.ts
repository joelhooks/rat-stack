import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";

import { burnerMailStack } from "./src/stack.ts";

export default Alchemy.Stack(
  "BurnerMailStack",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state({ workerName: "alchemy-state-store-burner-mail" }),
  },
  burnerMailStack()
);
