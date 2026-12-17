// oxlint-disable-next-line typescript/triple-slash-reference -- Infra compiles the Worker from its imports and needs the native tracing declarations.
/// <reference path="./cloudflare-workers.d.ts" />

import { AsyncLocalStorage } from "node:async_hooks";

import {
  Effect,
  Exit,
  Function as Fn,
  Layer,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";

export const privateTracer = (tracer: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    context: tracer.context,
    span(options) {
      const span = tracer.span({ ...options, links: [] });
      span.attribute = Fn.constVoid;
      span.event = Fn.constVoid;
      span.addLinks = Fn.constVoid;

      return span;
    },
  });

class NativeTracingUnavailable extends Schema.TaggedError<
  NativeTracingUnavailable,
  { readonly brand: unique symbol }
>()("NativeTracingUnavailable", { cause: Schema.Unknown }) {}

interface NativeSpan {
  readonly isTraced: boolean;
  readonly setAttribute: (name: string, value: string) => void;
  readonly end: () => void;
}

interface NativeTracing {
  readonly startActiveSpan: <A>(
    name: string,
    callback: (span: NativeSpan) => A
  ) => A;
}

const NativeRuntime = Schema.Struct({
  tracing: Schema.optionalKey(
    Schema.Struct({
      startActiveSpan: Schema.declare<NativeTracing["startActiveSpan"]>(
        (input): input is NativeTracing["startActiveSpan"] =>
          Predicate.isFunction(input)
      ),
    })
  ),
});

export const nativeTracerLayerFor = (runtime: typeof NativeRuntime.Type) =>
  Layer.effect(
    Tracer.Tracer,
    Effect.sync(() => {
      const { tracing } = runtime;
      const requestContext = AsyncLocalStorage.snapshot();
      const contexts = new WeakMap<Tracer.Span, typeof requestContext>();

      const contextFor = (span: Tracer.AnySpan | undefined) =>
        span?._tag === "Span"
          ? (contexts.get(span) ?? requestContext)
          : requestContext;

      return privateTracer(
        Tracer.make({
          context(primitive, fiber) {
            return contextFor(fiber.cache.span)(() =>
              primitive["~effect/Effect/evaluate"](fiber)
            );
          },
          span(options) {
            const parentContext = options.root
              ? requestContext
              : contextFor(Option.getOrUndefined(options.parent));

            if (!options.sampled || tracing?.startActiveSpan === undefined) {
              return new Tracer.NativeSpan({ ...options, sampled: false });
            }

            return parentContext(() =>
              tracing.startActiveSpan(options.name, (native) => {
                const span = new Tracer.NativeSpan({
                  ...options,
                  sampled: native.isTraced,
                });

                contexts.set(span, AsyncLocalStorage.snapshot());

                const end = span.end.bind(span);

                span.end = (time, exit) => {
                  end(time, exit);
                  native.setAttribute(
                    "effect.exit",
                    Exit.isSuccess(exit) ? "success" : "failure"
                  );
                  native.end();
                };

                return span;
              })
            );
          },
        })
      );
    })
  );

export const nativeTracerLayerFromModule = <E, R>(
  load: Effect.Effect<unknown, E, R>
) =>
  Layer.unwrap(
    load.pipe(
      Effect.filterOrFail(
        Schema.is(NativeRuntime),
        (cause) => new NativeTracingUnavailable({ cause })
      ),
      Effect.option,
      Effect.map((runtime) =>
        nativeTracerLayerFor(Option.getOrElse(runtime, () => ({})))
      )
    )
  );

export const privateNativeTracerLayer = nativeTracerLayerFromModule(
  Effect.tryPromise({
    catch: (cause) => new NativeTracingUnavailable({ cause }),
    try: () => import("cloudflare:workers"),
  })
);
