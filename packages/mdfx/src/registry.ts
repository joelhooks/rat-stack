import type { SchemaIssue } from "effect";
import { Result, Schema, SchemaParser } from "effect";
import type { RootContent } from "mdast";

export type MdfxChildren = "none" | "markdown";

type PropsSchema = Schema.ConstraintDecoder<unknown>;

type Placement =
  | { readonly children: MdfxChildren; readonly placement?: never }
  | { readonly children: "none"; readonly placement: "nested" };

export type MdfxDefinition<S extends PropsSchema = PropsSchema> = Placement & {
  readonly props: S;
  readonly decode: (
    attributes: Readonly<Record<string, string>>
  ) => Result.Result<
    { readonly props: S["Type"]; readonly text?: string },
    SchemaIssue.Issue
  >;
};

export type MdfxRegistry = Readonly<Record<string, MdfxDefinition>>;

export type MdfxBindings<R extends MdfxRegistry, Output> = {
  readonly [Name in keyof R]: (
    props: R[Name]["props"]["Type"],
    children: readonly RootContent[]
  ) => Output;
};

type DefinitionInput<S extends PropsSchema> = Placement & {
  readonly props: S;
  // oxlint-disable-next-line typescript/method-signature-style -- Each text callback only receives the output of its own schema; bivariance carries heterogeneous definitions through registry construction.
  text?(props: S["Type"]): string;
};

const checkPlacement = (
  children: MdfxChildren,
  placement: "nested" | undefined
): void => {
  if (placement === "nested" && children !== "none") {
    throw new Error(
      'Nested placement requires a childless component. Markdown children cannot be placed in a Markdown container. Fix: set `children: "none"` or omit `placement`.'
    );
  }
};

const definition = <S extends PropsSchema>(
  input: DefinitionInput<S>
): MdfxDefinition<S> => {
  checkPlacement(input.children, input.placement);

  return {
    ...(input.placement === "nested"
      ? { children: input.children, placement: input.placement }
      : { children: input.children }),
    props: input.props,
    decode: (attributes) =>
      Result.map(
        SchemaParser.decodeResult(input.props, {
          errors: "all",
          onExcessProperty: "error",
        })(attributes),
        (props) =>
          input.text === undefined
            ? { props }
            : { props, text: input.text(props) }
      ),
  };
};

export function defineMdfxRegistry<
  const S extends Record<string, PropsSchema>,
>(entries: { readonly [Name in keyof S]: DefinitionInput<S[Name]> }): {
  readonly [Name in keyof S]: MdfxDefinition<S[Name]>;
};
export function defineMdfxRegistry(
  entries: Readonly<Record<string, DefinitionInput<PropsSchema>>>
): MdfxRegistry {
  return Object.fromEntries(
    Object.entries(entries).map(([name, input]) => [name, definition(input)])
  );
}

export interface MdfxSvelteComponent {
  readonly name: string;
  readonly props?: PropsSchema;
}

const stringProps = Schema.Record(Schema.String, Schema.String);

export const mdfxRegistryFromSvelte = (
  components: readonly MdfxSvelteComponent[]
): MdfxRegistry =>
  defineMdfxRegistry(
    Object.fromEntries(
      components.map(({ name, props }) => [
        name,
        { children: "markdown", props: props ?? stringProps },
      ])
    )
  );

export const registered = (registry: MdfxRegistry, name: string) =>
  Object.hasOwn(registry, name) ? registry[name] : undefined;
