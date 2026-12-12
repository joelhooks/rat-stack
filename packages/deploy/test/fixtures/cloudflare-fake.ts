import * as Cloudflare from "@distilled.cloud/cloudflare";
import { DateTime, Effect, Predicate, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { deploymentSession } from "../../src/deployment-session.js";

export interface WireVersion {
  readonly percentage: number;
  readonly version_id: string;
}

export interface WireDeployment {
  readonly annotations: Readonly<Record<string, string>>;
  readonly created_on: string;
  readonly id: string;
  readonly source: string;
  readonly strategy: string;
  readonly versions: readonly WireVersion[];
}

export interface ProviderMessage {
  readonly code: number;
  readonly message: string;
}

export interface ProviderEnvelope {
  readonly errors: readonly ProviderMessage[];
  readonly messages?: readonly ProviderMessage[];
  readonly result:
    | WireDeployment
    | readonly WireDeployment[]
    | { readonly deployments: readonly WireDeployment[] };
  readonly success: boolean;
}

const CreateBody = Schema.Struct({
  annotations: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  versions: Schema.Array(
    Schema.Struct({ percentage: Schema.Finite, version_id: Schema.String })
  ),
});

const decodeCreateBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(CreateBody)
);

const deploymentsPath =
  /\/accounts\/[^/]+\/workers\/scripts\/(?<script>[^/]+)\/deployments$/u;

const baseMs = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-10T00:00:00Z")
);

export const wireTime = (tick: number) => {
  const at = DateTime.formatIso(DateTime.makeUnsafe(baseMs + tick * 1000));

  return tick % 2 === 0 ? at.replace(".000Z", "Z") : at.replace("Z", "123Z");
};

export const sessionOver = (
  client: HttpClient.HttpClient,
  annotation: string,
  timeoutMs = 30_000
) =>
  deploymentSession(
    {
      accountId: Redacted.make("fixture-account"),
      apiToken: Redacted.make("fixture-token"),
      type: "apiToken",
    },
    annotation,
    timeoutMs
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Cloudflare.Retry.none
  );

export const serving = (body: ProviderEnvelope, status = 200) =>
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json(body, { status }))
    )
  );

const uploadAnnotations = {
  "workers/triggered_by": "upload",
};

export class CloudflareFake {
  readonly deployments = new Map<string, WireDeployment[]>();
  readonly failReads = new Set<string>();
  readonly failWrites = new Set<string>();
  readonly writes: { readonly script: string; readonly version: string }[] = [];
  private tick = 0;

  deploy(
    script: string,
    versions: readonly WireVersion[],
    annotations: Readonly<Record<string, string>> = uploadAnnotations
  ) {
    this.tick += 1;

    const deployment: WireDeployment = {
      annotations,
      created_on: wireTime(this.tick),
      id: `${script}-deployment-${this.tick}`,
      source: "api",
      strategy: "percentage",
      versions,
    };

    this.deployments.set(script, [
      ...(this.deployments.get(script) ?? []),
      deployment,
    ]);

    return deployment;
  }

  upload(script: string, version: string) {
    return this.deploy(script, [{ percentage: 100, version_id: version }]);
  }

  live(script: string) {
    const newest = this.deployments.get(script)?.at(-1);
    const [only] = newest?.versions ?? [];

    return newest?.versions.length === 1 && only?.percentage === 100
      ? only.version_id
      : undefined;
  }

  readonly client = HttpClient.make((request) =>
    Effect.sync(() => {
      const script = deploymentsPath.exec(new URL(request.url).pathname)?.groups
        ?.script;

      if (script === undefined) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ errors: [], success: false }, { status: 404 })
        );
      }

      const name = decodeURIComponent(script);

      if (request.method === "GET") {
        return HttpClientResponse.fromWeb(
          request,
          this.failReads.has(name)
            ? Response.json(
                {
                  errors: [{ code: 10_013, message: "unavailable" }],
                  success: false,
                },
                { status: 503 }
              )
            : Response.json({
                errors: [],
                messages: [],
                result: { deployments: this.deployments.get(name) ?? [] },
                success: true,
              })
        );
      }

      if (this.failWrites.has(name)) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            {
              errors: [{ code: 10_013, message: "unavailable" }],
              success: false,
            },
            { status: 503 }
          )
        );
      }

      const body = decodeCreateBody(
        Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "{}"
      );

      const deployment = this.deploy(name, body.versions, {
        ...body.annotations,
        "workers/triggered_by": "deployment",
      });

      for (const version of body.versions) {
        this.writes.push({ script: name, version: version.version_id });
      }

      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          errors: [],
          messages: [],
          result: deployment,
          success: true,
        })
      );
    })
  );

  session(annotation: string, timeoutMs = 30_000) {
    return sessionOver(this.client, annotation, timeoutMs);
  }
}
