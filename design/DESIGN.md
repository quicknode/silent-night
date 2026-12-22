# Silent Night: design spec

A live picture of the Hyperliquid perpetuals exchange, built on Quicknode data.
A snowy village at night. Every light is a real trader. When one is liquidated, the light goes out.

This document is the design brief the page was built from. The style frame beside it (`styleframe.html` + `js/`) is the reference implementation of the look, written to be lifted.

| File | What it is |
|---|---|
| `styleframe.png` | Calm key frame, full HUD, hover card open |
| `styleframe-dark.png` | A bad hour: six houses dark, one critical, the largest wallet caught 0.3 s after liquidation |
| `styleframe-clean.png`, `styleframe-dark-clean.png` | Same two frames without the hover card |
| `styleframe.html` | The page. Canvas scene + DOM HUD + all HUD CSS |
| `js/paper.js` | Paper toolkit: seeded rng, grain tiles, hand-cut outlines, `cutSheet()`, glow sprites, blur. Knows nothing about houses. Lift as is |
| `js/world.js` | Palette tokens, stage geometry (ridges, depths, rows), risk bands, placeholder data |
| `js/houses.js` | One wallet to one house: spec, geometry, `unlit` / `lit` / `ember` / `veil` sprites, wreath, anchors |
| `js/scene.js` | Every static sheet (sky, peaks, hills, tower, rows, foreground, mat) and the small sprites |
| `js/live.js` | Per-frame work: light levels, verlet strings, mobile, snow, events, compositor |
| `js/hud.js` | HUD markup and copy |
| `js/play.js` | Pointer and key wiring (drag a string, throw a snowball, gusts) |
| `js/main.js` | Boot, URL flags, the scripted dark moment, a bench |
| `fonts/` | Fraunces, Jost, DM Mono (woff2, SIL OFL) |

URL flags: `?state=dark`, `&still=1` (one deterministic frame), `&hover=0`, `&hud=0`, `&dpr=2`, `&bench=1`.
Without `still=1` the frame runs live: drag a light string, click to throw a snowball, `G` and `Shift+G` for gusts.

---

## 1. Art direction

**An illuminated paper-cut shadowbox.** The screen is a deep box with a lamp at the back. Between the lamp and the viewer stand about a dozen sheets of blue card, each cut by hand, each a little darker than the one behind it. The village is cut from coloured card and stands in three rows on snow hills. The sky hangs from the top of the box on threads, like a mobile. The whole thing is framed by a dark mat board.

Why this fits the product:

1. **Cool paper, warm light.** Everything made of paper is blue, white or silver. The only warm colour on screen belongs to wallets: windows, bulbs, far pinholes, the light they pool on snow. So "every light is a trader" is true at the level of hue, and a liquidated wallet leaves a cold hole you can find in a thumbnail.
2. **A physical object invites physical behaviour.** Thread, card and string are things that sag, swing, shiver and snap. The physics is the material, not an effect layered on a chart.
3. **It reads as an object worth leaving open.** Grain, cut edges, contact shadows and shallow focus make it look photographed, which is what separates it from vector clip art and from every dashboard.
4. **No villain.** The market acts on the village as weather: wind, a storm cloud, a bell. Nobody is to blame for the dark.

It is deliberately none of the owner's previous looks: no pixels, no hairline minimal page, no printed manual, no newspaper, no dark card dashboard, no glass, no neon.

### The five things that make it paper (all in `paper.js`)

| Trait | Technique | Where |
|---|---|---|
| Grain | One 512 px tile holding tooth (per-pixel speckle), mottle (cloudy blotches) and fibres, stored as translucent black and white so it works on any stock. Laid inside a clip, never over the whole frame. Three tiles: card, vellum, mat board | `buildGrainTile`, `cutSheet` step 4 |
| Hand-cut edge | Every polygon is subdivided every 13 to 26 px; each facet wanders 0.3 to 1.4 px, each long edge bows, each corner drifts. Buildings use straight facets (a blade), hills, clouds and snow use midpoint curves (scissors turning) | `handCut`, `facetPath`, `curvePath` |
| Thickness | A lit lip on edges facing the lamp and a shaded lip on the others: the same path stroked twice, nudged 1.3 px, inside the clip | `cutSheet` step 5 |
| Contact shadow | Each piece is filled once with `shadowBlur` before its clipped passes. Small pieces 2 to 7 px, hills 16 to 26 px, sky sheets 38 px, mat 46 px | `cutSheet` step 1 |
| Nothing is square | Each house leans up to 0.7 degrees, each title letter up to 2 degrees, each tag has chamfered shoulders | `houseSpec.lean`, `buildTitle`, `.tag-face` |

Two photographic cues finish it: the mountains and far hill are blurred 0.6 to 0.9 px and the framing pines 2.2 px (shallow focus, done once at build time), and the corners fall off under a vignette plus the mat's own shadow.

---

## 2. Palette

Tokens live in `SN.P` (`world.js`) and as CSS custom properties (`styleframe.html`).

### The box

| Token | Hex | Use |
|---|---|---|
| `ink` | `#060918` | Mat board. Deepest tone on screen |
| `inkCard` | `#0B1026` | HUD card stock |
| `inkLift` | `#141B3A` | Raised HUD parts, name stakes |
| `bevel` | `#E9DDC2` | Cream core of the mat, seen on the cut |

