using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(name = "urls", worker = (
    compatibilityDate = "2026-05-28",
    compatibilityFlags = ["nodejs_compat"],
    modules = [
      (name = "worker.mjs", esModule = embed "worker.mjs"),
      (name = "bench.ts", esModule = embed "bench.mjs"),
      (name = "lane.ts", esModule = embed "lane.ts"),
      (name = "fixture.ts", esModule = embed "fixture.ts"),
      (name = "tuned.ts", esModule = embed "tuned.mjs"),
      (name = "urls.wasm.ts", wasm = embed "urls.wasm"),
    ]
  ))]
);
