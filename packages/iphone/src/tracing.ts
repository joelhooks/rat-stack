import { Effect, Exit, Layer, Option, Tracer } from "effect";
import { constVoid } from "effect/Function";

export const iphoneReadAuditSpan = "Iphone.read.audit";

export const iphoneActAuditSpan = "Iphone.act.audit";

export const iphoneLocationAuditSpan = "Iphone.personLocation.audit";

const contentFree = (tracer: Tracer.Tracer) =>
  Tracer.make({
    span(options) {
      if (
        options.name === iphoneReadAuditSpan ||
        options.name === iphoneActAuditSpan ||
        options.name === iphoneLocationAuditSpan
      ) {
        return tracer.span({ ...options, parent: Option.none(), links: [] });
      }

      const span = new Tracer.NativeSpan({
        ...options,
        name: "Iphone.transport",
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

export const iphoneReadTracing = Layer.effect(
  Tracer.Tracer,
  Tracer.Tracer.pipe(Effect.map(contentFree))
);
