import { DeskName } from "@rat-stack/decision-domain/values";
import { Config, Effect, Option, Redacted, Schema, Struct } from "effect";

export const minimumSecretLength = 32;

const problems = {
  incomplete: "Its partner settings are missing, so nothing can be checked",
  malformed: "It does not have the expected form",
  short: `A secret under ${String(minimumSecretLength)} characters can be guessed`,
  shared:
    "One secret set twice gives two roles the wider access, or rotates nothing",
} as const;

export class InvalidCredentials extends Schema.TaggedError<
  InvalidCredentials,
  { readonly brand: unique symbol }
>()("InvalidCredentials", {
  setting: Schema.NonEmptyString,
  problem: Schema.Literals(["incomplete", "malformed", "short", "shared"]),
}) {
  override get message() {
    return `${this.setting} is not usable. ${problems[this.problem]}. Fix: set \`${this.setting}\` as \`.env.schema\` describes, then deploy again.`;
  }
}

const names = {
  personAction: "DECISION_PERSON_ACTION_TOKEN",
  personActionNext: "DECISION_PERSON_ACTION_TOKEN_NEXT",
  switchboard: "DECISION_SWITCHBOARD_TOKEN",
  sideChat: "DECISION_SIDE_CHAT_SECRET",
  sideChatNext: "DECISION_SIDE_CHAT_SECRET_NEXT",
  desks: "DECISION_DESK_TOKENS",
  wakeHmac: "DECISION_WAKE_HMAC_SECRET",
  audience: "CF_ACCESS_AUD",
  teamDomain: "CF_ACCESS_TEAM_DOMAIN",
  emails: "DECISION_PERSON_EMAILS",
  sideChatEdits: "DECISION_SIDE_CHAT_EDITS",
  sideChatClose: "DECISION_SIDE_CHAT_CLOSE",
  sideChatTie: "DECISION_SIDE_CHAT_TIE",
  sideChatAnswers: "DECISION_SIDE_CHAT_ANSWERS",
  personNotes: "DECISION_PERSON_NOTES",
  wakeUrl: "DECISION_WAKE_WEBHOOK_URL",
} as const;

const secretSetting = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Effect.map(Option.filter((secret) => Redacted.value(secret).trim() !== ""))
  );

const textSetting = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.map(Option.map((text) => text.trim())),
    Effect.map(Option.filter((text) => text !== ""))
  );

const decisionSettings = Effect.all({
  personAction: secretSetting(names.personAction),
  personActionNext: secretSetting(names.personActionNext),
  switchboard: secretSetting(names.switchboard),
  sideChat: secretSetting(names.sideChat),
  sideChatNext: secretSetting(names.sideChatNext),
  desks: secretSetting(names.desks),
  wakeHmac: secretSetting(names.wakeHmac),
  audience: textSetting(names.audience),
  teamDomain: textSetting(names.teamDomain),
  emails: textSetting(names.emails),
  sideChatEdits: textSetting(names.sideChatEdits),
  sideChatClose: textSetting(names.sideChatClose),
  sideChatTie: textSetting(names.sideChatTie),
  sideChatAnswers: textSetting(names.sideChatAnswers),
  personNotes: textSetting(names.personNotes),
  wakeUrl: textSetting(names.wakeUrl),
});

type Settings = Effect.Success<typeof decisionSettings>;

type Secret = Option.Option<Redacted.Redacted>;

export interface DeskCredential {
  readonly deskName: typeof DeskName.Type;
  readonly token: Redacted.Redacted;
}

export interface AccessCredential {
  readonly audience: string;
  readonly teamDomain: string;
  readonly emails: readonly string[];
}

export interface WakeEndpoint {
  readonly url: string;
  readonly secret: Redacted.Redacted;
}

export interface DecisionCredentials {
  readonly sideChatEdits?: boolean;
  readonly sideChatClose?: boolean;
  readonly sideChatTie?: boolean;
  readonly sideChatAnswers?: boolean;
  readonly access: Option.Option<AccessCredential>;
  readonly personAction: readonly Redacted.Redacted[];
  readonly switchboard: Secret;
  readonly sideChat: readonly Redacted.Redacted[];
  readonly desks: readonly DeskCredential[];
  readonly wake: Option.Option<WakeEndpoint>;
}

export const noCredentials: DecisionCredentials = {
  sideChatEdits: false,
  sideChatClose: false,
  sideChatTie: false,
  sideChatAnswers: false,
  access: Option.none(),
  personAction: [],
  switchboard: Option.none(),
  sideChat: [],
  desks: [],
  wake: Option.none(),
};

const isDeskName = Schema.is(DeskName);

const parseDesk = Effect.fnUntraced(function* parseDesk(entry: string) {
  const divider = entry.indexOf(":");
  const deskName = entry.slice(0, Math.max(0, divider)).trim();
  const token = entry.slice(divider + 1).trim();

  return isDeskName(deskName) && token !== ""
    ? { deskName, token: Redacted.make(token) }
    : yield* new InvalidCredentials({
        setting: names.desks,
        problem: "malformed",
      });
});

const listOf = (text: string) =>
  text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

