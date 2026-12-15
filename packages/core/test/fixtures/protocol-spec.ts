import { NodeServices } from "@effect/platform-node";
import { SpecChecker, tlaTsLayer } from "@rat-stack/spec";
import type { SpecRun } from "@rat-stack/spec";
import { Layer } from "effect";

export { onlyInvariant, warnNotChecked } from "@rat-stack/spec";

export const protocolLayer = Layer.merge(NodeServices.layer, tlaTsLayer);

export const checkSpec = (run: SpecRun) =>
  SpecChecker.use((checker) => checker.check(run));
