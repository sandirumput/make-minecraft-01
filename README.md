# Make Minecraft — Isle of the Turning Sky

[![make.fun · make-minecraft-01](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![rank](https://make.fun/badge/make-minecraft-01/sandirumput/make-minecraft-01/rank.svg)](https://make.fun/bounty/make-minecraft-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![reward](https://make.fun/badge/make-minecraft-01/sandirumput/make-minecraft-01/reward.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)

A small voxel survival game that runs in the browser. You are marooned on a floating
island; gather stone, wood and sand, survive the night, and raise a beacon on the
summit to signal for rescue.

The world is generated procedurally, so every run is a new island.

## Run it

No install, no build step. The page loads its game code as an ES module, so it needs
to be served over HTTP (opening `index.html` from the file system will not work).
The bundled server serves `.ts` files as JavaScript, which is all `main.ts` needs.

```bash
node serve.mjs          # http://localhost:8080
node serve.mjs 3000     # pick a port
```

Then open <http://localhost:8080> and click **Enter the island**.

Any other static server works too, as long as it serves `main.ts` with a JavaScript
MIME type. Three.js is vendored in `vendor/three.module.js`, so no network access is
required.

## How to play

| Action | Input |
| --- | --- |
| Walk | `W` `A` `S` `D` (or arrow keys) |
| Jump | `Space` |
| Sprint | `Shift` |
| Look around | Mouse — click the world to lock the pointer |
| Mine a block | Left mouse button (hold to keep mining) |
| Place a block | Right mouse button |
| Choose a block | `1`–`6` (blocks) or `7` (beacon) |
| Pause / release the mouse | `Esc` |

### The goal

Raise a **beacon** on the marked summit platform:

* Stone **12**, Wood **6**, Sand **4** are gathered by mining. The HUD satchel shows
  your totals; the beacon recipe panel shows what is still missing.
* Walk up to the glowing octahedron above the stone platform on the highest point of
  the island, select slot **7**, and right-click the platform.
* The beacon lights and you win. Your best rescue time is stored locally.

You can also walk up to the summit and simply build stairs to it — that is often
easier than climbing the terraces.

### The twist: the sky turns

A full cycle takes two minutes: **60 seconds of daylight, then 60 seconds of night**.
The sky, sun, moon and stars all rotate around the island while the island itself
stays still.

At nightfall **wraiths** wake up. They drift toward you across the ground, cannot
climb a two-block wall, and hurt you on contact. You can fight back: left-click a
wraith that is close and in front of you to strike it (three hits). They burn away at
dawn.

### Health

You start with 100 vitality. A wraith hit costs 12, and falling off the island into
the void costs 30 and returns you to your spawn point. Health regenerates in daylight
once you have been out of danger for five seconds. At 0 the run ends.

## Controls notes

* Mining is limited to a reach of six blocks; the crosshair turns gold when a block
  is in range.
* Placing consumes one block of the selected type from the satchel, so mine more
  when you run out.
* Mining grass, dirt and leaves stocks those building blocks but does not count
  toward the beacon offering — only stone, wood and sand do.
* If the mouse pointer is released (`Esc`), the game pauses. Click **Resume** to
  continue.

## Project layout

```
index.html            page, HUD and screens (start / pause / win / lose)
main.ts               the whole game, in plain JS-compatible TypeScript
serve.mjs             dependency-free local static server
vendor/three.module.js vendored Three.js (r160)
```

`main.ts` uses no TypeScript-only syntax (no annotations, enums or decorators) and
runs directly in the browser as a module. It contains the procedural terrain
generator, chunked face-culled meshing, first-person controller with AABB collision
and step-up, block breaking/placing, inventory and beacon logic, the day/night cycle
with lighting and sky, wraith AI, and all HUD updates.

## License

MIT — see [LICENSE](LICENSE).
