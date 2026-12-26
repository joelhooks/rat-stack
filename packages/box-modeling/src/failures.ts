/* oxlint-disable eslint/max-classes-per-file -- One tag per reason; together they are the cartridge's failure vocabulary. */
import { Schema } from "effect";

export class NoModel extends Schema.TaggedError<
  NoModel,
  { readonly brand: unique symbol }
>()("NoModel", {}) {
  override readonly message =
    "There is no model open. Fix: call `box_open` first.";
}

export class NothingThere extends Schema.TaggedError<
  NothingThere,
  { readonly brand: unique symbol }
>()("NothingThere", { looked: Schema.String }) {
  override get message() {
    return `Nothing matched ${this.looked}. Fix: call \`box_look\` and read the spot off the rulers.`;
  }
}

export class TwoAnswers extends Schema.TaggedError<
  TwoAnswers,
  { readonly brand: unique symbol }
>()("TwoAnswers", { looked: Schema.String, choices: Schema.String }) {
  override get message() {
    return `${this.looked} is equally close to two edges: ${this.choices}. Fix: give a point nearer the middle of the one you mean.`;
  }
}

export class GoneIds extends Schema.TaggedError<
  GoneIds,
  { readonly brand: unique symbol }
>()("GoneIds", { kind: Schema.String, missing: Schema.String }) {
  override get message() {
    return `The model has no ${this.kind} called ${this.missing}. A later move may have removed them. Fix: look again, or select by place.`;
  }
}

export class WrongSelection extends Schema.TaggedError<
  WrongSelection,
  { readonly brand: unique symbol }
>()("WrongSelection", { move: Schema.String, needs: Schema.String }) {
  override get message() {
    return `${this.move} needs ${this.needs}. Nothing changed. Fix: select that and try again.`;
  }
}

export class CannotDo extends Schema.TaggedError<
  CannotDo,
  { readonly brand: unique symbol }
>()("CannotDo", { move: Schema.String, why: Schema.String }) {
  override get message() {
    return `${this.move} was refused: ${this.why} Nothing changed.`;
  }
}

export class NoSuchCheckpoint extends Schema.TaggedError<
  NoSuchCheckpoint,
  { readonly brand: unique symbol }
>()("NoSuchCheckpoint", { wanted: Schema.String, known: Schema.String }) {
  override get message() {
    return `There is no checkpoint "${this.wanted}". Known: ${this.known}.`;
  }
}

export class NothingToUndo extends Schema.TaggedError<
  NothingToUndo,
  { readonly brand: unique symbol }
>()("NothingToUndo", { steps: Schema.Int, available: Schema.Int }) {
  override get message() {
    return `Asked to undo ${this.steps} moves and only ${this.available} can be undone. Nothing changed.`;
  }
}

export class BadPicture extends Schema.TaggedError<
  BadPicture,
  { readonly brand: unique symbol }
>()("BadPicture", {
  file: Schema.String,
  why: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    return `The picture ${this.file} can't be used: ${this.why}`;
  }
}

export class BadModel extends Schema.TaggedError<
  BadModel,
  { readonly brand: unique symbol }
>()("BadModel", {
  model: Schema.String,
  why: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    return `The saved model ${this.model} can't be used: ${this.why}`;
  }
}

export class SeamHeld extends Schema.TaggedError<
  SeamHeld,
  { readonly brand: unique symbol }
>()("SeamHeld", { ring: Schema.String, points: Schema.Int }) {
  override get message() {
    return `That move would remove ${this.points} locked points of "${this.ring}". Nothing changed. Fix: leave those points out, or unlock the name with \`box_name\` if it is yours to change.`;
  }
}

export class NameTaken extends Schema.TaggedError<
  NameTaken,
  { readonly brand: unique symbol }
>()("NameTaken", { model: Schema.String }) {
  override get message() {
    return `A saved model called ${this.model} already exists. Fix: pick another name, or pass \`replace: true\` to overwrite it.`;
  }
}

export class EngineUnavailable extends Schema.TaggedError<
  EngineUnavailable,
  { readonly brand: unique symbol }
>()("EngineUnavailable", { why: Schema.String }) {
  override get message() {
    return `The modelling engine didn't answer: ${this.why} The model here is unchanged. Fix: check the host's engine command, then try the move again.`;
  }
}

export class EngineTooSlow extends Schema.TaggedError<
  EngineTooSlow,
  { readonly brand: unique symbol }
>()("EngineTooSlow", { seconds: Schema.Finite }) {
  override get message() {
    return `The modelling engine took longer than ${this.seconds} seconds and was stopped. The model here is unchanged.`;
  }
}

export class EngineRefused extends Schema.TaggedError<
  EngineRefused,
  { readonly brand: unique symbol }
>()("EngineRefused", { why: Schema.String }) {
  override get message() {
    return `The modelling engine refused the move: ${this.why} The model here is unchanged.`;
  }
}

export const EngineFailure = Schema.Union([
  EngineUnavailable,
  EngineTooSlow,
  EngineRefused,
]);

export const PickFailure = Schema.Union([
  NothingThere,
  TwoAnswers,
  GoneIds,
  WrongSelection,
]);

export const BoxFailure = Schema.Union([
  NoModel,
  NothingThere,
  TwoAnswers,
  GoneIds,
  WrongSelection,
  CannotDo,
  NoSuchCheckpoint,
  NothingToUndo,
  BadPicture,
  BadModel,
  SeamHeld,
  NameTaken,
  EngineUnavailable,
  EngineTooSlow,
  EngineRefused,
]);
