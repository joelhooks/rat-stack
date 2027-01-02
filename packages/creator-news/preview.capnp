using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "reader", worker = (
      modules = [(name = "reader.mjs", esModule = embed ".rat/reader.mjs")],
      compatibilityDate = "2026-10-26",
      globalOutbound = "offline"
    )),
    (name = "offline", network = (allow = [], deny = ["0.0.0.0/0", "::/0"]))
  ],
  sockets = [(name = "http", address = "127.0.0.1:8791", http = (), service = "reader")]
);
