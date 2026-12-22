// @effect-diagnostics nodeBuiltinImport:off -- This Oxlint plugin runs as Node tooling and reads repository files directly.
import { existsSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type {
  Context,
  Definition,
  ESTree,
  Scope,
  Variable,
} from "@oxlint/plugins";

import {
  cartridgeDirectory,
  cartridgePackage,
  cliCartridges,
  infraCartridges,
  removableCartridges,
  siteCartridges,
  unmountedCartridges,
} from "./cartridge-seams.ts";

type RuleContext = Context;

type NodeOfType<Type extends ESTree.Node["type"]> = Extract<
  ESTree.Node,
  { type: Type }
>;

type PropertyNode = NodeOfType<"Property">;

type StaticKeyValue = NodeOfType<"Literal">["value"] | null;

const repoRoot = path.resolve(import.meta.dirname, "..");

const clientNames = new Set([
  "AtomRpc",
  "FetchHttpClient",
  "HttpClient",
  "RpcClient",
]);

const clientFactories = new Set([
  "createHttpClient",
  "createRpcClient",
  "makeHttpClient",
  "makeRpcClient",
]);

const surfaceConstructorNames = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiGroup",
  "Rpc",
  "RpcGroup",
  "Tool",
  "Toolkit",
]);

const browserContractModules = new Set([
  "packages/capability/rpc-group",
  "packages/capability/web-mcp",
  "packages/core/contracts",
  "packages/devtools/contracts",
]);

const domainPackages = new Set(["catalog", "memes", "swag"]);

const workspacePath = (filename: string) => {
  const relative = path
    .relative(repoRoot, path.resolve(filename))
    .split(path.sep)
    .join("/");

  const match = /(?:^|\/)(?<workspace>(?:apps|packages)\/.+)$/u.exec(relative);

  return match?.groups?.workspace ?? relative;
};

const isWithin = (filename: string, directory: string) =>
  filename === directory || filename.startsWith(`${directory}/`);

const isPackage = (filename: string) => isWithin(filename, "packages");

const isCapabilityPackage = (filename: string) =>
  isWithin(filename, "packages/capability");

const isInfraApp = (filename: string) => isWithin(filename, "apps/infra");

const isFeature = (filename: string) =>
  /^apps\/[^/]+\/src\/(?:dev\/)?features\/.+/u.test(filename);

const isBrowserZone = (filename: string) =>
  isFeature(filename) ||
  /^apps\/[^/]+\/src\/(?:dev\/)?client\/.+/u.test(filename);

const unwrapExpression = (node: ESTree.Expression): ESTree.Expression => {
  if (
    node.type === "ParenthesizedExpression" ||
    node.type === "TSAsExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSInstantiationExpression" ||
    node.type === "TSTypeAssertion"
  ) {
    return unwrapExpression(node.expression);
  }

  return node;
};

const isStringModule = (node: ESTree.Expression): string | null => {
  const expression = unwrapExpression(node);

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- ESTree Literal also represents numbers and booleans, so module sources need a string boundary check.
  if (expression.type === "Literal" && typeof expression.value === "string") {
    return expression.value;
  }

  if (
    expression.type === "TemplateLiteral" &&
    expression.expressions.length === 0
  ) {
    const value =
      expression.quasis[0]?.value.cooked ?? expression.quasis[0]?.value.raw;

    return value ?? null;
  }

  return null;
};

const normalizeWorkspacePath = (
  filename: string,
  specifier: string
): string | null => {
  if (specifier.startsWith(".")) {
    return path.posix.normalize(
      path.posix.join(path.posix.dirname(filename), specifier)
    );
  }

  if (specifier.startsWith("apps/") || specifier.startsWith("packages/")) {
    return path.posix.normalize(specifier);
  }

  if (specifier.startsWith("/")) {
    return workspacePath(specifier);
  }

  const workspacePackage = /^@[^/]+\/(?<name>[^/]+)(?:\/(?<suffix>.*))?$/u.exec(
    specifier
  );

  if (workspacePackage === null) {
    return null;
  }

  const name = workspacePackage.groups?.name;

  if (name === undefined) {
    return null;
  }

  const suffix = workspacePackage.groups?.suffix ?? "";
  const appPackage = path.posix.join("apps", name, suffix);
  const libraryPackage = path.posix.join("packages", name, suffix);

  const cartridge = removableCartridges.find((entry) =>
    isWithin(specifier, cartridgePackage(entry.name))
  );

  if (cartridge !== undefined) {
    return path.posix.join(cartridgeDirectory(cartridge.name), suffix);
  }

  if (domainPackages.has(name)) {
    return libraryPackage;
  }

  if (existsSync(path.join(repoRoot, "apps", name))) {
    return appPackage;
  }

  if (existsSync(path.join(repoRoot, "packages", name))) {
    return libraryPackage;
  }

  if (existsSync(path.join(repoRoot, "apps", name))) {
    return appPackage;
  }

  return null;
};

const reachesPastSeam = (
  filename: string,
  target: string,
  entry: (
    | typeof siteCartridges
    | typeof infraCartridges
    | typeof cliCartridges
  )[number]
) => {
  const owner = cartridgeDirectory(entry.name);
  const model = "model" in entry ? entry.model : undefined;

  const reachesModel =
    model !== undefined &&
    isWithin(target, model) &&
    !isWithin(filename, model);

  return (
    (isWithin(target, owner) || reachesModel) &&
    !isWithin(filename, owner) &&
    filename !== entry.seam &&
    !entry.extraSeams.some((allowed) => allowed === filename)
  );
};

