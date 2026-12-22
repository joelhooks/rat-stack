// @effect-diagnostics nodeBuiltinImport:off -- These tests create temporary source fixtures and run the real oxlint binary against them.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  cartridgeDirectory,
  unmountedCartridges,
} from "../../../scripts/cartridge-seams.ts";
import { lintFixtureTests } from "./oxlint-fixture-batch.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const plugin = path.join(repoRoot, "scripts/oxlint-plugin-boundaries.ts");

describe("architecture boundary rules", () => {
  const lintTest = lintFixtureTests({
    name: "rat-stack-boundaries",
    plugin,
    fixtureFolder: "boundary-fixtures",
    rules: {
      "rat-stack-boundaries/no-browser-globals-on-server": "error",
      "rat-stack-boundaries/no-browser-server-imports": "error",
      "rat-stack-boundaries/no-code-snippets-in-runtime": "error",
      "rat-stack-boundaries/no-core-adapters": "error",
      "rat-stack-boundaries/no-cross-layer-imports": "error",
      "rat-stack-boundaries/no-devtools-in-production": "error",
      "rat-stack-boundaries/no-feature-transport": "error",
      "rat-stack-boundaries/no-hand-rolled-surface": "error",
    },
  });

  lintTest(
    "keeps code-snippets and Shiki out of runtime import graphs",
    (fixture) => {
      for (const source of [
        'import { prepareCode } from "@rat-stack/code-snippets";',
        'const engine = import("shiki");',
        'export * from "@rat-stack/code-snippets/shiki";',
      ]) {
        fixture("apps/site/src", source).rejects(
          "Code snippets and Shiki are build-only"
        );
        fixture("apps/site/scripts", source).passes();
      }

      fixture(
        "packages/code-snippets/src",
        'import { createHighlighter } from "shiki";'
      ).rejects("Code-snippets core cannot import Shiki");
    }
  );

  lintTest(
    "keeps the OG cartridge and its engines in build scripts",
    (fixture) => {
      for (const source of [
        'export * from "@rat-stack/og/coverage";',
        'const renderer = import("@rat-stack/og");',
        'import satori from "satori";',
        'import { Resvg } from "@resvg/resvg-js";',
      ]) {
        fixture("apps/site/src", source).rejects("OG rendering is build-only");
        fixture("apps/site/scripts", source).passes();
      }
    }
  );

  lintTest(
    "keeps clients and vendor adapters out of core through every import form",
    (fixture) => {
      const sources = [
        'import { HttpClient } from "effect/unstable/http";',
        'import { HttpClient } from "effect/http";',
        'import * as client from "effect/http/HttpClient";',
        'export { HttpClientRequest } from "effect/http";',
        'type Client = import("effect/http/HttpClient").HttpClient;',
        'import * as client from "effect/unstable/http/HttpClient";',
        'export { HttpClientRequest } from "effect/unstable/http";',
        'export * from "@rat-stack/subscriber-delivery";',
        'const adapter = import("@rat-stack/subscriber-delivery");',
        'const adapter = require("@rat-stack/subscriber-delivery");',
        'type Client = import("effect/unstable/http/HttpClient").HttpClient;',
        'import { provider } from "../../adapters/provider.js";',
        'import { provider } from "./vendor/provider.js";',
        'import { vendor } from "example-mail-client";',
      ];

      for (const source of sources) {
        fixture("packages/core/src", source).rejects(
          "Core cannot import HTTP clients or adapters."
        );
      }
    }
  );

  lintTest(
    "permits ports, lifecycle libraries, and clients in adapter code",
    (fixture) => {
      for (const source of [
        'import { Effect } from "effect";',
        'import { types } from "xstate";',
        'import { createEffectActor } from "@xstate/effect";',
        'import { defineContract } from "@rat-stack/capability/contract";',
        'import { SubscriberIntake } from "./interest-intake.js";',
      ]) {
        fixture("packages/core/src", source).passes();
      }

      fixture(
        "packages/subscriber-delivery/src",
        'import { HttpClient } from "effect/unstable/http";'
      ).passes();
    }
  );

  it("wires browser boundary rules to the feature and client globs", () => {
    const configSource = readFileSync(
      path.join(repoRoot, "oxlint.config.ts"),
      "utf-8"
    );

    for (const glob of [
      "apps/*/src/features/**",
      "apps/*/src/client/**",
      "apps/*/src/dev/features/**",
      "apps/*/src/dev/client/**",
    ]) {
      expect(configSource).toContain(`"${glob}"`);
    }

    expect(configSource).toContain(
      'files: ["apps/*/src/features/**", "apps/*/src/dev/features/**"]'
    );
    expect(configSource).toContain(
      '"rat-stack-boundaries/no-browser-server-imports": "error"'
    );
    expect(configSource).toContain(
      '"rat-stack-boundaries/no-feature-transport": "error"'
    );
  });

  lintTest(
    "keeps shared Basin infrastructure independent of the events cartridge",
    (fixture) => {
      for (const source of [
        'import { basinStream } from "@rat-stack/events/basin";',
        'export { icebergSink } from "@rat-stack/events/basin";',
        'type Maintenance = import("@rat-stack/events/basin").CatalogMaintenance;',
        'const basin = require("@rat-stack/events/basin");',
        'import { basinStream } from "../../../events/src/basin.js";',
      ]) {
        fixture("packages/intake-live/src", source).rejects(
          "This imports shared Basin infrastructure from the events cartridge."
        );
        fixture("packages/events/src", source).passes();
      }

      fixture(
        "packages/intake-live/src",
        'import { basinStream } from "@rat-stack/basin";'
      ).passes();
    }
  );

  lintTest("keeps observability imports in the two app seams", (fixture) => {
    for (const source of [
      'import { traceSettings } from "@rat-stack/observability";',
      'export * from "@rat-stack/observability/off";',
      'const tracer = import("@rat-stack/observability");',
      'type Off = typeof import("@rat-stack/observability/off");',
      'export * from "../../../../packages/observability/src/native-tracer.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/web/src",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the observability cartridge directly."
        );
      }

      fixture("packages/observability/test", source).passes();
    }
  });

  lintTest(
    "lets only the site seam import the code mode cartridge",
    (fixture) => {
      for (const source of [
        'import { Sandbox } from "@rat-stack/code-mode";',
        'export * from "@rat-stack/code-mode/site";',
        'const adapter = import("@rat-stack/code-mode/cloudflare");',
        'const sandbox = require("@rat-stack/code-mode/node");',
        'type Off = typeof import("@rat-stack/code-mode/off");',
        'export * from "../../../../packages/code-mode/src/cloudflare.js";',
      ]) {
        for (const area of [
          "apps/site/src",
          "apps/site/test",
          "packages/core/test",
        ]) {
          fixture(area, source).rejects(
            "This module reaches the code mode cartridge directly."
          );
        }

        fixture("packages/code-mode/test", source).passes();
      }
    }
  );

  lintTest(
    "lets only the site seam import the live intake cartridge",
    (fixture) => {
      for (const source of [
        'import { liveIntakeAdapter } from "@rat-stack/intake-live";',
        'export { IntakeBasin } from "@rat-stack/intake-live/basin";',
        'const live = import("@rat-stack/intake-live");',
        'export * from "../../../../packages/intake-live/src/intake-live.js";',
      ]) {
        for (const area of [
          "apps/site/src",
          "apps/site/test",
          "packages/interest/src",
          "packages/interest/test",
        ]) {
          fixture(area, source).rejects(
            "This module reaches the live intake cartridge directly."
          );
        }

        fixture("packages/intake-live/test", source).passes();
      }

      fixture(
        "packages/interest/src",
        'import type { IntakeAdapter } from "@rat-stack/core/intake";'
      ).passes();
    }
  );

  lintTest("keeps infra cartridges behind their Stack seams", (fixture) => {
    for (const [source, message, owner] of [
      [
        'import MemesWorker from "@rat-stack/memes-server/memes-worker";',
        "This module reaches the meme catalog cartridge directly.",
        "apps/memes/test",
      ],
      [
        'import { TemplateId } from "@rat-stack/memes/template";',
        "This module reaches the meme catalog cartridge directly.",
        "packages/memes/test",
      ],
      [
        'export { turboCache } from "@rat-stack/turbo-cache";',
        "This module reaches the Turbo cache cartridge directly.",
        "packages/turbo-cache/test",
      ],
    ] as const) {
      for (const area of [
        "apps/infra/src",
        "apps/infra/test",
        "apps/site/src",
      ]) {
        fixture(area, source).rejects(message);
      }

      fixture(owner, source).passes();
    }

    fixture(
      "apps/memes/src",
      'import { TemplateId } from "@rat-stack/memes/template";'
    ).passes();
  });

  lintTest(
    "lets only registered dependents import an unmounted cartridge",
    (fixture) => {
      for (const { dependents, name, specifier } of unmountedCartridges) {
        const source = `export * from "${specifier}";`;

        for (const area of [
          "apps/site/src",
          "apps/cli/src",
          "apps/infra/src",
        ]) {
          fixture(area, source).rejects(
            `This module imports the unmounted ${name} cartridge.`
          );
        }

        for (const owner of [cartridgeDirectory(name), ...dependents]) {
          fixture(`${owner}/src`, source).passes();
        }
      }
    }
  );

  lintTest(
    "lets only the CLI seam import warm check, and names it in production code",
    (fixture) => {
      for (const source of [
        'import { WarmCheck } from "@rat-stack/warm-check";',
        'export * from "@rat-stack/warm-check/client";',
        'const server = import("@rat-stack/warm-check/server");',
        'type Off = typeof import("@rat-stack/warm-check/off");',
        'export * from "../../../../packages/warm-check/src/engine.js";',
      ]) {
        for (const area of [
          "apps/cli/src",
          "apps/cli/test",
          "apps/site/src",
          "packages/devtools/src",
        ]) {
          fixture(area, source).rejects(
            "This module reaches the warm check cartridge directly."
          );
        }

        for (const area of [
          "apps/site/src",
          "apps/web/src",
          "packages/x/src",
        ]) {
          fixture(area, source).rejects(
            "Warm check (@rat-stack/warm-check) starts a compiler process"
          );
        }

        fixture("packages/warm-check/src", source).passes();
      }

      fixture(
        "packages/warm-check/src",
        'export { devtools } from "@rat-stack/devtools";'
      ).rejects("Devtools and test people");
    }
  );

  lintTest("lets only the site seam import the crash cartridge", (fixture) => {
    for (const source of [
      'import { CrashArchive } from "@rat-stack/crash";',
      'export * from "@rat-stack/crash/site";',
      'const archive = import("@rat-stack/crash/r2");',
      'type Off = typeof import("@rat-stack/crash/off");',
      'export * from "../../../../packages/crash/src/crash-tail.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the crash cartridge directly."
        );
      }

      fixture("packages/crash/test", source).passes();
    }
  });

  lintTest("lets only the site seam import the tarpit", (fixture) => {
    for (const source of [
      'import { mountTarpit } from "@rat-stack/tarpit";',
      'export { tarpit } from "@rat-stack/tarpit/cloudflare";',
      'const off = import("@rat-stack/tarpit/off");',
      'export * from "../../../../packages/tarpit/src/cloudflare.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the tarpit cartridge directly."
        );
      }

      fixture("packages/tarpit/test", source).passes();
    }
  });

  lintTest("lets only the site seam import the agent front door", (fixture) => {
    for (const source of [
      'import { agentRoutes } from "@rat-stack/agent-front-door";',
      'export * from "@rat-stack/agent-front-door/cloudflare";',
      'const disabled = import("@rat-stack/agent-front-door/mcp");',
      'export * from "../../../../packages/agent-front-door/src/cloudflare.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the agent front door cartridge directly."
        );
      }

      fixture("packages/agent-front-door/test", source).passes();
    }
  });

  lintTest(
    "lets only the site seam import the interest cartridge",
    (fixture) => {
      for (const source of [
        'import { interestRoutes } from "@rat-stack/interest";',
        'export * from "@rat-stack/interest/cloudflare";',
        'const disabled = import("@rat-stack/interest/off");',
        'export * from "../../../../packages/interest/src/cloudflare.js";',
      ]) {
        for (const area of [
          "apps/site/src",
          "apps/site/test",
          "apps/infra/src",
          "packages/core/test",
        ]) {
          fixture(area, source).rejects(
            "This module reaches the interest cartridge directly."
          );
        }

        fixture("packages/interest/test", source).passes();
      }
    }
  );

  lintTest(
    "lets only the site seam import the Catalog cartridge",
    (fixture) => {
      for (const source of [
        'import { catalogStack } from "@rat-stack/catalog-server/site";',
        'export * from "@rat-stack/catalog-server/CatalogWorker";',
        'type Adapter = typeof import("@rat-stack/catalog-server");',
        'const adapter = require("@rat-stack/catalog-server/site");',
        'const adapter = import("@rat-stack/catalog-server/site");',
        'export * from "../../../../apps/catalog/src/site.js";',
        'export * from "@rat-stack/catalog/OperatorApi.api";',
        'export * from "../../../../packages/catalog/src/Catalog.model.js";',
      ]) {
        for (const area of [
          "apps/site/src",
          "apps/site/test",
          "apps/infra/src",
          "packages/core/test",
        ]) {
          fixture(area, source).rejects(
            "This module reaches the Catalog cartridge directly."
          );
        }

        fixture("apps/catalog/test", source).passes();
      }

      fixture(
        "packages/catalog/test",
        'import { Catalog } from "@rat-stack/catalog/Catalog.model";'
      ).passes();
    }
  );

  lintTest("lets only the site seam import learn feedback", (fixture) => {
    for (const source of [
      'import { feedbackInfrastructure } from "@rat-stack/learn-feedback";',
      'export * from "@rat-stack/learn-feedback/cloudflare";',
      'type Auth = typeof import("@rat-stack/learn-feedback");',
      'const adapter = require("@rat-stack/learn-feedback");',
      'const adapter = import("@rat-stack/learn-feedback");',
      'export * from "../../../../packages/learn-feedback/src/private-worker.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the learn feedback cartridge directly."
        );
      }

      fixture("packages/learn-feedback/test", source).passes();
    }
  });

  lintTest("keeps Swag server imports behind the site seam", (fixture) => {
    for (const source of [
      'import { swagStack } from "@rat-stack/swag-server/site";',
      'export * from "@rat-stack/swag-server/SwagWorker";',
      'type Desk = typeof import("@rat-stack/swag-server/swag-desk");',
      'const adapter = require("@rat-stack/swag-server");',
      'const adapter = import("@rat-stack/swag-server/site");',
      'export * from "../../../../apps/swag/src/swag-request.ts";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the Swag cartridge directly."
        );
      }

      fixture("apps/swag/test", source).passes();
    }

    fixture(
      "apps/site/scripts",
      'import { SHELF } from "@rat-stack/swag/Shelf/Shelf.id";'
    ).passes();
  });

  lintTest("lets only the site seam import Workshop", (fixture) => {
    for (const source of [
      'import { workshopRoutes } from "@rat-stack/workshop";',
      'export * from "@rat-stack/workshop/cloudflare";',
      'const disabled = import("@rat-stack/workshop/off");',
      'export * from "../../../../packages/workshop/src/cloudflare.js";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "apps/infra/src",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the Workshop cartridge directly."
        );
      }

      fixture("packages/workshop/test", source).passes();
    }
  });

  lintTest("lets only the site seam import the events cartridge", (fixture) => {
    for (const source of [
      'import { events } from "@rat-stack/events/site";',
      'import { withEventCapture } from "@rat-stack/events";',
      'export { memoryEvents } from "@rat-stack/events/site";',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "packages/intake-live/src",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the events cartridge directly."
        );
      }

      fixture("packages/events/test", source).passes();
    }
  });

  lintTest("lets only the site seam import the flags cartridge", (fixture) => {
    for (const source of [
      'import * as flags from "@rat-stack/flags";',
      'export { flagValueKey } from "@rat-stack/flags/kv";',
      'const adapter = import("@rat-stack/flags/cloudflare");',
      'const config = require("@rat-stack/flags/config");',
      'type Flags = typeof import("@rat-stack/flags/memory");',
    ]) {
      for (const area of [
        "apps/site/src",
        "apps/site/test",
        "packages/core/test",
      ]) {
        fixture(area, source).rejects(
          "This module reaches the flags cartridge directly."
        );
      }

      fixture("packages/flags/test", source).passes();
    }

    fixture(
      "apps/site/src",
      'export * from "../../../../packages/flags/src/kv.js";'
    ).rejects("This module reaches the flags cartridge directly.");
    fixture(
      "apps/site/test",
      'import { flagValueKey } from "../../src/flags.js";'
    ).passes();
    fixture(
      "apps/site/src",
      'import { Flags } from "@rat-stack/core/flags";'
    ).passes();
  });

  lintTest("blocks package imports from application code", (fixture) => {
    const result = fixture(
      "packages/core/test",
      'import * as application from "../../../../apps/cli/src/cli.ts";\n\nexport const source = application;\n'
    );

    result.rejects("Packages cannot import application code.");
  });

  lintTest(
    "blocks domain imports from the capability projection package",
    (fixture) => {
      const result = fixture(
        "packages/capability/test",
        'import * as domain from "../../../../packages/core/src/index.ts";\n\nexport const source = domain;\n'
      );

      result.rejects(
        "packages/capability cannot import packages/core domain code."
      );
    }
  );

  lintTest("keeps Stack wiring inside apps/infra", (fixture) => {
    const result = fixture(
      "apps/cli/src",
      'import * as stack from "../../../infra/alchemy.run.ts";\n\nexport const applicationStack = stack;\n'
    );

    result.rejects("This module imports Stack wiring from apps/infra.");
  });

  lintTest(
    "blocks aliased require, module.require, import-equals, and asserted module strings",
    (fixture) => {
      const aliased = fixture(
        "packages/core/src",
        'const load = require;\n\nload("../../../../apps/cli/src/cli.ts");\n'
      );

      const moduleRequire = fixture(
        "packages/core/src",
        'module.require("../../../../apps/cli/src/cli.ts");\n'
      );

      const destructuredRequire = fixture(
        "packages/core/src",
        'const { require: load } = module;\nload("../../../../apps/cli/src/cli.ts");\n'
      );

      const importEquals = fixture(
        "packages/core/src",
        'import cli = require("../../../../apps/cli/src/cli.ts");\nexport { cli };\n'
      );

      const asserted = fixture(
        "packages/core/src",
        'import("../../../../apps/cli/src/cli.ts" as string);\n'
      );

      const createRequire = fixture(
        "packages/core/src",
        'import { createRequire } from "node:module";\n\nconst load = createRequire(import.meta.url);\nload("../../../../apps/cli/src/cli.ts");\n'
      );

      aliased.rejects("Packages cannot import application code.");
      moduleRequire.rejects("Packages cannot import application code.");
      destructuredRequire.rejects("Packages cannot import application code.");
      importEquals.rejects("Packages cannot import application code.");
      asserted.rejects("Packages cannot import application code.");
      createRequire.rejects("Packages cannot import application code.");
    }
  );

  for (const [name, specifier] of [
    ["Node builtins", "node:fs"],
    ["Alchemy", "alchemy/AdoptPolicy"],
    ["Cloudflare Workers", "cloudflare:workers"],
    ["server-only packages", "server-only"],
    ["server-marked modules", "./database.server.js"],
    ["infra app modules", "@rat-stack/infra"],
  ]) {
    lintTest(`blocks ${name} imports in feature modules`, (fixture) => {
      const result = fixture(
        "apps/cli/src/features",
        `import * as importedModule from ${JSON.stringify(specifier)};\n\nexport const value = importedModule;\n`
      );

      result.rejects(
        "Feature and client modules cannot import Node, Alchemy, Worker, infra, or server-only modules."
      );
    });
  }

  lintTest(
    "applies the server import boundary to client modules too",
    (fixture) => {
      const result = fixture(
        "apps/cli/src/client",
        'import "server-only";\n\nexport const client = true;\n'
      );

      result.rejects(
        "Feature and client modules cannot import Node, Alchemy, Worker, infra, or server-only modules."
      );
    }
  );

  lintTest("blocks unprefixed Node builtins in browser modules", (fixture) => {
    const result = fixture(
      "apps/cli/src/client",
      'import { readFile } from "fs/promises";\n\nexport const read = readFile;\n'
    );

    result.rejects(
      "Feature and client modules cannot import Node, Alchemy, Worker, infra, or server-only modules."
    );
  });

  for (const area of ["apps/cli/src/client", "apps/cli/src/features"]) {
    lintTest(
      `allows only browser-safe contract entry points in ${area}`,
      (fixture) => {
        const result = fixture(
          area,
          'import * as contracts from "@rat-stack/core/contracts";\nimport { toRpcGroup } from "@rat-stack/capability/rpc-group";\n\nexport const browserContract = { contracts, toRpcGroup };\n'
        );

        result.passes();
      }
    );
  }

  lintTest(
    "resolves renamed workspace scopes for browser-safe contracts",
    (fixture) => {
      const result = fixture(
        "apps/cli/src/client",
        'import * as contracts from "@sample/core/contracts";\nimport { toRpcGroup } from "@sample/capability/rpc-group";\n\nexport const browserContract = { contracts, toRpcGroup };\n'
      );

      result.passes();
    }
  );

  for (const [name, specifier] of [
    ["the core implementation barrel", "@rat-stack/core"],
    ["a renamed core implementation barrel", "@sample/core"],
    [
      "the capability implementation entry point",
      "@rat-stack/capability/implement",
    ],
    [
      "a renamed capability implementation entry point",
      "@sample/capability/implement",
    ],
    [
      "an application capability handler",
      "../../../../site/src/capabilities/search.ts",
    ],
  ]) {
    lintTest(`blocks ${name} from browser modules`, (fixture) => {
      const result = fixture(
        "apps/cli/src/client",
        `import * as implementation from ${JSON.stringify(specifier)};\n\nexport const source = implementation;\n`
      );

      result.rejects(
        "Feature and client modules can import only browser-safe contract entry points."
      );
    });
  }

  lintTest("keeps fetch calls out of feature modules", (fixture) => {
    const result = fixture(
      "apps/cli/src/features",
      'export const send = () => fetch("/rpc");\n'
    );

    result.rejects("Features cannot use fetch or construct transport clients.");
  });

  for (const source of [
    'import * as Api from "effect/http-api";\nexport const client = Api;',
    'import * as Client from "effect/http/HttpClient";\nexport const client = Client.make();',
    'import * as Client from "effect/rpc/RpcClient";\nexport const client = Client.make();',
    'import * as Client from "effect/reactivity/AtomRpc";\nexport const client = Client;',
    'const Client = require("effect/http-api");\nexport const client = Client;',
    'export const client = () => import("effect/http-api");',
  ]) {
    lintTest(
      `blocks stable transport entrypoints in features: ${source}`,
      (fixture) => {
        fixture("apps/cli/src/features", source).rejects(
          "Features cannot use fetch or construct transport clients."
        );
        fixture("apps/cli/src/client", source).passes();
      }
    );
  }

  lintTest(
    "keeps RPC client construction out of feature modules",
    (fixture) => {
      const result = fixture(
        "apps/cli/src/features",
        'import { RpcClient } from "effect/unstable/rpc";\n\nexport const client = RpcClient.make();\n'
      );

      result.rejects(
        "Features cannot use fetch or construct transport clients."
      );
    }
  );

  lintTest("keeps AtomRpc access out of feature modules", (fixture) => {
    const result = fixture(
      "apps/cli/src/features",
      'import { AtomRpc } from "effect/unstable/reactivity/AtomRpc";\n\nexport const query = AtomRpc;\n'
    );

    result.rejects("Features cannot use fetch or construct transport clients.");
  });

  lintTest(
    "keeps HTTP client construction out of feature modules",
    (fixture) => {
      const result = fixture(
        "apps/cli/src/features",
        "class HttpClient {}\n\nexport const client = new HttpClient();\n"
      );

      result.rejects(
        "Features cannot use fetch or construct transport clients."
      );
    }
  );

  lintTest(
    "tracks aliased transport factories and global fetch references",
    (fixture) => {
      const factory = fixture(
        "apps/cli/src/features",
        'import { createHttpClient as makeClient } from "effect/unstable/httpapi/HttpClient";\n\nexport const client = makeClient();\n'
      );

      const fetchCall = fixture(
        "apps/cli/src/features",
        'export const send = fetch.call(globalThis, "/rpc");\n'
      );

      const fetchAlias = fixture(
        "apps/cli/src/features",
        "export const send = fetch;\n"
      );

      const namespaceClient = fixture(
        "apps/cli/src/features",
        'import * as Client from "effect/unstable/rpc/RpcClient";\n\nexport const client = Client.make();\n'
      );

      const namespaceHttpApi = fixture(
        "apps/cli/src/features",
        'import * as HttpApi from "effect/unstable/httpapi";\n\nexport const api = HttpApi;\n'
      );

      const namespacedConstructor = fixture(
        "apps/cli/src/features",
        'import * as Client from "effect/unstable/rpc/RpcClient";\n\nexport const client = new Client.RpcClient();\n'
      );

      const localFactory = fixture(
        "apps/cli/src/features",
        "export const build = (makeClient: () => object) => makeClient();\n"
      );

      const requiredClient = fixture(
        "apps/cli/src/features",
        'const Client = require("effect/unstable/rpc/RpcClient");\nexport const client = Client.make();\n'
      );

      const dynamicClient = fixture(
        "apps/cli/src/features",
        'export const load = () => import("effect/unstable/rpc/RpcClient");\n'
      );

      factory.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      fetchCall.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      fetchAlias.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      namespaceClient.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      namespacedConstructor.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      namespaceHttpApi.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      requiredClient.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      dynamicClient.rejects(
        "Features cannot use fetch or construct transport clients."
      );
      localFactory.passes();
    }
  );

  lintTest("allows the client module to own transport", (fixture) => {
    const result = fixture(
      "apps/cli/src/client",
      'import { RpcClient } from "effect/unstable/rpc";\n\nexport const client = RpcClient.make();\n'
    );

    result.passes();
  });

  lintTest(
    "blocks hand-rolled RPC, HTTP, and MCP surfaces outside the capability package",
    (fixture) => {
      const rpc = fixture(
        "apps/web/src/server",
        'import { Rpc } from "effect/unstable/rpc";\n\nexport const athlete = Rpc.make("athlete");\n'
      );

      const endpoint = fixture(
        "packages/core/src",
        'import { HttpApiEndpoint } from "effect/unstable/httpapi";\n\nexport const route = HttpApiEndpoint.post("route", "/route");\n'
      );

      const aliased = fixture(
        "apps/web/src/server",
        'import { HttpApiEndpoint as Endpoint } from "effect/unstable/httpapi";\n\nexport const route = Endpoint.get("route", "/route");\n'
      );

      const namespaced = fixture(
        "apps/web/src/server",
        'import * as Rpcs from "effect/unstable/rpc";\n\nexport const athlete = Rpcs.RpcGroup.make();\n'
      );

      rpc.rejects("Rpc.make hand-rolls a surface.");
      endpoint.rejects("HttpApiEndpoint.post hand-rolls a surface.");
      aliased.rejects("HttpApiEndpoint.get hand-rolls a surface.");
      namespaced.rejects("RpcGroup.make hand-rolls a surface.");
    }
  );

  lintTest(
    "blocks computed and namespaced surface constructors without mistaking computed identifiers for names",
    (fixture) => {
      const computed = fixture(
        "apps/web/src/server",
        'import { Rpc } from "effect/unstable/rpc";\n\nexport const route = Rpc["make"]("route");\n'
      );

      const namespaceModule = fixture(
        "apps/web/src/server",
        'import * as R from "effect/unstable/rpc/Rpc";\n\nexport const route = R.make("route");\n'
      );

      const call = fixture(
        "apps/web/src/server",
        'import { Rpc } from "effect/unstable/rpc";\n\nexport const route = Rpc.make.call(Rpc, "route");\n'
      );

      const computedIdentifier = fixture(
        "apps/web/src/server",
        'import { Rpc } from "effect/unstable/rpc";\n\nconst make = "other";\nexport const route = Rpc[make]("route");\n'
      );

      const destructuredMethod = fixture(
        "apps/web/src/server",
        'import * as R from "effect/unstable/rpc/Rpc";\n\nconst { make: build } = R;\nexport const route = build("route");\n'
      );

      const requiredNamespace = fixture(
        "apps/web/src/server",
        'const Rpc = require("effect/unstable/rpc/Rpc");\nexport const route = Rpc.make("route");\n'
      );

      const dynamicNamespace = fixture(
        "apps/web/src/server",
        'const Rpc = await import("effect/unstable/rpc/Rpc");\nexport const route = Rpc.make("route");\n'
      );

      const destructuredRequire = fixture(
        "apps/web/src/server",
        'const { require: load } = module;\nconst Rpc = load("effect/unstable/rpc/Rpc");\nexport const route = Rpc.make("route");\n'
      );

      computed.rejects("Rpc.make hand-rolls a surface.");
      namespaceModule.rejects("Rpc.make hand-rolls a surface.");
      call.rejects("Rpc.make hand-rolls a surface.");
      destructuredMethod.rejects("Rpc.make hand-rolls a surface.");
      requiredNamespace.rejects("Rpc.make hand-rolls a surface.");
      dynamicNamespace.rejects("Rpc.make hand-rolls a surface.");
      destructuredRequire.rejects("Rpc.make hand-rolls a surface.");
      computedIdentifier.passes();
    }
  );

  lintTest(
    "blocks direct, computed, and aliased WebMCP registrations outside the projection",
    (fixture) => {
      for (const registration of [
        "document.modelContext?.registerTool(tool);",
        'navigator.modelContext["registerTool"](tool);',
        "const { registerTool: register } = context; register(tool);",
      ]) {
        fixture("apps/web/src/client", registration).rejects(
          "registerTool hand-rolls a browser surface."
        );
      }
    }
  );

  lintTest("lets packages/capability build surfaces", (fixture) => {
    const result = fixture(
      "packages/capability/src",
      'import { Rpc } from "effect/unstable/rpc";\n\nexport const projected = Rpc.make("projected");\n'
    );

    result.passes();
  });

  lintTest(
    "keeps browser globals out of server and package code",
    (fixture) => {
      const route = fixture(
        "apps/web/src/routes",
        "export const here = () => window.location.href;\n"
      );

      const core = fixture(
        "packages/core/src",
        "export const title = () => document.title;\n"
      );

      const throughGlobal = fixture(
        "apps/web/src/server",
        'export const here = () => globalThis.window.location.href;\nexport const title = () => self["document"].title;\n'
      );

      const serverGlobal = fixture(
        "apps/web/src/server",
        "export const send = (request: Request) => globalThis.fetch(request);\n"
      );

      route.rejects("window exists only in a browser.");
      core.rejects("document exists only in a browser.");
      throughGlobal.rejects("window exists only in a browser.");
      throughGlobal.rejects("document exists only in a browser.");
      serverGlobal.passes();
    }
  );

  lintTest(
    "blocks bare browser globals and aliases on the server",
    (fixture) => {
      const bare = fixture(
        "apps/web/src/server",
        "consume(window);\nexport let target: unknown;\ntarget = document;\nexport const here = navigator;\nexport const keyed = values[window];\n"
      );

      const aliases = fixture(
        "apps/web/src/server",
        'const root = globalThis;\nexport const here = root["window"].location.href;\nconst { document: documentTitle } = self;\nexport const title = documentTitle;\n'
      );

      const templateKey = fixture(
        "apps/web/src/server",
        "export const title = globalThis[`document`].title;\n"
      );

      const typeOnlyShadow = fixture(
        "apps/web/src/server",
        "interface document { readonly title: string }\n\nexport const title: document = document;\n"
      );

      bare.rejects("exists only in a browser.");
      aliases.rejects("exists only in a browser.");
      templateKey.rejects("exists only in a browser.");
      typeOnlyShadow.rejects("exists only in a browser.");
    }
  );

  lintTest(
    "allows browser globals in client and feature modules",
    (fixture) => {
      const client = fixture(
        "apps/web/src/client",
        'export const saved = () => localStorage.getItem("rat");\n'
      );

      const guard = fixture(
        "apps/web/src/routes",
        'export const inBrowser = () => typeof window !== "undefined";\n'
      );

      client.passes();
      guard.passes();
    }
  );

  lintTest(
    "ignores local bindings that share a browser global's name",
    (fixture) => {
      const parameter = fixture(
        "packages/core/src",
        "export const width = (window: { readonly size: number }) => window.size;\n"
      );

      const binding = fixture(
        "apps/web/src/server",
        'const document = { title: "rat" };\n\nexport const title = () => document.title;\n'
      );

      parameter.passes();
      binding.passes();
    }
  );

  lintTest(
    "keeps devtools and test people out of production code",
    (fixture) => {
      const worker = fixture(
        "apps/web/src/server",
        'import { devtools } from "@rat-stack/devtools";\n\nexport const tools = devtools;\n'
      );

      const testPeople = fixture(
        "apps/site/src",
        'import { ratTestPerson } from "@rat-stack/auth/devtools";\n\nexport const person = ratTestPerson;\n'
      );

      worker.rejects("Devtools and test people");
      testPeople.rejects("Devtools and test people");
    }
  );

  lintTest(
    "blocks devtools through require, distribution paths, and production test folders",
    (fixture) => {
      const required = fixture(
        "apps/web/src/server",
        'export const tools = require("@rat-stack/devtools");\n'
      );

      const authDistribution = fixture(
        "apps/web/src/server",
        'import { ratTestPerson } from "@rat-stack/auth/dist/devtools.js";\nexport const person = ratTestPerson;\n'
      );

      const sourceTest = fixture(
        "apps/web/src/test",
        'import { devtools } from "@rat-stack/devtools";\nexport const tool = devtools;\n'
      );

      const authBarrel = fixture(
        "packages/auth/src",
        'export { ratTestPerson } from "@rat-stack/auth/devtools";\n'
      );

      const typeImport = fixture(
        "apps/web/src/server",
        'type Devtools = import("@rat-stack/devtools").Devtools;\nexport type Tools = Devtools;\n'
      );

      required.rejects("Devtools and test people");
      authDistribution.rejects("Devtools and test people");
      sourceTest.rejects("Devtools and test people");
      authBarrel.rejects("Devtools and test people");
      typeImport.rejects("Devtools and test people");
    }
  );

  lintTest("allows devtools in a dev folder, the CLI, and tests", (fixture) => {
    const dev = fixture(
      "apps/web/src/dev",
      'import { ratTestPerson, runAsPerson } from "@rat-stack/auth/devtools";\nimport { devtools } from "@rat-stack/devtools";\n\nexport const wiring = { devtools, ratTestPerson, runAsPerson };\n'
    );

    const cli = fixture(
      "apps/cli/src",
      'import { devtools } from "@rat-stack/devtools";\n\nexport const tools = devtools;\n'
    );

    const test = fixture(
      "apps/web/test",
      'import { devtools } from "@rat-stack/devtools";\n\nexport const tools = devtools;\n'
    );

    dev.passes();
    cli.passes();
    test.passes();
  });

  lintTest(
    "keeps production code from importing an app's dev folder",
    (fixture) => {
      const result = fixture(
        "apps/web/src/server",
        'import { wiring } from "../../dev/wiring.ts";\n\nexport const devWiring = wiring;\n'
      );

      result.rejects("Only modules inside apps/web/src/dev may import it.");
    }
  );

  lintTest("treats the dev client and features as browser code", (fixture) => {
    const overlay = fixture(
      "apps/web/src/dev/features/overlay",
      'export const toggle = () => window.addEventListener("keydown", () => undefined);\n'
    );

    const contracts = fixture(
      "apps/web/src/dev/client",
      'import { devtoolsContracts } from "@rat-stack/devtools/contracts";\n\nexport const contracts = devtoolsContracts;\n'
    );

    const server = fixture(
      "apps/web/src/dev/client",
      'import { devtools } from "@rat-stack/devtools";\n\nexport const tools = devtools;\n'
    );

    overlay.passes();
    contracts.passes();
    server.rejects(
      "Feature and client modules can import only browser-safe contract entry points"
    );
  });
});