### Lamp and sky sheets, back to front

| Token | Hex |
|---|---|
| `lamp` | `#E9F6F4` |
| `lampMid` | `#B4DAE8` |
| `lampEdge` | `#79B2D6` |
| `sky1` | `#4478B8` |
| `sky2` | `#2A5194` |
| `sky3` | `#18346F` |
| `sky4` | `#0C1B47` |

### Snow hills, back to front

| Token | Hex |
|---|---|
| `peak` | `#86ACD8` |
| `hillFarA` | `#5580BD` |
| `hillFarB` | `#3C61A0` |
| `hillBack` | `#2A4884` |
| `hillMid` | `#1E366B` |
| `hillFront` | `#162855` |
| `bank` | `#0D1A3C` |

### Snow, moon, silver

| Token | Hex | Use |
|---|---|---|
| `snow` | `#EEF4FC` | Roof caps, flakes, sills |
| `snowShade` | `#B4CAE8` | Underside of snow |
| `moon` | `#FCF5E1` | Moon disc. The title letters use `cream` so they belong with it |
| `silver` | `#DCE6F5` | Hanging stars, clock face, finials. Never warm |

### Wallet light (the only warm family)

| Token | Hex | Meaning |
|---|---|---|
| `gold` | `#FFD480` | Calm |
| `goldHot` | `#FFF1C9` | Bulb core, hot spot in a pane |
| `amber` | `#FFAA42` | Pane edge |
| `ember` | `#EC6A2C` | Danger, brown-out |
| `red` | `#D63A2C` | Critical |
| `cold` | `#080E22` | A pane with nobody home |

### House stock (dark at night, `lit` is the same paper where a window or bulb reaches it)

| Name | Base | Lit |
|---|---|---|
| indigo | `#1D2A55` | `#5A5F9A` |
| slate | `#20364F` | `#5D7C8E` |
| plum | `#30264A` | `#8A5F86` |
| oxblood | `#44222F` | `#B5524A` |
| ochre | `#43342A` | `#C28E4E` |
| teal | `#163B47` | `#4F8E8A` |
| graphite | `#22273A` | `#77779A` |
| moss | `#22382F` | `#7C9B5E` |

Roofs: `#121A38 #1A1631 #27171F #0F242D #191C2A`. Doors: `#8E2B33 #1F5A4B #B98A3E #2C4C86 #D9C9A6`.

### Accents and HUD

| Token | Hex | Use |
|---|---|---|
| `cranberry` | `#B5323B` | Liquidation flag, bows, one present wrap |
| `spruce` | `#1E5A4B` | Wreath, one present wrap |
| `pine` | `#102B3C` | Pine trees, mixed toward each hill |
| `foil` | `#E3BA6A` | HUD rules, eyelets, rank numerals, footlight shells |
| `cream` | `#F3EAD3` | HUD primary text, title letters |
| `mist` | `#93A8CC` | HUD secondary text and labels |
| `up` | `#8ED6A6` | Profit, long |
| `down` | `#F0846C` | Loss, short |
| HUD `--gold / --ember / --red` | `#FFD480 / #FF9550 / #FF6E58` | Risk numerals (brighter than scene tokens for legibility on ink) |
| `qn` | `#6CFF75` | Quicknode green. Used for one thing only: a footlight glinting when data lands |

---

## 3. Typography

All three are SIL OFL and on Fontsource. Self-host the woff2 (already in `fonts/`).

| Role | Face | Package | Use |
|---|---|---|---|
| Display and numerals | **Fraunces** (variable, upright and italic) | `@fontsource-variable/fraunces` | Title letters (600, 76 px caps), tagline (italic 500, 19.5 px), card headings (italic 600, 23 to 25 px), every large number (600, 19 to 38 px), ticker notes (italic 12.5 px), search placeholder |
| Labels and body | **Jost** (variable) | `@fontsource-variable/jost` | Caps labels (600, 10 px, 0.17em tracking), names (500, 14.5 px), table text (13 px), name stakes (11.5 px), the village sign |
| Machine text | **DM Mono** 400 | `@fontsource/dm-mono` | Addresses (11.5 px), feed rates (10.5 px) |

Rules:

- Numbers are always Fraunces with `font-variant-numeric: lining-nums tabular-nums`. The soft old-style serif is what keeps the HUD from reading as a terminal.
- Minimum sizes at 1920 x 1080: 10 px for tracked caps labels, 11.5 px for anything in sentence case. Nothing smaller survives X video compression.
- The title is not type set on a surface. Each letter is its own piece of cream card on its own thread (`buildLetter`, `buildTitle`), so it sways, and it shivers when a liquidation hits.
- Canvas text (stakes, sign) must wait for `document.fonts.load()` before the sheets are built.

---

## 4. Composition and layer stack

Stage: 1920 x 1080 design units. Mat: 30 px on the top and sides, 84 px at the bottom (the stage apron). Opening: x 30 to 1890, y 30 to 996.

Reading order, by design: the warm village (lower half) first, the moon and lamp (centre) second, title and tagline (top left) third, HUD tags (top right, in the darkest sky) last.