const checkCartridgeSeams = (
  context: RuleContext,
  filename: string,
  node: ESTree.Node,
  target: string
) => {
  for (const entry of siteCartridges) {
    if (reachesPastSeam(filename, target, entry)) {
      context.report({ messageId: entry.messageId, node });
    }
  }

  for (const entry of infraCartridges) {
    if (reachesPastSeam(filename, target, entry)) {
      context.report({ messageId: entry.messageId, node });
    }
  }

  for (const entry of cliCartridges) {
    if (reachesPastSeam(filename, target, entry)) {
      context.report({ messageId: entry.messageId, node });
    }
  }

  for (const { dependents, name } of unmountedCartridges) {
    const owner = cartridgeDirectory(name);

    if (
      isWithin(target, owner) &&
      !isWithin(filename, owner) &&
      !dependents.some((dependent) => isWithin(filename, dependent))
    ) {
      context.report({
        data: { cartridge: name },
        messageId: "unmountedCartridge",
        node,
      });
    }
  }
};

const importModule = (
  context: RuleContext,
  filename: string,
  node: ESTree.Node,
  specifier: string
) => {
  const target = normalizeWorkspacePath(filename, specifier);

  if (
    target !== null &&
    isPackage(filename) &&
    !isWithin(filename, "packages/events") &&
    /^packages\/events\/(?:src\/)?basin(?:\.[cm]?[jt]s)?$/u.test(target)
  ) {
    context.report({ messageId: "eventsBasinOwner", node });
  }

  if (target !== null) {
    checkCartridgeSeams(context, filename, node, target);
  }

  if (target !== null && isPackage(filename) && isWithin(target, "apps")) {
    context.report({ messageId: "packageApp", node });
  }

  if (
    target !== null &&
    isCapabilityPackage(filename) &&
    isWithin(target, "packages/core")
  ) {
    context.report({ messageId: "capabilityDomain", node });
  }

  if (
    target !== null &&
    !isInfraApp(filename) &&
    isWithin(target, "apps/infra")
  ) {
    context.report({ messageId: "infraOwner", node });
  }
};

const browserCapabilityModule = (filename: string, specifier: string) => {
  const target = normalizeWorkspacePath(filename, specifier);

  if (
    specifier.startsWith("@") &&
    target !== null &&
    browserContractModules.has(target)
  ) {
    return false;
  }

  return (
    target !== null &&
    (isWithin(target, "packages/capability") ||
      isWithin(target, "packages/core") ||
      isWithin(target, "packages/devtools") ||
      /^apps\/[^/]+\/src\/capabilities(?:\/|$)/u.test(target))
  );
};

const browserServerModule = (filename: string, specifier: string) => {
  const normalized = specifier.toLowerCase();
  const target = normalizeWorkspacePath(filename, specifier);

  return (
    isBuiltin(specifier) ||
    normalized.startsWith("node:") ||
    /^alchemy(?:\/|$)/u.test(normalized) ||
    normalized.startsWith("@alchemy.run/") ||
    normalized === "cloudflare:workers" ||
    normalized === "@effect/platform-node" ||
    normalized.startsWith("@effect/platform-node/") ||
    normalized === "server-only" ||
    normalized.startsWith("server-only/") ||
    normalized.includes("/httpserver") ||
    /(?:^|\/)server(?:\/|$)/u.test(normalized) ||
    /\.server(?:\.[^/]*)?$/u.test(normalized) ||
    (target !== null && isWithin(target, "apps/infra"))
  );
};

const staticPropertyKeyName = (node: PropertyNode): string | undefined => {
  if (!node.computed && node.key.type === "Identifier") {
    return node.key.name;
  }

  let value: StaticKeyValue = null;

  if (node.computed && node.key.type === "Literal") {
    const { value: literalValue } = node.key;
    value = literalValue;
  }

  if (
    node.computed &&
    node.key.type === "TemplateLiteral" &&
    node.key.expressions.length === 0
  ) {
    const [firstQuasi] = node.key.quasis;
    value = firstQuasi?.value.cooked ?? firstQuasi?.value.raw ?? null;
  }

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- ESTree Literal also represents numbers and booleans, so object keys need a string check.
  return typeof value === "string" ? value : undefined;
};

const staticPropertyName = (node: ESTree.MemberExpression) => {
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }

  let value: StaticKeyValue = null;

  if (node.computed && node.property.type === "Literal") {
    const { value: literalValue } = node.property;
    value = literalValue;
  }

  if (
    node.computed &&
    node.property.type === "TemplateLiteral" &&
    node.property.expressions.length === 0
  ) {
    const [firstQuasi] = node.property.quasis;
    value = firstQuasi?.value.cooked ?? firstQuasi?.value.raw ?? null;
  }

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- ESTree Literal also represents numbers, booleans, and regexes, so a computed key needs a string check.
  return typeof value === "string" ? value : undefined;
};

const rootIdentifierNode = (
  node: ESTree.Expression
): ESTree.Expression | null => {
  let current = node;

  while (current.type === "MemberExpression") {
    current = current.object;
  }

  return current.type === "Identifier" ? current : null;
};

const importedName = (
  node: ESTree.ImportDeclaration["specifiers"][number]
): string | null => {
  if (node.type !== "ImportSpecifier") {
    return null;
  }

  if (node.imported.type === "Identifier") {
    return node.imported.name;
  }

  return node.imported.value;
};

const variableOf = (name: string, scope: Scope | null): Variable | undefined =>
  scope === null
    ? undefined
    : (scope.set.get(name) ?? variableOf(name, scope.upper));

const isStableVariable = (variable: Variable) =>
  variable.references.every(
    (reference) => !reference.isWrite() || reference.init
  );

interface ImportIdentity {
  readonly module: string;
  readonly name: string | null;
}

const importBindingIdentity = (
  definition: Definition
): ImportIdentity | null => {
  const { parent } = definition.node;

  if (
    definition.type !== "ImportBinding" ||
    parent?.type !== "ImportDeclaration"
  ) {
    return null;
  }

  const module = isStringModule(parent.source);

  if (module === null) {
    return null;
  }

  return {
    module,
    name:
      definition.node.type === "ImportSpecifier"
        ? importedName(definition.node)
        : null,
  };
};

