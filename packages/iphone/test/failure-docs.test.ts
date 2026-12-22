import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, SchemaAST } from "effect";

import * as contracts from "../src/contracts.js";

const failureTags = (ast: SchemaAST.AST): readonly string[] => {
  if (SchemaAST.isUnion(ast)) {
    return ast.types.flatMap(failureTags);
  }

  const tag = SchemaAST.isObjects(ast)
    ? ast.propertySignatures.find(({ name }) => name === "_tag")?.type
    : undefined;

  return [
    tag !== undefined && SchemaAST.isLiteral(tag)
      ? String(tag.literal)
      : "untagged failure",
  ];
};

const contractTags = new Set(
  Object.values(contracts).flatMap((value) =>
    "failure" in value
      ? failureTags(SchemaAST.toEncoded(value.failure.ast))
      : []
  )
);

it.effect(
  "the README tells the host how to recover from every contract failure",
  () =>
    Effect.gen(function* failureDocs() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const readme = yield* fs.readFileString(
        path.resolve(import.meta.dirname, "../README.md")
      );

      const section =
        /^## Failures\n(?<body>[\s\S]*?)^## /mu.exec(readme)?.groups?.body ??
        "";

      const documented = section
        .split(/^### /mu)
        .flatMap(
          (entry) =>
            /^`(?<tag>\w+)`\n\n\S.*\n\nNext step: \S/u.exec(entry)?.groups
              ?.tag ?? []
        );

      expect(contractTags).toContain("Unavailable");
      expect(documented.toSorted()).toEqual([...contractTags].toSorted());
    }).pipe(Effect.provide(NodeServices.layer))
);
