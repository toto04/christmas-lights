# Tasks

Each `Txx.md` card is self-contained work for one (cheap) coding agent. Read [docs/plan.md](../docs/plan.md) first.

## Rules for every agent

1. Read `AGENTS.md`, `docs/plan.md`, your card, and the files your card lists under **Read**. Nothing else is required.
2. **Only edit the files listed under Owns.** Contracts (`engine/src/types.ts`, `engine/src/protocol.ts`, `server/src/controller.ts`) are frozen. If a contract or another task's stub signature is wrong, work around it and say so in your final message. Don't edit it.
3. Keep the exported signatures of your stubs. You may add exports and new files under your own directories.
4. Don't add dependencies. If one is truly needed, say so in your final message instead.
5. Done = the card's **Done when** checks pass, plus `bun run typecheck` and `bun test`. Colocate tests as `*.test.ts`.
6. Keep it simple and readable. No over-engineering, no extra docs beyond what the card asks.
7. Commit on your branch `task/<ID>` with message `<ID>: <title>`.

## Scene rules (every scene task)

- **Judge what the LEDs show, not what the simulation does.** The fire scene passed its tests while the tree was black, because the flame burned inside the cone of LEDs. The LEDs are sparse points mostly on the *outside* of the tree. Check headless at `sampleTree(DEFAULT_STRANDS)` positions, through the `Engine`/`OutputStage` (final bytes): share of LEDs lit, colour by height, change over time. Turn that into a test.
- Use `ctx.positions` and `ctx.bounds`. The real tree is irregular and lopsided, and `sampleTree` is only a stand-in: don't assume a perfect cone.
- Output is linear HDR RGB. The default tone map is per channel, x / (1 + x), so bright saturated colours bleach to white. Keep them below ~1, or pre-shape as at the end of `scenes/fire/index.ts`.
- No interactivity: ignore `inputs`. The scene must be worth watching on its own for minutes: change on several time scales, no short loop.
- Integrate speeds over time (`phase += speed * dt`, never `speed * t`), so sliders don't cause jumps. Randomness from a seeded generator. No allocation per step in hot loops.
- In the auto show a scene gets about 75 s and starts fresh each time. Any default cycle must tell its whole story in ≤ 80 s.
- Budget unless the card says otherwise: step + sample < 5 ms.
- Default params must look good untouched. 4–6 plain params; the rest `advanced`.
- The registry (`scenes/index.ts`) already includes your folder's array. Don't edit it.

## Running a wave

Each task gets its own git worktree and branch (`task/T01`, …). When a task is done, merge it into `main`. File ownership is disjoint, so merges are clean. Run wave 1 all at once, then wave 2.

Prompt template:

```
You are implementing task <ID> in the christmas-lights repo. Read AGENTS.md, docs/plan.md,
tasks/README.md and tasks/<ID>.md, then implement it following the rules in tasks/README.md.
Finish with a 3-line summary: what works, what doesn't, any contract problems.
```

## Index

| ID | Title | Wave | Suggested model | Size |
|---|---|---|---|---|
| [T01](T01.md) | Engine core: coords, colour utils, output stage, Engine runner | 1 | Sonnet | M |
| [T02](T02.md) | Procedural scene pack | 1 | Haiku | S |
| [T03](T03.md) | Server core: HTTP/WS, DDP, render loop, WLED poll | 1 | Sonnet | M |
| [T04](T04.md) | Web portal: 3D preview + auto param UI | 1 | Sonnet | M |
| [T05a](T05a.md) | 3D stable-fluids solver + smoke scene | 1 | Sonnet | M |
| [T05b](T05b.md) | Blackbody + chemiluminescence colour LUTs | 1 | Haiku | S |
| [T06a](T06a.md) | Calibration patterns + per-view decoder | 1 | Sonnet | M |
| [T06b](T06b.md) | Calibration 3D reconstruction + cleanup | 1 | Sonnet | M |
| [T08](T08.md) | Home Assistant MQTT bridge | 1 | Haiku | S |
| [T09](T09.md) | Dockerfile, compose, deploy notes | 1 | Haiku | S |
| [T05c](T05c.md) | Fire scene (combustion + emission) | 2 | Sonnet/Opus | L |
| [T07](T07.md) | Calibration capture page | 2 | Sonnet | M |
| [T10](T10.md) | Integration smoke test + fixes | 2 | Opus (main session) | M |
| [S1](S1.md) | Free-viewpoint calibration solver | 3a | Opus | L |
| [S4](S4.md) | Auto show (playlist, crossfades, drifting params) | 3a | Sonnet | M |
| [S5](S5.md) | Snowfall scene | 3a | Sonnet | M |
| [S2](S2.md) | Live handheld capture page (needs S1) | 3b | Sonnet 5.6 | M |
| [S6](S6.md) | Thunderstorm scene | 3b | Sonnet 5.6 | M |
| [S7](S7.md) | Fireworks scene | 3b | Sonnet 5.6 | S |
| [S3](S3.md) | Calibration touch-up page (needs S2) | 3c | Sonnet 5.6 | S |
| [S8](S8.md) | Liquid scene (FLIP) | 3c | Opus | L |
| [S9](S9.md) | Reaction–diffusion scene | 3c | Sonnet 5.6 | M |
| [H1](H1.md) | Hardware checklist (you, not an agent) | – | – | – |
