import {
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  References,
  Tracer,
} from "effect";
import type { Schema } from "effect";
import { constVoid } from "effect/Function";

export const xReadAuditSpan = "X.read.audit";

const credentialValue =
  /\b(?:bearer|basic)\s+[a-z\d._~+/=-]{6,}|\b(?:api[-_ ]?key|(?:access|refresh|oauth)[-_ ]?token|authorization|password|client[-_ ]?secret|signature|credential)\s*[:=]\s*["']?[^\s"'&,;]+|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[a-z\d_-]{8,}|\beyJ[a-z\d_-]+\.[a-z\d_-]+\.[a-z\d_-]+|\bAAAA[a-z\d_%+/=-]{24,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^/\s@]+:[^/\s@]+@/iu;

export const contentSafe = (value: Schema.Json): boolean => {
  if (Predicate.isString(value)) {
    return (
      !credentialValue.test(value) &&
      !credentialValue.test(
        value.replaceAll(/%(?<hex>[0-9a-f]{2})/giu, (_, hex: string) =>
          String.fromCodePoint(Number.parseInt(hex, 16))
        )
      )
    );
  }

  if (
    value === null ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  ) {
    return true;
  }

  return Object.values<Schema.Json>(value).every(contentSafe);
};

const noLoggers = new Set<never>();

export const quiet = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(References.CurrentLoggers, noLoggers)
  );

const contentFree = (tracer: Tracer.Tracer) =>
  Tracer.make({
    span(options) {
      if (options.name === xReadAuditSpan) {
        return tracer.span({ ...options, parent: Option.none(), links: [] });
      }

      const span = new Tracer.NativeSpan({
        ...options,
        name: "X.transport",
        parent: Option.none(),
        links: [],
      });

      const end = span.end.bind(span);

      return Object.assign(span, {
        end: (time: bigint, exit: Exit.Exit<unknown, unknown>) => {
          end(time, Exit.isSuccess(exit) ? Exit.void : Exit.fail("failed"));
        },
        attribute: constVoid,
        event: constVoid,
        addLinks: constVoid,
      });
    },
  });

export const xReadTracing = Layer.effect(
  Tracer.Tracer,
  Tracer.Tracer.pipe(Effect.map(contentFree))
);