- The lamp sits at (985, 520), just behind the mountains. Four sky sheets open around it in cloud-edged ellipses, so tone falls from pale mint in the middle to near-black in the corners. HUD tags live in the corners because that is where the paper is darkest.
- The moon hangs at (1010, 262), radius 88. The bell tower stands left of it at x 668 on the second far hill, in silhouette against the lamp.
- Three village rows climb the frame. Biggest positions stand in front and toward the middle.

### Sheets, back to front

`depth` is the parallax factor: the fraction of camera travel (plus or minus 26 px, a slow sine breath, later also pointer-driven) that the sheet moves. `band` is the only strip of the sheet that is ever visible; blit just that strip.

| # | Sheet | Depth | Band (y) | Static content | Live content drawn on top |
|---|---|---|---|---|---|
| 1 | `sky` | 0.03 | 0 to 560 | Lamp, four sky sheets, 230 pinhole stars | Star twinkle (about 25 stamps) |
| 2 | mobile | 0.06 to 0.16 | n/a | n/a | Moon halo, moon, 10 stars, 4 clouds, storm cloud, all on threads |
| 3 | `peaks` | 0.09 | 320 to 570 | Mountain range with glued snow caps, blurred 0.9 px | Shiver |
| 4 | `farA` | 0.14 | 440 to 650 | Far hill, tiny pines, blurred 0.6 px | Far lights sheet + twinkle |
| 5 | `farB` | 0.20 | 250 to 730 | Far hill, pines, bell tower and hall | Bell, far lights sheet + twinkle, far snow band |
| 6 | `back.houses` | 0.36 | 490 to 730 | Pines, 13 unlit houses | Lit sprites, bloom, strings, smoke, pennants |
| 7 | `back.hill` | 0.36 | 630 to 840 | Hill, drifts, low pines | Light pools, doorstep parcels, snow band 2 |
| 8 | `mid.houses` | 0.54 | 570 to 840 | Pines, 11 unlit houses | as row above |
| 9 | `mid.hill` | 0.54 | 750 to 950 | Hill, drifts, snowman | as row above, snow band 3 |
| 10 | `front.houses` | 0.76 | 640 to 960 | Pines, 8 unlit houses | as row above |
| 11 | `front.hill` | 0.76 | 870 to 1010 | Hill, drifts, snowmen | Pools, parcels, name stakes |
| 12 | `fore` | 1.00 | 650 to 1010 | Snow bank, six framing pines blurred 2.2 px, village sign | Near snow, events (ring, sparks, shards, snowballs), footlight glow, hover tether, near out-of-focus flakes |
| 13 | grade | n/a | n/a | n/a | One radial vignette fill |
| 14 | title | fixed | n/a | n/a | Twelve letters on threads |
| 15 | `frame` | 0 | all | Mat board, bevel, foil rule, inner shadow | n/a |
| 16 | HUD | DOM | n/a | n/a | Tags, apron |

Each village row is two sheets on purpose: warm light is drawn between the houses and the hill that hides their feet, so a lit door never spills over the snow in front of it.

Ridge lines (top edge of each hill, `RIDGE` in `world.js`) are plain functions of x. Everything that stands on a hill reads its y from them: houses, pines, parcels, stakes, far lights.

---

## 5. Element inventory and data mapping

### Static (painted once)

| Element | Notes |
|---|---|
| Lamp and four sky sheets | Cloud-scalloped openings, bright cut lip, 38 px shadows |
| Pinhole stars | 230, pricked only where there is paper |
| Mountain range | One sheet plus glued snow caps |
| Two far hills | Tiny pines on the crests |
| Bell tower and hall | Stone blue, silver clock, unlit lancet windows, silver star finial. No warm light: it is not a wallet |
| Six hill sheets | Crest light follows the ridge (stacked soft strokes), body falls to shade, long pale drifts on the face |
| Pines | About 40 per far hill, 10 to 20 per row, 6 large framing pines |
| Snowmen | Three. Scarves are the only cranberry and spruce in the scene besides wreaths and parcels |
| Village sign | "HYPERLIQUID, pop. N lights". N is the live lights-on count: repaint the `fore` sheet when it changes (at most once a second) |
| Mat board | Cream bevel, foil hairline, 46 px inner shadow |

### Dynamic

