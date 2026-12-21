import * as Context from "effect/Context";

export interface OperatorSession {
  readonly authenticated: true;
}

export class Operator extends Context.Service<Operator, OperatorSession>()(
  "@rat-stack/vendor-watch/operator.context/Operator"
) {}
