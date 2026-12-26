# Box modeling

Tools for an agent to box-model over flat reference pictures the way a person does: look at the cage over the picture, make one small move, look again, undo it if it's wrong.

Every move is one typed contract, one undo step, and comes back with a small picture. Rat-stack does not mount it.

## What an agent gets

| Tools | For |
| --- | --- |
| `box_open`, `box_save` | Start, open and save a model |
| `box_reference` | Load front, left and top pictures, each with its own origin and scale, plus named landmarks. It reports where the views disagree, and takes rules for which one wins |
| `box_look`, `box_check` | See the cage over the pictures with rulers and an outline gap in millimetres; check quads, poles, rings, symmetry, thickness and self-crossing |
| `box_select` | Choose parts by place, by view, by loop or by name |
| `box_add`, `box_extrude`, `box_inset`, `box_cut`, `box_bevel`, `box_join`, `box_remove` | Change the topology |
| `box_move`, `box_place`, `box_tidy`, `box_slide` | Move what is there |
| `box_name`, `box_seam`, `box_mirror`, `box_checkpoint`, `box_undo` | Name and lock parts, fit agreed seams, work in halves, go back |

There is no tool that runs code in the engine.

**Units and axes:** millimetres. +X is the subject's left, -Y the front, +Z up. Saved `.blend` and `.glb` files are in metres.

**Names.** Each point keeps the name of the move that made it: `12.3` is the fourth point of move 12. Later moves never renumber it.

## Run it

The host needs [Baku](https://github.com/anomalyco/baku) installed, and one config file:

```json
{
  "engine": {
    "command": ["ba"],
    "folder": "/absolute/folder/for/blend/files",
    "seconds": 60
  },
  "folders": {
    "pictures": "/absolute/folder/with/reference/pngs",
    "models": "/absolute/folder/for/json/and/obj",
    "looks": "/absolute/folder/for/pictures"
  }
}
```

```sh
pnpm --filter @rat-stack/box-modeling... build
node packages/box-modeling/dist/main.js config.json
```

That is an MCP server on stdin and stdout. Set `"codeMode": true` to add Code Mode, so an agent can write a short program of moves.

- `engine.command` is the program and its first arguments. Put a remote shell or environment settings there if you need them; the adapter knows about neither. No tool can change it.
- `engine.folder` must exist on the machine where Baku runs. Leave it out of reach of anything else.
- Files are named, never given as paths. Replacing a model keeps the old one in `models/earlier`, and every move is kept in `models/autosave.json`.

## Shape

- **`ModelEngine`** is a function: a mesh and one move in, the new mesh out, with where each point came from. The engine keeps no state, so undo is exact and a restart loses nothing. `./fake` is an in-memory engine for tests.
- **`BenchFiles`** reads pictures and keeps models.
- **`Workbench`** holds the open model. Each move becomes a patch over stable names; undo applies the patch backwards.
- **`./baku`** is the only module that knows about Baku. The main export, the contracts, the port and the fake never import it, and a test holds that. Delete `src/baku.ts`, `src/stdio.ts`, `src/main.ts`, `engine/` and their tests, and the rest still passes.

A round trip through the engine or a `.json` part keeps points, faces, rings and groups. It drops materials, UVs, seams marked for unwrapping, creases and vertex groups. Edges and points that belong to no face are refused.

## The engine and its licence

Baku is GPL-3.0-or-later. This package runs the copy the host installed, as a separate program, and passes data in and out. It copies no Baku source, bundles no binary, and downloads nothing.

`engine/baku-program.js` is this package's own script, written from scratch. It calls Blender's edit-mode operators through Baku, and states its licence in `engine/LICENSE.md`.

## Before you put it on a network

It ships no listener. These tools start programs and write files, so the contracts declare an `authorization` spec and no surface can be built without an `Authorize` policy. The stdio server supplies `allowAll`, because whoever started the process already has its rights. A host that serves these contracts over a network must bring its own policy.

## Test it

```sh
pnpm --filter @rat-stack/box-modeling test
```

The Baku tests are skipped, and say so, unless `BOX_MODELING_TEST_ENGINE` holds the `engine` part of a config as JSON.

## Remove the cartridge

1. Delete `packages/box-modeling`.
2. Remove its entries from `scripts/cartridge-seams.ts`, `scripts/turbo-inputs-source.ts`, `AGENTS.md`, `README.md`, `PROVENANCE.md` and `.env.schema`.
3. Run `pnpm install`, then `pnpm turbo run check test build`.

Nothing else depends on it. Models it saved are plain `.json`, `.obj`, `.blend` and `.glb` files, and stay yours.
