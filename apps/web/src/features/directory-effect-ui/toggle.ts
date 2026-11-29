import { Toggle as KitToggle } from "@effect/ui-kit";
import type { Html } from "@effect/ui/html";

import { cn } from "#lib/cn";

const base =
  "inline-flex h-8.5 min-w-8.5 shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent " +
  "bg-transparent px-2 text-[13px] leading-none font-medium whitespace-nowrap text-foreground select-none " +
  "transition-colors duration-150 hover:bg-muted hover:text-muted-foreground " +
  "data-[pressed]:bg-brand-soft data-[pressed]:text-brand-soft-foreground " +
  "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50";

type Button<Msg> = ReturnType<Html.H<Msg>["button"]["ref"]>;

interface ToggleOptions<Msg> {
  readonly class?: string | undefined;
  readonly element?: Button<Msg> | undefined;
  readonly props: {
    readonly pressed: boolean;
    readonly disabled?: boolean | undefined;
  };
  readonly onToggle?:
    | ((event: { readonly pressed: boolean }) => NoInfer<Msg> | undefined)
    | undefined;
}

export const Toggle = <Msg>(
  h: { readonly button: Button<Msg> },
  options: ToggleOptions<Msg>
) =>
  // @effect-diagnostics-next-line experimentalApiUsage:off -- The wrapper delegates behavior to the pinned headless Toggle.
  KitToggle<Msg>(h, {
    element: options.element,
    props: options.props,
    onToggle: options.onToggle,
  }).class(cn(base, options.class));
