using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(name = "urls", worker = (
    compatibilityDate = "2026-05-28",
    compatibilityFlags = ["nodejs_compat"],
    modules = [
      (name = "worker.mjs", esModule = embed "worker.mjs"),
      (name = "bench.ts", esModule = embed "bench.mjs"),
      (name = "lane.mjs", esModule = embed "lane.mjs"),
      (name = "fixture.mjs", esModule = embed "fixture.mjs"),
      (name = "tuned.ts", esModule = embed "tuned.mjs"),
      (name = "urls.wasm", wasm = embed "urls.wasm"),
    ]
  ))]
);