const importIdentity = (
  expression: ESTree.Expression,
  scope: Scope | null,
  context: RuleContext,
  seen = new Set<Definition["node"]>()
): ImportIdentity | null => {
  const requireFunction = (
    candidate: ESTree.Expression,
    candidateScope: Scope | null,
    visited = new Set<Definition["node"]>()
  ): boolean => {
    const requireBinding = (name: string, bindingScope: Scope | null) => {
      const variable = variableOf(name, bindingScope);

      if (variable === undefined) {
        return name === "require";
      }

      const [definition] = variable.defs;

      if (
        definition?.type !== "Variable" ||
        definition.node.type !== "VariableDeclarator" ||
        definition.node.init === null ||
        !isStableVariable(variable) ||
        visited.has(definition.node)
      ) {
        return false;
      }

      visited.add(definition.node);

      const declarationScope = context.sourceCode.getScope(definition.node);

      if (definition.node.id.type === "ObjectPattern") {
        const initializer = unwrapExpression(definition.node.init);

        return (
          initializer.type === "Identifier" &&
          initializer.name === "module" &&
          variableOf("module", declarationScope) === undefined &&
          definition.node.id.properties.some(
            (property) =>
              property.type === "Property" &&
              property.value.type === "Identifier" &&
              property.value.name === name &&
              staticPropertyKeyName(property) === "require"
          )
        );
      }

      if (definition.node.id.type !== "Identifier") {
        return false;
      }

      return requireFunction(definition.node.init, declarationScope, visited);
    };

    const target = unwrapExpression(candidate);

    if (target.type === "Identifier") {
      return requireBinding(target.name, candidateScope);
    }

    if (target.type === "MemberExpression") {
      return (
        staticPropertyName(target) === "require" &&
        target.object.type === "Identifier" &&
        target.object.name === "module" &&
        variableOf("module", candidateScope) === undefined
      );
    }

    if (target.type === "CallExpression") {
      const identity = importIdentity(
        target.callee,
        candidateScope,
        context,
        visited
      );

      return (
        identity?.name === "createRequire" &&
        (identity.module === "module" || identity.module === "node:module")
      );
    }

    return false;
  };

  const loadedModuleIdentity = (
    candidate: ESTree.Expression,
    candidateScope: Scope | null
  ): ImportIdentity | null => {
    const target = unwrapExpression(candidate);

    if (target.type === "AwaitExpression") {
      return loadedModuleIdentity(target.argument, candidateScope);
    }

    if (target.type === "ImportExpression") {
      const module = isStringModule(target.source);

      return module === null ? null : { module, name: null };
    }

    if (target.type !== "CallExpression") {
      return null;
    }

    const [argument] = target.arguments;

    if (
      argument === undefined ||
      argument.type === "SpreadElement" ||
      !requireFunction(target.callee, candidateScope)
    ) {
      return null;
    }

    const module = isStringModule(argument);

    return module === null ? null : { module, name: null };
  };

  const importIdentityForPattern = (
    name: string,
    pattern: ESTree.ObjectPattern,
    initializer: ESTree.Expression,
    patternScope: Scope | null
  ): ImportIdentity | null => {
    const property = pattern.properties.find(
      (item) =>
        item.type === "Property" &&
        item.value.type === "Identifier" &&
        item.value.name === name
    );

    if (property?.type !== "Property") {
      return null;
    }

    const imported = staticPropertyKeyName(property);
    const namespace = importIdentity(initializer, patternScope, context, seen);

    if (
      namespace === null ||
      (namespace.name !== null &&
        !surfaceConstructorNames.has(namespace.name)) ||
      imported === undefined
    ) {
      return null;
    }

    const module =
      namespace.name === null
        ? namespace.module
        : `${namespace.module}/${namespace.name}`;

    return { module, name: imported };
  };

  const importIdentityForVariable = (
    name: string,
    variable: Variable
  ): ImportIdentity | null => {
    const [definition] = variable.defs;

    if (definition === undefined || seen.has(definition.node)) {
      return null;
    }

    seen.add(definition.node);

    const imported = importBindingIdentity(definition);

    if (imported !== null) {
      return imported;
    }

    if (
      definition.type !== "Variable" ||
      definition.node.type !== "VariableDeclarator" ||
      !isStableVariable(variable) ||
      definition.node.init === null
    ) {
      return null;
    }

    const initializer = definition.node.init;
    const declarationScope = context.sourceCode.getScope(definition.node);

    if (definition.node.id.type === "ObjectPattern") {
      return importIdentityForPattern(
        name,
        definition.node.id,
        initializer,
        declarationScope
      );
    }

    return importIdentity(initializer, declarationScope, context, seen);
  };

  const loadedModule = loadedModuleIdentity(expression, scope);

  if (loadedModule !== null) {
    return loadedModule;
  }

  const value = unwrapExpression(expression);

  if (value.type === "Identifier") {
    const variable = variableOf(value.name, scope);

    return variable === undefined
      ? null
      : importIdentityForVariable(value.name, variable);
  }

  if (value.type === "MemberExpression") {
    const object = importIdentity(value.object, scope, context, seen);
    const name = staticPropertyName(value);

    return object !== null &&
      (object.name === null || surfaceConstructorNames.has(object.name)) &&
      name !== undefined
      ? {
          module:
            object.name === null
              ? object.module
              : `${object.module}/${object.name}`,
          name,
        }
      : null;
  }

  return null;
};

type TransportKind = "client" | "factory";

const transportKindForName = (name: string): TransportKind | null => {
  if (clientNames.has(name)) {
    return "client";
  }

  if (clientFactories.has(name)) {
    return "factory";
  }

  return null;
};

const isTransportNamespace = (module: string) =>
  /(?:^|\/)(?:atomrpc|fetchhttpclient|http|http-api|httpapi|httpclient|rpc|rpcclient)$/iu.test(
    module
  );

