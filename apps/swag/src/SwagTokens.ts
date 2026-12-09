import { Intake } from "@rat-stack/swag/Intake.context";
import { IntakeToken } from "@rat-stack/swag/Intake.middleware";
import { Operator } from "@rat-stack/swag/Operator.context";
import { OperatorToken } from "@rat-stack/swag/Operator.middleware";
import { Unauthorized } from "@rat-stack/swag/Unauthorized.rejection";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { bearerMatches } from "./BearerToken.ts";

export const SWAG_INTAKE_TOKEN = "SWAG_INTAKE_TOKEN";

export const SWAG_OPERATOR_TOKEN = "SWAG_OPERATOR_TOKEN";

export const intakeTokenLayer = (token: Option.Option<Redacted.Redacted>) =>
  Layer.succeed(IntakeToken, (effect, { headers }) =>
    bearerMatches(token, headers.authorization)
      ? Effect.provideService(effect, Intake, { authenticated: true })
      : Effect.fail(new Unauthorized())
  );

export const operatorTokenLayer = (token: Option.Option<Redacted.Redacted>) =>
  Layer.succeed(OperatorToken, (effect, { headers }) =>
    bearerMatches(token, headers.authorization)
      ? Effect.provideService(effect, Operator, { authenticated: true })
      : Effect.fail(new Unauthorized())
  );

const optionalSecret = (name: string) => Config.option(Config.Redacted(name));

export const SwagTokensLive = Layer.unwrap(
  Effect.gen(function* readSwagTokens() {
    return Layer.mergeAll(
      intakeTokenLayer(yield* optionalSecret(SWAG_INTAKE_TOKEN)),
      operatorTokenLayer(yield* optionalSecret(SWAG_OPERATOR_TOKEN))
    );
  })
);
