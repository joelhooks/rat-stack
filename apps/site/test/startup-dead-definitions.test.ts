import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  assertNoDeadDefinitions,
  deadDefinitions,
} from "../scripts/startup-dead-definitions.ts";

it.effect(
  "rejects a bundle that still runs a build, operator or test definition",
  () =>
    Effect.gen(function* deadDefinitionBoundary() {
      const names = [...deadDefinitions];

      const retained = names
        .map(
          (name, index) => `N(\`${name}\`)(function*${name}(e){}),x${index}=1;`
        )
        .join("");

      const error = yield* assertNoDeadDefinitions("Mischief", retained).pipe(
        Effect.flip
      );

      expect(error.names).toEqual(names);
      expect(error.worker).toBe("Mischief");

      yield* assertNoDeadDefinitions(
        "Mischief",
        'iM=N(`basinStream`)(function*basinStream(e){}),"openContact is a word"'
      );
    })
);