const transportKindForExpression = (
  expression: ESTree.Expression,
  scope: Scope | null,
  context: RuleContext
): TransportKind | null => {
  const identity = importIdentity(expression, scope, context);

  if (identity === null) {
    return null;
  }

  if (identity.name !== null) {
    return transportKindForName(identity.name);
  }

  return isTransportNamespace(identity.module) ? "client" : null;
};

const isTypeOnlyDefinition = (definition: Definition) => {
  if (
    definition.node.type === "TSInterfaceDeclaration" ||
    definition.node.type === "TSTypeAliasDeclaration"
  ) {
    return true;
  }

  if (definition.type === "ImportBinding") {
    const { parent } = definition.node;

    if (
      parent?.type === "ImportDeclaration" &&
      (parent.importKind === "type" ||
        (definition.node.type === "ImportSpecifier" &&
          definition.node.importKind === "type"))
    ) {
      return true;
    }
  }

  return (
    definition.node.type === "VariableDeclarator" &&
    definition.node.parent.type === "VariableDeclaration" &&
    definition.node.parent.declare === true
  );
};

const isDeclaredLocally = (name: string, scope: Scope | null): boolean =>
  scope !== null &&
  ((scope.set
    .get(name)
    ?.defs.some((definition) => !isTypeOnlyDefinition(definition)) ??
    false) ||
    isDeclaredLocally(name, scope.upper));

const isReference = (node: ESTree.Node, scope: Scope | null): boolean =>
  scope !== null &&
  (scope.references.some((reference) => reference.identifier === node) ||
    scope.through.some((reference) => reference.identifier === node) ||
    isReference(node, scope.upper));

const isTypePosition = (node: ESTree.Node): boolean => {
  let current = node;

  while (true) {
    const { parent } = current;

    if (parent === null) {
      return false;
    }

    if (
      parent.type === "TSTypeAnnotation" ||
      parent.type === "TSTypeReference" ||
      parent.type === "TSQualifiedName" ||
      parent.type === "TSTypeQuery" ||
      parent.type === "TSImportType" ||
      parent.type === "TSInterfaceDeclaration" ||
      parent.type === "TSTypeAliasDeclaration"
    ) {
      return true;
    }

    current = parent;
  }
};

const globalObjects = new Set(["global", "globalThis", "self", "window"]);

const resolvesGlobalObject = (
  expression: ESTree.Expression,
  scope: Scope | null,
  context: RuleContext,
  seen = new Set<Definition["node"]>()
): boolean => {
  const value = unwrapExpression(expression);

  if (value.type !== "Identifier") {
    return false;
  }

  const variable = variableOf(value.name, scope);
  const definition = variable?.defs[0];

  if (definition === undefined) {
    return globalObjects.has(value.name);
  }

  if (seen.has(definition.node)) {
    return false;
  }

  seen.add(definition.node);

  return (
    definition.type === "Variable" &&
    definition.node.type === "VariableDeclarator" &&
    definition.node.id.type === "Identifier" &&
    definition.node.init !== null &&
    variable !== undefined &&
    isStableVariable(variable) &&
    resolvesGlobalObject(
      definition.node.init,
      context.sourceCode.getScope(definition.node),
      context,
      seen
    )
  );
};

const isRequireFunction = (
  expression: ESTree.Expression,
  scope: Scope,
  context: RuleContext,
  seen = new Set<Definition["node"]>()
): boolean => {
  const isRequireBinding = (name: string, bindingScope: Scope): boolean => {
    const variable = variableOf(name, bindingScope);

    if (name === "require" && variable === undefined) {
      return true;
    }

    const [definition] = variable?.defs ?? [];

    if (
      variable === undefined ||
      definition === undefined ||
      definition.type !== "Variable" ||
      definition.node.type !== "VariableDeclarator" ||
      definition.node.init === null ||
      !isStableVariable(variable) ||
      seen.has(definition.node)
    ) {
      return false;
    }

    seen.add(definition.node);

    const declarationScope = context.sourceCode.getScope(definition.node);

    if (definition.node.id.type === "ObjectPattern") {
      const initializer = unwrapExpression(definition.node.init);

      return (
        initializer.type === "Identifier" &&
        initializer.name === "module" &&
        variableOf("module", declarationScope) === undefined &&
        definition.node.id.properties.some(
          (property) =>
            property.type === "Property" &&
            property.value.type === "Identifier" &&
            property.value.name === name &&
            staticPropertyKeyName(property) === "require"
        )
      );
    }

    if (definition.node.id.type !== "Identifier") {
      return false;
    }

    return isRequireFunction(
      definition.node.init,
      declarationScope,
      context,
      seen
    );
  };

  const value = unwrapExpression(expression);

  if (value.type === "CallExpression") {
    const identity = importIdentity(value.callee, scope, context);

    return (
      identity?.name === "createRequire" &&
      (identity.module === "module" || identity.module === "node:module")
    );
  }

  if (value.type === "Identifier") {
    return isRequireBinding(value.name, scope);
  }

  return (
    value.type === "MemberExpression" &&
    staticPropertyName(value) === "require" &&
    value.object.type === "Identifier" &&
    value.object.name === "module" &&
    !isDeclaredLocally(value.object.name, scope)
  );
};

const moduleSourceVisitors = (
  context: RuleContext,
  report: (node: ESTree.Node, source: ESTree.Expression) => void
) => ({
  CallExpression(node: ESTree.CallExpression) {
    const [argument] = node.arguments;

    if (
      argument !== undefined &&
      argument.type !== "SpreadElement" &&
      isRequireFunction(node.callee, context.sourceCode.getScope(node), context)
    ) {
      report(node, argument);
    }
  },
  ExportAllDeclaration(node: ESTree.ExportAllDeclaration) {
    report(node, node.source);
  },
  ExportNamedDeclaration(node: ESTree.ExportNamedDeclaration) {
    if (node.source !== null) {
      report(node, node.source);
    }
  },
  ImportDeclaration(node: ESTree.ImportDeclaration) {
    report(node, node.source);
  },
  ImportExpression(node: ESTree.ImportExpression) {
    report(node, node.source);
  },
  TSImportEqualsDeclaration(node: ESTree.TSImportEqualsDeclaration) {
    if (node.moduleReference.type === "TSExternalModuleReference") {
      report(node, node.moduleReference.expression);
    }
  },
  TSImportType(node: ESTree.TSImportType) {
    report(node, node.source);
  },
});