const teamDomainPattern = /^[a-z0-9-]+\.cloudflareaccess\.com$/u;

const parseAccess = Effect.fnUntraced(function* parseAccess({
  audience,
  emails,
  teamDomain,
}: Settings) {
  const access = Option.all({ audience, emails, teamDomain });

  if (Option.isNone(access)) {
    return [audience, emails, teamDomain].some(Option.isSome)
      ? yield* new InvalidCredentials({
          setting: names.audience,
          problem: "incomplete",
        })
      : Option.none<AccessCredential>();
  }

  if (!teamDomainPattern.test(access.value.teamDomain)) {
    return yield* new InvalidCredentials({
      setting: names.teamDomain,
      problem: "malformed",
    });
  }

  return Option.some<AccessCredential>({
    ...access.value,
    emails: listOf(access.value.emails).map((email) => email.toLowerCase()),
  });
});

const isLoopback = (hostname: string) =>
  hostname === "localhost" || hostname === "127.0.0.1";

const isWakeUrl = (text: string) => {
  if (!URL.canParse(text)) {
    return false;
  }

  const { hostname, password, protocol, username } = new URL(text);

  return (
    username === "" &&
    password === "" &&
    (protocol === "https:" || (protocol === "http:" && isLoopback(hostname)))
  );
};

const parseWake = Effect.fnUntraced(function* parseWake({
  wakeHmac,
  wakeUrl,
}: Settings) {
  const wake = Option.all({ url: wakeUrl, secret: wakeHmac });

  if (Option.isNone(wake)) {
    return Option.isSome(wakeUrl) || Option.isSome(wakeHmac)
      ? yield* new InvalidCredentials({
          setting: names.wakeUrl,
          problem: "incomplete",
        })
      : Option.none<WakeEndpoint>();
  }

  return isWakeUrl(wake.value.url)
    ? wake
    : yield* new InvalidCredentials({
        setting: names.wakeUrl,
        problem: "malformed",
      });
});

const refuseUnsafeSecrets = Effect.fnUntraced(function* refuseUnsafeSecrets(
  secrets: readonly { readonly setting: string; readonly secret: Secret }[]
) {
  const seen = new Set<string>();

  for (const { secret, setting } of secrets) {
    if (Option.isSome(secret)) {
      const value = Redacted.value(secret.value);

      if (value.length < minimumSecretLength) {
        return yield* new InvalidCredentials({ setting, problem: "short" });
      }

      if (seen.has(value)) {
        return yield* new InvalidCredentials({ setting, problem: "shared" });
      }

      seen.add(value);
    }
  }

  return yield* Effect.void;
});

export const parseCredentials = Effect.fn("DecisionCredentials.parse")(
  function* parseCredentials(settings: Settings) {
    const {
      personAction,
      personActionNext,
      sideChat,
      sideChatNext,
      switchboard,
      wakeHmac,
    } = settings;

    const desks = yield* Effect.forEach(
      Option.match(settings.desks, {
        onNone: () => [],
        onSome: (text) => listOf(Redacted.value(text)),
      }),
      parseDesk
    );

    yield* refuseUnsafeSecrets([
      { setting: names.personAction, secret: personAction },
      { setting: names.personActionNext, secret: personActionNext },
      { setting: names.switchboard, secret: switchboard },
      { setting: names.sideChat, secret: sideChat },
      { setting: names.sideChatNext, secret: sideChatNext },
      { setting: names.wakeHmac, secret: wakeHmac },
      ...desks.map(({ token }) => ({
        setting: names.desks,
        secret: Option.some(token),
      })),
    ]);

    const credentials: DecisionCredentials = {
      sideChatEdits: Option.contains(settings.sideChatEdits, "true"),
      sideChatClose: Option.contains(settings.sideChatClose, "true"),
      sideChatTie: Option.contains(settings.sideChatTie, "true"),
      sideChatAnswers: Option.contains(settings.sideChatAnswers, "true"),
      access: yield* parseAccess(settings),
      personAction: [personAction, personActionNext].flatMap(Option.toArray),
      switchboard,
      sideChat: [sideChat, sideChatNext].flatMap(Option.toArray),
      desks,
      wake: yield* parseWake(settings),
    };

    return credentials;
  }
);

export const decisionEnvironment = Effect.gen(function* decisionEnvironment() {
  const settings = yield* decisionSettings;

  yield* parseCredentials(settings);

  const env: Record<string, Redacted.Redacted | string> = {};

  for (const key of Struct.keys(names)) {
    const value: Option.Option<Redacted.Redacted | string> = settings[key];

    if (Option.isSome(value)) {
      env[names[key]] = value.value;
    }
  }

  return env;
});

export const personNotesEnabled = textSetting(names.personNotes).pipe(
  Effect.map(Option.contains("true"))
);

export const loadCredentials = Effect.gen(function* loadCredentials() {
  return yield* parseCredentials(yield* decisionSettings);
}).pipe(
  Effect.tapError(({ message }) =>
    Effect.logError("Every private route is refused", message)
  ),
  Effect.orElseSucceed(() => noCredentials)
);