| Data | Visual | Notes |
|---|---|---|
| Top 28 to 36 positions | **Foreground houses**, three rows (8, 11, 13 at 1920 wide). Size rank sets row and scale: front 1.02 to 0.86, mid 0.80 to 0.68, back 0.60 to 0.52 | House shape, colours and lean come from a hash of the address, so a wallet always gets the same house |
| Every other tracked wallet (300 to 600) | **Far lights**: one warm pinhole each on the two far hills, size from account value | Painted into one sheet per hill, repainted only when a far wallet changes state. Gold, ember or red by risk. Dark means absent |
| Distance to liquidation | **Light health** of windows and string (section 6) | |
| Liquidation of a house | Bulbs pop in sequence, string lets go, windows die, shock ring, snow dumps, bell tolls full, cranberry flag for 6 s, cold veil fades in | Stays dark 3 to 5 minutes |
| Liquidation of a far light | Pinhole flashes white for 80 ms and vanishes, small ring (max radius 300), bell tolls soft | |
| New wallet takes a dark house | Veil lifts, string is thrown back up, bulbs light one by one (60 ms apart), windows fade up, gold pennant on the roof for 60 s | The house keeps its plot but is rebuilt from the new address |
| Fill closed in profit | A **present** pops from the chimney, tumbles down the roof, lands on the doorstep | Wrap size by PnL |
| Fill closed at a loss | A **lump of coal**, same path | |
| Any fill | Chimney **puff**: 4 flat discs of tracing paper, rise 62 px, lean with wind | |
| Resting stop loss | A **wreath** on the door (spruce leaves, cranberry berries and bow) | Its own sprite. Hangs in 300 ms with a small swing. Falls off and tumbles when the stop is cancelled or filled |
| Market trade over $250k | **Gust**. Buy blows left to right ("from the west"), sell right to left ("from the east") | Strings swing, snow drifts, smoke leans, mobile and HUD tags sway |
| Market trade over $1M | Gust plus a **sky event**. Buy: a silver paper comet runs a wire across the sky, left to right, 1.4 s. Sell: a dark storm cloud slides in on its pulley and parks over the moon for 6 s, moon halo dims 35% | The storm cloud is in the dark frame. The comet is specified, not drawn |
| Any liquidation anywhere | **Bell** swings and tolls, **shockwave** ring, every sheet shivers | |
| Five largest houses | **Name stake** in the snow: label and position, foil on ink | Turns grey and reads "gone dark" after liquidation |
| Count of 2026 liquidations | Hover card only ("Gone dark 2x in 2026") | Deliberately not drawn on the house: it would read as current damage |
| Each Quicknode feed delivering | Its **footlight** shell glints green for 400 ms and throws a breath of green up the snow bank | |

---

## 6. Houses

A house is cut once from the wallet's seed. Six shapes: `gable`, `tall`, `chalet`, `gambrel`, `side` (ridge parallel to the viewer, optional dormers), `tower`. A third get a side wing. Parts, bottom to top of the stack: wing, chimney with cap and snow, wall (optional scored siding), window frames, panes, bars, sill snow, optional shutters, door with frame and recessed panel, roof, dormers, lumpy snow cap with drips, icicles.

Four sprites per house (`houses.js`):

| Sprite | Content | When drawn |
|---|---|---|
| `unlit` | The whole paper house with nobody home. Panes are `cold` with a faint sky reflection so they still read as glass | Baked into the row sheet |
| `lit` | Only what warm light adds: glowing panes (hot spot off centre, curtains or a tree in silhouette), the wall's own colour revealed around each pane and under the eaves, lit door | Every frame, `globalAlpha` = light level |
| `ember` | Same as `lit` in brown-out colours | Cross-faded over `lit` as risk rises. Built on demand |
| `veil` | Flat cold shade over walls and roof, not the snow | Faded to 50% when the wallet is liquidated. Built on demand |

So flicker costs one or two small `drawImage` calls per house, never a repaint.

On top of the sprites, per frame: one bloom stamp per window and one wide aura per house (`screen`), a warm pool on the snow in front (`screen`, squashed to 0.34), bulbs (halo with `lighter`, then core).

### States

Light level and hue come from `lightOf(wallet, t)`: a pure function of time and the wallet seed, so it needs no state and replays identically.

| State | Distance to liquidation | Windows | String | Extras |
|---|---|---|---|---|
| **Calm** | over 15% | Gold, level 0.95 to 1.0, slow 1.1 rad/s breath | All bulbs gold, each breathing out of phase by 8% | |
| **Uneasy** | 8 to 15% | Gold with 18% ember mixed in, level 0.9, a dip to 50% for 160 ms roughly every 2 to 3 s | About 6% of bulbs dead | |
| **Danger** | 3 to 8% | Ember (80% mix), level 0.66, stutters to 75% and 35% on a 90 ms clock | Ember bulbs, about 30% dead, the rest chopping on and off | Pool and bloom turn ember |
| **Critical** | under 3% | Strobe on a 45 ms clock: about 58% of beats on at full, overexposed (the sprite is added once more with `lighter`), the rest at 10% | Red bulbs, halos 1.5x, about 18% dead | Sheds sparks: 3 per bulb per second, gold streaks under gravity 520, lifetime 0.6 s |
| **Liquidating** (1.2 s) | 0 | Fall to 30% ember, then 0 | Bulbs pop one by one every 70 ms from one eave to the other: white burst with 9 rays, 5 or 6 shards. When the last pops the far clip lets go | Shock ring, snow off the far slope, flag, bell, stake greys |
| **Dark** | none | `cold` panes, `veil` at 50% | Dead bulbs (grey dots), string hanging from one clip down the wall | No smoke. Parcels stay. Lasts 3 to 5 minutes |
| **New arrival** (4 s) | any | Fade up over 2.5 s | Bulbs light in order, 60 ms apart | Gold pennant for 60 s, first chimney puff |

A critical house must never be fully black for more than two beats, or it reads as dark. A dark house must never flicker.

---

## 7. HUD

DOM over the canvas (`hud.js`, CSS in `styleframe.html`). It follows the box's logic so it does not read as a dashboard laid on a picture: things hang from the mat on threads, or sit on the stage apron.