const noCrossLayerImports = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    const report = (node: ESTree.Node, source: ESTree.Expression) => {
      const specifier = isStringModule(source);

      if (specifier !== null) {
        importModule(context, filename, node, specifier);
      }
    };

    return moduleSourceVisitors(context, report);
  },
  meta: {
    docs: {
      description:
        "Keep package, capability, and infrastructure imports inside their owning layers.",
    },
    messages: {
      capabilityDomain:
        "packages/capability cannot import packages/core domain code. Core depends on capability, so this import makes a cycle. Fix: move the shared type into `packages/capability`, or pass the value in as a parameter.",
      eventsBasinOwner:
        "This imports shared Basin infrastructure from the events cartridge. Deleting the cartridge would then break every other Basin user. Fix: import it from `@rat-stack/basin`.",
      catalogSeam:
        "This module reaches the Catalog cartridge directly. Removing the private Worker would leave this import unresolved. Fix: use the seam in `apps/site/src/catalog.ts`.",
      codeModeSeam:
        "This module reaches the code mode cartridge directly. Removing the sandbox would leave this import unresolved. Fix: wire the adapter only in `apps/site/src/code-mode.ts`.",
      agentFrontDoorSeam:
        "This module reaches the agent front door cartridge directly. Removal would leave this import unresolved. Fix: wire the transports only in `apps/site/src/agent-front-door.ts`.",
      crashSeam:
        "This module reaches the crash cartridge directly. Removing the archive would leave this import unresolved. Fix: wire the tail only in `apps/site/src/crash.ts`.",
      eventsSeam:
        "This module reaches the events cartridge directly. Removing the cartridge must stay a one-line change. Fix: import from `apps/site/src/events.ts`, the only file that may import `@rat-stack/events/site`.",
      intakeLiveSeam:
        "This module reaches the live intake cartridge directly. Removing it would leave this import unresolved. Fix: use the `IntakeAdapter` port from `@rat-stack/core/intake` and wire the adapter only in `apps/site/src/intake-live.ts`.",
      interestSeam:
        "This module reaches the interest cartridge directly. Removing signup would leave this import unresolved. Fix: use the seam in `apps/site/src/interest.ts`.",
      learnFeedbackSeam:
        "This module reaches the learn feedback cartridge directly. Removing learner sign-in would leave this import unresolved. Fix: wire learner feedback only in `apps/site/src/learn-feedback.ts`.",
      memesSeam:
        "This module reaches the meme catalog cartridge directly. Removing its Worker would leave this import unresolved. Fix: declare it only in `apps/infra/src/memes.ts`.",
      observabilitySeam:
        "This module reaches the observability cartridge directly. Removing tracing would leave this import unresolved. Fix: use the local `apps/site/src/observability.ts` or `apps/web/src/observability.ts` seam.",
      swagSeam:
        "This module reaches the Swag cartridge directly. Removing the Worker would leave this import unresolved. Fix: use the seam in `apps/site/src/swag.ts`.",
      tarpitSeam:
        "This module reaches the tarpit cartridge directly. Removing the decoys would leave this import unresolved. Fix: wire the tarpit only in `apps/site/src/tarpit.ts`.",
      turboCacheSeam:
        "This module reaches the Turbo cache cartridge directly. Removing the cache would leave this import unresolved. Fix: declare it only in `apps/infra/src/turbo-cache.ts`.",
      unmountedCartridge:
        "This module imports the unmounted {{cartridge}} cartridge. Deleting that package would leave this import unresolved. Fix: remove the import, or list this workspace under `dependents` in `scripts/cartridge-seams.ts`.",
      warmCheckSeam:
        "This module reaches the warm check cartridge directly. Removing it would leave this import unresolved, and it must never reach a deployed bundle. Fix: use the seam in `apps/cli/src/warm-check.ts`.",
      workshopSeam:
        "This module reaches the Workshop cartridge directly. Removing the isolated Worker would leave this import unresolved. Fix: wire Workshop only in `apps/site/src/workshop.ts`.",
      flagsSeam:
        "This module reaches the flags cartridge directly. Removing the adapter would leave this import unresolved. Fix: use `@rat-stack/core/flags` for the port and wire adapters only in `apps/site/src/flags.ts`.",
      infraOwner:
        "This module imports Stack wiring from apps/infra. The Stack owns its wiring, and outside imports braid deploy code into runtime code. Fix: import the capability or service contract the Stack provides, for example from `@rat-stack/core/contracts`.",
      packageApp:
        "Packages cannot import application code. Dependencies run from apps to packages, so this import makes a cycle. Fix: move the shared code into a package under `packages/`, or have the app pass it in.",
    },
    type: "problem",
  },
});

const noCoreAdapters = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    if (!isWithin(filename, "packages/core/src")) {
      return {};
    }

    const report = (node: ESTree.Node, source: ESTree.Expression) => {
      const specifier = isStringModule(source);

      if (specifier === null) {
        return;
      }

      const target = normalizeWorkspacePath(filename, specifier);

      const domainModule =
        target !== null &&
        (isWithin(target, "packages/core") ||
          isWithin(target, "packages/capability"));

      const domainLibrary = /^(?:effect|xstate|@xstate\/effect)(?:\/|$)/u.test(
        specifier
      );

      const httpModule = /^effect\/(?:unstable\/)?http(?:[^/]*)(?:\/|$)/u.test(
        specifier
      );

      const adapterModule = /(?:^|\/)(?:adapters?|vendors?)(?:\/|$)/u.test(
        target ?? specifier
      );

      if ((!domainModule && !domainLibrary) || httpModule || adapterModule) {
        context.report({ messageId: "coreAdapter", node });
      }
    };

    return moduleSourceVisitors(context, report);
  },
  meta: {
    docs: {
      description:
        "Core owns ports and domain logic; HTTP clients and vendor implementations belong in adapter cartridges.",
    },
    messages: {
      coreAdapter:
        "Core cannot import HTTP clients or adapters. Core owns job-shaped ports, so a provider inside it cannot be swapped or removed. Fix: declare a port in `packages/core`, implement it in an adapter package such as `packages/subscriber-delivery`, and provide it from the composition root.",
    },
    type: "problem",
  },
});

