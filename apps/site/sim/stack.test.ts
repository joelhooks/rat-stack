import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { shikiLayer } from "@rat-stack/code-snippets/shiki";
import { Console, Effect, Layer } from "effect";

import { verifyFences } from "./fences.ts";
import { build, fixture, route } from "./page.ts";
import { visit } from "./read.ts";
import { removeFrontDoor } from "./removal.ts";

const services = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layerDigest,
  shikiLayer()
);

it.layer(services, { excludeTestServices: true })("Stack lifecycle", (test) => {
  test.effect(
    "publishes a Lore page, reads it and removes agent discovery",
    () =>
      Effect.gen(function* simulate() {
        const input = yield* fixture();
        const output = yield* build(input);

        yield* Console.log(`Built ${route} from MDFX and a pinned excerpt.`);
        yield* visit(input.directory, output);
        yield* verifyFences(input, output);
        yield* removeFrontDoor(input.root);
      }).pipe(
        Effect.scoped,
        Effect.ensuring(
          Console.log(
            "This run skips ContentStore reads across generations and fallback route lookup for indexed entries. It also skips full-site generation, Worker and browser execution, all 13 cartridge builds, live services and deployment."
          )
        )
      )
  );
});
