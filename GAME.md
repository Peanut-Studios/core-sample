# Game design: Core Sample

Game #5 of the studio. Picked by z on 2026-12-16 from an itch.io trend scan: "dig, upgrade, go deeper" incrementals (Serenitrove, DeCube, scratch and wizard-tower incrementals) were all over the popular and top-rated HTML5 lists. z asked for this one to be **ambitious** ("no size limitation, make it GOOD"), so it is bigger than the jam rule of one screen and one loop: one core verb, but a long progression around it.

- **Title:** Core Sample
- **One-line pitch:** Drill a hostile planet down to its core, one short dive at a time. Sell the haul, upgrade the rig, crack the core, launch to the next world.
- **Core mechanic (the one verb):** drill. You steer a drill pod through a grid of rock (left, right, down, and up at 1.5x the drill time). After flying up through an open tunnel the pod hovers where you let go; Down, or stepping sideways off a ledge, drops it. Each cell takes time to drill based on its hardness and your drill power.
- **Loop:** a dive lasts 1 to 3 minutes. Fuel drains as you go. Press SURFACE any time to keep everything; if fuel runs out the emergency winch hauls you up and 30% of the cargo is lost (Reserve Winch reduces it). Each planet's world persists: old shafts stay open and mined ground stays mined. Back at base: the haul tallies up, you spend credits on the upgrade tree, dive again and get deeper.
- **Long game:** 4 planets, each with 4 strata bands and a Core at the bottom. The Core is a big block with HP that persists between dives. It fights back: once you are close it beats (about every 6 seconds), glows as a warning for 1 second, then sends a heat pulse that takes 30% of your hull if you are touching it. Right after the pulse its seams stay open for 1.8 seconds and drilling does double damage, so the fight is drill, back off, dive back in. A bomb on the core takes 1.2% of its HP (at least 10). Cracking it completes the planet, pays Core Shards and unlocks the next planet. Cracking the 4th core wins the game (then endless mode: keep cracking harder cores). Target for a human: 45 to 75 minutes to win.
- **Lose states (per dive):** fuel out = emergency winch, lose 30% of the cargo. Hull 0 = pod wrecked, lose half the cargo. No permanent game over.
- **Score:** dives taken to win (fewer is better), deepest depth, codex completion.

## Planets (each a two-ink risograph palette)
1. **Ferrum**, a rust world. Fluorescent pink + blue. Copper, iron, quartz, silver. Hazards: gas pockets.
2. **Glacies**, an ice moon. Teal + violet. Frost crystal, cobalt, silver, sapphire. Hazards: gas, ice that refreezes, cave worms.
3. **Verdance**, a fungal jungle world. Green + orange. Spore pods, emerald, amber, gold. Hazards: worms, acid, spore clouds.
4. **Pyre**, a molten world. Red + yellow. Ruby, magma pearl, obsidian, void opal. Hazards: lava, gas, fire worms.

## Systems
- **Tiles:** dirt per band, hard rock, bedrock (needs a drill tier), ores (value), fuel cells (refuel), supply crates (credits), fossils (codex + credits), artifacts (unique permanent bonus), gas pockets (explode when drilled: hull damage unless filtered), lava (heat damage while next to it unless shielded), core blocks.
- **Fog and radar:** you see band colors everywhere, but ores and hazards show only within radar range of where you have been.
- **Critters:** worms tunnel toward the pod in deeper bands. Contact hurts the hull; drilling one kills it for a bounty.
- **Bombs:** a consumable that clears a 3x3 area.
- **Upgrade tree:** about 32 nodes in 8 branches: Drill, Fuel, Hull, Cargo, Sensors, Utility, Drones, Market. Nodes need parent nodes. Levels cost more each time.
- **Drones (idle):** each drone earns credits per second from your deepest depth on the current planet, also while you are away (offline earnings, capped at 2 hours, shown on return).
- **Core Shards:** paid for each cracked core, spent on 8 permanent Core Tech perks.
- **Codex:** artifacts (16) and fossils (12) found, with short lore. Opened from the top bar.
- **Save:** localStorage autosave after every dive and purchase. Continue / New game on the title screen.

## Controls
Hold arrow keys or WASD to drill that way. Mouse or touch: hold the on-screen D-pad, or hold on the canvas on a side of the pod. Space: bomb. E: surface. Number keys are not used.

## Screen
- **Top bar:** brand, credits, shards, planet name, best depth, codex button, settings (sound, reset).
- **Stage panel:** the play canvas (480x270 logical, crisp vector art, scaled to fit) with a depth gauge, fuel, hull and cargo meters as HTML overlays, banners and floating numbers.
- **Side panel:** during a dive: D-pad, bomb, surface, the haul so far. At base: the upgrade tree (cards with icon, level pips, cost, tooltip) and the big DIVE button.
- **Modals:** title, haul summary after each dive (count-up tally), core cracked / launch to next planet, offline earnings, codex, win screen, settings.

## Art (not pixel art)
Risograph print: cream paper, two flat inks per planet that overprint (multiply) into a third color, halftone dot shading, slight ink misregistration, paper grain. All sprites are game-icons.net silhouettes (CC BY 3.0, imported by `tools/import_icons.mjs`) filled with the inks. The interface is the same print look: paper panels, 2px ink borders, offset "block print" shadows on buttons, Archivo Black headings and Space Mono body text.

## Juice
Camera shake on hits and explosions, ink debris particles, crack overlays while drilling, floating "+$12" numbers, count-up haul tally, depth record banner, low-fuel pulse, core crack sequence with flash and shockwave. Synth sound effects and a per-planet ambient drone made with WebAudio (no audio files), with a mute toggle.

## Out of scope
Multiplayer, leaderboards, story cutscenes, a map editor, real audio files, mobile-specific layouts beyond a usable narrow layout.

## Playtest bot
At base the bot buys upgrades by a priority list; in a dive it pathfinds to the best visible ore (value over distance) or straight down, bombs when stuck behind bedrock it cannot drill, backs off the core when it warns and bombs it while its seams are open, and surfaces when fuel is low. The playtest checks the rules, that the bot cracks planet 1 in 8 to 16 dives (2 to 4 visits once it reaches the core) and wins in 35 to 90 dives (about an hour), that dives last 60 to 150 seconds, that the first drone pays back in under 4 minutes, and that an idle player gets nowhere. The smoke test makes the bot play dives and buy upgrades through real clicks.
