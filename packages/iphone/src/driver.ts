/* oxlint-disable eslint/max-classes-per-file -- The driver port and its content-free failure schemas form one adapter boundary. */
import { Context, Schema } from "effect";
import type { Effect } from "effect";

export class Locked extends Schema.TaggedError<
  Locked,
  { readonly brand: unique symbol }
>()("Locked", {}) {
  override readonly message = "The phone is locked.";
}

export class Disconnected extends Schema.TaggedError<
  Disconnected,
  { readonly brand: unique symbol }
>()("Disconnected", {}) {
  override readonly message = "The phone is disconnected.";
}

export class DeveloperModeOff extends Schema.TaggedError<
  DeveloperModeOff,
  { readonly brand: unique symbol }
>()("DeveloperModeOff", {}) {
  override readonly message = "Developer Mode is off.";
}

export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {
  override readonly message = "The phone operation is unavailable.";
}

export class SensitiveSheet extends Schema.TaggedError<
  SensitiveSheet,
  { readonly brand: unique symbol }
>()("SensitiveSheet", {}) {
  override readonly message = "The phone is showing a sensitive sheet.";
}

export class PrivateContent extends Schema.TaggedError<
  PrivateContent,
  { readonly brand: unique symbol }
>()("PrivateContent", {}) {
  override readonly message = "This session cannot read the phone content.";
}

export const ReadFailure = Schema.Union([
  Locked,
  Disconnected,
  DeveloperModeOff,
  Unavailable,
  SensitiveSheet,
  PrivateContent,
]);

export const PersonId = Schema.String.check(Schema.isNonEmpty());

export const NonPersonal = Schema.TaggedStruct("NonPersonal", {});

export const Owned = Schema.TaggedStruct("Owned", { owner: PersonId });

export const UnknownVisibility = Schema.TaggedStruct("Unknown", {});

export const Visibility = Schema.Union([NonPersonal, Owned, UnknownVisibility]);

export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });

export const Size = Schema.Struct({
  width: Schema.Finite.check(Schema.isGreaterThan(0)),
  height: Schema.Finite.check(Schema.isGreaterThan(0)),
});

export const Region = Schema.Struct({ ...Point.fields, ...Size.fields });

export const ReadInput = Schema.Struct({
  wake: Schema.optionalKey(Schema.Boolean),
});

export const ScreenshotInput = Schema.Struct({
  ...ReadInput.fields,
  region: Schema.optionalKey(Region),
});

export const Element = Schema.Struct({
  type: Schema.String,
  label: Schema.NullOr(Schema.String),
  id: Schema.NullOr(Schema.String),
  value: Schema.NullOr(Schema.String),
  center: Point,
  size: Size,
  truncated: Schema.Boolean,
});

export const Elements = Schema.Struct({
  elements: Schema.Array(Element),
  truncated: Schema.Boolean,
});

export const ClassifiedElements = Schema.Struct({
  elements: Schema.Array(
    Schema.Struct({ element: Element, visibility: Visibility })
  ),
  truncated: Schema.Boolean,
});

export const App = Schema.Struct({ bundleId: Schema.String });

export const ClassifiedApp = Schema.Struct({
  app: App,
  visibility: Visibility,
});

export const Status = Schema.Struct({ locked: Schema.Boolean });

export const Jpeg = Schema.Struct({
  mediaType: Schema.Literal("image/jpeg"),
  base64: Schema.String.check(
    Schema.isMinLength(4),
    Schema.isMaxLength(1_398_100),
    Schema.isBase64()
  ),
});

export const SensitiveScreen = Schema.TaggedStruct("SensitiveSheet", {});

export const UnverifiedScreen = Schema.TaggedStruct("Unverified", {});

export const VerifiedScreen = Schema.TaggedStruct("Verified", {
  image: Jpeg,
  visibility: Visibility,
});

export const Screenshot = Schema.Union([
  SensitiveScreen,
  UnverifiedScreen,
  VerifiedScreen,
]);

export const ListAppsInput = Schema.Struct({
  ...ReadInput.fields,
  includeSystem: Schema.optionalKey(Schema.Boolean),
});

export const Apps = Schema.Array(ClassifiedApp);

export const Tap = Schema.Struct({
  point: Point,
  count: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))
  ),
});