All tags share one construction: ink card with mat-board grain, chamfered shoulders (`clip-path`), a foil eyelet, a top lip of light, a two-layer drop shadow, 1 px threads up to the mat. They are pendulums (section 8).

| Element | Position at 1920 x 1080 | Content and type |
|---|---|---|
| **Title** | Letters hang from the mat. Left 80, baseline 132 | SILENT NIGHT. Canvas, Fraunces 600 76 px, cream card |
| **Tagline** | Left 84, top 150 | "Every light is a live trader on Hyperliquid. / When one is liquidated, the light goes out." Fraunces italic 500, 19.5 px on 1.44 |
| **Stat tags** (4) | 160 wide, x = 1186 + 172 i, threads 24 / 40 / 28 / 44 px | Label (Jost 600 10 px caps) over value (Fraunces 600 29 px). "Lights on" (gold), "Gone dark tonight", "Positions watched", "Liquidated, 24h". The two dark-related values turn `--red` for 10 s after they change and while liquidations in the last 5 minutes exceed 5 |
| **Closest to dark** | x 1556, 310 wide, two threads, 152 px | Heading Fraunces italic 600 23 px, sub-label "distance to liquidation". Five rows: rank (italic foil), label (Jost 500 14.5), "COIN side · lev · value" (Jost 11.5 mist), percent (Fraunces 600 19, coloured by band), five-bulb meter |
| **Hover card** | Docked: x 62, 322 wide, thread 232 px. A cream thread runs from the card to the hovered house and ends in a knot | Name or short address (Fraunces 600 25), full address (DM Mono 11.5). Distance to dark (Fraunces 600 38, band colour) with a word ("Steady", "Uneasy", "Browning out", "About to go dark") and a 14-bulb meter (full at 30%). Account value and unrealized PnL (Fraunces 600 20). Positions table: coin, side and leverage, value, liq. price. Footer: wreath icon + "Stop loss resting" or "No stop loss", and "Gone dark 2x in 2026" or "Never dark in 2026" |
| **Liquidation flag** | Above the house's roof, 6 s | Cranberry swallowtail: "LIGHT OUT" / "label · $value COIN side" |
| **Name stakes** | In the snow under the five largest houses | Canvas. Label (Jost 500 11.5 cream), position (Jost 10.5 foil) |
| **Apron: lockup** | Left 46 | Quicknode mark (26 px, cream) + "POWERED BY" (9.5 px mist) / "Quicknode" (Jost 600 17) |
| **Apron: footlights** (5) | From x 308, pitch 128. Shells sit on the lip of the opening | gRPC trades, gRPC TP/SL, Batch states, SQL Explorer, Info API. Foil scallop shell, name (Jost 500 13), freshness (DM Mono 10.5: "312 / s", "5 s ago", "on hover"). On delivery the shell turns pale green with a green glow for 400 ms |
| **Apron: ticker** | Left 968, 516 wide, fades out on the right | One line, newest first, slides left 40 px/s and jumps in new items from the left with a 200 ms settle. Glyph by type, text, bold amount (green, coral or red), italic note: "present", "coal", "light out", "far light out", "wreath up", "lights on", "gust from the west" |
| **Apron: search** | Left 1508, 262 wide | Foil underline, magnifier, placeholder "Find a light: address or name" (Fraunces italic 15) |
| **Apron: sound** | Right 44 | Foil ring with a bell, "SOUND ON / OFF" |

The hover card docks instead of following the pointer on purpose: it never covers the house you are looking at, it stays put in recordings, and the thread makes the link physical. Clicking a house pins the card until Esc or a click on empty snow.

Search: on a match the camera eases toward the house, its string does a wave (each bulb brightens in order, twice), a silver star drops on a thread above it for 4 s, and the hover card opens pinned. A wallet that is tracked but far gets the same star above its pinhole. No match: the field's underline turns `mist` and the placeholder reads "No light by that name".

Suggested feed to footlight mapping (confirm with whoever owns the data layer): trades stream drives gusts, sky events and liquidations; TP/SL stream drives wreaths; batch states drive risk, account value and the top-five list; SQL Explorer drives the 24h total, tonight's count and the 2026 history; Info API drives hover and search.

Copy rules: no em dashes anywhere. "Quicknode" exactly. Sentence case except tracked caps labels.

---

## 8. Motion and physics

One fixed step of 1/60 s behind an accumulator, at most 3 steps per frame. Units are stage px. Gravity 900 px/s² for strings and hanging things, 1400 for rigid bodies. Everything is seeded: the same event stream replays the same picture.

"Frame" in the tables below means implemented in the style frame. "Spec" means specified here and not built.

### 8.1 Wind

A single scalar `W` in px/s², positive blows right.

- Breeze: `baseWind`, drifting between -80 and +80 over minutes.
- Gust: a trade adds `sign * clamp(120 + 380 * log10(notional / 250k), 120, 900)`. Roughly 120 at $250k, 350 at $1M, 730 at $10M. Buys positive, sells negative.
- Decay: `W += (baseWind - W) * 0.9 * dt` (time constant about 1.1 s). Hard cap 1100.
- Throttle: net the trades of each 250 ms window per side; at most one gust per 400 ms; at most one sky event per 3 s, queue three.
- Each consumer adds its own turbulence, for example `W * (0.7 + 0.3 * sin(1.7 i + 5 t))` per rope node.

