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
| `box_put_mesh` | Hand in a part re-cut by your own script, with old points keeping their names |
| `box_put_morph`, `box_morphs`, `box_judge_morph` | Keep faces, speech and poses as offsets on a part, and know which need a fresh look |
| `box_put_skeleton`, `box_put_weights`, `box_weights`, `box_judge_weights` | Keep a skeleton and skin weights with the model, and know which need a fresh look |
| `box_name`, `box_seam`, `box_mirror`, `box_checkpoint`, `box_undo` | Name and lock parts, fit agreed seams, work in halves, go back |
| `box_import`, `box_who`, `box_claim`, `box_ask`, `box_share_seam`, `box_note` | Work in one model with other agents: parts, who is where, regions, requests, seams and notes |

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
- Files are named, never given as paths. Replacing a model keeps the old one in `models/earlier`, and a model you work on alone is kept in `models/autosave.json` after every move.

## Several agents in one model

Give every agent's host config the same file and model, and its own name:

```json
{
  "shared": {
    "file": "/absolute/folder/model.sqlite",
    "model": "chair",
    "agent": "team/ann"
  },
  "messenger": { "command": ["/absolute/path/send-message"] }
}
```

There is no server between them. Each agent runs its own process, and they meet in one SQLite file on one machine.

- **One line of versions.** A move lands for everybody at once, or is refused with a reason and a fresh picture. It is refused when somebody changed a point it read or wrote after the version it was made on, locked one, or filled the same hole. If a move lands but its picture can't be drawn, the reply says the move is in.
- **Parts.** `box_import` adds a saved file as a named part with its own points, names and mirror. `box_open` with `part` goes into one: picks, moves, checks and pictures then see only that part. `box_look` with `around` draws them all, joined.
- **Regions.** `box_claim` keeps others out of an area while you work. It grows with your moves and with those of anyone you lend it to. It ends after a quiet time, 20 minutes unless you say, so an agent that dies blocks nobody for long, and nothing brings it back but claiming it again. The director can work in any region.
- **Seams.** `box_share_seam` puts points in the care of two agents. They move only while both agree, or for a host with `"directs": true`. A point cut into a seam joins it. Rings that coincide in two parts move together.
- **One question for every change.** An ordinary move, an undo, a checkpoint, a file, a morph and a set of weights all go through `src/commit-rule.ts`. It works out everything the change writes and everything it stands on: points, faces, names, parts, settings, joints, morphs and weights.
- **Undo** takes back your own last move, unless somebody has built on it. A name, a lock, a morph, weights or a change of settings counts as building. Something they put there and took back again doesn't, and a first name or layer that was taken back belongs to nobody. If only some of several steps can go, the reply says how many went.
- **Older versions never win silently.** Going back to a checkpoint, or handing in a file, a morph or weights made on an older version, is refused if somebody else has changed what it would replace since then. A file from `box_save` says its own version; for any other, give `made_on`. A morph, weights or a skeleton that says no version is refused while anything somebody else did to the one that is there still stands. That goes for a face somebody deleted, too: an older file can't fill the hole again. If you have seen a newer version of a morph or weights and mean to replace that one, say so with `replaces`; for a skeleton, give its version as `made_on`.
- **Locks.** No other member moves points in a name that an agent has locked, by any tool. Points of a shared seam follow the seam's rule instead. The director isn't held by regions or seam agreements, but `box_move` and `box_remove` stop them at a lock too, until they unlock the name. A file they put in does move locked points. A file without `rings` or `groups` leaves the names and locks that are there alone. A file that has some names takes the others away, and the reply lists them, along with locked names whose points it changed. A lock that comes back through an undo or a checkpoint belongs to whoever held it then. If you unlocked somebody's name and locked it again on the same points, going back changes nothing about it, and you keep the lock.
- **`touched`** in each reply lists every point that moved, soft falloff included. Claims, seams and version checks look at all of them.

`model_ReleaseRegion_send`, `model_LendRegion_send`, `model_AgreeSeam_send`, `model_DeclineRequest_send`, `model_CloseNote_send` and `model_CheckIn_send` come straight from the shared model.

**Morphs.** A morph is a named set of offsets on one part, for both sides of a mirrored one. `box_open` with `morph` goes inside it: moves then change the morph and leave the part alone. `box_look` with `mix` shows several at once.

- A morph remembers the version it was made on. When the part changes underneath, points that moved against their neighbours by more than 0.05 mm are marked, with who did it. Nothing is corrected and nothing is blocked. A mark clears when the owner has looked and says `still_right`.
- Points added later take their movement from the old points around them. That is an estimate, so they are marked too.
- `box_put_morph` leaves you where you were, outside the morph.
- The director can approve a morph, and then nobody changes it until its owner reopens it with a reason. `"review": ["left", "front"]` in the shared config refuses an approval until those views have been drawn, in order, of the rest pose and of the morph alone.
- `box_morphs` says how far a morph's seam rings end up from the neighbour's, and when the neighbour has no such morph.

**Skin weights.** `box_put_skeleton` takes joints with their rest transforms, parents first. `box_put_weights` takes up to 4 joints per point, for both sides of a mirrored part, from the `weights` list of a saved file. `box_save` writes them back unchanged. Painting and computing weights belongs in other tools.

- Weights behave like a morph: they remember the version they were made on, are marked when points under them move or are re-cut, and are claimed, undone, approved and reopened the same way.
- Points without weights of their own are blended from their neighbours, and every reply says how many. No weights ever follow a joint the skeleton has lost.
- Turning the mirror off keeps what the other side had of its own. Turning it on is refused while the part has morphs or weights.
- A joint whose rest or parent changes marks every point it pulls. A joint that is new marks nothing.
- `box_look` with `pose` bends the model by a plain blend of the joints. Each joint takes angles about its own axes, turned x, then z, then y, or a whole local transform. It is for checking weights, and the reply says it isn't the final deformation.
- `box_look` with `influence` colours the surface by how strongly one joint pulls.
- `box_weights` says where two parts pull a shared seam differently, which would open it in a pose.

