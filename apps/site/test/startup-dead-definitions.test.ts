import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  assertNoDeadDefinitions,
  deadDefinitions,
} from "../scripts/startup-dead-definitions.ts";
import { assertNoOperatorModules } from "../scripts/startup-operator-modules.ts";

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

it.effect(
  "rejects a public bundle that imports a swag operator module, from source or a build",
  () =>
    Effect.gen(function* operatorModuleBoundary() {
      const operators = [
        "packages/swag/src/Contact/ContactOperator.ts",
        "node_modules/@rat-stack/swag/dist/Contact/EvidenceOperator.js",
      ];

      const sealing = [
        "packages/swag/src/Contact/ContactSeal.ts",
        "packages/swag/dist/Contact/EvidenceSeal.js",
      ];

      const error = yield* assertNoOperatorModules("Mischief", [
        ...sealing,
        ...operators,
      ]).pipe(Effect.flip);

      expect(error.modules).toEqual(operators);
      expect(error.worker).toBe("Mischief");

      yield* assertNoOperatorModules("Workshop", sealing);
    })
);
