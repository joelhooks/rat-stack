import { IntakeTicket, PAGE_TICKET_SOURCE } from "@rat-stack/core/intake";
import { PAGE_TICKET_PLACEHOLDER } from "@rat-stack/intake-live";
import { Effect, Option } from "effect";

export const withAvailablePageTicket = Effect.fn("withAvailablePageTicket")(
  function* withAvailablePageTicket(
    body: string,
    unavailableSignup: (body: string) => string
  ) {
    if (!body.includes(PAGE_TICKET_PLACEHOLDER)) {
      return body;
    }

    const tickets = yield* Effect.serviceOption(IntakeTicket);

    if (Option.isNone(tickets)) {
      return unavailableSignup(body);
    }

    return yield* tickets.value.mint(PAGE_TICKET_SOURCE).pipe(
      Effect.map((ticket) =>
        ticket.length === 0
          ? unavailableSignup(body)
          : body.replaceAll(PAGE_TICKET_PLACEHOLDER, ticket)
      ),
      Effect.catchCause(() => Effect.succeed(unavailableSignup(body)))
    );
  }
);