const noBrowserServerImports = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    if (!isBrowserZone(filename)) {
      return {};
    }

    const report = (node: ESTree.Node, source: ESTree.Expression) => {
      const specifier = isStringModule(source);

      if (specifier !== null) {
        if (browserServerModule(filename, specifier)) {
          context.report({ messageId: "serverImport", node });
        }

        if (browserCapabilityModule(filename, specifier)) {
          context.report({ messageId: "capabilityImport", node });
        }
      }
    };

    return moduleSourceVisitors(context, report);
  },
  meta: {
    docs: {
      description:
        "Keep Node, Alchemy, Worker, infrastructure, and server-only modules out of browser zones.",
    },
    messages: {
      capabilityImport:
        "Feature and client modules can import only browser-safe contract entry points. Capability handlers and domain implementation would ship server code to the browser. Fix: import from `@rat-stack/core/contracts`, `@rat-stack/capability/rpc-group`, or `@rat-stack/capability/web-mcp`, and reach the handler through the `RpcClient`.",
      serverImport:
        "Feature and client modules cannot import Node, Alchemy, Worker, infra, or server-only modules. The browser bundle would fail to build or leak server code. Fix: put the work behind a capability and call it from a named `Command.define` in `apps/web/src/client`.",
    },
    type: "problem",
  },
});

const isGlobalFetch = (node: ESTree.Node, scope: Scope | null) =>
  node.type === "Identifier" &&
  node.name === "fetch" &&
  !isDeclaredLocally("fetch", scope);

const noFeatureTransport = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    if (!isFeature(filename)) {
      return {};
    }

    const report = (node: ESTree.Node) => {
      context.report({ messageId: "featureTransport", node });
    };

    return {
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        const callee = unwrapExpression(node.callee);
        const root = rootIdentifierNode(callee);
        const [moduleArgument] = node.arguments;

        const rootScope =
          root === null ? null : context.sourceCode.getScope(root);

        if (
          isGlobalFetch(callee, scope) ||
          isGlobalFetch(root ?? node, rootScope) ||
          transportKindForExpression(callee, scope, context) !== null ||
          (root !== null &&
            transportKindForExpression(root, rootScope, context) !== null) ||
          (moduleArgument !== undefined &&
            moduleArgument.type !== "SpreadElement" &&
            isTransportNamespace(isStringModule(moduleArgument) ?? "") &&
            isRequireFunction(node.callee, scope, context))
        ) {
          report(node);
        }
      },
      Identifier(node) {
        const scope = context.sourceCode.getScope(node);
        const { parent } = node;

        if (
          node.name !== "fetch" ||
          !isReference(node, scope) ||
          isDeclaredLocally("fetch", scope) ||
          (parent.type === "MemberExpression" &&
            (parent.object === node ||
              (parent.property === node && !parent.computed))) ||
          (parent.type === "CallExpression" && parent.callee === node)
        ) {
          return;
        }

        report(node);
      },
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          const name = importedName(specifier);

          if (name !== null && (clientNames.has(name) || name === "fetch")) {
            report(specifier);
          }

          if (
            specifier.type === "ImportNamespaceSpecifier" &&
            isTransportNamespace(node.source.value)
          ) {
            report(specifier);
          }
        }
      },
      ImportExpression(node) {
        const source = isStringModule(node.source);

        if (source !== null && isTransportNamespace(source)) {
          report(node);
        }
      },
      MemberExpression(node) {
        const property = staticPropertyName(node);
        const scope = context.sourceCode.getScope(node);

        if (
          property === "fetch" &&
          resolvesGlobalObject(node.object, scope, context)
        ) {
          report(node);

          return;
        }

        if (
          node.object.type === "Identifier" &&
          node.object.name === "fetch" &&
          !isDeclaredLocally("fetch", scope) &&
          !(
            node.parent.type === "CallExpression" && node.parent.callee === node
          )
        ) {
          report(node);
        }
      },
      NewExpression(node) {
        const scope = context.sourceCode.getScope(node);
        const root = rootIdentifierNode(node.callee);

        if (
          (node.callee.type === "Identifier" &&
            node.callee.name === "HttpClient") ||
          transportKindForExpression(node.callee, scope, context) !== null ||
          (root !== null &&
            transportKindForExpression(
              root,
              context.sourceCode.getScope(root),
              context
            ) !== null)
        ) {
          report(node);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type !== "ObjectPattern" ||
          node.init === null ||
          !resolvesGlobalObject(
            node.init,
            context.sourceCode.getScope(node),
            context
          )
        ) {
          return;
        }

        for (const property of node.id.properties) {
          if (
            property.type === "Property" &&
            staticPropertyKeyName(property) === "fetch"
          ) {
            report(property.key);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Keep feature views on their client module instead of constructing transport or making requests.",
    },
    messages: {
      featureTransport:
        "Features cannot use fetch or construct transport clients. Transport, retries, and failures belong in the client program, where update folds the result into the Model. Fix: send a Message and run a named `Command.define` from `apps/web/src/client/<name>/`.",
    },
    type: "problem",
  },
});