### 8.2 Light strings (frame)

Position-based verlet (`makeRope`, `stepRope`).

| Parameter | Value |
|---|---|
| Node spacing | 10.5 px x house scale, minimum 7.5 |
| Slack | 3.5% along gable rakes, 10% for eave swags |
| Constraint iterations | 6 |
| Damping | 0.985 per step |
| Forces | Gravity 900, wind with per-node turbulence |
| Pins | Every roof clip. Gable houses: eave, apex, eave. Side-roof houses: 2 to 4 along the eave |
| Bulbs | One per interior node, hanging 3 px below it |

- **Drag** (frame): the nearest node within 26 px pins to the pointer and unpins on release. Spec: if the pointer pulls it more than 1.6x the span from the nearest clip, it slips out of your fingers.
- **Snowball and shockwave** (frame for snowball, spec for ring): an impulse written into the previous position of every free node within reach.
- **Snap** (frame, as a posed moment): only a liquidation breaks a string. The far clip unpins and the string swings down to hang from the other. Users can never break one: the only thing that puts a light out is the market.
- **Re-string** (spec): on a new arrival the loose end eases back to its clip over 600 ms and re-pins.
- Sleep a rope when every node moves under 0.02 px per step for 30 steps and `W` has not changed.
- Budget: about 34 houses x 20 nodes = 700 nodes. Negligible.

### 8.3 Snow

| Parameter | Value |
|---|---|
| Count | 520 at 1920 x 1080, scale with area, 280 on a phone; plus 16 out-of-focus flakes near the glass |
| Sprites | 8 irregular scraps of white paper, 3 pre-blurred |
| Depth | `z = rand^1.5` (most are far). Four draw bands interleaved with the sheets |
| Fall | Terminal speed 16 to 58 px/s by depth, no acceleration |
| Sway | Plus or minus 9 px/s sine |
| Wind | Drift = `W` x 0.05 to 0.16 by depth |
| Tumble | Free spin up to 2.4 rad/s; "flip" squashes one axis by `abs(cos)` and dims it, so scraps flash as they turn |
| Gale | Above `abs(W)` 200 each scrap aligns to its path and stretches up to 3.6x: cheap motion blur |
| Shockwave | A 26 px radial displacement with a 46 px Gaussian around the ring radius. Positional only, so it needs no state |

All of the above is in the frame. Spec, not built:

- **Piling.** Each roof slope carries a height field in 8 px columns. A flake in that row's depth band that crosses the roof line has a 35% chance to land: column height +0.6 px, cap 14 px x scale. Draw the pile as one extra white polygon over the static cap; repaint a house's pile sprite only when a column has changed by a whole pixel, at most two houses per frame.
- **Sliding.** A column releases when its height passes `14 - 9 * sin(slope)` px, or when a shockwave, a snowball or a gust over 600 reaches it. Everything from that column to the eave loses 70% of its height and becomes 4 to 9 chunks (scraps of 4 to 9 px) that slide with `a = g (sin - 0.25 cos)`, leave the eave ballistically, land on the row's ridge and fade in 2 s. A liquidated house dumps both slopes at once. Cap 60 live chunks.

### 8.4 Presents and coal (spec; the frame shows resting piles and the sprites)

- Spawn at the chimney mouth with velocity (plus or minus 40, -220) px/s and spin up to 6 rad/s, with a puff.
- Presents: boxes 11 to 17 px x house scale, three sizes by PnL (under $10k, under $100k, above), five wraps. Coal: facetted nuggets, radius 5 to 7, simulated as circles.
- Restitution 0.25 and 0.12. Friction 0.5 and 0.7. Gravity 1400.
- Colliders: the house's roof slopes (`anchors.roofSlopes`), the row's ridge line, two invisible kerbs 42 px x scale either side of the door so piles stay home, and other parcels of the same house. Parcels of different houses never collide.
- A body under 3 px/s for 0.5 s sleeps and is baked into that house's doorstep sprite, leaving the simulation.
- Cap 14 per doorstep; the oldest sinks into the snow over 800 ms. On liquidation the shock knocks half the presents 60 to 120 px downhill and the coal stays. A new arrival sweeps the step clean (1.2 s fade).
- Throttle: net the fills of each 300 ms window per house, at most two spawns per second per house.
- Engine: this is the one place a library earns its weight. Matter.js with sleeping on, used only for parcels, at most about 120 awake bodies. Strings, snow and pendulums stay hand-rolled.

### 8.5 Bell (frame)

A damped pendulum struck by an impulse: `angle = A cos(5.2 t) e^(-0.55 t)`. `A` is 0.5 rad for a house, 0.22 for a far light. A second strike within 400 ms adds 30% up to 0.7 rad. Three nested paper arcs each side of the belfry while `abs(angle)` is above 0.15; in the app they should expand from 20 to 45 px and fade over 500 ms per strike. Sound fires at each zero crossing, at most three per toll.

### 8.6 The mobile: moon, stars, clouds, title, HUD tags (frame)

Each is a pendulum on its thread: `angle'' = -(900 / L) sin(angle) + wind / mass - damping`, plus a faint idle torque so nothing is ever perfectly still.

