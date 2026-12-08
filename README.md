# Ghetto Blaster

> **Toy reskin.** This fork restyles the game as plastic street-crew toy figures fighting across miniature
> playset dioramas on a table: generated 3D figures, guns, props and streak units, a procedural playset building
> kit, miniature-painted textures, cap-gun effects and a plastic UI. Gameplay is unchanged: colliders, random draws
> and the Director's planned outcomes are identical to the original (`node scripts/sim-match.mjs tdm 4` and
> `node scripts/smoke-map.mjs <map>` check it).
> Reskin by thomasmodco ([fork](https://github.com/thomasmodco/ghetto-blaster)), merged into this repository.
> `npm run build` packs the `.glb` models into `models/pack.json` so the build contains no `.glb` files (some hosts
> refuse them); `npm run build:glb` keeps the individual `.glb` files instead.

A hood-themed first-person shooter that runs in the browser on desktop and mobile as a PWA.
Seven maps based on real cities, three modes (Team Deathmatch, Free For All, Gun Game),
five stock loadouts plus three custom slots, and 15 score streaks per map.

The multiplayer is **simulated**: every opponent and teammate is a bot, and the result of each
match is decided before it starts. The in-game Director steers the simulation toward that
result through bot strength, rigged duels and off-screen kills, so the match still plays
like a real, competitive game. Bet on yourself before the match; payouts follow the
pre-rolled outcome.

## Run it

```
npm install
npm run dev        # http://localhost:5173
npm run build      # static build in dist/ (PWA ready)
npm run preview
```

Install it as an app from the browser menu ("Add to Home Screen" on mobile). Play in landscape.

## Controls

Desktop: WASD move, mouse look, LMB fire, RMB aim, Shift sprint, Space jump, C duck (double-tap C to go prone, C while sprinting to slide),
Q/E peek, 1/2/scroll swap, R reload, G lethal, F tactical, 3/4/5 streaks, Tab scoreboard, L loadout (pre-game).

Controller (PS5 DualSense or Xbox, plug in or pair over Bluetooth, then press any button): left stick move, right stick look,
R2/RT fire, L2/LT aim, L3/LS sprint, ✕/A jump, ○/B duck (double-tap for prone, while sprinting to slide), □/X reload, △/Y switch weapon, R1/RB lethal, L1/LB tactical,
hold R3/RS to peek, D-pad ◀ ▲ ▶ streaks, D-pad ▼ loadout, Options/Menu pause, hold Create/View for the scoreboard.
Every menu is navigable with the D-pad or left stick. Aim assist (slowdown plus ADS snap) and vibration can be toggled in settings.

Mobile: left joystick (push to the edge to sprint), drag the right side to look, big red button to fire
(drag it to aim while firing), plus ADS / JUMP / DUCK / PEEK / SWAP / RLD / LETHAL / TAC buttons.

## Asset catalog

A live catalog of every character, weapon, piece of equipment, prop, structure, map, texture, VFX and icon is
built alongside the game at `asset-catalog/` (on GitHub Pages: `/ghetto-blaster/asset-catalog/`). Each entry is
rendered from the game's own code, with size, triangle and material counts, colour palette, per-map usage, reskin
notes and source location. Search, filter by category, sort by name / size / triangles / usage, switch to a table,
open any asset in a 3D viewer, and export everything as CSV or JSON.

## Headless tools

```
node scripts/smoke-map.mjs <mapId>      # validates a map: colliders, nav reachability, spawns
node scripts/sim-match.mjs tdm 10       # simulates full matches and checks the Director lands the plan
node scripts/sim-match.mjs ffa 10 kowloon
node scripts/sim-match.mjs ffa 24 --purse        # every match plays a Single Shot band and must pay exactly its win
node scripts/sim-match.mjs tdm 12 --purse --idle # same, with the player standing still (what quitting does)
node scripts/sim-match.mjs gungame 12 --purse --split
```

Add `?t=60` to the URL to shorten match time limits while testing.

## Money: the Rollerz SDK

Every match is one Rollerz round; all the math runs on the Rollerz server. Each mode plays the engine that fits it:

- **Free For All, Gun Game**: **Single Shot** on the `ragency` preset. The round lands in one band of a payout ladder.
- **Team Deathmatch**: **Pick One** on the `coin` preset. The player backs their own crew (`option1` = crew 0,
  `option2` = crew 1) at fixed odds (1.9x on coin), and the round says whether that crew is drawn (`hit`). A WIN pays
  stake x odds, a LOSS pays nothing, and the Director never lets the match end in a draw.

The SDK runs one engine per page load, so picking a mode on the other engine reloads the page (`?gbmode=<mode>`, the
launch parameters kept) and opens straight in that mode's lobby. A round left open is settled on the engine it was
played on, before anything else.

1. **Lobby**: the player picks a stake (the amounts the session offers) and presses BET. `sdk.play(stake, { choice })`
   decides the round and its exact win (`totalWinAmount`).
2. **The purse** (`src/game/purse.js`): a per-match prize table built around that round. Free For All and Gun Game pay
   by placing (1st 2x-49.98x, 2nd 1.2-1.5x, 3rd 1x, a few places under 1x, the rest 0); Team Deathmatch has a WIN and
   a LOSS price. The finish the round landed on pays exactly the round's win, and the Director steers the match there.
3. **In the match** the HUD shows what the current standing pays, and every change goes to Ragency (`updateWin`).
4. **Results**: the finish is reported to Ragency (`reportResult`), then the round is collected and the balance updated.
   Quitting a staked match plays the rest out fast without the player; a page reload mid-match collects the open
   round on the next load.

The SDK and Ragency load from `VITE_ROLLERZ_URL` (`.env`: the testing server, which the beta platform uses). For a
production build: `VITE_ROLLERZ_URL=https://prod.rollerz.dev npm run build`. On the testing server a TEST OUTCOMES panel
appears in the lobby to force an outcome (a band, or WIN / LOSE in Team Deathmatch); production never offers it. The wrapper is `src/net/rollerz.js`.

## Layout

- `src/core` renderer, input, physics, textures, RNG
- `src/game` actors, player, bots, weapons, equipment, streaks, modes, match, director
- `src/maps` map builder toolkit, nav grid and the seven city maps
- `src/ui` menus, HUD and styles