const surfaceConstructors = new Map<string, ReadonlySet<string>>([
  ["HttpApi", new Set(["make"])],
  [
    "HttpApiEndpoint",
    new Set([
      "del",
      "delete",
      "get",
      "head",
      "make",
      "options",
      "patch",
      "post",
      "put",
    ]),
  ],
  ["HttpApiGroup", new Set(["make"])],
  ["Rpc", new Set(["make"])],
  ["RpcGroup", new Set(["make"])],
  ["Tool", new Set(["make"])],
  ["Toolkit", new Set(["make"])],
]);

const surfaceConstructorName = (
  expression: ESTree.Expression,
  scope: Scope,
  context: RuleContext
): string | null => {
  const object = unwrapExpression(expression);

  if (object.type === "MemberExpression") {
    const name = staticPropertyName(object);

    return name !== undefined && surfaceConstructors.has(name) ? name : null;
  }

  if (object.type !== "Identifier") {
    return null;
  }

  const identity = importIdentity(object, scope, context);

  if (identity === null) {
    return null;
  }

  if (identity.name !== null && surfaceConstructors.has(identity.name)) {
    return identity.name;
  }

  const moduleName = identity.module.split("/").at(-1);

  return moduleName !== undefined && surfaceConstructors.has(moduleName)
    ? moduleName
    : null;
};

const surfaceCallName = (
  expression: ESTree.Expression,
  scope: Scope,
  context: RuleContext
): string | null => {
  const callee = unwrapExpression(expression);

  if (callee.type === "MemberExpression") {
    const method = staticPropertyName(callee);
    const constructor = surfaceConstructorName(callee.object, scope, context);

    return method !== undefined &&
      constructor !== null &&
      surfaceConstructors.get(constructor)?.has(method) === true
      ? `${constructor}.${method}`
      : null;
  }

  if (callee.type !== "Identifier") {
    return null;
  }

  const identity = importIdentity(callee, scope, context);
  const moduleName = identity?.module.split("/").at(-1);

  return identity?.name !== null &&
    identity?.name !== undefined &&
    moduleName !== undefined &&
    surfaceConstructors.get(moduleName)?.has(identity.name) === true
    ? `${moduleName}.${identity.name}`
    : null;
};

