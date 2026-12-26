/* oxlint-disable eslint/max-classes-per-file -- One tag per reason; together they are the cartridge's failure vocabulary. */
import { Schema } from "effect";

import {
  CommandReused,
  OutdatedTools,
  StoreBroken,
  StoreBusy,
} from "./store-failures.js";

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

export class MorphApproved extends Schema.TaggedError<
  MorphApproved,
  { readonly brand: unique symbol }
>()("MorphApproved", { morph: Schema.String, by: Schema.String }) {
  override get message() {
    return `${this.morph} has been approved by ${this.by}, so it doesn't change. Nothing changed. Fix: its owner or the director can reopen it with \`box_judge_morph\` and a reason.`;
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
    return `That move would move or remove ${this.points} locked points of "${this.ring}". Nothing changed. Fix: leave those points out, or unlock the name with \`box_name\` if it is yours to change.`;
  }
}

const Picture = Schema.NullOr(Schema.String);

const wayBack = (yours: number) =>
  yours === 0
    ? "going back to the checkpoint would take that away, and looking again won't change it. You have made no moves since the checkpoint, so there is nothing of yours to take back. Leave it, or ask them to take theirs back."
    : `going back to the checkpoint would take that away, and looking again won't change it. \`box_undo\` with \`steps: ${yours}\` takes back what you did since the checkpoint and leaves theirs alone. Or ask them.`;

const seeIt = (picture: string | null) =>
  picture === null ? "" : ` The model as it is now: ${picture}`;

export class StaleRevision extends Schema.TaggedError<
  StaleRevision,
  { readonly brand: unique symbol }
>()("StaleRevision", {
  by: Schema.String,
  did: Schema.String,
  revision: Schema.Int,
  parts: Schema.Array(Schema.String),
  yoursSince: Schema.NullOr(Schema.Int),
  picture: Picture,
}) {
  override get message() {
    const fix =
      this.yoursSince === null
        ? "look again, then redo the move on what is there now. For a file, a morph, weights or a skeleton: if you have seen that change and mean to replace it, give the newest version as `made_on` or `replaces`."
        : wayBack(this.yoursSince);

    return `${this.by} got there first: "${this.did}", revision ${this.revision}, changed parts this move uses (${this.parts.slice(0, 6).join(", ")}). Nothing changed. Fix: ${fix}${seeIt(this.picture)}`;
  }
}

export class RegionClaimed extends Schema.TaggedError<
  RegionClaimed,
  { readonly brand: unique symbol }
>()("RegionClaimed", {
  region: Schema.String,
  by: Schema.String,
  until: Schema.Finite,
  picture: Picture,
}) {
  override get message() {
    return `${this.by} is working in "${this.region}". Nothing changed. Fix: work elsewhere, or ask them with \`box_ask\`.${seeIt(this.picture)}`;
  }
}

export class SeamNeedsBoth extends Schema.TaggedError<
  SeamNeedsBoth,
  { readonly brand: unique symbol }
>()("SeamNeedsBoth", {
  seam: Schema.String,
  waitingFor: Schema.Array(Schema.String),
  picture: Picture,
}) {
  override get message() {
    return `The seam "${this.seam}" moves only when both sides agree, and ${this.waitingFor.join(" and ")} ${this.waitingFor.length === 1 ? "hasn't" : "haven't"}. Nothing changed. Fix: leave the seam's points out, or ask with \`box_ask\`.${seeIt(this.picture)}`;
  }
}

export class PointsLocked extends Schema.TaggedError<
  PointsLocked,
  { readonly brand: unique symbol }
>()("PointsLocked", {
  lock: Schema.String,
  by: Schema.String,
  picture: Picture,
}) {
  override get message() {
    return `"${this.lock}" is locked by ${this.by}, and this would move its points. Nothing changed. Fix: ask them to unlock it, or have it shared between you with \`box_share_seam\`.${seeIt(this.picture)}`;
  }
}

export class VersionNeeded extends Schema.TaggedError<
  VersionNeeded,
  { readonly brand: unique symbol }
>()("VersionNeeded", {
  what: Schema.String,
  by: Schema.String,
  revision: Schema.Int,
  picture: Picture,
}) {
  override get message() {
    return `This would replace ${this.what}, which ${this.by} changed in version ${this.revision}, and it doesn't say which version it was made on. Nothing changed. Fix: give \`made_on\`. If you have seen theirs and mean to replace it, that is the newest version; a morph or weights can say so with \`replaces\` instead.${seeIt(this.picture)}`;
  }
}

export class BuiltOn extends Schema.TaggedError<
  BuiltOn,
  { readonly brand: unique symbol }
>()("BuiltOn", {
  by: Schema.String,
  did: Schema.String,
  revision: Schema.Int,
  picture: Picture,
}) {
  override get message() {
    return `That can't be undone: ${this.by} has built on it since ("${this.did}", revision ${this.revision}). Nothing changed. Fix: ask them, or make a new move that puts it right.${seeIt(this.picture)}`;
  }
}

export class MoveIsIn extends Schema.TaggedError<
  MoveIsIn,
  { readonly brand: unique symbol }
>()("MoveIsIn", { revision: Schema.Int, why: Schema.String }) {
  override get message() {
    return `The move is in, as version ${this.revision}, but your view of the model couldn't catch up: ${this.why} Don't send the move again. Fix: call \`box_who\`, which catches up.`;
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
  StaleRevision,
  RegionClaimed,
  SeamNeedsBoth,
  BuiltOn,
  PointsLocked,
  VersionNeeded,
  StoreBusy,
  StoreBroken,
  CommandReused,
  OutdatedTools,
  MoveIsIn,
  NoModel,
  NothingThere,
  TwoAnswers,
  GoneIds,
  WrongSelection,
  CannotDo,
  MorphApproved,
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