| Thing | Mass | Limit |
|---|---|---|
| Stars | 1 | 12 degrees |
| Title letters | 1.6 | 4 degrees |
| Clouds (two threads, body turns at 30%) | 3 | 6 degrees |
| Moon | 6 | 3 degrees |
| Stat tags | n/a | 1.5 degrees |
| Board and hover card | n/a | 0.6 degrees, so they stay readable |

Spec: a shockwave kicks each one by `1 / mass` when the ring reaches it. The limits are not yet clamped in the frame.

### 8.7 Shockwave and shiver (frame)

- Ring radius `900 t` px, fades out by 1500 px (1.7 s). Drawn as a soft band (`screen`), a crisp crest line and one echo at 60%.
- Each sheet jolts when the ring reaches its depth: `y = A sin(42 s) e^(-5 s)`, `s = t - 0.16 (1 - depth)`, `A = 3.2 (0.4 + 0.6 depth)` px. Spec: add 0.12 degrees of rotation about the sheet's bottom centre with the same envelope.
- Spec: scale `A` by `clamp(log10(notional / 100k) / 3, 0.3, 1.2)`. A far light gives 0.8 px.
- Spec, cascades: at most one full ring per 250 ms. Three or more liquidations inside 2 s become a rolling 1.2 px shiver with rings only, so a cascade reads as an earthquake and does not make people ill.
- `prefers-reduced-motion`: no shiver, no camera drift, no strobe (critical becomes a steady dim red), ring kept.

### 8.8 Direct interaction

| Gesture | Effect | Status |
|---|---|---|
| Drag a light string | Node follows the pointer, string swings on release | Frame |
| Click or tap empty scene | Snowball from the front of the stage, 0.5 s flight, gravity 1500. Impact: 12 snow chunks, a shove to every free string node within 90 px | Frame |
| Snowball hits a roof | Releases that slope's snow | Spec |
| Snowball hits a doorstep | Wakes parcels within 40 px | Spec |
| Snowball hits the bell tower | Bell swings 0.12 rad with a softer voice (never the liquidation toll) | Spec |
| Hover a house | It lifts 3 px, bloom +20%, card opens, thread ties | Frame shows card and thread |
| Click a house | Pins the card | Spec |
| `G`, `Shift+G` | Gust from the west, from the east. Demo only, remove in production | Frame |

Snowball cooldown 150 ms, at most 6 in flight.

### 8.9 Camera

A slow breath of plus or minus 20 px over 57 s (frame). Spec: the pointer adds up to plus or minus 26 px with a 0.6 s ease; search eases toward a house; a liquidation of a top-eight wallet pushes in 1.5% for 600 ms.

---

## 9. Sound

Off until the first gesture (browsers require it); the toggle then reads "Sound on". All sound is synthesised with WebAudio, no samples.

- **The bell plays the carol.** Each liquidation plays the next note of "Silent Night" (Gruber, 1818, public domain) on an FM bell, so a quiet night plays it one slow note at a time and a cascade plays it fast. Melody in C, as scale degrees: `5 6 5 3 | 5 6 5 3 | 2' 2' 7 | 1' 1' 5 | 6 6 1' 7 6 | 5 6 5 3 | 6 6 1' 7 6 | 5 6 5 3 | 2' 2' 4' 2' 7 | 1' 3' | 1' 5 3 | 5 4 2 | 1`. House liquidations ring at full weight; far lights an octave up at -14 dB. Six voices, 2.5 s decay.
- Bulb pop: 30 ms noise burst through a 2 kHz band-pass, plus a tick.
- Critical house: a faint 50 Hz buzz that chops with the strobe, panned to the house.
- Wind: pink noise through a low-pass, gain and cutoff following `abs(W)`.
- Present landing: a wooden tock, pitch by size. Coal: a dull thud. Wreath: a soft rustle.
- New arrival: a three-note rising chime as the bulbs light.
- Pan everything by x. Keep the master at -12 dB: this is something people leave on a second monitor.

---

## 10. Responsive

Layout is in stage units. The stage is anchored to the **bottom** (the apron and the village) and fits the viewport **by width**; extra height goes to the sky.

| Viewport | Stage | Scene | HUD |
|---|---|---|---|
| **1920 x 1080** (recording) | 1920 x 1080, scale 1 | As the style frame. 32 houses in 8 / 11 / 13 | As the style frame |
| **1440 x 900** laptop | 1920 wide x 1200 tall units at scale 0.75. The 120 extra units are sky: lamp and moon keep their distance from the horizon, sky sheets grow upward | Same village. Five name stakes become three | HUD does **not** scale with the stage. It uses its own factor `max(0.88, stage scale)`, so labels stay at 9 px or more. Stat tags 142 wide; board 276 wide; hover card 290 wide; footlight freshness line hidden; ticker 380 wide; search collapses to its icon until focused |
| Wider than 2.2 : 1 | Fit by height; hills, far lights and sky extend sideways | Rows spread up to 15% more, then mat fills the rest | Tags stay pinned to the opening's corners |
| 900 to 1279 wide | Same rule | 28 houses in 7 / 10 / 11 | Board shows three rows; two stat tags (lights on, gone dark tonight), the two money figures move into the ticker |
| **Phone, portrait** (for example 390 x 844) | 1080 wide x about 2340 tall units | Recomposed, not scaled. Sky is the top 38% with the moon centred and the tower left of it. Far hills 38 to 50%. **Five** village rows of 4, 5, 6, 6, 7 houses (28), each row's scale about 1.25x the desktop value so a house is at least 44 px wide on screen. Snow 280 flakes. Camera drift off; device tilt may drive parallax | Title hangs centred in two lines (SILENT / NIGHT) at 60% size, tagline below it centred. Two stat tags under the tagline. Mat is 14 px. The apron becomes a 64 px bar: five footlight shells without labels (tap one for its name and freshness), sound, search icon. Ticker is one line directly above the apron. "Closest to dark" and the hover card become one bottom sheet: collapsed it shows the single closest wallet; drag up for the five; tapping a house fills it with that wallet's card. No docked card, no tether |
| Phone, landscape | Desktop rules at scale about 0.44 | 28 houses | Title, two stat tags, ticker and footlights only |

