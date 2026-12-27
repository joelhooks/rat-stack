import { Context } from "effect";

export class BurnerCaller extends Context.Service<
  BurnerCaller,
  { readonly callerId: string }
>()("@rat-stack/burner-mail/burner-caller/BurnerCaller") {}