export const TapElement = Schema.Struct({
  text: Schema.String,
  id: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  index: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  match: Schema.optionalKey(Schema.Literals(["auto", "exact", "contains"])),
});

export const LongPress = Schema.Struct({
  point: Point,
  seconds: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
});

export const Swipe = Schema.Struct({
  from: Point,
  to: Point,
  seconds: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  hold: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
});

export const TypeText = Schema.Struct({
  text: Schema.String,
  secret: Schema.optionalKey(Schema.Boolean),
  replace: Schema.optionalKey(Schema.Boolean),
  submit: Schema.optionalKey(Schema.Boolean),
});

export const PressButton = Schema.Struct({
  button: Schema.Literals(["home", "volume_up", "volume_down", "lock"]),
});

export const AppInput = Schema.Struct({ app: Schema.String });

export const OpenUrl = Schema.Struct({ url: Schema.String });

export const BatchStep = Schema.Union([
  Schema.TaggedStruct("tap", Tap.fields),
  Schema.TaggedStruct("tapElement", TapElement.fields),
  Schema.TaggedStruct("longPress", LongPress.fields),
  Schema.TaggedStruct("swipe", Swipe.fields),
  Schema.TaggedStruct("typeText", TypeText.fields),
  Schema.TaggedStruct("pressButton", PressButton.fields),
  Schema.TaggedStruct("launchApp", AppInput.fields),
  Schema.TaggedStruct("terminateApp", AppInput.fields),
  Schema.TaggedStruct("openUrl", OpenUrl.fields),
]);

export const Batch = Schema.Struct({
  steps: Schema.Array(BatchStep).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20)
  ),
});

export const ActVerification = Schema.Literals([
  "Atomic",
  "PostVerified",
  "PostMismatch",
]);

export const ActReceipt = Schema.Struct({
  accepted: Schema.Literal(true),
  verification: ActVerification,
});

export const AlertKind = Schema.Literals(["LocationPermission", "Unknown"]);

export class SystemAlert extends Schema.TaggedError<
  SystemAlert,
  { readonly brand: unique symbol }
>()("SystemAlert", { kind: AlertKind }) {
  override readonly message = "A system alert is frontmost.";
}

export class RefusedLabel extends Schema.TaggedError<
  RefusedLabel,
  { readonly brand: unique symbol }
>()("RefusedLabel", {}) {
  override readonly message = "This control is outside the permitted act tier.";
}

export class ElementNotFound extends Schema.TaggedError<
  ElementNotFound,
  { readonly brand: unique symbol }
>()("ElementNotFound", {}) {
  override readonly message = "No element has that exact kind and label.";
}

export class AmbiguousElement extends Schema.TaggedError<
  AmbiguousElement,
  { readonly brand: unique symbol }
>()("AmbiguousElement", {}) {
  override readonly message =
    "Several elements have that exact kind and label.";
}

export const ActFailure = Schema.Union([
  Locked,
  Disconnected,
  DeveloperModeOff,
  Unavailable,
  PrivateContent,
  SystemAlert,
  RefusedLabel,
  ElementNotFound,
  AmbiguousElement,
]);

export const ActOptions = Schema.Struct({
  ...ReadInput.fields,
  dismissAlerts: Schema.optionalKey(Schema.Array(AlertKind)),
});

const NonEmptyText = Schema.String.check(Schema.isNonEmpty());

export const LaunchAppInput = Schema.Struct({
  ...ActOptions.fields,
  app: NonEmptyText,
});

export const ExactElement = Schema.Struct({
  kind: NonEmptyText,
  label: NonEmptyText,
});

export const TapElementInput = Schema.Struct({
  ...ActOptions.fields,
  ...ExactElement.fields,
});

export const HomeInput = Schema.Struct({
  ...ActOptions.fields,
  button: Schema.Literal("home"),
});

export const ActInspection = Schema.Struct({
  ...ReadInput.fields,
  target: Schema.optionalKey(ExactElement),
});

export const ActObservation = Schema.TaggedUnion({
  Foreground: { revision: NonEmptyText, candidates: ClassifiedElements },
  Alert: {
    revision: NonEmptyText,
    kind: AlertKind,
    buttons: Schema.Array(Schema.String),
  },
});

export const SafeAlertButton = Schema.Literals([
  "Cancel",
  "Don’t Allow",
  "Don't Allow",
]);

