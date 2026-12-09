import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

export class WallWriter extends RpcMiddleware.Service<WallWriter>()(
  "Swag/WallWriter"
) {}
