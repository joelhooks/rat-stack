import type { Schema } from "effect";

import { contentResources } from "../generated-content.js";

export const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "SwagTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

export const ticketFrom = (page: string) =>
  /ticket is: `(?<ticket>[^`]+)`/u.exec(page)?.groups?.ticket ?? "";

export const spotCheckFrom = (page: string) =>
  /spot-check page is: (?<route>\/\S+)/u.exec(page)?.groups?.route ?? "";

export const quoteFrom = (route: string) => {
  const description =
    contentResources.find((page) => page.routePath === route)?.description ??
    "";

  return description.length <= 240
    ? description
    : description.slice(0, description.lastIndexOf(" ", 200));
};

const otherRoute = (spotCheck: string) =>
  spotCheck === "/lore/the-fence" ? "/systems/fence" : "/lore/the-fence";

const citationFor = (route: string, index: number, fitPrefix: string) => ({
  route,
  quote: quoteFrom(route),
  fit: `${fitPrefix} has no gate for this yet, so citation ${index} would have failed the commit we just made.`,
});

const receiptFor = (spotCheck: string, fitPrefix = "This codebase") => ({
  citations: [
    citationFor(spotCheck, 0, fitPrefix),
    citationFor(otherRoute(spotCheck), 1, fitPrefix),
  ] as const,
});

export const mutantProof = {
  kind: "mutant",
  mutantId: "3f9c0d7a1b2c3d4e5f60718a",
  idEpoch: 1,
  toolVersion: "0.2.3",
  genre: "SwallowTag",
  functionName: "applyDiscount",
  before: "missed",
  after: "caught",
  function: "export const applyDiscount = (total: number) => total * 0.9;\n",
  test: 'it("discounts ten percent", () => expect(applyDiscount(10)).toBe(9));\n',
};

export const mcpHeaders = (tool: string) => ({
  accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2026-07-28",
  "Mcp-Method": "tools/call",
  "Mcp-Name": tool,
});

export const post = (
  path: string,
  body: string,
  headers: Record<string, string> = {}
) =>
  new Request(`https://ratstack.sh${path}`, {
    body,
    headers: {
      "cf-connecting-ip": "203.0.113.41",
      "content-type": "application/json",
      ...headers,
    },
    method: "POST",
  });

export const api = (tool: string, input: Schema.Json) =>
  post(`/api/${tool}`, JSON.stringify(input));

export const mcp = (tool: string, input: Schema.Json) =>
  post(
    "/mcp",
    JSON.stringify({
      id: tool,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { _meta: metadata, arguments: input, name: tool },
    }),
    mcpHeaders(tool)
  );

export interface PageTicket {
  readonly ticket: string;
  readonly spotCheck: string;
}

export const shirt = ({ ticket, spotCheck }: PageTicket, size = "l") => ({
  item: "shirt",
  size,
  proof: mutantProof,
  receipt: receiptFor(spotCheck),
  wall: "show",
  email: "Ada.Canary+swag@example.test",
  shipTo: {
    name: "Ada Canary",
    line1: "1 Canary Street",
    city: "Portland",
    postalCode: "97201",
    country: "US",
  },
  ticket,
});