Backing store: render the canvas at `min(devicePixelRatio, 1.5)` and never above about 2880 x 1620 device pixels. Paper grain hides the upscale; the HUD is DOM and stays sharp.

Rebuild all sheets on resize, debounced 250 ms, behind a 200 ms cross-fade.

---

## 11. Performance

Target: 60 fps at 1920 x 1080 on integrated graphics.

Static, built once (about 13 full-stage canvases and about 110 small sprites): every sheet in section 4; per house `unlit`, `lit`, and on demand `ember`, `veil`, `wreath`; moon, 4 stars, 4 clouds, 12 title letters, 8 + 3 flakes, 5 presents, 3 coal, bell, about 20 glow sprites.

Dynamic, per frame at 1920 x 1080:

| Work | Count |
|---|---|
| Sheet band blits | 13 |
| House light sprites | 32 to 64 |
| Bloom, aura and pool stamps | about 200 (`screen`) |
| Bulb halos and cores | about 700 |
| Snow | 536 transformed sprite draws |
| Far light twinkle | about 90 |
| Mobile, threads, bell, title | about 30 |
| Vignette | 1 gradient fill |
| Verlet nodes | about 700, 6 iterations |

Measured with `?bench=1` in headless Chrome on the authoring machine (step + draw, CPU time to submit; use as ratios, not as fps):

| Pixel ratio | Whole sheets | Visible bands only |
|---|---|---|
| 1 | 3.3 ms | 2.9 ms |
| 1.5 | 13.0 ms | 5.1 ms |
| 2 | 15.2 ms | 8.7 ms |

So above ratio 1 the sheet stack is the entire cost, and blitting only the visible band of each sheet (`BAND` in `live.js`) cuts it by half or more. This has not been profiled on real GPUs or on a phone.

Rules:

1. Never build a gradient, a pattern or a path in the frame loop, except the one vignette. Every glow is a stamped sprite.
2. Never use `shadowBlur` or `ctx.filter` in the frame loop. Both are build-time only.
3. Flicker is `globalAlpha` on a pre-built sprite.
4. Batch by composite mode: all `lighter` halos of a row in one run, then cores. Do not flip `globalCompositeOperation` per bulb.
5. A sheet is repainted only when its data changes: far-light sheets on a far state change, a house's doorstep sprite when its pile changes, a roof pile at most twice per frame, `fore` when the population on the sign changes.
6. If frames run long: drop near flakes, then halve snow, then stop twinkle, then freeze camera drift so the six far sheets can be flattened into one. Lights are the last thing to degrade.
7. `ctx.filter` is used for the build-time blur. `paper.js` falls back to a downscale bounce where it is missing; check Safari.
8. Pause the loop on `visibilitychange`; on return, fast-forward the simulation at most 2 s.

---

## 12. Do not

- Do not add any warm light that is not a wallet. No street lamps, no lit tower windows, no warm moon. Stars, moon, clock and finials are silver or cream.
- Do not use Quicknode green anywhere except a footlight glinting on delivery.
- Do not draw a perfect rectangle, circle or straight line longer than 40 px in the scene. Run it through `handCut` or `cutDisc`.
- Do not skip grain, lip or contact shadow on any new piece. Use `cutSheet` for everything.
- Do not round the corners of HUD tags, add card borders, or tint anything purple. Chamfers, eyelets, threads, foil hairlines.
- Do not add glass blur, neon outlines, scanlines, or pixel snapping.
- Do not let users put out a light or break a string. Only the market can.
- Do not show a villain, a reaper, a grinch, or any character causing liquidations.
- Do not let the HUD scale below 0.88 or cover the front row.
- Do not put an em dash in any copy. Do not write the company name any way except "Quicknode".
- Do not load image files. Everything is drawn in code.
- Do not let a critical house and a dark house look alike: critical is the brightest, most restless thing on screen; dark is the stillest.

---

## 13. What the style frame does not show

- Presents and coal in flight, snow piling and sliding as a simulation, the comet, the wreath falling, the re-stringing of a new arrival, search results, the pinned card, sound. All are specified above; none is built.
- Phone and laptop layouts are rules in section 10, not rendered frames. Opening the style frame at another size only scales the 1920 x 1080 stage to fit.
- Light levels in the two captures are posed (`override` in `main.js`) so the stills catch a strobe on its bright beat and a string mid-fall.
