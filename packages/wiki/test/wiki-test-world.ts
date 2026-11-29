import { make } from "@alchemy.run/domain/InMemory";
import { Layer, Option, Redacted } from "effect";

import { wikiIndexMemory } from "../src/Wiki/Index/WikiMemory.ts";
import { operatorTokenLayer } from "../src/Wiki/Operator.middleware.ts";
import { Wiki } from "../src/Wiki/Wiki.aggregate.ts";
import { WikiHandlers, WikiModel } from "../src/Wiki/Wiki.model.ts";
import { UpsertPage, WikiId } from "../src/Wiki/WikiValues.ts";

export const site = WikiId.make("test-site");

export const wiki = Wiki.ref(site);

export const policy = {
  origin: "https://example.test",
  publicRoutes: ["/wiki"],
  publicSourcePrefixes: [".brain/resources/wiki"],
  knownRoutes: ["/assets/fixture.svg", "/about"],
};

export const sites = { [site]: policy };

export const actor = { authenticated: true, sites } as const;

export const memory = wikiIndexMemory();

export const handlers = WikiHandlers.pipe(Layer.provide(memory));

export const testToken = Redacted.make("wiki-test-token");

export const authorized = {
  headers: { authorization: "Bearer wiki-test-token" },
};

export const world = (token = Option.some(testToken)) => {
  const { control, layer } = make({ manual: true });
  const model = WikiModel.layer(WikiHandlers).pipe(Layer.provideMerge(memory));
  const auth = operatorTokenLayer(token, sites);

  return {
    control,
    layer: Layer.mergeAll(auth, model).pipe(Layer.provide(layer)),
  };
};

export const upsert = (name: string, body: string) =>
  UpsertPage.make({
    route: `/wiki/${name}`,
    sourcePath: `.brain/resources/wiki/${name}.svx`,
    text: `---\ntitle: ${name}\n---\n\n${body}`,
  });
