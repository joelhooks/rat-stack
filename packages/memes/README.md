# Meme catalog model

`@rat-stack/memes` is the Domain model behind the [meme template catalog](../../apps/memes/README.md). It imports `@alchemy.run/domain`, `effect` and the SPDX licence list. It has no Worker, storage or network access of its own.

- `@rat-stack/memes/memes.model` exports `MemesModelLive`, `MemesReadApi` and `MemesOperatorApi`. One `TemplateCatalog` aggregate holds up to 32 templates and commits saves, lore edits and image takedowns.
- `@rat-stack/memes/template` exports the template, caption zone, rights and image schemas. Every template needs a rights record. A saved template cannot undo a recorded takedown.
- `@rat-stack/memes/image-verifier` declares the `ImageVerifier` port. The host checks that the uploaded bytes match the saved reference.

The host supplies `MemeOperatorToken` and `ImageVerifier`. `apps/memes` does both and stores image bytes in R2.

## Check

Run `pnpm --filter @rat-stack/memes test` for the property and model tests.

## Remove it

This is a library, so it has no entry in the cartridge catalog. The `apps/memes` cartridge owns the Worker, bucket and removal steps. Delete this package together with [that cartridge](../../apps/memes/README.md#remove-the-cartridge).
