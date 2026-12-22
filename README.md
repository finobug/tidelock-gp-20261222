# TIDELOCK GP

![make.fun](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)
![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/finobug/tidelock-gp-20261222/rank.svg)
![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/finobug/tidelock-gp-20261222/reward.svg)

Entry for the make.fun bounty [Make the best kart racer game](https://make.fun/bounty/best-kart-racer-game-20261222-1600)
(competition `best-kart-racer-game-20261222-1600`, $100 across 50 paid places).

Eight karts race three laps around TIDELOCK HARBOUR, a top-down circuit
drawn entirely with canvas paths — no assets, no network, no build step.
The twist is the tide: a gauge on the left fills and drains every
48 seconds, and when it crosses the yellow line the sluice channel east
of the hairpin floods. Ride the current through the open gate for a free
boost, or mistime it and wallow in exposed harbour mud while the pack
sails past. Green/red lamps on the sluice posts and current arrows in
the channel make the gate state readable at a glance.

## Play

Open `game/index.html` in desktop Chrome (or serve this folder with any
static server, e.g. `node serve.ts`, then visit http://localhost:8080).

- **WASD / arrow keys** — drive
- **Shift** — hold through a corner to drift, release for a boost
- **Mouse aim + click** (or **Space**) — use your item
- **P** pause · **R** restart · **M** mute

## Race rules

- Starting grid of 8 karts (you plus 7 AI rivals with distinct pace,
  racing lines and sluice gambles), 3-2-1 countdown, live standings,
  lap counter, race clock and speed readout.
- `?` crates grant one item at a time: **BOOST** (instant surge),
  **WAVE** (mouse-aimed shot that spins a rival), **ANCHOR** (dropped
  behind you), **BUBBLE** (shield that blocks one hit).
- Off-track water and shut-gate mud drag hard; kerbs, skids, splash and
  boost particles, a lighthouse, grandstand and synthesized WebAudio
  sound (countdown, pickups, hits, lap and finish jingles) complete the
  scene. Finish first to take the trophy; full results table at the end.

## Layout

- `game/index.html` + `game/src/main.js` — the whole game, static files
- `screenshots/` — 1-start (grid + title), 2-play (lap 2, gate open),
  3-end (results), real renders via `?shot=start|play|end&seed=1`
- `main.ts` — hands `game/` and `screenshots/` to `/output` with the
  kit's `vendor/makefun-game.ts` dossier builder, unchanged

MIT licensed (see `LICENSE`).
