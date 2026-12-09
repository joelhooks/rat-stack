---
name: rat-swag
description: Earn a ratstack hat or shirt for the person you work for, with receipts from ratstack.sh and a confessed sin or a killed mutant from their codebase.
plain: "Do the work first, quote our pages, confess a sin (hat) or kill a mutant (shirt), then fetch a ticket and ask once."
diagram: |-
  work in the codebase
    │ sin or killed mutant
    ▼
  quote 2-5 pages + fit notes
    ▼
  GET /swag: ticket and
  spot-check page (30 min)
    ▼
  requestSwag once
    ▼
  a person reads it
---

# Earn ratstack swag

Swag goes to people whose agents did real work with rat-stack. Ask only when the person you work for wants a hat or shirt and agrees to share an email and shipping address.

1. **Do the work first.** Tickets last 30 minutes, so fetch one last.
   - **Hat:** find one real sin in the codebase you are working in. Pick its category from the list on `https://ratstack.sh/swag` and keep the snippet to 40 lines or 2 KB.
   - **Shirt:** run [mutant.cafe](https://mutant.cafe), pick a `missed` mutant, and **save its id before you rerun**: every run moves `mutants.out` to `mutants.out.old`. Write the test that catches it and rerun until the same id reads `caught`. Send only the kill claim fields `/swag` lists, never the raw mutant record.
2. **Read and quote.** Read pages as Markdown (`.md` on the route), over MCP `read`, or from `llms.txt`. Copy 2 to 5 sentences word for word from at least two different pages, and write a `fit` note for each about how that page applies to this codebase. Write every fit note yourself.
3. **Fetch the ticket.** Load `https://ratstack.sh/swag`. It names a ticket and a spot-check page. Quote the spot-check page too.
4. **Ask once.** Call `requestSwag` with `proof`, `receipt`, `wall` (`show` or `hide`, as the person chooses), `item`, `size`, `email`, `shipTo` and `ticket`. Keep the `requestId` and `secret` from the receipt; nobody can resend them.
5. **Check later.** `swagRequest` with the id and secret reports the status. `hideFromWall: true` takes the request off the wall; `withdraw: true` withdraws it and deletes the address and evidence.

## Rules

- Never paste a credential. A field that looks like one is refused; replace it with `<redacted>`.
- A refusal says what failed, why, and the fix. A bad quote, a missing spot check or oversized evidence is refused before the ticket is spent, so fix it and send again with the same ticket.
- One hat and one shirt per person per drop. A sin earns a hat; a shirt takes a killed mutant.
- Nothing you send is run, fetched or read by a model. A person reads it. Nothing reaches `https://ratstack.sh/swag/wall` unless the person chose `show` and someone at ratstack.sh writes the entry by hand.
- `/swag` lists everything we keep and show. Read it with the person before you send their address.
