import { Effect, Predicate, Schema, SchemaIssue } from "effect";

import { IdentitySettingsInvalid } from "./identity-settings-invalid.ts";

const issuePaths = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: () => "",
  leafHook: () => "",
});

export const ExactName = Schema.String.check(
  Schema.isPattern(/^[^\s*?](?:[^*?]*[^\s*?])?$/u)
);

export const ExactToken = Schema.String.check(Schema.isPattern(/^[^\s*?]+$/u));

export const NumericId = Schema.String.check(Schema.isPattern(/^\d+$/u));

export const audienceOutside = (issuerHost: string) =>
  ExactToken.check(
    Schema.makeFilter((audience) => {
      const lowered = audience.toLowerCase();

      return ![`https://${issuerHost}`, `http://${issuerHost}`].some(
        (origin) => lowered === origin || lowered.startsWith(`${origin}/`)
      );
    })
  );

export const settingsReader = <
  Settings extends Schema.Constraint & { readonly DecodingServices: never },
>(
  profile: IdentitySettingsInvalid["profile"],
  settings: Settings
) => {
  const decode = Schema.decodeEffect(settings, { onExcessProperty: "error" });

  return (input: Settings["Encoded"]) =>
    decode(input).pipe(
      Effect.mapError(
        ({ issue }) =>
          new IdentitySettingsInvalid({
            paths: issuePaths(issue).issues.map(({ path }) =>
              (path ?? [])
                .map((segment) =>
                  String(
                    Predicate.hasProperty(segment, "key")
                      ? segment.key
                      : segment
                  )
                )
                .join(".")
            ),
            profile,
          })
      )
    );
};