**Messages.** The cartridge has no mailbox. `box_ask` saves the request, then hands one message to the `Messenger` port. `./messenger` has the port, a fake and a disabled version. The `messenger.command` adapter runs your program with one JSON message on stdin, and exit code 0 means delivered. An unconfirmed message stays owed and goes out again on the next `box_who`, so the same request may arrive twice. The answer is never read out of mail: the other agent runs its own command.

**Names prevent mistakes, not attacks.** The host says who is speaking, never a tool call. Anyone who can write the file can write anything in it.

**What it keeps.** Every move and claim is an event in the file, and a newcomer rebuilds the model by replaying them. When a newer version of this package changes the rules, it works the current state out again from those events, and an older version then refuses the file, even in a process that already had it open. Restart those. Back it up with SQLite's own backup, not a file copy.

`spec/CommitRule.spock` models the commit rule for two agents, one point, a claim each and one seam. Six weakened versions each break it. The tests play five of those stories against a real file, which refuses them; the sixth, a move that brings an ended claim back, has its own test. `test/replay.model.test.ts` plays random commands from three agents, and after each one a newcomer must replay the file to the same model.

## How it's built

- **`ModelEngine`** is a function: a mesh and one move in, the new mesh out, with where each point came from. The engine keeps no state, so undo is exact and a restart loses nothing. `./fake` is an in-memory engine for tests.
- **`BenchFiles`** reads pictures and keeps models.
- **`Workbench`** holds the open model. Each move becomes a patch over stable names; undo applies the patch backwards.
- **`Ledger`** decides whether a move lands. Its rules are one Domain aggregate, `SharedModel`; a model you work on alone uses the same code on a file in memory. `src/sqlite-host.ts` stores Domain events in SQLite and knows nothing about modelling.
- **`./baku`** is the only module that knows about Baku. The main export, the contracts, the port and the fake never import it, and a test holds that. Delete `src/baku.ts`, `src/stdio.ts`, `src/main.ts`, `engine/` and the tests that import them, and the rest still passes.

A round trip through the engine or a `.json` part keeps points, faces, rings and groups. It drops materials, UVs, seams marked for unwrapping, creases and vertex groups. Edges and points that belong to no face are refused.

## The engine and its licence

Baku is GPL-3.0-or-later. This package runs the copy the host installed, as a separate program, and passes data in and out. It copies no Baku source, bundles no binary, and downloads nothing.

`engine/baku-program.js` is this package's own script, written from scratch. It calls Blender's edit-mode operators through Baku, and states its licence in `engine/LICENSE.md`.

## Before you put it on a network

It ships no listener. These tools start programs and write files, so the contracts declare an `authorization` spec and no surface can be built without an `Authorize` policy. The stdio server supplies `allowAll`, because whoever started the process already has its rights. A host that serves these contracts over a network must bring its own policy.

## Known limits

- Everyone sharing a model has to be on one machine. SQLite's locks aren't safe on a network drive.
- The commit rule is modelled for one point, a claim each and one seam. Growing claims, lent claims, names, settings and the director are only covered by tests.
- Every commit rewrites the whole state, with up to 200 undo steps for each agent. Around 2,000 points all moving at once, 160 times over, a commit takes about 1 second.
- Anybody can unlock anybody's name with `box_name`. A lock stops accidents, not people. The move is in the history, with who did it.
- Weights are checked as one layer for each part. Two agents weighting different points of the same part still have to go one after the other.
- Saying a morph is `still_right` counts for the version you saw, on this file. It doesn't travel with a saved part.
- Shares in a mix simply add up. Nothing stops lids or lips crossing.
- After you move a point onto the middle line, its old right-side weights can still keep a joint from being dropped.
- A pose has no correctives, volume preservation or contacts, and leaves out parts without weights. Joints carry no limits here.
- A review checks that the pictures were drawn, not that anyone judged them.
- `box_check`: symmetry lets a point be about 0.5 mm off its twin, and a flipped face can also name a neighbour. Ring counts don't say how far away the spot was.
- Outline gaps fill see-through holes in the picture but not in the model, so a ring over a picture of the same ring reads too large.
- With the mirror on, a `Seen` pick from the right searches only the half you model.
- `Loop` and `Ring` picks go by the middle of an edge, so aim there. A cut lands on the nearest even step along the edge.
- A ball with an odd number of segments is smaller than asked.

## Test it

```sh
pnpm --filter @rat-stack/box-modeling test
```

The Baku tests are skipped, and say so, unless `BOX_MODELING_TEST_ENGINE` holds the `engine` part of a config as JSON.

## Remove the cartridge

1. Delete `packages/box-modeling`.
2. Remove its entries from `scripts/cartridge-seams.ts`, `scripts/turbo-inputs-source.ts`, `tools/oxlint/landmines/baseline.json`, `AGENTS.md`, `README.md`, `PROVENANCE.md`, `SPEC.md` and `.env.schema`, and lower the counts in `packages/core/test/spec-ledger.test.ts` and `apps/site/test/worker-runtime-init.test.ts`.
3. Run `pnpm install`, then `pnpm turbo run check test build`.

Nothing else depends on it. Models it saved are plain `.json`, `.obj`, `.blend` and `.glb` files, and stay yours. A shared model is one SQLite file; save its parts with `box_save` and `every_part` first.
