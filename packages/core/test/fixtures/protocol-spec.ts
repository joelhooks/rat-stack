import { NodeServices } from "@effect/platform-node";
import { spockLayer } from "@rat-stack/spec";
import { Layer } from "effect";

export const protocolLayer = Layer.merge(NodeServices.layer, spockLayer);
