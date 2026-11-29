import { Toggle as KitToggle } from "@effect/ui-kit";
import type { ToggleElement, ToggleProps } from "@effect/ui-kit";

import { cn } from "#lib/cn";

const base =
  "inline-flex h-8.5 min-w-8.5 shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent " +
  "bg-transparent px-2 text-[13px] leading-none font-medium whitespace-nowrap text-foreground select-none " +
  "transition-colors duration-150 hover:bg-muted hover:text-muted-foreground " +
  "data-[pressed]:bg-brand-soft data-[pressed]:text-brand-soft-foreground " +
  "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 [&_svg]:size-[15px] [&_svg]:shrink-0 " +
  "data-[pressed]:[&_svg[data-fill]]:fill-current";

const variants = {
  default: "",
  outline: "border-input shadow-sm data-[pressed]:border-brand-soft",
} as const;

const sizes = {
  default: "",
  sm: "h-7 min-w-7 rounded-sm px-1.5 text-xs",
  lg: "h-10 min-w-10 px-3 text-sm",
} as const;

export type ToggleVariant = keyof typeof variants;

export type ToggleSize = keyof typeof sizes;

export const toggleVariants = (
  options: {
    readonly variant?: ToggleVariant | undefined;
    readonly size?: ToggleSize | undefined;
    readonly class?: string | undefined;
  } = {}
): string =>
  cn(
    base,
    variants[options.variant ?? "default"],
    sizes[options.size ?? "default"],
    options.class
  );

export const Toggle = <Msg, R = never>(
  // @effect-diagnostics-next-line experimentalApiUsage:off -- This copied effectcn wrapper uses the pinned kit button builder.
  h: { readonly button: ToggleElement<Msg> },
  options: {
    readonly variant?: ToggleVariant | undefined;
    readonly size?: ToggleSize | undefined;
    readonly class?: string | undefined;
    // @effect-diagnostics-next-line experimentalApiUsage:off -- Forward the pinned kit builder without changing its type.
    readonly element?: ToggleElement<Msg, R> | undefined;
    // @effect-diagnostics-next-line experimentalApiUsage:off -- Forward the pinned kit props without duplicating their type.
    readonly props: ToggleProps;
    readonly onToggle?:
      | ((event: { readonly pressed: boolean }) => NoInfer<Msg> | undefined)
      | undefined;
  }
  // @effect-diagnostics-next-line experimentalApiUsage:off -- The copied effectcn wrapper returns the pinned kit builder.
): ToggleElement<Msg, R> =>
  // @effect-diagnostics-next-line experimentalApiUsage:off -- This wrapper calls the pinned headless Toggle.
  KitToggle<Msg, R>(h, {
    element: options.element,
    props: options.props,
    onToggle: options.onToggle,
  }).class(toggleVariants(options));