export const ForegroundCommand = Schema.TaggedUnion({
  LaunchApp: { app: NonEmptyText },
  TapElement: ExactElement.fields,
  Home: {},
  RestoreForeground: {},
});

export const DismissAlert = Schema.TaggedStruct("DismissAlert", {
  kind: Schema.Literal("LocationPermission"),
  button: SafeAlertButton,
});

export const ActCommit = Schema.Struct({
  ...ReadInput.fields,
  caller: NonEmptyText,
  revision: NonEmptyText,
  command: Schema.Union([ForegroundCommand, DismissAlert]),
});

export class IncompletePeopleTree extends Schema.TaggedError<
  IncompletePeopleTree,
  { readonly brand: unique symbol }
>()("IncompletePeopleTree", {}) {
  override readonly message =
    "The People tree stayed incomplete during location verification.";
}

export const PersonLocationFailure = Schema.Union([
  IncompletePeopleTree,
  ReadFailure,
  SystemAlert,
  AmbiguousElement,
]);

export const PersonLocationInput = Schema.Struct({
  ...ReadInput.fields,
  personId: PersonId,
  select: Schema.optionalKey(Schema.Boolean),
});

export const LocationFreshness = Schema.TaggedUnion({
  Now: {},
  MinutesAgo: { minutes: Schema.Int.check(Schema.isGreaterThan(0)) },
  Live: {},
});

export const PersonLocation = Schema.Struct({
  city: NonEmptyText,
  region: NonEmptyText,
  area: Schema.optionalKey(NonEmptyText),
  freshness: LocationFreshness,
  features: Schema.Array(
    Schema.Struct({
      label: NonEmptyText,
      distancePx: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    })
  ),
  streets: Schema.Array(NonEmptyText),
  observedAt: Schema.Finite,
});

export const ClassifiedPersonLocation = Schema.TaggedUnion({
  Owned: { owner: PersonId, location: PersonLocation },
  Unknown: {},
});

export type DriverFailure =
  | Locked
  | Disconnected
  | DeveloperModeOff
  | Unavailable;

type DriverCall<In extends Schema.Top, Out extends Schema.Top> = (
  input: In["Type"]
) => Effect.Effect<Out["Type"], DriverFailure>;

export interface IphoneDriverService {
  readonly status: () => Effect.Effect<typeof Status.Type, DriverFailure>;
  readonly screenshot: DriverCall<typeof ScreenshotInput, typeof Screenshot>;
  readonly elements: DriverCall<typeof ReadInput, typeof ClassifiedElements>;
  readonly currentApp: DriverCall<typeof ReadInput, typeof ClassifiedApp>;
  readonly listApps: DriverCall<typeof ListAppsInput, typeof Apps>;
  readonly tap: DriverCall<typeof Tap, typeof ActReceipt>;
  readonly tapElement: DriverCall<typeof TapElement, typeof ActReceipt>;
  readonly longPress: DriverCall<typeof LongPress, typeof ActReceipt>;
  readonly swipe: DriverCall<typeof Swipe, typeof ActReceipt>;
  readonly typeText: DriverCall<typeof TypeText, typeof ActReceipt>;
  readonly pressButton: DriverCall<typeof PressButton, typeof ActReceipt>;
  readonly launchApp: DriverCall<typeof AppInput, typeof ActReceipt>;
  readonly terminateApp: DriverCall<typeof AppInput, typeof ActReceipt>;
  readonly openUrl: DriverCall<typeof OpenUrl, typeof ActReceipt>;
  readonly unlock: () => Effect.Effect<typeof ActReceipt.Type, DriverFailure>;
  readonly batch: DriverCall<typeof Batch, typeof ActReceipt>;
  readonly inspectAct: DriverCall<typeof ActInspection, typeof ActObservation>;
  readonly commitAct: (
    input: typeof ActCommit.Type
  ) => Effect.Effect<typeof ActReceipt.Type, DriverFailure | SystemAlert>;
  readonly personLocation: (
    input: typeof PersonLocationInput.Type
  ) => Effect.Effect<
    typeof ClassifiedPersonLocation.Type,
    DriverFailure | SystemAlert | AmbiguousElement | IncompletePeopleTree
  >;
}

export class IphoneDriver extends Context.Service<
  IphoneDriver,
  IphoneDriverService
>()("@rat-stack/iphone/driver/IphoneDriver") {}
