import { run } from "./bench.ts";
import module from "./urls.wasm.ts";

export default {
  test() {
    // @effect-diagnostics-next-line globalConsole:off -- The local workerd test returns its JSON result to the parent through console output.
    console.log(JSON.stringify(run(() => module)));
  },
};
