import { Option, Result, Schema } from "effect";

export const decoyPaths = [
  "/.git/HEAD",
  "/.git/config",
  "/.git/logs/HEAD",
  "/.git/refs/heads/main",
  "/.env",
  "/.env.local",
  "/.env.production",
  "/terraform.tfstate",
  "/v1/sys/seal-status",
  "/v1/sys/unseal",
  "/internal/archive",
  "/mcp",
] as const;

export const DecoyPath = Schema.Literals(decoyPaths);

type Decoy = typeof DecoyPath.Type;

export const defaultDecoyPaths: readonly Decoy[] = decoyPaths.filter(
  (path) => path !== "/mcp"
);

export interface HostRoutes {
  readonly exact: readonly string[];
  readonly prefixes: readonly string[];
}

const DecoyClash = Schema.Struct({
  decoy: DecoyPath,
  route: Schema.String,
  via: Schema.Literals(["exact", "prefix"]),
});

export class DecoyCollision extends Schema.TaggedError<
  DecoyCollision,
  { readonly brand: unique symbol }
>()("DecoyCollision", { clashes: Schema.NonEmptyArray(DecoyClash) }) {
  override get message() {
    const clashes = this.clashes
      .map(({ decoy, route, via }) => `${decoy} (${via} ${route})`)
      .join(", ");

    return `These decoys cover routes the host serves: ${clashes}. A person using the host would get a fake secret. Fix: leave the decoy out of \`decoys\`, or narrow the host prefix in \`routes\`.`;
  }
}

const decoded = (path: string) =>
  Result.try({
    catch: () => path,
    try: () => decodeURIComponent(path),
  }).pipe(Result.merge);

export const normalizePath = (path: string) =>
  `/${decoded(path)}`.replaceAll(/\/{2,}/gu, "/").toLowerCase();

const withoutTrailingSlash = (path: string) => path.replace(/\/$/u, "");

const matchesExact = (decoy: string, route: string) =>
  withoutTrailingSlash(normalizePath(route)) === decoy;

const matchesPrefix = (decoy: string, route: string) => {
  const prefix = normalizePath(route).replace(/\*+$/u, "");

  return decoy.startsWith(prefix) || `${decoy}/` === prefix;
};

export const findClashes = (
  decoys: readonly Decoy[],
  { exact, prefixes }: HostRoutes
): readonly (typeof DecoyClash.Type)[] =>
  decoys.flatMap((decoy) => {
    const normalized = normalizePath(decoy);

    return [
      ...exact
        .filter((route) => matchesExact(normalized, route))
        .map((route) => ({ decoy, route, via: "exact" as const })),
      ...prefixes
        .filter((route) => matchesPrefix(normalized, route))
        .map((route) => ({ decoy, route, via: "prefix" as const })),
    ];
  });

const methodsFor = (path: Decoy): readonly string[] => {
  if (path === "/v1/sys/unseal") {
    return ["POST", "PUT"];
  }

  return path === "/mcp" ? ["POST"] : ["GET"];
};

export const decoyLookup = (decoys: readonly Decoy[]) => {
  const known = new Map<string, Decoy>(
    decoys.flatMap((path) =>
      methodsFor(path).map((method) => [`${method} ${path}`, path] as const)
    )
  );

  return (method: string, pathname: string) =>
    Option.fromUndefinedOr(known.get(`${method} ${pathname}`));
};
