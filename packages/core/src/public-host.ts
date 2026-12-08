export type HostClass =
  | "public"
  | "empty"
  | "single-label"
  | "malformed"
  | "ip-literal"
  | "loopback"
  | "special-use"
  | "tailnet"
  | "self";

const selfDomains = ["ratstack.sh"] as const;

const tailnetSuffixes = ["ts.net", "beta.tailscale.net"] as const;

const specialUseSuffixes = [
  "alt",
  "arpa",
  "corp",
  "example",
  "home",
  "internal",
  "intranet",
  "invalid",
  "lan",
  "local",
  "localdomain",
  "onion",
  "private",
  "test",
] as const;

const numericLabel = /^(?:\d+|0x[\da-f]*)$/u;

const hostLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u;

const isWithin = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

export const normalizeHost = (hostname: string) =>
  hostname.toLowerCase().replace(/\.+$/u, "");

export const hostClass = (hostname: string): HostClass => {
  if (hostname.startsWith("[") || hostname.includes(":")) {
    return "ip-literal";
  }

  const host = normalizeHost(hostname);

  if (host.length === 0) {
    return "empty";
  }

  const labels = host.split(".");

  if (numericLabel.test(labels.at(-1) ?? "")) {
    return "ip-literal";
  }

  if (isWithin(host, "localhost")) {
    return "loopback";
  }

  if (tailnetSuffixes.some((suffix) => isWithin(host, suffix))) {
    return "tailnet";
  }

  if (specialUseSuffixes.some((suffix) => isWithin(host, suffix))) {
    return "special-use";
  }

  if (selfDomains.some((domain) => isWithin(host, domain))) {
    return "self";
  }

  if (labels.length < 2) {
    return "single-label";
  }

  if (host.length > 253 || !labels.every((label) => hostLabel.test(label))) {
    return "malformed";
  }

  return "public";
};

export const isPublicHttpsUrl = (value: string) => {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    hostClass(url.hostname) === "public"
  );
};
