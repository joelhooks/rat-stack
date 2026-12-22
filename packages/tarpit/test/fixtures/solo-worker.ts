import { defineTarpitWorker } from "../../src/cloudflare.ts";

export default defineTarpitWorker({
  id: "SoloTarpit",
  main: import.meta.url,
  stage: "decoys",
});