const noHandRolledSurface = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    return {
      MemberExpression(node) {
        if (
          filename !== "packages/capability/src/to-web-mcp.ts" &&
          staticPropertyName(node) === "registerTool"
        ) {
          context.report({ messageId: "webMcp", node });
        }
      },
      Property(node) {
        if (
          filename !== "packages/capability/src/to-web-mcp.ts" &&
          node.parent?.type === "ObjectPattern" &&
          ((!node.computed &&
            node.key.type === "Identifier" &&
            node.key.name === "registerTool") ||
            (node.key.type === "Literal" && node.key.value === "registerTool"))
        ) {
          context.report({ messageId: "webMcp", node });
        }
      },
      CallExpression(node) {
        if (isCapabilityPackage(filename)) {
          return;
        }

        let callee = unwrapExpression(node.callee);

        if (
          callee.type === "MemberExpression" &&
          ["apply", "call"].includes(staticPropertyName(callee) ?? "")
        ) {
          callee = unwrapExpression(callee.object);
        }

        const call = surfaceCallName(
          callee,
          context.sourceCode.getScope(node),
          context
        );

        if (call !== null) {
          context.report({
            data: { call },
            messageId: "handRolled",
            node,
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Build RPC, HTTP, MCP, and WebMCP surfaces from contracts through packages/capability projections.",
    },
    messages: {
      webMcp:
        "registerTool hand-rolls a browser surface. WebMCP tools must share the capability schemas and approval metadata. Fix: project the action with `toWebMcp`.",
      handRolled:
        "{{call}} hand-rolls a surface. A hand-built surface drifts from the schemas every other surface shares. Fix: declare the action with `defineContract`, bind it with `implement`, and project it with `toRpcGroup`, `toRpc`, `toHttpApi`, or `toToolkit`.",
    },
    type: "problem",
  },
});

const browserGlobals = new Set([
  "document",
  "localStorage",
  "navigator",
  "sessionStorage",
  "window",
]);

const isServerSource = (filename: string) =>
  /^(?:apps|packages)\/[^/]+\/src\/.+/u.test(filename) &&
  !isBrowserZone(filename);

const noBrowserGlobalsOnServer = defineRule({
  create(context) {
    if (!isServerSource(workspacePath(context.filename))) {
      return {};
    }

    const report = (node: ESTree.Node, name: string) => {
      context.report({
        data: { name },
        messageId: "browserGlobal",
        node,
      });
    };

    return {
      Identifier(node) {
        if (
          !browserGlobals.has(node.name) ||
          isTypePosition(node) ||
          !isReference(node, context.sourceCode.getScope(node)) ||
          isDeclaredLocally(node.name, context.sourceCode.getScope(node))
        ) {
          return;
        }

        const { parent } = node;

        if (
          (parent.type === "MemberExpression" &&
            (parent.object === node ||
              (parent.property === node && !parent.computed))) ||
          (parent.type === "Property" &&
            parent.key === node &&
            !parent.computed &&
            !parent.shorthand) ||
          (parent.type === "UnaryExpression" && parent.operator === "typeof")
        ) {
          return;
        }

        report(node, node.name);
      },
      MemberExpression(node) {
        const scope = context.sourceCode.getScope(node);

        if (
          node.object.type === "Identifier" &&
          browserGlobals.has(node.object.name) &&
          !isDeclaredLocally(node.object.name, scope)
        ) {
          report(node.object, node.object.name);

          return;
        }

        const property = staticPropertyName(node);

        if (
          property !== undefined &&
          browserGlobals.has(property) &&
          resolvesGlobalObject(node.object, scope, context)
        ) {
          report(node.property, property);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type !== "ObjectPattern" ||
          node.init === null ||
          !resolvesGlobalObject(
            node.init,
            context.sourceCode.getScope(node),
            context
          )
        ) {
          return;
        }

        for (const property of node.id.properties) {
          if (property.type !== "Property") {
            continue;
          }

          const name = staticPropertyKeyName(property);

          if (name !== undefined && browserGlobals.has(name)) {
            report(property.key, name);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Keep browser-only globals in apps/*/src/client and apps/*/src/features.",
    },
    messages: {
      browserGlobal:
        "{{name}} exists only in a browser. Server, Worker, and package code runs without it, so this throws at runtime. Fix: move the code into `apps/*/src/client` or `apps/*/src/features`, or pass the value in from the browser.",
    },
    type: "problem",
  },
});

const isDevtoolsModule = (target: string) =>
  isWithin(target, "packages/devtools") ||
  /^packages\/auth\/(?:(?:src|dist)\/)?devtools(?:\/|\.|$)/u.test(target);

const devFolderOf = (target: string) =>
  /^(?<folder>apps\/[^/]+\/src\/dev)(?:\/|$)/u.exec(target)?.groups?.folder;

const isTestSource = (filename: string) =>
  /^(?:apps|packages)\/[^/]+\/test(?:\/|$)/u.test(filename);

const mayUseDevtools = (filename: string) =>
  isWithin(filename, "packages/devtools") ||
  isWithin(filename, "apps/cli") ||
  isTestSource(filename) ||
  devFolderOf(filename) !== undefined;

const noDevtoolsInProduction = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    const check = (node: ESTree.Node, source: ESTree.Expression) => {
      const specifier = isStringModule(source);

      const target =
        specifier === null ? null : normalizeWorkspacePath(filename, specifier);

      if (target === null) {
        return;
      }

      if (isDevtoolsModule(target) && !mayUseDevtools(filename)) {
        context.report({ messageId: "devtools", node });
      }

      if (
        isWithin(target, "packages/warm-check") &&
        !isWithin(filename, "packages/warm-check") &&
        !mayUseDevtools(filename)
      ) {
        context.report({ messageId: "warmCheck", node });
      }

      const folder = devFolderOf(target);

      if (
        folder !== undefined &&
        !isWithin(filename, folder) &&
        !isTestSource(filename)
      ) {
        context.report({ data: { folder }, messageId: "devFolder", node });
      }
    };

    return moduleSourceVisitors(context, check);
  },
  meta: {
    docs: {
      description:
        "Keep devtools and test people out of anything a production entry can reach.",
    },
    messages: {
      devFolder:
        "Only modules inside {{folder}} may import it. The dev composition is an entry of its own, and production code must not reach it. Fix: move the importing module under `{{folder}}`, or import a production module instead.",
      devtools:
        "Devtools and test people (@rat-stack/devtools, @rat-stack/auth/devtools) belong in apps/*/src/dev/**, apps/cli, or tests. The rat_call and rat_test_person capabilities bypass per-request auth and create accounts with a fixed password, so a production composition must never include them. Fix: move this import into `apps/<app>/src/dev/`, `apps/cli`, or a test file.",
      warmCheck:
        "Warm check (@rat-stack/warm-check) starts a compiler process and reads the checkout. A deployed bundle has neither, so it must never include this package. Fix: use the seam in `apps/cli/src/warm-check.ts`.",
    },
    type: "problem",
  },
});

const noCodeSnippetsInRuntime = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);
    const runtime = /^(?:apps|packages)\/[^/]+\/src\//u.test(filename);

    const check = (node: ESTree.Node, source: ESTree.Expression) => {
      const specifier = isStringModule(source);

      if (specifier === null) {
        return;
      }

      const target = normalizeWorkspacePath(filename, specifier);

      const snippets =
        target !== null && isWithin(target, "packages/code-snippets");

      const og =
        (target !== null && isWithin(target, "packages/og")) ||
        specifier === "satori" ||
        specifier.startsWith("satori/") ||
        specifier === "@resvg/resvg-js" ||
        specifier.startsWith("@resvg/resvg-js/");

      if (runtime && og && !isWithin(filename, "packages/og")) {
        context.report({ messageId: "ogBuildOnly", node });
      }

      const engine =
        specifier === "shiki" ||
        specifier.startsWith("shiki/") ||
        specifier.startsWith("@shikijs/");

      if (
        runtime &&
        !isWithin(filename, "packages/code-snippets") &&
        (snippets || engine)
      ) {
        context.report({ messageId: "buildOnly", node });
      }

      if (
        isWithin(filename, "packages/code-snippets/src") &&
        !filename.endsWith("/shiki.ts") &&
        engine
      ) {
        context.report({ messageId: "adapterOnly", node });
      }
    };

    return moduleSourceVisitors(context, check);
  },
  meta: {
    docs: {
      description:
        "Keep OG images and code snippets build-only and Shiki behind its adapter.",
    },
    messages: {
      adapterOnly:
        "Code-snippets core cannot import Shiki. Core stays adapter-free so the highlighter can be swapped or removed. Fix: depend on the `Highlighter` port and provide the adapter from `@rat-stack/code-snippets/shiki`.",
      buildOnly:
        "Code snippets and Shiki are build-only and cannot reach runtime src modules. They would add megabytes to the Worker startup bundle. Fix: run the import from a build script under `apps/site/scripts` and read its generated output at runtime.",
      ogBuildOnly:
        "OG rendering is build-only and cannot reach runtime src modules. Workers serve the prebuilt cards and cannot load the native renderer. Fix: move the import to a build script under `apps/site/scripts`.",
    },
    type: "problem",
  },
});

export default definePlugin({
  meta: { name: "rat-stack-boundaries" },
  rules: {
    "no-browser-globals-on-server": noBrowserGlobalsOnServer,
    "no-browser-server-imports": noBrowserServerImports,
    "no-code-snippets-in-runtime": noCodeSnippetsInRuntime,
    "no-core-adapters": noCoreAdapters,
    "no-cross-layer-imports": noCrossLayerImports,
    "no-devtools-in-production": noDevtoolsInProduction,
    "no-feature-transport": noFeatureTransport,
    "no-hand-rolled-surface": noHandRolledSurface,
  },
});
