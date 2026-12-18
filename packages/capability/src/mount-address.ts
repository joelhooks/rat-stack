import { Schema } from "effect";

import type {
  AnyCapability,
  AnyContract,
  HttpRoute,
  NameOf,
} from "./contract.js";

export type MountSurface = "mcp" | "http" | "rpc" | "code-mode";

export interface Mount<
  Surface extends MountSurface,
  Cap extends AnyCapability = AnyCapability,
  Name extends string = string,
> {
  readonly surface: Surface;
  readonly capability: Cap;
  readonly name: Name;
  readonly route: Surface extends "http" ? HttpRoute : undefined;
}

export type Projectable<S extends MountSurface> = AnyCapability | Mount<S>;

export type Unmount<E> = E extends { readonly capability: infer Cap } ? Cap : E;

export type AddressOf<E> = E extends AnyCapability
  ? NameOf<E>
  : E extends { readonly name: infer Name extends string }
    ? Name
    : never;

export const addressOf = (entry: Projectable<MountSurface> | AnyContract) =>
  "contract" in entry ? entry.contract.name : entry.name;

export const checkMountSurface = (
  surface: MountSurface,
  entries: readonly (Projectable<MountSurface> | AnyContract)[]
) => {
  const mounted = entries.filter((entry) => "capability" in entry);
  const mismatch = mounted.find((entry) => entry.surface !== surface);

  if (mismatch !== undefined) {
    throw new RangeError(
      `Cannot register ${mismatch.name} from ${mismatch.surface} on ${surface}. Each composed view is limited to its selected surface. Fix: use the \`composeCartridges\` view for this projector.`
    );
  }

  return mounted.length > 0;
};

export const capabilityOf = (entry: Projectable<MountSurface>) =>
  "capability" in entry ? entry.capability : entry;

const Segment = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u)
);

const isSegment = Schema.is(Segment);

export const reservedGuestSegment = (part: string) =>
  part === "$codemode" ||
  part === "then" ||
  part === "prototype" ||
  Object.hasOwn(Object.prototype, part);

export const checkMountSegment = (segment: string) => {
  if (
    segment === "execute" ||
    segment === "search" ||
    reservedGuestSegment(segment)
  ) {
    throw new RangeError(
      `Reserved mount segment ${JSON.stringify(segment)}. Projections use that name. Fix: rename the segment in the host's \`pick\`.`
    );
  }

  if (!isSegment(segment)) {
    throw new RangeError(
      `Invalid mount segment ${JSON.stringify(segment)}. Mounts use lower snake case and reserve double underscores as a separator. Fix: choose a lower snake-case namespace or leaf in \`composeCartridges\`.`
    );
  }
};

export const checkMountLength = (name: string) => {
  if (name.length > 64) {
    throw new RangeError(
      `Mount address ${name} exceeds 64 characters. MCP tool names must fit that limit. Fix: shorten the namespace or leaf in \`composeCartridges\`.`
    );
  }
};

export const checkUniqueAddresses = (names: readonly string[]) => {
  const seen = new Set<string>();

  for (const name of names) {
    if (seen.has(name)) {
      throw new RangeError(
        `Duplicate mounted address ${name}. Only one action can own an address in a projection. Fix: rename or remove a \`pick\` or registration.`
      );
    }

    seen.add(name);
  }
};

export const checkGuestPaths = (names: readonly string[]) => {
  checkUniqueAddresses(names);
  const paths = new Set(names);

  for (const name of names) {
    const parts = name.split(".");

    for (let length = 1; length < parts.length; length += 1) {
      const prefix = parts.slice(0, length).join(".");

      if (paths.has(prefix)) {
        throw new RangeError(
          `Guest path ${name} overlaps ${prefix}. A tool cannot also be a namespace. Fix: rename or remove a \`pick\` or registration.`
        );
      }
    }
  }
};

const segmentsOf = (path: string) =>
  path === "/" ? [] : path.slice(1).split("/");

const isParam = (segment: string) => segment.startsWith(":");

const routeSegments = (path: string) => {
  const segments = segmentsOf(path);

  if (
    !path.startsWith("/") ||
    segments.some(
      (segment) =>
        segment === "." ||
        segment === ".." ||
        !/^(?:[A-Za-z0-9._~-]+|:[A-Za-z_][A-Za-z0-9_]*)$/u.test(segment)
    )
  ) {
    throw new RangeError(
      `Invalid mounted HTTP template ${JSON.stringify(path)}. Only literal segments and whole :params are supported. Fix: change the \`httpPath\` or owner route to a canonical template.`
    );
  }

  return segments;
};

export const mountHttpRoute = (
  name: string,
  contract: AnyContract,
  alias?: `/${string}`
): HttpRoute => {
  const original = contract.http?.path ?? "/";
  const path = alias ?? `/api/${name}${original === "/" ? "" : original}`;
  const params = routeSegments(path).filter(isParam);
  const expected = routeSegments(original).filter(isParam);

  if (
    new Set(params).size !== params.length ||
    params.length !== expected.length ||
    params.some(
      (param) =>
        !expected.includes(param) ||
        !Object.hasOwn(contract.input.fields, param.slice(1))
    )
  ) {
    throw new RangeError(
      `Mounted HTTP template ${path} changes the path parameters of ${contract.name}. An alias must keep the owner's validated parameters exactly once. Fix: use the same :params in \`httpPath\` and the owner route.`
    );
  }

  return Object.freeze({ method: contract.http?.method ?? "POST", path });
};

export const checkHttpRoutes = (routes: readonly HttpRoute[]) => {
  const checked = routes.map((route) => ({
    route,
    segments: routeSegments(route.path),
  }));

  for (const [index, { route, segments }] of checked.entries()) {
    const overlap = checked.slice(0, index).find((prior) => {
      if (
        route.method !== prior.route.method ||
        segments.length !== prior.segments.length
      ) {
        return false;
      }

      return prior.segments.every((segment, at) => {
        const next = segments[at];

        return (
          next !== undefined &&
          (segment === next || isParam(segment) || isParam(next))
        );
      });
    });

    if (overlap !== undefined) {
      throw new RangeError(
        `Mounted HTTP templates ${route.method} ${route.path} and ${overlap.route.path} overlap. A request must match only one mounted action. Fix: give each action a distinct \`httpPath\` or remove a registration.`
      );
    }
  }
};
