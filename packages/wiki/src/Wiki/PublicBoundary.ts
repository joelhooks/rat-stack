import type { WikiDiagnostic } from "@rat-stack/lore/wiki-compiler";

import type { WikiSitePolicy } from "./Operator.context.ts";
import type { WikiHead } from "./WikiValues.ts";

const privateMaterial = [
  /-----BEGIN\u0020[A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk_(?:live|test)_)\S{12,}/iu,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}|\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)\s*[:=]\s*["']?[\w.+/-]{12,}/iu,
  /(?:^|[/\\\s`])\.env(?:\.[\w-]+)?\b|\.brain[/]projects[/]|\.pi[/]agent[/]sessions[/]|(?:^|[/\s])(?:private-transcripts|transcripts|session-exports)[/]/iu,
  /\b(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b|\b[a-z0-9-]+\.(?:ts\.net|internal|local)\b/iu,
];

const containsPrivateMaterial = (value: string) =>
  privateMaterial.some((pattern) => pattern.test(value));

const allowedRoute = (route: string, prefixes: readonly string[]) =>
  !containsPrivateMaterial(route) &&
  prefixes.some(
    (prefix) =>
      route === prefix || (prefix !== "/" && route.startsWith(`${prefix}/`))
  );

const allowedSource = (source: string, prefixes: readonly string[]) =>
  !containsPrivateMaterial(source) &&
  !source.startsWith("/") &&
  !source.includes("\\") &&
  !source.includes("%") &&
  source
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..") &&
  prefixes.some((prefix) => source.startsWith(`${prefix}/`));

const denied = (
  file: string,
  line: number,
  what: string,
  fix: string
): WikiDiagnostic => ({
  severity: "error",
  file,
  line,
  what,
  why: "Wiki writes publish to a public read surface.",
  fix,
});

export const publicBoundary = (
  head: typeof WikiHead.Type,
  policy: typeof WikiSitePolicy.Type
): readonly WikiDiagnostic[] => {
  const issues: WikiDiagnostic[] = [];

  for (const [route, entry] of [
    ...Object.entries(head.pages),
    ...Object.entries(head.redirects),
  ]) {
    const line = "line" in entry ? entry.line : 1;

    if (!allowedSource(entry.sourcePath, policy.publicSourcePrefixes)) {
      issues.push(
        denied(
          "wiki candidate",
          line,
          "The source path is outside the public wiki allowlist.",
          "Move the source into an approved public wiki directory."
        )
      );
      continue;
    }

    if (!allowedRoute(route, policy.publicRoutes)) {
      issues.push(
        denied(
          entry.sourcePath,
          line,
          "The route is outside the public wiki allowlist.",
          "Choose an approved public route."
        )
      );
      continue;
    }

    const text = "text" in entry ? entry.text : entry.destination;
    const badLine = text.split(/\r?\n/u).findIndex(containsPrivateMaterial);

    if (badLine !== -1) {
      issues.push(
        denied(
          entry.sourcePath,
          line + badLine,
          "The candidate contains material barred from the public wiki.",
          "Remove the credential, private path, transcript reference, or host details before retrying."
        )
      );
    }
  }

  return issues;
};
