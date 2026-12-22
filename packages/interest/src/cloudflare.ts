import * as Cloudflare from "@alchemy.run/cloudflare";
import type { ContactRef, IntakeAdapter } from "@rat-stack/core/intake";
import { InterestMode, InterestTokens } from "@rat-stack/core/interest";
import { subscriberDeliveryLayer } from "@rat-stack/subscriber-delivery";
import {
  Config,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import { intakeApplicationsLayer } from "./applications.js";
import { interestDirectoryLayer } from "./directory.js";
import {
  SWEEP_PENDING_INTAKE_CRON,
  deliveryDeadlineLayer,
  scheduleIntakeSweep,
} from "./intake-sweep.js";
import Interest from "./interest-durable-object.js";
import InterestIndex from "./interest-index-durable-object.js";
import { agentSignupLayer } from "./join-layer.js";
import type { AgentSignupOptions } from "./join-layer.js";
import { interestOperatorOptions } from "./operator-options.js";

const intakeInstance = (actor: ContactRef) => `intake:${actor}`;

const ticketInstance = (nonce: string) => `ticket:${nonce}`;

export const declareInterest = Effect.fnUntraced(function* declareInterest(
  intake: Option.Option<IntakeAdapter>
) {
  const interests = yield* Interest;
  const interestIndex = yield* InterestIndex;
  const sweepCron = yield* Cloudflare.Workers.CronEventSource;

  const interestMode = yield* Config.schema(
    Schema.Literals(["capture", "doi", "drovr"]),
    "INTEREST_MODE"
  ).pipe(Config.withDefault("doi" as const));

  const interestTokenSecret = yield* Config.option(
    Config.Redacted("INTEREST_TOKEN_SECRET")
  );

  const interestOperatorToken = yield* Config.option(
    Config.Redacted("INTEREST_OPERATOR_TOKEN")
  );

  const drovrIntakeUrl = yield* Config.option(
    Config.String("DROVR_INTAKE_URL")
  );

  const drovrIntakeTimeoutSeconds = yield* Config.option(
    Config.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 1 })),
      "DROVR_INTAKE_TIMEOUT_SECONDS"
    )
  );

  const joinDeliveryDeadlineSeconds = yield* Config.option(
    Config.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 28, minimum: 5 })),
      "JOIN_DELIVERY_DEADLINE_SECONDS"
    )
  );

  const drovrApiBase = yield* Config.option(Config.String("DROVR_API_BASE"));

  const drovrAgentIntakeCredential = yield* Config.option(
    Config.Redacted("DROVR_AGENT_INTAKE_CREDENTIAL")
  );

  const drovrIntakeCredential = yield* Config.option(
    Config.Redacted("DROVR_INTAKE_CREDENTIAL")
  );

  const typesafeApiKey = yield* Config.option(
    Config.Redacted("TYPESAFE_API_KEY")
  );

  if (Option.isNone(interestTokenSecret)) {
    return { interest: undefined, joinTokens: undefined, layer: Layer.empty };
  }

  const interestDirectory = interestDirectoryLayer(
    (address) => interests.getByName(address),
    () => interestIndex.getByName("index")
  );

  const interestServices = yield* Layer.build(
    Layer.mergeAll(
      interestDirectory,
      InterestTokens.layer(interestTokenSecret.value),
      InterestMode.layer(interestMode),
      subscriberDeliveryLayer({
        agentIntake: {
          credential: drovrAgentIntakeCredential,
          url: drovrIntakeUrl,
        },
        confirm: {
          base: drovrApiBase,
          credential: drovrIntakeCredential,
        },
        intake: {
          credential: drovrIntakeCredential,
          url: drovrIntakeUrl,
        },
        intakeTimeout: drovrIntakeTimeoutSeconds.pipe(
          Option.map(Duration.seconds),
          Option.getOrUndefined
        ),
      })
    )
  );

  const interest = {
    operatorToken: interestOperatorToken.pipe(
      Option.map(Redacted.value),
      Option.getOrUndefined
    ),
    services: interestServices,
  };

  if (Option.isNone(intake)) {
    return {
      interest: { ...interest, ...(yield* interestOperatorOptions()) },
      joinTokens: interestServices,
      layer: Layer.empty,
    };
  }

  const agentSignup: AgentSignupOptions = {
    applications: intakeApplicationsLayer(
      () => interestIndex.getByName("index").applicationIds(),
      {
        unseal: intake.value.unseal,
        vault: (actor) => interests.getByName(intakeInstance(actor)),
      }
    ),
    applicationIds: () => interestIndex.getByName("index").applicationIds(),
    contacts: (submissionId: string) =>
      interests.getByName(`join:${submissionId}`),
    intake: intake.value.intake({
      tickets: (nonce) => interests.getByName(ticketInstance(nonce)),
      tokenSecret: interestTokenSecret.value,
      typesafeApiKey,
      vault: (actor) => interests.getByName(intakeInstance(actor)),
    }),
    noteApplication: (submissionId) =>
      interestIndex.getByName("index").noteApplication(submissionId),
    sweep: {
      ids: () => interestIndex.getByName("index").pendingIds(),
      schedule: (run) => sweepCron(SWEEP_PENDING_INTAKE_CRON, () => run),
    },
  };

  const joinServices = yield* Layer.build(
    agentSignupLayer(agentSignup, interestServices).pipe(
      Layer.provide(deliveryDeadlineLayer(joinDeliveryDeadlineSeconds))
    )
  );

  yield* scheduleIntakeSweep(agentSignup, joinServices);

  const operatorOptions = yield* interestOperatorOptions(
    agentSignup,
    joinServices
  );

  return {
    interest: { ...interest, ...operatorOptions },
    joinTokens: interestServices,
    layer: Layer.succeedContext(joinServices),
  };
}, Effect.provide(Cloudflare.Workers.CronEventSourceLive));
