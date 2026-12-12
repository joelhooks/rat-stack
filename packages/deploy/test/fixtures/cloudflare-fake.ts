import * as Cloudflare from "@distilled.cloud/cloudflare";
import { DateTime, Effect, Predicate, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  deploymentSession,
  driverRollbackMessage,
} from "../../src/deployment-session.js";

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
  const second = Math.floor(tick / 2);
  const at = DateTime.formatIso(DateTime.makeUnsafe(baseMs + second * 1000));

  return tick % 2 === 0
    ? at.replace(".000Z", "Z")
    : at.replace(".000Z", ".000123Z");
};

export const pageSize = 10;

const failure = (status: number, message: string) =>
  Response.json(
    { errors: [{ code: 10_013, message }], success: false },
    { status }
  );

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
  readonly hiddenReads = new Map<string, number>();
  readonly settleAfterReads = new Map<string, number>();
  readonly stallReads = new Set<string>();
  readonly uploaded = new Map<string, Set<string>>();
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
    this.uploaded.set(
      script,
      new Set([...(this.uploaded.get(script) ?? []), version])
    );

    return this.deploy(script, [{ percentage: 100, version_id: version }]);
  }

  driverRollback(script: string, version: string) {
    return this.deploy(script, [{ percentage: 100, version_id: version }], {
      "workers/message": driverRollbackMessage,
      "workers/triggered_by": "deployment",
    });
  }

  manualRollback(script: string, version: string) {
    return this.deploy(script, [{ percentage: 100, version_id: version }], {
      "workers/triggered_by": "rollback",
    });
  }

  live(script: string) {
    const newest = this.deployments.get(script)?.at(-1);
    const [only] = newest?.versions ?? [];

    return newest?.versions.length === 1 && only?.percentage === 100
      ? only.version_id
      : undefined;
  }

  private page(script: string) {
    const all = this.deployments.get(script) ?? [];
    const hidden = this.hiddenReads.get(script) ?? 0;

    if (hidden > 0) {
      this.hiddenReads.set(script, hidden - 1);
    }

    return (hidden > 0 ? all.slice(0, -1) : all).slice(-pageSize);
  }

  private create(request: HttpClientRequest.HttpClientRequest, name: string) {
    if (this.failWrites.has(name)) {
      return HttpClientResponse.fromWeb(request, failure(503, "unavailable"));
    }

    const body = decodeCreateBody(
      Predicate.isTagged(request.body, "Uint8Array")
        ? new TextDecoder().decode(request.body.body)
        : "{}"
    );

    const known = this.uploaded.get(name) ?? new Set<string>();

    if (body.versions.some((version) => !known.has(version.version_id))) {
      return HttpClientResponse.fromWeb(
        request,
        failure(400, "version not found for this script")
      );
    }

    const deployment = this.deploy(name, body.versions, {
      ...body.annotations,
      "workers/triggered_by": "deployment",
    });

    for (const version of body.versions) {
      this.writes.push({ script: name, version: version.version_id });
    }

    this.hiddenReads.set(name, this.settleAfterReads.get(name) ?? 0);

    return HttpClientResponse.fromWeb(
      request,
      Response.json({
        errors: [],
        messages: [],
        result: deployment,
        success: true,
      })
    );
  }

  readonly client = HttpClient.make((request) => {
    const script = deploymentsPath.exec(new URL(request.url).pathname)?.groups
      ?.script;

    if (script === undefined) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, failure(404, "not found"))
      );
    }

    const name = decodeURIComponent(script);

    if (request.method !== "GET") {
      return Effect.sync(() => this.create(request, name));
    }

    if (this.stallReads.has(name)) {
      return Effect.never;
    }

    return Effect.sync(() =>
      HttpClientResponse.fromWeb(
        request,
        this.failReads.has(name)
          ? failure(503, "unavailable")
          : Response.json({
              errors: [],
              messages: [],
              result: { deployments: this.page(name) },
              success: true,
            })
      )
    );
  });

  session(annotation: string, timeoutMs = 30_000) {
    return sessionOver(this.client, annotation, timeoutMs);
  }
}
