# Mochi — a realistic 3D kitten for Chrome (build spec)

This file is the single source of truth for everyone building Mochi. Read sections 0-3 fully, then the
section for your role. If something here is ambiguous, choose the option that is most realistic for the
kitten and least intrusive for the web page, and note the decision in your final report.

---------------------------------------------------------------------------------------------------------

## 0. Product

**One sentence:** when the user turns Mochi on (popup switch or `Alt+Shift+K`), a **realistic 3D kitten**
walks onto the bottom edge of every browser tab and lives there: it wanders, sits, grooms, naps, watches
the cursor, purrs when petted, meows when clicked, and can be picked up and carried around.

**Look, realistic first.** It is a ~7-week-old kitten (light and bouncy; M3: the owner's age, all motion timings assume it) with real anatomy and proportions, soft fur,
life-like glossy eyes and natural lighting. The cuteness comes from it being a kitten: big head, big
ears, big eyes, short legs, fluffy fur. **No cartoon styling on the kitten:** no outlines, no toon bands,
no painted blush, no googly eyes, no chibi proportions.

**Motion, realistic too.** Feet are IK-planted and never slide. The walk uses a cat's lateral-sequence
gait (trot for faster moves). Weight shifts and the spine flexes. Head and tail have follow-through, and
the ears and whiskers have secondary motion. Every posture change is a smooth, physically plausible
transition, never a pop.

### 0.1 Behaviours

| # | Behaviour | Trigger | What it looks like |
|---|-----------|---------|--------------------|
| 1 | Arrive | turned on / page load while on | walks in from the nearest screen edge to its saved spot, sits, looks at the cursor (reduced-motion: fades in sitting). **Motion M1:** fades in (0.4 s) sitting at its saved spot (the first frame is the settled sit); the walk-in returns with the enter/exit refit |
| 2 | Idle | default | sits or stands; breathing; random blinks (2-6 s); ears swivel; tail-tip flicks; small weight shifts; eyes lead + head follows the cursor within limits |
| 3 | Roam | `settings.roam` and idle 6-20 s | walks (sometimes trots) to a random x on the floor, then sits / loafs |
| 4 | Groom | random while sitting | licks a front paw, wipes face over the ear; or licks chest |
| 5 | Stretch + yawn | after waking, sometimes randomly | classic front stretch (chest down, rump up, toes spread), big yawn with pink tongue |
| 6 | Loaf → sleep | ~45 s without interaction and cursor far away | loaf (paws tucked), eyes get heavy, then sleeps curled; slow breathing, occasional ear twitch. Wakes when the cursor comes within ~150 px or on click: blink, stretch, yawn |
| 7 | Hunt / play | cursor moves near the floor close to the kitten, then pauses | hunting crouch (low body, pupils dilate, eyes locked, tail-tip twitch, rear wiggle) then pounces to the cursor x; may bat at the cursor with a paw when it is just above |
| 8 | Pet | cursor (no button) strokes back and forth over head/back | leans and rubs into the "hand", slow blinks, ears relax, purrs (sound), may knead with front paws, tail up with a quiver; stops ~1 s after stroking stops |
| 9 | Click → wander | press+release on the kitten without moving > 5 px (touch: tap < 0.5 s) | ears perk, it gets up and wanders ~10 s along a random path near the page bottom (direction changes with U-turns that swing through facing the viewer, speed changes, a sniff or look-around pause), always visible on screen, and the whole canvas stays inside the viewport whenever the viewport is at least one canvas wide (the kitten itself can still walk to within ~1 cm of either edge); if the window is resized during a wander, the kitten stays on screen (one shift at the reflow, never a slide) and the walk ends at the NEW home spot; it is back on its exact spot at ≈ 10 s, faces the viewer and sits. A click during a wander only makes it glance at the cursor; a click during a hover action cancels the action and starts the wander. Path per click (M1): one of four seeded shapes checked against the floor room (A out-and-back, B overshoot past home, W out / part-way back / out again, Z zig on both sides of home; C, a slower out-and-back with pauses, only on a narrow floor), cruise 10.5-14.4 cm/s, 0-2 pauses, sometimes one brisk or slow leg, furthest point ≥ 20 cm (one-turn shapes) / ≥ 15 cm (multi-turn) when the floor allows; the walk stays ≤ ~16.5 cm/s and only trots in a late catch-up on the final leg. Reduced motion: it looks about in place (≤ 3.5 s, no walk). (Meow on click, rapid-click trill and click-to-wake return with sound in a later phase.) |
| 10 | Carry | press on kitten and move > 5 px | picked up by the scruff: body hangs from the neck, legs relaxed and dangling, tail hangs; pendulum swing from drag velocity. Release → falls, legs reach down, lands front paws first, crouch absorbs, sits. Drop x is saved |
| 11 | Leave | turned off / site hidden | glances at the user then walks off the nearest edge (≤ 2.5 s) (reduced-motion: fade); then everything is torn down. **Motion M1:** fades out (0.4 s) wherever it is, then everything is torn down; the walk-off returns with the enter/exit refit |
| 12 | Hover → play | the pointer rests on the kitten (no button, drift ≤ 12 px, armed only by a real pointer move onto the kitten) for 0.45 s | the first time after a mount a kitten dance (arched, puffed, tail-up side-on stance, stiff-legged crab hops, happy-feet paw lifts, a pronk, then it sits); afterwards a random playful action from a shuffle bag, never the same twice in a row (the main bag is every kind `anim.supports()` reports except `slowBlink`: dance, paw lifts, head tilt, bat at the cursor, quick groom, stretch, knead and pounce-in-place (M2), and wiggle / roll as soon as the animator supports them (reserved, not built in M2: `supports()` false); a kind that becomes supported joins at the next bag refill. `slowBlink` is only a calm extra and the tail of the head tilt.). It keeps watching the cursor and, while the pointer stays, may do up to 2 calm extras (3.5-5 s apart). A new action otherwise needs leave + return + dwell. Body motion under a still pointer never starts or ends a hover; after a click the pointer must move > 12 px before a hover can start; window blur / tab hidden / pointer leaving the window end the hover. Every action ends in the home sit at its start spot. A click always wins. Ignored during a wander. M1 dance: near side-on (42-52°) puffed arch, 3 crab hops 2.0-2.6 cm high (0.12-0.14 s airborne, ≤ 5 cm sideways in all), then happy feet or a pronk; bat = cocked paw and a 0.1 s strike to about chin height; groom = paw beside the muzzle with lick nods and a cheek wipe; knead lifts each paw ~1.1 cm; head tilt 23-30° with a lean-in. M2 pounce-in-place: the kitten turns side-on toward the pointer's side, drops into a hunting crouch, wiggles its rump with the hind paws treading and the tail tip twitching, makes one small pounce (about 2.6 cm high, 3.5 cm forward, fore paws reaching) and hops back onto its spot, faces the viewer and sits (about 3.4-3.5 s). Reduced motion: head tilt / slow blink / groom / knead / gentle bat only |

**Motion M1 note (done in M2):** the popup tip now reads "… click for a little walk · rest the pointer for a trick …" (§0.2). Sound and effects are no-op stubs with their final factory shape in M1.

**Sound** (only if `settings.sound`, and only after a user gesture on the page: never autoplay). The
sounds are a mew/meow on click, a trill on rapid clicks, a purr while petted (once audio is unlocked), and
an optional soft thump on landing. All are synthesised with Web Audio (no audio files) at modest volume.

**Effects** (`settings.effects`, default on). Small, soft floating hearts while purring and a gentle
"z z" while sleeping, rendered as DOM/CSS in the overlay. They are tasteful and small, and they are not
part of the 3D kitten.

### 0.2 Popup
A single 320-px-wide page with:
- the name and status ("Mochi is here" / "Mochi is off"; M3: "Mochi is off" replaces "Mochi is napping", which clashed with real sleep; M4 adds "Mochi is asleep here" from a `behaviour` field in the `mochi:ping` reply)
- a big on/off switch
- a coat picker (8 coats, see §3.7)
- a size control (S/M/L)
- switches for Sound, Roam freely and Cute effects, with sub-notes (M3): Sound "Mews when clicked, purrs when petted"; Roam freely "Strolls and naps along the bottom"; Cute effects "Hearts when purring, z's when asleep"
- "Hide on <hostname>"
- an Advanced section with quality (Auto/High/Low)
- a name field
- a tip line ("Stroke the head to pet · click for a little walk · rest the pointer for a trick · Alt+Shift+K"; the shortcut is its own span). It fits on ≤ 2 lines at the 320 px popup width with no clipping (e2e `popup`); no "meow" and no "carry" in the popup (M2 repair: "drag to carry" was removed until carry ships — e2e `drag-carry-land` is still pending). **M3:** the tip becomes "Stroke the head to pet · click for a little walk · rest the pointer for a trick · drag to carry · Alt+Shift+K", with "drag to carry" shown only once `drag-carry-land` passes (a popup constant flipped at INTEG); still ≤ 2 lines at 320 px and no "meow".

It is warm, clean and modern, supports light and dark mode, uses system fonts and no external assets.
The integrate step adds a live 3D preview of the kitten at the top.

---------------------------------------------------------------------------------------------------------

## 1. Hard constraints (all roles)

1. **Zero third-party code or assets. No npm, no CDN, no network access at runtime.** Write everything
   yourself. This is a personal project: never use or mention company infrastructure, registries,
   hostnames or emails anywhere (code, comments, README, manifest).
2. Manifest V3, Chrome ≥ 120 (tests run on Chrome for Testing 156). No remote code, no `eval` /
   `new Function`, and no inline `<script>` or inline event handlers in extension pages.
3. **All extension JS is classic scripts on one namespace.** No ES modules. Each file is
   `(function (MK) { 'use strict'; … MK.Thing = …; })(globalThis.MochiKitten = globalThis.MochiKitten || {});`.
   Files only *define* things at load time and make no cross-file calls at load. Expose public things on
   `MK`; keep private things inside the IIFE.
4. No file or folder name inside `extension/` may start with `_` (Chrome refuses to load it).
5. Dev tools in `tools/` are Node ≥ 22 ES modules using only `node:` built-ins. Browser automation goes
   through **`tools/chrome.mjs`** (§2.2). Do not install anything.
6. Never `git commit`/`push`. Do not touch anything outside `mochi-kitten/`.
7. **Be a good guest on every page:**
   - The overlay must never intercept pointer events except exactly over the kitten.
   - No global CSS or page style mutations, and no layout shift.
   - No uncaught exceptions. Only log real errors, with the `[Mochi]` prefix.
   - It must work on strict-CSP pages (`default-src 'none'; style-src 'none'; script-src 'none'`).
   - Styles go through CSSOM (`el.style.x = …`) and constructable stylesheets (`new CSSStyleSheet()` +
     `adoptedStyleSheets`), never `setAttribute('style', …)` or `<style>` text.
8. **Performance budget** (medium size, Apple Silicon):
   - ≤ 3 ms JS per frame (animation + FK + palette upload) and ≤ ~4 ms GPU.
   - 0 work while the tab is hidden (no rAF).
   - ≤ 20 fps while asleep.
   - `quality: 'auto'` steps down if frames are slow.
   - `kitten/mesh-data.js` ≤ 700 KB.
9. **Determinism for testing.** Randomness only comes from `MK.math.rng(seed)`, and time only comes from
   `dt` passed into `update()`. Demos accept `?seed=`, `?t=` (simulate to that time with fixed 1/60 steps)
   and `?freeze=1` (no rAF; render once) so screenshots are reproducible.

---------------------------------------------------------------------------------------------------------

## 2. Repository layout, ownership, tooling

```
mochi-kitten/
  SPEC.md  README.md  .gitignore
  extension/                         ← "Load unpacked" this folder
    manifest.json                    [shell]
    background.js                    [shell]   classic service worker (importScripts shared/settings.js)
    shared/settings.js               [shell]   settings, coat list, HEAVY_SCRIPTS list
    content/boot.js                  [shell]   tiny always-on content script
    popup/popup.html|css|js          [shell]   (+ 3D preview by [integrate])
    icons/*.png                      [shell]
    engine/math.js                   [orchestrator — FROZEN, tested by tools/unit-foundation.mjs]
    kitten/skeleton.js               [orchestrator — FROZEN]
    engine/gl.js                     [model]   WebGL2 helpers
    engine/shaders.js                [model]   GLSL sources as JS strings
    engine/renderer.js               [model]   MK.KittenView
    kitten/coats.js                  [model]   MK.Coats
    kitten/mesh-data.js              [model]   GENERATED by tools/build-mesh.mjs
    kitten/model.js                  [model]   body + ears/eyes/lids/nose/mouth/whiskers GPU assets
    kitten/ik.js                     [motion]
    kitten/gait.js                   [motion]
    kitten/animator.js               [motion]  MK.Animator (+ the M3 pack seam)
    kitten/kinds-rest.js             [motion]  M3 animation pack: loaf, sleep, wake (MK.AnimPacks.rest)
    kitten/kinds-self.js             [motion]  M3 pack: yawn, stretchWake, groomSit, roamTo, shift (M4: enter/exit)
    kitten/kinds-pet.js              [motion]  M3 pack: petting / purr body (hooks only)
    kitten/kinds-carry.js            [motion]  M3 pack: pickup, drop, carried pendulum, fall, land
    kitten/kinds-play.js             [motion]  M4 pack: hunt, pounce, crouch, hover kinds
    kitten/sound.js                  [life]    MK.Sound
    app/overlay.js                   [life]
    app/effects.js                   [life]
    app/interaction.js               [life]
    app/brain.js                     [life]
    app/main.js                      [life]    MK.App
  demo/
    viewer.html/.js                  [model]   model + fur + coat viewer (orbit camera, pose presets)
    motion.html/.js                  [motion]  gait/posture lab (capsule skeleton; uses MK.KittenView if present)
    playground.html/.js, shim.js     [life]    the full app on a fake web page with a chrome.* shim
  tools/
    chrome.mjs                       [orchestrator — tested]  headless Chrome driver
    unit-foundation.mjs              [orchestrator]  math/skeleton unit tests
    build-mesh.mjs                   [model]
    shots-model.mjs / shots-motion.mjs / shots-app.mjs   per-role screenshot scripts
    make-icons.mjs                   [shell]
    e2e.mjs                          [shell] (extended by [integrate])
  artifacts/<role>/                  screenshots & reports (gitignored)
```

Only create files you own. You can add dev-only files under `demo/` and `tools/` with your role prefix.
**Do not add new files under `extension/`**: the injected-script list below is fixed. Put extra code in
one of your files instead. (M3 exception, approved by the lead in the M3 brief §0 item 2: the five `kitten/kinds-*.js`
pack files were added once, in B0; the list is fixed again after that.)

### 2.1 Injected ("heavy") scripts
These are injected only when the kitten is on, in exactly this order. The list lives in
`shared/settings.js` as `MK.HEAVY_SCRIPTS` (paths relative to `extension/`):
```
engine/math.js, kitten/skeleton.js, engine/gl.js, engine/shaders.js, engine/renderer.js,
kitten/coats.js, kitten/mesh-data.js, kitten/model.js, kitten/ik.js, kitten/gait.js,
kitten/animator.js, kitten/kinds-rest.js, kitten/kinds-self.js, kitten/kinds-pet.js, kitten/kinds-carry.js,
kitten/kinds-play.js, kitten/sound.js, app/overlay.js, app/effects.js, app/interaction.js, app/brain.js, app/main.js
```
(22 files since M3; the five pack files sit right after `kitten/animator.js`. Hard-coded copies of the list:
`tools/shell-unit.mjs`, `tools/motion-load.mjs`, `tools/motion-perf.mjs`, `demo/playground.html`, `demo/motion.html`;
`tools/motion-fuzz.mjs` reads it from `shared/settings.js`.)
Every listed file must exist (a stub is fine until its owner fills it in). Demo pages load the same
files with `<script src="../extension/…">`, so they work from `file://` (classic scripts, no modules).

### 2.2 Browser tooling: `tools/chrome.mjs` (tested, use it, don't reinvent it)
```js
import { launch, serve, fileUrl } from './chrome.mjs';
const browser = await launch({ extension: 'extension' });       // or launch() without the extension
const page = await browser.newPage(url, { width: 1280, height: 800, dpr: 2 });
await page.eval('1+1');                                         // main world
await page.eval('MochiKitten.App.current.info()', { world: 'extension' }); // content-script world
await page.waitFor('document.querySelector("mochi-kitten")', { timeout: 8000 });
await page.mouse.move(x, y); await page.mouse.click(x, y); await page.mouse.drag(a, b); await page.mouse.path(points);
await page.screenshot('artifacts/x.png', { clip: { x, y, width, height } });
page.extensionProblems();                                       // errors/warnings from our code
await browser.extEval('chrome.storage.local.set({settings: {...}})');  // runs in the service worker
await browser.loadExtension(dir);                               // load (or re-load) later, e.g. to test pre-existing tabs
const srv = await serve('demo', { routes: { '/strict': { headers: {...}, body: '…' } } }); // http server
await browser.close(); await srv.close();
```
CLI: `node tools/chrome.mjs shot demo/viewer.html artifacts/model/x.png --size=900x600 --dpr=2 --wait=1500`.
- The browser is Chrome for Testing 156, headless, with hardware WebGL2 (Apple GPU via ANGLE/Metal).
- Content scripts do not run on `file://`, so serve test pages over `serve()`. Demo pages can be opened
  as `file://`.
- **Look at your screenshots** (Read the PNG). Visual verification is part of every role's definition of
  done.

### 2.3 Units and frames
- Centimetres, +Y up, ground at y = 0.
- The kitten faces +Z at rest and its left is +X (see `kitten/skeleton.js` header).
- "Stage" coordinates are what the animator and app use for placement:
  - x is cm along the floor, positive toward screen-right
  - y is cm above the floor
  - z is depth (0 = the floor line plane)
- Facing yaw: 0 is looking at the viewer, +π/2 faces screen-right, -π/2 faces screen-left.
- The renderer always draws the kitten at stage x = 0; the app moves the canvas instead (§3.4).

---------------------------------------------------------------------------------------------------------

## 3. Contracts between roles

### 3.1 Skeleton and pose (FROZEN, `kitten/skeleton.js`)
- 43 bones:
  - root and pelvis
  - spine: spine1, spine2, chest, neck
  - head: head, jaw, tongue, earL/R, eyeL/R, lidUpperL/R, lidLowerL/R
  - front legs: scapula, upperArm, forearm, hand, fingers (L/R)
  - hind legs: thigh, shin, foot, toes (L/R)
  - tail1…tail8
- Rest frames are world-aligned. Read the header comment for sign conventions; they are unit-tested.
- Rest pose (v2 anatomy, ~7-week kitten; proportions round 3 "push-r3", Dec 3: on top of round 2, head x1.21, legs
  ~10% shorter (body 0.4 cm lower, belly clearance 2.3 -> 1.9), torso 5% shorter, tail 0.72 cm segments, eyes 6% closer
  together, muzzle 0.11 cm longer, ears 3.2 cm and more upright; skin-surface cm, +Y up, faces +Z, left = +X; R bones
  mirror L in x; tail2..tail7 continue the chain at 0.72 cm per segment, each dropping 0.1 + 0.035·i cm, radius 0.62 → 0.34).
  Head joints are written in head-local coordinates around `landmarks.HO` = [0, 7.52, 5.08] (midpoint of the eyes),
  scaled by `landmarks.headScale` = 1.21. Body joints are round-2 points passed through the round-3 body map `b3()`
  (`landmarks.pattern.r3`). Round 4 (push-r4 anatomy): eyeball radius 0.6 → 0.7 head units (same centres), a wider,
  asymmetric lid opening (tools/build-mesh.mjs `LID`: lateral 1.1 rad, medial 0.8 rad, read by the eye shader through
  `MeshData.eye.lid`), cornea limbus 1.06 rad, a narrower nose bridge, paws ~9% smaller, forearm ~8% thicker.
  Round 5 (push-r5 anatomy, face structure): the lower face is re-laid out in landmarks only (the head bone keeps its
  tail): nose tip [0, 6.19, 6.95] (0.18 head units lower, eye -> nose bottom ~0.63 interocular), short philtrum (lip
  0.23 higher, `lipY0` 5.51), pads 0.10 higher and flatter, smaller higher chin [0, 5.22, 5.23]; the tongue follows
  the mouth; the ears flare ~5° further out (same length). `landmarks.pattern.face` maps the round-5 lower face back
  to round 4 (`faceUnwarp()` in engine/shaders.js patP and tools/build-mesh.mjs) so the coat masks follow it. Lid
  opening (`LID`): lateral 1.2 rad, upper 0.66, lower 0.52 rad (round almond, h/w ~0.85).

  | bone | parent | head | tail | length | radius |
  |---|---|---|---|---|---|
  | pelvis | root | [0, 4.9, -4.81] | [0, 5.3, -3.11] | 1.75 | 2.00 |
  | spine1 | pelvis | [0, 5.3, -3.11] | [0, 5.5, -1.23] | 1.88 | 2.10 |
  | spine2 | spine1 | [0, 5.5, -1.23] | [0, 5.45, 0.82] | 2.05 | 2.20 |
  | chest | spine2 | [0, 5.45, 0.82] | [0, 5.6, 2.07] | 1.26 | 2.10 |
  | neck | chest | [0, 5.6, 2.07] | [0, 6.98, 2.3] | 1.39 | 1.50 |
  | head | neck | [0, 6.98, 2.3] | [0, 6.41, 6.99] (nose tip) | 4.73 | 2.42 |
  | jaw | head | [0, 5.29, 2.78] | [0, 4.76, 5.57] | 2.83 | 0.91 |
  | tongue | jaw | [0, 5.32, 3.68] | [0, 5.29, 5.2] | 1.52 | 0.40 |
  | earL | head | [2, 9.09, 3.45] | [3.45, 11.95, 3.21] | 3.21 | 0.91 |
  | eyeL | head | [1.27, 7.52, 5.08] | [1.38, 7.52, 5.97] (7° splay) | 0.90 | 0.85 (eyeball; push-r4: 0.6 → 0.7 head units) |
  | lidUpperL / lidLowerL | head | [1.27, 7.52, 5.08] | [1.27, 8.32 / 6.72, 5.22] | 0.81 | 0.80 |
  | scapulaL | chest | [1.1, 5.55, 1.05] | [1.45, 3.65, 1.99] | 2.15 | 1.10 |
  | upperArmL | scapulaL | [1.45, 3.65, 1.99] | [1.5, 2.23, 1.41] | 1.54 | 0.85 |
  | forearmL | upperArmL | [1.5, 2.23, 1.41] | [1.45, 0.88, 1.81] | 1.41 | 0.58 |
  | handL | forearmL | [1.45, 0.88, 1.81] | [1.45, 0.5, 2.16] | 0.52 | 0.50 |
  | fingersL | handL | [1.45, 0.5, 2.16] | [1.45, 0.38, 2.89] | 0.74 | 0.55 |
  | thighL | pelvis | [1.4, 4.45, -4.54] | [1.62, 2.58, -3.24] | 2.29 | 1.50 |
  | shinL | thighL | [1.62, 2.58, -3.24] | [1.5, 1.68, -5.3] | 2.25 | 0.78 |
  | footL | shinL | [1.5, 1.68, -5.3] | [1.45, 0.5, -4.58] | 1.38 | 0.50 |
  | toesL | footL | [1.45, 0.5, -4.58] | [1.45, 0.38, -3.91] | 0.68 | 0.55 |
  | tail1 | pelvis | [0, 5.15, -5.48] | [0, 5.05, -6.19] | 0.72 | 0.62 |
  | tail8 | tail7 | [0, 3.71, -10.28] | [0, 3.37, -10.92] | 0.72 | 0.34 |

  Overall (skin): nose tip z 6.95 → rump z -6.1, withers 6.3, belly 1.9, skull top 10.0, chin 5.0, ear tips 12.0,
  tail tip z -10.9 (y 3.4), width ±3.5 (cheeks). `MK.Skeleton.get().landmarks` adds bind-space face/body landmarks
  (HO, headScale, eyeRadius, noseTip, noseBottomY, noseFrontZ, padL/padR, mouthCornerL, lipY0, lipCurve, chin, browL,
  cheekL, skullTop, withers, sternum, tailBase) shared by tools/build-mesh.mjs and kitten/model.js — read them, never
  hard-code them — and `landmarks.pattern`, the map from the current bind space to the round-1 "pattern space" in
  which the procedural coat masks of engine/shaders.js are authored (`patP()` there; JS twin in tools/build-mesh.mjs).
- `pose = MK.Skeleton.createPose()` holds:
  - `rot`: a local quaternion per bone
  - `pos`: a local translation offset per bone (root holds the stage placement)
  - `pupil` (0 slit … ~0.55 relaxed … 1 round/dilated)
  - `furPuff` (0..1)
  - `whiskers` (-1 swept back … 1 fanned forward)
- Use `MK.Skeleton.forward()`, `skinning()`, `blendPose()`, `setEuler()`, `jointWorld()`, `tailWorld()`.
- Read lengths and positions from the skeleton and never hard-code them.
- Eyes and eyelids are driven by bones:
  - `eyeL/R` rotation is the gaze
  - `lidUpper*` / `lidLower*` rotate about their local X to close (upper lid +X rotation = closing
    downward, lower lid −X = closing upward)
  - `jaw` +X rotation opens the mouth
  - `tongue` is a rigid bone inside the mouth
  - `earL/R` rotate freely (swivel = Y, flatten back = −X with some Z)

If the skeleton is anatomically wrong for your work, **do not edit it**. Explain the problem in your
report.

### 3.2 Renderer: `MK.KittenView` ([model] implements, [life]/[integrate] consume)
```js
const view = MK.KittenView.create(canvas, { coat: 'ginger', quality: 'high' /*|'medium'|'low'*/ });
// WebGL2 context { alpha: true, premultipliedAlpha: true, antialias: true }. Throws an Error whose .code === 'NO_WEBGL2'.
view.resize(cssWidth, cssHeight, dpr)   // sets drawing-buffer size (dpr capped by quality: high 2, medium 2, low 1) and the DEFAULT FRAMING:
                                        //   stage point (0,0,0) projects to (cssWidth/2, cssHeight*21/25); 1 cm at z=0 ≈ cssHeight/25 css px
                                        //   (9.6 px/cm at 240 css px: the kitten is ~125-135 css px tall on the default page canvas);
                                        //   camera looks slightly down (~8-12°), narrow fov (~20°).
view.setCoat(id); view.setQuality(q);
view.setPose(pose)                      // FK + skin palette (root translation x MUST be 0 — the app strips it; y/z allowed)
view.setGround(yCm)                     // floor height in stage cm (−rootY while airborne) for the shadows
view.render()
view.project([x, y, z]) → [cssX, cssY, depth]
view.hitTest(cssX, cssY) → { part: 'head'|'back'|'body'|'tail'|'leg', bone, point } | null   // posed bone capsules
view.boneWorld(name) → [x, y, z]       // posed joint after the last setPose
view.setImageOffset(dxCss, dyCss)      // [M2 I1] shifts the rendered image by css px (fractions allowed): an NDC lens shift after the
                                       //   perspective matrix (proj[8] −= 2·dx/cssW, proj[9] += 2·dy/cssH), a pure 2D translation (no change of
                                       //   view direction or shading); project()/hitTest() follow it exactly; survives resize(); ignored while a
                                       //   setCamera() camera is active; at (0, 0) the code path and the output are unchanged (look shots byte-identical)
view.imageOffset → [dx, dy]            // read-only
view.stats() → { triangles, drawCalls, shells, quality, dpr }
view.onContextLost(cb); view.onContextRestored(cb)   // must survive context loss (rebuild GPU objects on restore)
view.dispose()                          // frees every GL object; calls WEBGL_lose_context
MK.KittenView.supported() → boolean
```

### 3.3 Animator: `MK.Animator` ([motion] implements, [life] consumes)
```js
const anim = MK.Animator.create({ seed: 1, reducedMotion: false });
const pose = anim.update(dt);          // dt in seconds (internally clamped ≤ 1/20, sub-stepped if needed). Returns its own pose object (read-only for callers)
anim.state                             // 'sit' | 'stand' | 'loaf' | 'sleep' | 'walk' | 'trot' | 'groom' | 'stretch' | 'yawn' | 'meow' | 'knead'
                                       // | 'crouch' | 'pounce' | 'bat' | 'carried' | 'fall' | 'land' | 'enter' | 'exit' | 'turn' | 'purr' ...
anim.position                          // { x, y, z } stage cm of the root (x along the floor, y height above floor, z toward the viewer: always 0 in Motion M1)
anim.facing                            // root yaw (see §2.3)
anim.busy                              // true while a requested action is running
anim.setBounds(minX, maxX)             // walkable stage range (cm)
anim.setPosition(x, y = 0)             // teleport (used on mount)
anim.setLookTarget([x, y, z] | null)   // stage cm; null = natural looking around
anim.setPetting(level)                 // 0..1 continuous while stroked; the animator handles purr posture/expressions/kneading
anim.request(action, opts) → Promise<'done' | 'interrupted'>
//   'sit' | 'stand' | 'loaf' | 'sleep' | 'wake' | 'groom' | 'stretch' | 'yawn' | 'knead' | 'slowBlink' | 'shake'
//   'meow' { kind: 'mew' | 'meow' | 'trill' }
//   'walkTo' { x, gait?: 'walk' | 'trot' }        turn toward x, walk with planted feet, stop and settle (usually faces viewer after)
//   'enter' { fromX, toX }   'exit' { toX }      arrive from / leave to off-screen
//   'crouch' (hunting crouch, holds)  'pounce' { x }  'bat' { x, y }
//   'pickup' (switch to carried/dangle; root then follows dragTo)   'drop' (fall from current y, land, recover)
anim.dragTo(x, y)                      // while carried: stage position of the scruff/grab point; drives pendulum physics
anim.on(name, cb) → unsubscribe        // 'footstep' {leg}, 'land' {impact}, 'mouth' {kind} (sync mew sounds), 'purr' {on}, 'state' {from, to}
```
- The animator owns everything bodily:
  - postures and transitions
  - gaits and IK foot planting
  - secondary motion (tail chain, ears, whiskers, belly)
  - breathing, blinking, pupils, ear swivel
  - head and eye look-at
- It never touches the DOM or real time. While carried, the root follows the grab point so that the
  scruff (just behind the head on the neck) sits at the requested point.
- **The visible kitten must stay inside the stage box** `x ∈ [-20, 20] cm, y ∈ [-4, 21] cm`, relative to
  the root's ground point, in every pose, the carried pose included.

**Motion M1 additions** (backwards compatible; every earlier request kind still works):
```js
anim.supports(kind) → bool    // true iff request(kind) is implemented (reduced-motion remaps count as supported)
anim.setHome(x)               // re-targets the return of an active wander; remembered otherwise
anim.setBounds(minX, maxX)    // unchanged signature; also re-clamps an active walkPath / wander; while walking the
                              // root never leaves [minX, maxX] (a bound is a wall)
anim.request('wander', { homeX, seed?, duration? = 10, lookAt?: [x,y,z], zMin? = 0, zMax? = 0 })
//   ONE request: perk → rise → random path (planner + closed-loop timing) → back to homeX → face the viewer → sit.
//   'done' when settled in the sit (|x − homeX| ≤ 0.5 cm, yaw 0 ± 3°). reducedMotion, or bounds narrower than
//   24 cm → 'lookAbout' (in place, ≤ 3 s).
anim.request('walkPath', { points: [[x, z], …], speed? = 12.5, end?: 'stand' | 'sit', face? = true,
                           pauses?: [{ at, kind: 'sniff' | 'lookAround', dur }] })   // continuous steering
anim.request('perk' { lookAt } | 'sniff' { dur } | 'lookAround' { dur } | 'lookAbout' { lookAt })
anim.request('dance' | 'pawLifts' | 'headTilt' | 'bat' | 'groom' | 'stretch' | 'knead' | 'slowBlink', { look?: [x,y,z], seed? })
//   hover kinds: a 0.3 s perk lead-in (ears/eyes to the cursor), start and end in the home sit at the start x
//   (± 0.5 cm), yaw 0 (± 3°); 'bat' also keeps { x, y }. M2: 'pounceInPlace' is built (supports() → true);
//   'wiggle' | 'roll' are reserved: not built, supports() → false.
//   reduced motion: wander → lookAbout; dance / pawLifts / wiggle / pounceInPlace → headTilt; stretch / roll → slowBlink
//   (labels unchanged).
// new states: 'perk' 'sniff' 'lookAround' 'lookAbout' 'dance' 'pawLifts' 'headTilt'; during a wander the state is
//   the body's (perk → stand → turn → walk | trot → sniff | lookAround → turn → … → walk → turn → stand → sit).
// new events: 'wander' { phase: perk|rise|out|pause|turn|return|arrive|face|sit|done, t },
//   'hop' { phase: up|land, impact }; 'footstep' { leg, x, z } (stage cm of the planted paw)
anim.contacts(out?) → [{ leg: 'FL'|'FR'|'HL'|'HR', planted, x, y, z } × 4]   // stage cm (IK paw targets)
anim.extents(out?)                     // visible extents relative to the root, checked against the stage box
anim.BOX                               // { minX: -20, maxX: 20, minY: -4, maxY: 21 } (the stage box above)
anim.debug.wander                      // { active, phase, t, homeX, points, homeT, eta, template } read-only
anim.debug.lifeScale = 1               // test hook: 0 freezes random life (blinks, saccades, flicks, breathing)
MK.Animator.planWander({ homeX, minX, maxX, seed, duration })   // pure → { template, side, points, acts, pauses, spd, vCruise, budget, D, phases, narrow }  (spd = per-waypoint speed factor)
MK.Animator.HOVER_KINDS, MK.Animator.BOX, MK.Animator.WT        // WT = the wander time costs the planner budgets:
//   { legOver: 0.22, perk: 0.3, rise: 0.62, turnOut: 0.55, uturn: 1.2, slack: 0.45, vCruise: 12.5, eff: 0.92 }
```
- `walkTo` arrives within 0.1 cm (final creep). Floor contacts are never placed more than 0.95 cm in front of
  the root in stage z, so paws never project below the page bottom.
- Wander planner templates (seeded, tried in a weighted random order with room checks): A out-and-back, B overshoot
  past home to the other side, W out / part-way back / out again, Z zig on both sides of home; C (floor too small
  for the others, ≥ 24 cm) one slower out-and-back with two pauses. The path is x-only in M1 (z = 0). A wander that
  starts in the middle of another action plans for `duration − (0.35 if not sitting) − min(0.5, 0.45·|yaw|)` s; the
  closed loop still aims at the full budget. U-turns turn at up to ~189°/s and take ~1.2 s.
- Walk at cruise (M2; 12.5 cm/s, tools/motion-walkprobe.mjs, 10 seeds): lateral-sequence, 1.90 Hz, stride 6.58 cm, fore
  swing apex 1.39 cm, hind 1.19 cm; pelvis 5.42 cm and withers 6.00 cm above the floor (M1 4.66 / 5.25); the
  extra height comes from the shoulder blade (pitched toward vertical and slid down the ribcage) and a lifted
  pelvis, not from the frozen skeleton; reach-guard body drop 0 at cruise (M1 0.32 cm in ~99 % of cycles); the
  reach guard first slides the reaching blade (≤ 0.6 cm) and only then lowers the body. Fore extension at mid-stance
  0.82 mean (max 0.96; the M2 plan's 0.88-0.975 band is not met — the elbow keeps more flex). Page belly gap 14.7 css px
  (M1 8.1). Planted-paw stage drift: walk 4e-6 cm, trot 5e-6 cm (M1 trot 0.756).
- Wander timing (M2; tools/motion-homet.mjs, the verify2 1000-run set): homeT 9.77-10.32 s, 1000/1000 within 10 ± 0.5 s,
  0 outside 9.0-11.5 s, doneT − homeT ≤ 1.80 s; longest still stretch ≤ 1.02 s; idle total ≤ 2.15 s (15/1000 runs
  above 2.0 s). Pauses 0.55-0.95 s (sniff creeps ~1.6 cm/s), the last leg is speed-controlled every frame to arrive
  on time. Verifier (independent 1260-run sweep, App-exact bounds with pxX = 1.039·H/25, 12 widths 520-1920 px × 7 home
  fractions × 15 random seeds): homeT 9.35-10.62 s, 3/1260 outside 10 ± 0.5 s, 0 outside 9.0-11.5 s, doneT − homeT
  ≤ 1.85 s, home error ≤ 0.02 cm; still stretches up to 1.33 s (3 runs > 1.2 s) and idle totals up to 2.23 s
  (4 runs > 2.0 s), root step ≤ 0.31 cm/frame. Verify2 (same sweep, animator bd46b47571): homeT 9.55-10.70 s, 1/1260
  outside 10 ± 0.5 s, 0 outside 9.0-11.5 s, doneT − homeT ≤ 1.87 s (A2 1.8 marginally exceeded), still stretch ≤ 1.22 s
  (1 run > 1.2 s), idle ≤ 2.28 s (3 runs > 2.0 s), root step ≤ 0.317 cm/frame, home error ≤ 0.02 cm.
- setHome mid-wander (M2; tools/motion-sethome.mjs, 90 simulated resizes): re-plans the remaining legs toward the new home
  (inserting a stop + U-turn when the new home lies behind the kitten); 0 ending > 0.5 cm from the new home
  (max 0.02 cm), root step ≤ 0.275 cm/frame (M1: 44/90 far ends). Such a wander is exempt from the 10 s timing.
- Settled sit = the look team's reference sit (demo/model-poses.js 'sit'): G4 every joint ≤ 0.041 cm, every bone
  ≤ 1.72°, pupil 0.62, from stand, wander, dance and reduced motion. In the sit-down a planted paw within 0.06 cm
  of its sit spot creeps onto it at 0.1 cm/s and a facing within 2° eases to 0.
- The old hunt `pounce`: its hind paws now leave the floor with the body at launch (hind tuck weight omega 65 in the
  first 0.12 s of flight, M2 repair; was 40). Fuzz 10 min seeds 4321 and 9876: 0 box frames (verify2). Fuzz seeds 2222
  (2 frames, walk minY −4.0) and 3333 (3 frames, sit/sleep minY −5.2) still leave the box right after interrupts that
  follow random dragTo/drop; identical on the pre-repair tree (pre-existing, open).
- M2 repair (animator): a leg override that is being released (target weight 0, e.g. the sit tuck while getting up)
  fades out over that leg's next swing, only during locomotion tasks (walkTo, enter, exit, wander, walkPath): the
  weight reaches 0 at touchdown (drop ≤ 2.5/s), its height fades in the first half of the swing, and any weight left at
  touchdown is re-planted at the blended x/z and set to 0. The first stance after the rise no longer slides (FK 0.089 →
  0 cm); the remaining wander FK drift (≤ 0.067 cm) is the final sit's G4 creep. Hover kinds keep the exponential
  release (FK ≤ 0.098 cm).
- M2 repair (walk secondary): neck nod 0.16 rad × walkNod, head nod 0.075; smooth-noise glances at the floor ahead
  (neck −0.12, head +0.26 rad pitch, sideways ±0.16 rad) that fade with speed and sitW and are halved under reduced
  motion. Tail: sway 0.15 / 0.07 rad with a lag of 0.6 per segment, a slow carriage drift (−0.14 rad × noise) and a
  slowly changing tip curl.
- M2 repair (pounceInPlace): butt wiggle 3.4 Hz × 0.8 cm hip sway, roll 0.08, tail side 0.25, tip lash 1.1; pounce
  hop 3.6 cm high (0.15 s with all paws in the air).
- A guaranteed pause in every wander was tried and reverted (homet idle > 2 s 15 → 36 per 1000, variety fails 7 → 13).
- Open item (A6): on 600-700 px viewports (floors ≤ 40 cm) some seeded wanders look alike (motion-variety: 7 of 25
  configurations have > 5 % of trace pairs within 5 cm; all wider floors pass).
- Root bounds for the App: the measured max |extents().x| while wandering is 11.8 cm (tail included), dance ≈ 6.6,
  stretch ≈ 12; the planner keeps 2.5 cm away from the bounds before a U-turn. The App uses `EK = 12`
  (`[13, vwCm − 13]`, see §3.4), the same as tools/motion-wander.mjs and motion-variety.mjs; the kitten stayed
  fully on screen in every verified run (600-1600 px viewports, homes at both edges and the middle).

**Motion M2 additions** (backwards compatible; no signature changes):
```js
anim.supports('pounceInPlace') → true      // M2: built and passing R1/B2/A7/A12/A14 + the interrupt test
anim.supports('wiggle' | 'roll') → false   // reserved (not built in M2)
//   'hop' { phase: up|land, impact } is also emitted by pounceInPlace (and by roll's landing once built).
//   A request (click → wander) that arrives while a hover hop is airborne waits for the landing (≤ one hop flight,
//   ~0.14 s) and then blends in ≤ 0.2 s.
anim.setHome(x)   // during a wander: re-plans the remaining legs toward the new home; 'done' resolves only at the new
                  // home (≤ 0.5 cm, yaw ≤ 5°). Such a wander is exempt from A1 timing.
anim.debug.walk   // read-only: { ride: { pelvis, shoulder }, drop, foreExt: [l, r], stride, freq, liftF, liftH }
                  //   ride.pelvis = pelvis joint height, ride.shoulder = withers (scapula joint) height, stage cm;
                  //   drop = current reach-guard body drop (cm); foreExt = shoulder→wrist / (upper arm + forearm).
MK.Animator.TUNE  // read-only tuning table of the stance (hip lift, shoulder-blade pitch/slide) — for tools only.
MK.Animator.planWander(...) → { ..., spd }  // spd: per-waypoint speed factor (brisk leg 1.25 / slow stalk 0.78)
```

**Motion M3 additions: the pack seam** (B0; frozen for M3 and M4; backwards compatible — every M2 kind is
bit-identical, proved by `tools/motion-pack-identity.mjs`: pose hash of `cur` + every bone matrix rounded to 1e-6,
every 10th frame, for the sit, 3 wander seeds, every hover kind × 2 seeds and the pet sit).
- **Pack files.** `kitten/kinds-{rest,self,pet,carry,play}.js` (classic scripts, loaded right after `animator.js`)
  only assign a factory at load: `(MK.AnimPacks || (MK.AnimPacks = {})).rest = function (c) { return { kinds, hooks, ready }; }`.
  `create()` calls the factories in the order rest, self, pet, carry, play (then any other names, sorted), each once
  per animator, inside try/catch: a throwing pack is skipped whole (nothing it returned is used; `console.warn` only
  under `MK.debug`) and its kinds report `supports()` false; the kitten keeps running.
- **Merge.** A pack may add new kind names. It may replace a core kind only if the name is in
  `OVERRIDABLE = { loaf, sleep, wake, yawn, meow, crouch, pounce, pickup, drop, enter, exit, pounceInPlace, wiggle, roll }`,
  the entry has `flags.override: true` and `ready[name] === true` (until then the core kind keeps running). Every
  other collision is refused; between packs the first one wins.
- **Kind entry** `{ flags, init(t), pre(t), step(t, dt, T) → done }`; the flags replace the old static tables:
  `loco` (owns root speed + yaw), `turns` (owns the yaw rate), `label` (string or `(t) → string`, also used while
  airborne), `reduced` (the kind it maps to under reduced motion), `inAirOk` (may begin while airborne), `hover`
  (M4), `override`.
- **`supports(kind)`** = a core kind not in NOT_YET (today `wiggle`, `roll`), or a pack kind with `ready[kind] === true`.
  Internal kinds (`crouchThenStand`) are never supported. A pack kind that is not ready can still be requested by lab
  tools; the App only requests supported kinds.
- **Frozen ctx `c`** (one per animator, `Object.freeze`d; the full list is at the top of `animator.js`): constants
  (`P, DEF, PDEF, RS, SIT, I, sk, BOX, PI, D, reduced, LEG*, TUNE`), live state (`R, cur, vel, tgt, omg, gait, gbody,
  life, taskLook, W`), `posture` get/set, getters (`time, homeX, minX, maxX, petLevel, petTime, petHand, purring,
  lifeScale, asleep, state, pivot, hangLow, carryT`), setters (`colSet, noStep, noCollect, taskLookOn, tailAbsWrap,
  boundsOverride, breathRate, breathAmp, breathDepth, purrOffDelay`) and helpers (locomotion, path, posture targets,
  hover lead-in/look/end, hop/drop/land, plant/teleport, `kind(name)`, `sub(t, name, o)` / `subStep(t, dt, T)` to run
  another kind as a sub-task, `contacts`, `extents`, `setHangLow(cm)`, `debug(name, getterFn)`, `mouthOpen(kind, u)`).
  - `c.tailAbsWrap` (default false): the tail droop uses `|wrap|` (gated so M2 hashes do not change).
  - `c.boundsOverride` (`[minX, maxX] | null`): walk paths and the walking root clamp use it instead of the bounds
    (M4 enter/exit off-screen).
  - `c.breathRate` (breaths/min, null = built-in 34 awake / 30 purring / 25 asleep), `c.breathAmp` (default 1),
    `c.breathDepth` (default 1, rest-owned; amplitude × breathAmp × breathDepth). **Breath precedence:** while
    `c.purring` the pet pack owns `breathRate`/`breathAmp` (purr breathing 43/min); otherwise the rest pack owns them
    while `sleep`/`drowsy`/`loaf`, core otherwise; the rest pack may always set `breathDepth`.
  - `c.purrOffDelay` (s, default 1.0; the pet pack sets 0.65): purr ends that long after the petting level reaches 0.
    Purr onset stays core (`petTime > 0.35`).
  - `c.asleep` = label `sleep` or `stir` (a kitten in `wake` is awake from its first frame).
  - `c.pivot = { x, y, vx, vy, ax, ay }` (read-only, while carried): derived per update `dt` from the `dragTo` target
    (smoothing τ 35 ms, |a_x| ≤ 1500 cm/s², a_y ≥ −600). The built-in pendulum uses `0.5 · pivot.vx` (= the old
    `dx · 30` at 60 Hz), so the built-in swing is frame-rate independent (144 Hz peak within 10 % of 60 Hz).
- **Hooks** (each optional, called in pack order, no per-frame allocation):

  | hook | where | signature | replace flag |
  |---|---|---|---|
  | `pet` | lifeStep, after the built-in pet block | `(dt, T, level, hand, purring, tk)` | `hooks.petReplace: true` skips the built-in block |
  | `carried` | end of carriedStep | `(dt, T)` | `hooks.carriedReplace: true` skips the built-in pendulum |
  | `fall` | airStep falling branch (not pounce/hop) | `(dt, T, fallT, tFall)` | `hooks.fallReplace: true` |
  | `land` | airStep touchdown, before `emit('land')` | `(impact) → impact` | — |
  | `life` | end of lifeStep | `(dt, T, tk, asleep)` | — |
  | `label` | end of the state label | `(st, tk) → st` | — |
```js
anim.setPetting(level, hand?)          // hand = { part: 'head'|'back'|'body', x, y, z } stage cm, or null; stored (c.petHand)
anim.dragTo(x, y)                      // stores the target + sim time only; velocity/acceleration derived per update dt
anim.vocalize(kind /* 'mew'|'meow'|'trill' */, { level }?) → bool
//   a mouth/face overlay on any running task (never changes the root path); emits 'mouth'. false while c.asleep,
//   airborne, in the first 0.35 s of a carry, or < 0.6 s since the last vocalize.
anim.hangLow                           // cm, read-only: scruff → lowest point while carried (c.setHangLow; default 15)
anim.debug.kinds                       // [{ name, pack: 'core' | pack name, ready, hover, override? }]
anim.debug.requests                    // ring of the last 200 { t, kind, opts }
anim.debug.sleep / .carry / .pet       // registered by the packs through c.debug(name, fn) (A-REST / A-CARRY / A-PET)
```
- **Events** (payloads frozen): `mouth` { kind, dur, peakAt } (s; at the vocalise start; `peakAt` = widest jaw);
  `purr` { on }; **`breath` { phase: 'in' | 'out', dur, rate }** at every breath-phase start, always; `land` { impact }
  (0..1.5, −vy/300); `hop`, `footstep`, `state` unchanged; M4 `offscreen` { side }.
- **Labels:** `carried` from the first frame of a pickup (while `R.carried`), `fall` while dropping in the air,
  then `land`, then `sit` (never a one-frame `sit` before `land`).
- **M3/M4 request kinds** (`supports()` stays false until the owner pack sets `ready`):

  | kind | pack | opts | labels |
  |---|---|---|---|
  | `loaf` (override) | rest | — (holds) | `loaf` |
  | `sleep` (override) | rest | `{ skipLoaf?, skipCircle? }` (never resolves; loops until interrupted) | `loaf` → `drowsy` → `lie` → `sleep` |
  | `wake` (override) | rest | `{ mode: 'stir'|'approach'|'full', end?: 'sit'|'loaf', stretch?, yawn? }` | `stir` / `wake` |
  | `yawn` (override) | self | `{ fromLie? }` (2.4 s) | `yawn` |
  | `stretchWake` | self | `{ side?, hind? }` (4.5-6.5 s, ends in the sit) | `stretch` |
  | `groomSit` | self | `{ variant: 'face'|'chest'|'shoulder', wipes? }` (2-9 s) | `groom` |
  | `roamTo` | self | `{ x, speed?, pauses?, end: 'sit'|'loaf', faceYaw? }` | `walk` / `sniff` / `lookAround` / `turn` / `sit` / `loaf` |
  | `shift` | self | — (0.8-1.4 s) | `sit` |
  | `pickup` / `drop` (override) | carry | drop `{ vx, vy, x? }` cm/s | `carried` / `fall` → `land` → `sit` |
  | `hunt`, `pounce`, `crouch`, `pounceInPlace` v2, `wiggle`, `roll` | play (M4) | see the M3 brief §1.2 | |
  | `enter` / `exit` (override) | self (M4) | `{ fromX, toX }` / `{ toX, deadline }` | `enter` / `exit` |
- **Reduced motion** (each kind's `flags.reduced`; the brain filters its weights too): roam / `roamTo` never
  requested (the reduced drop lands at `drop { x }`); `stretchWake` and hover `stretch` → `slowBlink`; `groomSit` face
  only, `wipes: false`; `yawn`, `loaf`, `shift`, `lookAbout` kept; `sleep` = the doze (no circle/turn/lie/curl: the
  loaf with the head drooping 18°, lids shut, 24 breaths/min; labels `loaf → drowsy → sleep`); `wake` `stir` kept,
  `approach`/`full` → `{ end: 'sit', stretch: false }`; pet = lids, ears, purr only; carry = the reduced pendulum and
  a 0.35 s eased descent; the M2 reduced map is unchanged; hunt (M4) = lock-on look only.

### 3.4 App: `MK.App` ([life] implements, `content/boot.js` [shell] consumes)
```js
const handle = await MK.App.mount({ settings, position /* {x: 0..1, facing} | null */, onPositionChange(pos) {} });
handle.update(settings)                 // live: coat, size, sound, roam, effects, quality, name
await handle.unmount({ animate: true }) // leave animation (≤ 2.5 s, skipped when animate:false), then free DOM, GL, listeners, audio
handle.info() → { state, mounted, canvas: {x,y,width,height} /* viewport css px */, head: {x,y}, body: {x,y}, fps, quality }
MK.App.current                          // the live handle or null
MK.debug = { info(), request(action, opts), animator, view }   // test hook (content-script world only)
```
- The DOM is exactly one host element, `<mochi-kitten>`, appended to `document.documentElement`, with a
  **closed** shadow root.
- Host attributes: `data-state` (current behaviour, written only on change) and `aria-hidden="true"`.
  Host inline style is set via CSSOM: `all: initial`, `position: fixed`, `inset: 0 auto auto 0`, size 0,
  `z-index: 2147483647`, `pointer-events: none`, `contain: layout style`.
- Inside the shadow root: one `<canvas>` sized per §3.2 for the size setting:

  | size | canvas (CSS px) |
  |---|---|
  | medium | 384 × 240 (9.6 px/cm) — tune if needed, keep aspect 1.6 |
  | small | ×0.75 |
  | large | ×1.35 |

  The canvas is moved with `transform: translate3d()`. The root's ground point sits on the floor line at the
  kitten's x. M2 repair: the floor line is 1 cm (`pxPerCm`, ~9.6 css px at medium) above the bottom of the visible
  viewport (`document.documentElement.clientHeight`): canvas top = `clientHeight − H·21/25 − pxPerCm`; the cursor's
  stage y uses the same lifted floor; `info().placement.floorLiftPx` reports it (e2e floor-line check compares against
  `clientHeight − floorLiftPx`; `tools/app-floor.mjs` reports 0 px hidden). With the floor on the bottom edge ~10 px of
  the sit and ~8.5 px of the walk were cut and knead / pawLifts did not read at all.
  There is also one effects layer.
- **Pointer policy:**
  - The canvas has `pointer-events: none` until a capture-phase, passive `pointermove` listener on
    `window` finds the pointer over the kitten (`view.hitTest`, at most once per frame).
  - Then it switches to `auto` with `cursor: grab`, and back to `none` when the pointer leaves.
  - Dragging uses pointer capture.
  - Touch: tap = click, drag = carry, long-press = pet.

**Motion M1 additions** (a superset; `content/boot.js` consumes it unchanged):
```js
handle.info() → { state, mounted, canvas: {x,y,width,height}, head: {x,y}, body: {x,y}, fps, quality,   // as above, plus:
  anim:   { state, x, z, facing, busy },
  home:   { x, frac },                       // stage cm from the viewport left edge; frac = saved 0..1
  bounds: { minX, maxX, vwCm, pxPerCm },     // the wander bounds given to anim.setBounds
  behaviour: 'enter' | 'home' | 'hover' | 'wander' | 'exit',
  settling,                                  // sitting back down after an action
  hover:  { over, dwell, armed, action, extras, last: { kind, result } | null, count },
  wander: { active, t, phase, mode, homeT, count,
            last: { homeT, doneT, homeErrCm, facingErrDeg, minLeft, maxRight, minX, maxX, result, mode, seed } | null },
  reduced, interactive, clock: { manual, t }, frame: { cpuMs, n }, listeners }
MK.App.stats → { mounts, unmounts, liveListeners, liveInstances }       // leak checks
MK.debug = { info, animator, view, brain, input, overlay, stats,
  request(action, opts),      // 'wander' | 'hover' {kind?} | 'moveTo' {x: 0..1} | anything else → anim.request
  seed(n),                    // reseeds the brain rng (wander seeds, hover bag)
  clock: { manual(on = true), step(seconds, { fps: 60, render: 'last' | 'each' | 'none' }) → info(), t },
  hover(x?, y?), leave(), click(x?, y?) }   // synthetic pointer in client px (default: the body point)
```
- **Placement (Motion M2; replaces the M1 Placement and Bounds bullets):**
  - **x page scale.** `pxPerCm = H/25` is the framing's scale at the stage origin's screen height; at the floor
    contacts (y 0.5 cm, z 0) the default camera shows 1 cm as `pxX ≈ 1.039 · H/25` px. The App measures
    `pxX = (view.project([1, 0.5, 0])[0] − view.project([−1, 0.5, 0])[0]) / 2` on every layout and maps stage x with it
    (`vwCm = vw / pxX`). Moving the canvas by `x · H/25` made every planted paw drift ~3.9 % of the root travel (the M1
    page slip of 1.6 px).
  - **Kitten page x.** `pageX = x · pxX + b + c` where `b` = stage page offset (below) and `c` = drift correction.
  - **Lazy camera (eye).** The render no longer centres the camera on the root every frame: it renders the pose with
    `pos.x = x − eye`, where the eye follows the root only once it is more than `EYE_BAND = 3 cm` away (≤ 2.4° off-axis
    at the page camera's ~71 cm), and re-centres on the root at `1.5 cm/s` while the root is (nearly) still
    (< 2 cm/s) and a paw is stepping (turns on the spot, the face-and-sit at home), so the home sit is seen on-axis
    again (`eyeOffEndCm` 0 in `app-slip`). The canvas and offset are placed from the eye:
    `target = pageX − (x − eye) · pxX − W/2`, and the offset clamp keeps the kitten (at `off + (x − eye) · pxX` from the
    canvas centre) inside the canvas. Why: the follow camera's parallax differs by ~6 % between paws far apart in depth
    (the turn out of the front-facing sit), which a single page shift cannot cancel; with the lazy eye the first steps
    of a walk show no follow parallax (wander max 1.79 → ~1.1 px on the same animator).
    M2 repair: while the planted paws are more than 2.4 cm apart in depth (the turn out of the sit, U-turns) the dead
    band widens to 6 cm (≤ 4.8° off-axis); beyond the band the eye catches up at root speed + 2.5 cm/s. The pull back to
    the root at rest is unchanged, so `eyeOffEndCm` stays 0.
  - **Canvas.** `target = pageX − (x − eye) · pxX − W/2`; `left = clamp(target, 0, vw − W)` when `vw ≥ W`, else `(vw − W)/2` (centred);
    `left` and `top = clientHeight − H·21/25` snapped to device px, written with `translate3d()` only when they change;
    `view.setImageOffset(target − left, 0)`, the offset clamped to `±(W/2 − 12 cm · pxPerCm)` so the kitten's own
    envelope never leaves the canvas. Same rAF as the render, after `anim.update`; the root x is stripped from a copy of
    the pose (unchanged).
  - **Drift correction `c`** (css px; M2 repair, replaces the mean rule): for each planted paw k, c tracks the page
    drift since that paw's touchdown, `e_k = (px − px@touchdown) − c@touchdown`. Each frame c moves (≤ 0.08 px/frame)
    into the interval that minimises `max |e_k + c|`; inside a ±0.5 px slack it leaks toward 0 at 0.5 px/s (also while no
    paw is planted). A per-paw step ≥ 3 px is a teleport (touchdown anchors are re-based); `|c| ≤ 2 px`.
  - **Stage page offset `b`** (css px): 0 at rest. When the viewport changes while a wander runs and the kitten's
    envelope (`anim.extents`) would end up outside `[1 cm, vw − 1 cm]`, `b` shifts once so it is inside; home and
    bounds are then computed in the shifted stage (`homeX −= b/pxX`, same for the bounds) and sent with
    `setHome`/`setBounds` as before. `b` returns to 0 at the next layout with the kitten idle at home (invisible:
    `setPosition` puts it on the same page x).
  - **Bounds.** Wander root range `[EK + 1, vwCm − EK − 1] − b/pxX` with `EK = 12 cm` (the kitten may come within ~1 cm
    of the edges; the canvas stays inside via the image offset). Rest spot: page x `= clamp(frac · vw, 21 · H/25,
    vw − 21 · H/25)` when `vw ≥ 42 · H/25` (identical page x to M1), else the root range; `< 24 cm` → pinned to the
    middle (unchanged).
  - Anything that needs the kitten's page x (head estimate for the look target, cursor → stage x, `trackCanvas`) uses
    `left + W/2 + imageOffset` (= `pageX`), not the canvas centre.

- **`handle.info()` additions:** `canvas.imageOffset` (css px), `placement: { pageX, c, off, b, eye }`,
`bounds.pxX` (the x page scale). `home.x` and `bounds` are in the (possibly shifted) stage cm.
- **Acceptance (App, M2):**
  - A8 page slip: planted paws ≤ 1.0 css px per stance at dpr 2 in wanders (600-1600 px, homes 0-1) and every hover
    kind (`tools/app-slip.mjs`, e2e `page-slip`); the animator's own stage slip (A7) counts separately.
  - A13: canvas inside the viewport in every frame when `vw ≥ W`; kitten extents inside at every width incl. < 384
    (e2e `canvas-inside`); rest page x = M1 (≤ 0.5 px); a real click on the head with `|imageOffset| > 40 px` starts the
    wander.
  - Resize mid-wander (1280 → 760): `done` at the new home ≤ 0.5 cm, no App re-centre walk, kitten inside ≥ 99 % of
    frames (e2e `resize-mid-wander`).
  - e2e full also runs `hover-new-kinds`, `interrupt-all` (A16: `wander` ≤ 0.4 s after a click in any kind) and
    `hover-readable` (readability-thresholds.json on the page canvas; `--strict-readability` makes misses a FAIL
    instead of a pending).
  Verifier status (M2 verify, pre-repair): A8 was not strictly met (e2e `page-slip` max 1.04 css px; app-slip 1.12 px).
  Verifier status (M2 verify2, after the repair, animator bd46b47571): e2e `page-slip` PASS (max 0.786, p99 0.584 css px,
  1574 stances); app-slip on fresh seeds 37/51 × widths 600-1920 × 5 home fractions: wanders max 0.707 (p99 0.595,
  3986 stances), every hover kind max 0.802 (groom) → A8 PASS in the deterministic tools. On the live page (real mouse,
  real-time frames, DOM rect) wanders stay ≤ 0.74 px but one groom stance reached 1.116 px (w600, home 0.02), so A8 for
  hover kinds is marginal (the stage-space hover drift alone is up to ~0.1 cm ≈ 1 px; previous verify: 1.029 groom).
- **Tools (App, M2):**
  - `tools/app-offset.mjs` (I1 shift-equivalence), `tools/app-slip.mjs` (A8/A13 sweep on the real page; reports the
    unsnapped, stage-pose and snapping terms, `eyeOffEndCm`), `tools/app-cpu.mjs` (App CPU per frame),
    `tools/app-e2e-m2.mjs` (the M2 e2e full scenarios, registered by `tools/e2e.mjs`), `tools/app-floor.mjs` (how much
    of the kitten the viewport bottom hides), `tools/app-record.mjs` (`--dark`, `--what=resize`, 2x crops + filmstrip).
  - e2e `hover-readable` uses the same metric definitions as `tools/motion-readability.mjs` (mouth = midway chin tip /
    nose tip, hysteresis peaks for strikes/licks/presses/lifts, strikeOutS = 15-90 % rise, chest drop at the neck
    joint, holdS at 85 %, durS = request → animator idle with ±0.05 s). Only the lab-only keys (archCm, foreExtMin,
    silhouetteHeightGainPx, hindExtMin, lidClose) are not measured on the page.
- **Floor line 1 cm above the viewport bottom (proposal APPLIED by the M2 repair, see above; owner to confirm)**
  The §3.4 floor line is the viewport bottom, so the paws and lower legs in front of it are cut: ~10 css px of the sit
  (7 % of its height) and ~8.5 px of the walking kitten (`tools/app-floor.mjs`, hitTest capsules, so approximate). Lifting
  the floor by 1 cm (`top = clientHeight − H·21/25 − pxPerCm`) would show the paws during knead, pawLifts and the walk
  (the walk's "short legs" read at page size). It changes the owner-visible framing ("lives on the bottom edge"), so it is
  left for the owner/orchestrator. (Applied by the M2 repair; the owner should still confirm the framing change.)
  Verifier (M2 verify, before the lift): on the real page (1:1 page px recordings clipped at the viewport bottom) knead and pawLifts do not
  read at all — the lifting paws stay below the viewport bottom; lab R1 and e2e hover-readable pass them because they
  project joints without the viewport clip.
  Verifier (M2 verify2, after the lift): app-floor reports 0 px hidden; the paws, lower legs and contact shadow are on
  screen in the walk and the sit; knead / pawLifts paws are visible but their lifts are only a few css px at page size.
- **data-state:** the animator state at home (`sit`, `stand`, …), `hover-<kind>` during a hover action, `wander`
  from the click until the kitten is settled, `enter` (first 0.4 s), `exit`.
- **Pointer policy (M1):** pointer-events switch ON only after a real pointermove whose hit test lands on the
  kitten, or once when the kitten comes to rest under a still pointer (so a click on a kitten the user sees under
  the cursor reaches it); OFF on a pointermove off the kitten, and while the kitten moves away from a still
  pointer. At most one `view.hitTest` per frame. Cursor `pointer` in M1 (click = wander; `grab` returns with carry).
- **Arrive / leave (M1):** pre-roll 2.0 s of `anim.update(1/60)` after `request('sit')`, first frame rendered
  before `mount()` resolves, 0.4 s opacity fade in / out (`unmount({animate:true})` tears down after ~0.46 s).
- **Timers:** all App timers are simulation time (dt), never `setTimeout` (except the unmount fade timer).
  Hidden tab → no rAF → simulation time pauses. The saved position is never written by a wander.
- **Fallbacks:** if the animator has no `supports` / `wander`, the App runs a `walkTo`-leg wander budgeted to the
  same 10 s and a legacy hover bag (stretch, groom, knead, slowBlink, bat).

**Motion M3 additions (App; frozen for M3 and M4; details and acceptance in the M3 brief §1.3-1.7 and §2):**
- **`handle.info()` additions:** `sound` = `sound.debug()` (stub until SFX ships: `{ stub: true, enabled, unlocked }`;
  the real one `{ stub: false, created, state, unlocked, enabled, calls, purring, phases, thumps, nodesLive,
  contextsCreated, contextsClosed, deviceError }`), `effects` = `effects.info()` (stub `{ stub: true }`; real
  `{ stub: false, palette, alive, hearts, zs, nodes, spawned, last }`); APP-BRAIN/APP-MAIN add `idle`, `pet`,
  `carry`, `sleep`, `voice` from `brain.info()`.
- **`MK.debug` additions:** `anim` (= `animator`), `sound`, `effects` (the live objects; content-script world only).
- **Animator → sound / effects wiring in `main.js`** (every call guarded, so stubs and real files both fit):
  `mouth` → `sound.mew(kind, { dur, peakAt, level })`; `purr` { on } → `sound.purr(on, petLevel)`; `breath` →
  `sound.purrBreath(phase, dur, petLevel)` while purring, and `exhale = true` for the effects tick on an `'out'`;
  `land` → `sound.thump(impact)`; visibility hidden / visible → `sound.suspend()` / `sound.resume()`;
  `effects.tick(dt, fxCtx)` every frame with the §4.4 context (crown = midpoint of the ear roots and head projected
  only while purring or asleep). The interaction's `onGesture` (and `onPress`) call `sound.unlock()` inside the user
  activation.
- **Interaction (`MK.Interaction.create({ overlay, hit, onPress, onGesture })`):** `hit(x, y)` returns
  `{ part, point: [x, y, z] } | null` (stage cm); events from `input.frame(dt, moving)`: `hover-enter`, `hover-rest`,
  `hover-leave`, `click { x, y, n }` (n = presses in the burst: 3 within 1.2 s, each within 12 px of the first),
  `drag-start { x, y }`, `drag-move { x, y, vx, vy }` (css px, px/s, τ 35 ms), `drag-end { x, y, vx, vy, cancel }`
  (pointerup after a move, pointercancel, lostpointercapture, blur, hidden, pagehide, buttons 0 on a move, 10 s
  watchdog), `pet-start { part }`, `pet-end`; M4 `prey { phase, x, y }`. `input.state` gains `pet { active, level,
  hand, sessions }`, `calm { scrollT, keyT, selecting, nearMoveT }`, `cursorDist` (css px from the head; Infinity when
  unknown), `pointerType`, `buttons`. Touch capture: the non-passive capture `touchstart` on window is installed when
  `(any-pointer: coarse)` matches or `navigator.maxTouchPoints > 0`, re-evaluated on the query's `change`.
  `input.debug()` → `{ touchCapture, features, … }`.
- **Brain (`MK.Brain`):**
```js
const brain = MK.Brain.create({ anim, seed, reduced, onVocal /* (kind, { level }) */, onHomeChange /* (xCm) */ });
brain.setWorld({ vwCm, homeX, minX, maxX, floorCm });   // floorCm = maxX − minX; roam needs ≥ 40
brain.setSettings({ roam, sound });                     // live
brain.update(dt, events, ctx);   // events = input.frame(...) unchanged; ctx = { cursor, over, hitNow(), disarm(),
                                 //   cursorDist, calm, pet, pointerType, buttons }
brain.setReduced(b), brain.seed(n), brain.exit(), brain.dispose(), brain.request(kind, opts) /* debug */
```
  `brain.behaviour` ∈ `enter | home | idle | hover | wander | pet | carry | sleep | wake | exit` (M4 `hunt`);
  `brain.label` (data-state) adds `loaf`, `idle-<act>`, `drowsy`, `lie`, `sleep`, `stir`, `wake`, `pet` / `purr`,
  `carried`, `fall`, `land`. One priority order: exit > carry > fall/land > click (wander, or wake when asleep) > pet >
  hover-play > hunt (M4) > wake-on-approach > roam > self acts > loaf / sleep > idle sit. Idle timeline (sim time):
  self acts from quiet 6 + 14u s, loaf at quiet 30 s, the sleep sequence at quiet ≥ 45 s and the cursor > 300 px
  (or unknown) for ≥ 10 s; wake on a click or the cursor within 150 px. `brain.info().features` lists the built
  features (`brain-sleep`, `brain-pet`, `brain-carry`); e2e M3 scenarios report `pending` while a feature or a kind they
  need is missing (`tools/app-e2e-m3.mjs` `needs`).
- **Settings fallback** in `main.js` matches §3.6 (`sound: true`, `roam: true`).
- **Tools (App, M3):** `tools/app-e2e-m3.mjs` (registered by `tools/e2e.mjs` via `registerM3`) and
  `tools/sfx-e2e.mjs` (registered through it; `node tools/sfx-e2e.mjs` runs only the SFX scenarios), `tools/input-unit.mjs`,
  `tools/main-unit.mjs`, `tools/sfx-unit.mjs`, `tools/fx-unit.mjs`, `tools/fx-shots.mjs`.

### 3.5 Background ⇄ content messages ([shell])
- content → background: `{ type: 'mochi:inject' }`. The background runs
  `chrome.scripting.executeScript({ target: { tabId, frameIds: [sender.frameId] }, files: MK.HEAVY_SCRIPTS })`
  (ISOLATED world, the same world as `boot.js`) and replies `{ ok: true }` or `{ ok: false, error }`.
- background → content: `{ type: 'mochi:ping' }` gets `{ alive: true, mounted }`.
- Command `toggle-mochi` (suggested `Alt+Shift+K`) flips `settings.enabled`.
- `onInstalled` (install or update): write default settings if missing, and inject
  `shared/settings.js` + `content/boot.js` into every existing http(s)/file tab (errors ignored).
- On every enabled change and on startup, set the action icon (colour when on, grey when off) and the
  title.

### 3.6 Settings (`shared/settings.js`, [shell])
```js
MK.SETTINGS_KEY = 'settings'; MK.POSITION_KEY = 'kittenPos';            // chrome.storage.local
MK.DEFAULT_SETTINGS = { enabled: false, coat: 'ginger', size: 'medium', sound: true, roam: true,
                        effects: true, quality: 'auto', name: 'Mochi', hiddenSites: [] };
MK.SIZES = { small: 0.75, medium: 1, large: 1.35 };
MK.COATS = [ { id, name, swatch: ['#hex', '#hex'] }, … ]   // the 8 coats of §3.7, in that order
MK.HEAVY_SCRIPTS = [ … §2.1 … ];
MK.settings = { load(): Promise<settings>, save(partial): Promise, onChange(cb(next, prev)) → unsubscribe,
                loadPosition(): Promise<pos|null>, savePosition(pos): Promise, isHiddenOn(settings, hostname): boolean,
                normalize(obj): settings }
```
`load()` merges with the defaults and validates every field (unknown coat → default, and so on). The file
must work in the service worker (`importScripts`), the popup (`<script>`), content scripts and the demo
shim.

### 3.7 Coats (ids are a contract; [model] renders them, [shell] lists them)
| id | name | look | eyes |
|----|------|------|------|
| `ginger` (default) | Ginger tabby | warm orange, darker mackerel stripes, cream chin/chest/belly, pink nose | amber-green |
| `brown-tabby` | Brown tabby | brown-grey agouti with black stripes, "M" brow, cream muzzle | green |
| `silver-tabby` | Silver tabby | silver-white with charcoal stripes | green |
| `black` | Black | glossy black (warm brownish undertone in highlights) | gold |
| `white` | White | pure white, pink ears/nose/pads | blue |
| `tuxedo` | Tuxedo | black with white chest, chin, muzzle blaze, paws | yellow-green |
| `calico` | Calico | white base with orange and black patches | amber |
| `siamese` | Siamese | cream body, darker seal points on face mask, ears, paws, tail | blue |

`MK.Coats.get(id)` returns render parameters ([model] defines the shape of that object).

---------------------------------------------------------------------------------------------------------

## 4. Role briefs

### 4.1 [model] Realistic kitten model and fur renderer
**Owns:** `engine/gl.js`, `engine/shaders.js`, `engine/renderer.js`, `kitten/coats.js`, `kitten/model.js`,
`kitten/mesh-data.js` (generated), `tools/build-mesh.mjs`, `tools/shots-model.mjs`, `demo/viewer.*`.

**Approach (recommended):**
1. **Body = one smooth skinned mesh** built offline by `tools/build-mesh.mjs`:
   - Sculpt the kitten as an SDF of ~30-60 primitives (ellipsoids, capsules, rounded cones), each tied
     to a skeleton bone and blended with smooth-min.
   - Mesh it with surface nets / dual contouring at ~0.2-0.3 cm.
   - Take normals from the SDF gradient. Lightly smooth and decimate.
   - Compute **skin weights from the SDF itself**: each primitive's smooth-min influence, mapped to its
     bone (segment primitives may blend parent/child weights along their axis). Keep the top 4,
     normalised, and use smooth joint transitions. Check sitting/crouching deformation for collapse or
     candy-wrapping and fix the weights.
   - Bake per-vertex attributes: fur length, fur "comb" direction (head→tail flow, downward on legs,
     outward on cheeks), and a region id (fur, nose leather, paw pad, inner ear, lip line, …).
   - Quantise and base64 into `kitten/mesh-data.js`, which defines `MK.MeshData`. Target ≤ ~25k
     triangles and ≤ 700 KB.
2. **Separate rigid parts**, parented to bones:
   - eyes, rotating with `eyeL/R`
   - eyelids (fur-covered, dark rims), rotating with the lid bones
   - nose leather
   - mouth interior and tongue, visible when the jaw opens
   - ears: thin cupped geometry with pink inner skin and ear furnishings; either rigid on `earL/R` or
     part of the body mesh with strong ear weights
   - whiskers (white, tapered, gently curved, ~10-12 per side plus brow whiskers; `pose.whiskers` fans
     them)
   - optional tiny teeth
3. **Fur = shell texturing**:
   - Base pass: opaque, writes depth.
   - Then N shells (quality: high 32, medium 20, low 10) in a single instanced draw, extruded along the
     skinned normal, combed and with a little gravity.
   - A strand mask comes from **triplanar sampling of a procedural strand texture at the bind-pose
     position**, so strands stay coherent across shells and under animation.
   - Shells are alpha-blended premultiplied, depth-test on, depth-write off, drawn inner→outer.
   - Do **not** use alpha-to-coverage: the canvas is transparent, so A2C double-attenuates alpha. Every
     shader outputs premultiplied colour.
   - Shading: wrap/soft diffuse; Kajiya-Kay style anisotropic highlight along the strand tangent;
     self-shadowing/AO darker toward the roots; a warm rim/back-scatter halo at silhouettes; thin
     translucent ears glow when back-lit.
   - Fur length varies by region:
     - face and legs short
     - chest ruff, belly, cheeks and tail long and fluffy
     - inner ear furnishings
   - `pose.furPuff` lengthens and stiffens the fur.
4. **Coat patterns** are procedural, evaluated in bind-pose space:
   - mackerel stripes that follow body circumference, rings on legs and tail, an "M" on the forehead,
     cheek lines
   - a lighter chin, chest and belly
   - calico patches from 3D noise
   - Siamese points from the distance to the extremities
   - tuxedo masks
   - All 8 coats from §3.7.
5. **Eyes sell realism and cuteness:**
   - big, glossy, with a wet cornea bulge
   - a sharp specular catch-light plus a soft environment reflection
   - a procedural iris with radial fibres and a darker limbal ring
   - a slit/round pupil driven by `pose.pupil`
   - a dark eyelid rim
   - eye colour per coat
6. **Lighting and ground:**
   - Soft key light from upper front-left, sky/ground ambient and a rim light. It must look natural over
     both a white page and a dark page.
   - A soft contact shadow under the body plus small contact shadows under each paw (fade with paw
     height). Ideally also a soft planar shadow of the real silhouette.
   - The shadow follows `setGround`.
7. Implement the full `MK.KittenView` contract (§3.2), including `hitTest` with posed capsules from
   skeleton radii, context-loss recovery and `dispose`.

**Viewer** (`demo/viewer.html`):
- an orbit camera, a coat picker and a quality picker
- background toggle (white page / dark page / checker)
- pose presets made from direct bone rotations: stand (rest), sit, crouch, loaf, head turned, mouth
  open, eyes closed, paw lifted, tail up and curled, carried/dangle
- URL params for automation: `?coat=&pose=&yaw=&pitch=&dist=&bg=&quality=&freeze=1`

**Visual iteration is the job.** `tools/shots-model.mjs` renders a contact sheet:
- every coat
- front, 3/4, side and back views
- close-ups of the face and eyes at 2× DPR
- the kitten at actual on-page size on white and dark backgrounds
- the deformation poses

Read the screenshots and critique them like a creature-art lead: proportions vs a real 10-week kitten,
silhouette, fur softness at edges, the eyes, ears, nose and muzzle, deformation at the shoulders, hips,
neck and tail base. Iterate **at least 4 rounds**, and keep the before/after images in
`artifacts/model/`.

**Done when:**
- every coat renders without GL errors or warnings
- the viewer and shots script work
- all poses deform cleanly
- `stats()` stays within budget (log the GPU timing if available via `EXT_disjoint_timer_query_webgl2`;
  otherwise log CPU frame time)
- the kitten honestly looks like a real fluffy kitten at 120-250 px tall
- you report the API as built plus any deviations

### 4.2 [motion] Realistic animation system
**Owns:** `kitten/ik.js`, `kitten/gait.js`, `kitten/animator.js`, `demo/motion.*`, `tools/shots-motion.mjs`.

**Build:**
- **IK:** analytic 2-bone and 3-bone leg IK, with pole vectors keeping elbows back and knees forward,
  and the digitigrade hind leg (hock up). Feet stay flat or toe-down as appropriate. Add a look-at chain
  (neck→head→eyes with limits; eyes lead, the head follows with a lag) and tail chain physics
  (spring-damper per segment plus pose targets: up/curved for happy walking, wrapped around the paws
  when sitting, a lashing tip when hunting, hanging when carried).
- **Gaits:**
  - Walk (Motion M1, kitten scale): lateral sequence HL → FL → HR → FR, offsets HL 0 / FL .27 / HR .5 / FR .77
    (+ seeded ±0.02 jitter), duty .72 (creep) → .65 (12.5 cm/s) → .60 (18 cm/s), cadence 1.5-3.0 Hz (≈ 2.5 Hz
    at the 12.5 cm/s cruise; the short, 94 %-extended fore limb limits the stance length), lift 1.05 cm fore /
    0.9 cm hind; quick (turn-in-place) steps swing ≥ 0.11 s + 0.055 s/cm.
  - Trot: diagonal pairs (hind lands 0.03 cycle first), duty .46, 3.0-3.5 Hz, ~25 cm/s; walk ↔ trot by speed
    with hysteresis 19 / 16 cm/s, offsets blended over ~1 stride.
  - Stance feet are pinned in stage space (no sliding). Swing feet follow an arc (~2 cm lift; front paws
    flick the wrist back in swing).
  - Pelvis and chest bob and roll, slight lateral sway, spine flex and yaw when turning, head stabilised.
  - Start/stop gracefully. Turn in place by stepping.
- **Postures and actions:** everything listed in §3.3, built from layered procedural poses with
  IK-respecting transitions:
  - Sit-down lowers the haunches while the front paws stay planted.
  - Stand-up reverses that.
  - Loaf: paws tucked.
  - Sleep: a curled or crescent loaf with head resting and tail wrapped.
  - Groom: paw to mouth via IK, tongue out, wipe the face.
  - Stretch: front stretch, then a yawn.
  - Knead: alternating front paw presses.
  - Crouch: a wiggle, then pounce on a ballistic arc with a landing absorb.
  - Bat: a quick paw swipe.
  - Carried: hanging from the scruff with a pendulum.
  - Fall and land.
  - Enter and exit.
- **Life:** breathing, blinks (incl. slow blink), saccades and micro-movements, ear swivels toward
  "sounds" and the look target, whisker twitches, tail-tip flicks, weight shifts, pupils reacting
  (dilate when hunting or startled). Nothing is ever frozen.
- Respect the stage box (§3.3), the bounds and `reducedMotion` (no zoomies or pounces; gentler motion).
- Performance: ≤ 1.5 ms per `update` on Apple Silicon, with no per-frame allocations in hot paths.

**Lab** (`demo/motion.html`):
- renders the skeleton as shaded capsules with a ground grid and foot-contact markers, and uses
  `MK.KittenView` instead if the model files exist and work
- buttons for every action
- time scrub, slow-mo and an onion-skin/trail view of the feet to prove there is no sliding
- `?action=&t=&freeze=1&view=side|front|three-quarter` for automation

`tools/shots-motion.mjs` writes filmstrips (e.g. 8 frames across one walk cycle, sit-down, pounce,
groom, carried, land) and a foot-slip report (max planted-foot drift in cm, which must be < 0.3 cm).
Study the filmstrips like an animator: arcs, timing, weight, overlap. Iterate **at least 4 rounds**.

**Motion M1 notes** (replace the old numbers where they conflict):
- Everything proportional is derived from the frozen skeleton at create time (`restFacts()`): rest spine
  elevations, paw/knuckle positions, metapodial angles, paw height. Posture params are offsets from the rest
  skeleton (stand = rest).
- The home sit reproduces the look team's `demo/model-poses.js` sit (same world aims, ported into the
  animator): every joint within 0.16 cm of it when settled with life frozen, pupil 0.62; the fore-leg bone
  directions still differ by 5-7° (open item).
- Tight turns: collected stance (body shifts back over the hind legs) whenever the body faces the viewer within
  ~55°; event-driven catch-up steps; the torso never yaws past a planted paw's reach or more than ~6° while all
  four paws are planted. U-turns take ~1.2 s (the planner budgets `WT.uturn`).
- Walking ride height: pelvis −0.10 cm vs the rest stand (higher makes the reach guard drop the body 0.4+ cm).
  Walking body motion: bob 0.14 cm, roll 3.7°, yaw sway 3.7°, a neck nod after each fore contact (0.075 rad, head
  counter-pitch 0.03 rad), a tail sway wave travelling at half the stride frequency, an ear bounce with the nod;
  ear swivel clamped to ±0.32 rad and spring-smoothed (no edge-on pinna).
- Known gaps (verified): the reach guard still drops the body 0.31-0.49 cm in one frame in ~1 of 5 wanders (U-turn
  after a look-around, or turning during the final sit); `walkTo {gait: 'trot'}` slips a planted fore paw up to
  0.76 cm at the end of a stance (the fore leg runs out of reach; the wander's walk never trots in the verified runs).
  M2: both closed — reach-guard drop 0 at cruise and trot slip 5e-6 cm (see the M2 numbers below).
- Mouth: jaw capped at 0.28 in yawn / meow / groom until the look team widens the mouth.
- Tools: `tools/motion-wander.mjs`, `motion-hover.mjs` (`--interrupt`, `--reduced`), `motion-fuzz.mjs`,
  `motion-perf.mjs`, `motion-sitmatch.mjs`, `motion-film.mjs`, `motion-slip.mjs`, `motion-ik-test.mjs`,
  `motion-gait-test.mjs`, `motion-variety.mjs` (A6 path variety with the App's EK: 5 widths × 5 home fractions ×
  10 seeds; pass = ≤ 5 % of seed pairs within 5 cm and ≥ 6 combos, ≥ 4 at edges / ≤ 700 px);
  `demo/motion.html?action=wander&seed=&homeX=` and hover-kind buttons. motion-hover B4 hop limits: apex 0.5-3.0 cm,
  ≤ 5.2 cm sideways per hop; motion-fuzz G2 heap is measured after a 3000-update warm-up, averaged over 4 windows;
  motion-film `wander:<seed>:close|close34` = follow close-ups.
- M2 tools: `tools/motion-readability.mjs` (R1 at the default page framing vs artifacts/motion-m2/plan/readability-thresholds.json),
  `motion-walkprobe.mjs` (W1/A11), `motion-homet.mjs` (A1/A2/D1 sweep), `motion-sethome.mjs` (A3 after setHome mid-wander),
  `motion-diag.mjs`; `motion-perf.mjs` now interleaves the poses (sit, walk, U-turn, dance arch, stretch, bat, pounce crouch,
  groom) inside each of `--passes` passes and reports per pose the minimum, the median of the per-pass minima and the
  per-pass delta vs the sit.
- M2 acceptance numbers (recorded):
  - A11 (M2): stride 6-7.5 cm at 1.7-2.2 Hz at cruise, fore lift 1.2-1.6 cm, hind 1.0-1.4 cm — measured 6.58 @ 1.90,
    1.39 / 1.19.
  - W1: pelvis ≥ M1 + 0.6 (measured +0.76), withers ≥ M1 + 0.4 (+0.75), drop ≤ 0.1 nonzero in ≤ 5 % (0 / 0 %),
    page belly gap ≥ M1 + 5 px (+6.6). Fore extension at mid-stance is 0.82 mean (max 0.96), below the planned
    0.88-0.975 band: the elbow keeps more flex at mid-stance and the reach comes from the blade slide and stride.
  - R1 (tools/motion-readability.mjs vs plan/readability-thresholds.json, seeds 1-10): dance, pawLifts, headTilt,
    bat, stretch, knead, slowBlink, pounceInPlace 10/10; groom 0/10 on the paw-visibility metric only (the
    renderer's head hit capsule, 2.67 cm around the head bone, contains any paw within ~1.2 cm of the mouth, so
    hitTest returns 'head' although the paw is visible in the page strips); every other groom number passes.
  - Interrupts (motion-hover --interrupt, 56 cases incl. mid-air): 55 pass; groom at 2.35 s gives a 1.16 cm joint step
    (the releasing paw's elbow flips as it passes below the shoulder). M1: 4/49 fail, worst 2.22 cm.
  - Open (M2): A6 variety on 600-700 px floors (7/25 configurations); D1 idle (a few runs > 2.0 s idle or a still
    stretch > 1.2 s); wiggle and roll not built.
  - Verify2 (after the repair, animator bd46b47571): R1 on the verifier's own seeds 21-25: groom 0/5 (vis; s23 also
    durS 3.4 > 3.2), knead 4/5 (s22 9 presses > 8), all other kinds 5/5. Page-size verdict (1:1 page recordings,
    10 fps): stretch, bat, headTilt, pounceInPlace read clearly; dance reads as a side-on display with one or two hops
    and a front play-crouch but is understated (≈ 1.2 s of near-static side stance, arch not visible at 130 px); groom
    reads as paw-at-mouth with a bowed head, small; knead and pawLifts show their paws now (floor lift) but the lifts
    are only a few px at 130 px. G1 (motion-perf, 5 interleaved passes, timer-query minima): low 1.03-1.29 ms (U-turn
    1.29, +0.26 over the sit), medium 2.18-2.83 ms, high in meas/perf-high.log; JS update+setPose p99 0.1 ms.

**Done when:**
- every action runs, chains and interrupts cleanly
- there is no NaN under fuzzing (random requests and dt values for 10 simulated minutes)
- foot slip is < 0.3 cm
- the stage box is respected
- the filmstrips look like a real kitten moving

### 4.3 [shell] Extension shell, popup, icons, tests
**Owns:** `manifest.json`, `background.js`, `shared/settings.js`, `content/boot.js`, `popup/*`, `icons/*`,
`tools/make-icons.mjs`, `tools/e2e.mjs`, `README.md`, `.gitignore`.

**Manifest:**
- name "Mochi — Realistic 3D Kitten", version 1.0.0, `minimum_chrome_version` "120"
- permissions `storage` and `scripting`; host permissions `<all_urls>`
- one content script: `shared/settings.js` + `content/boot.js`, `<all_urls>`, `document_idle`,
  `all_frames: false`
- action with popup; the icons
- command `toggle-mochi` (`Alt+Shift+K`)

**boot.js:**
- Runs in the top frame of HTML documents only.
- Loads settings and position. If on (and not hidden on this host), asks the background to inject, then
  `MK.App.mount`.
- Reacts live to settings changes: mount/unmount/update, hidden-site add/remove.
- Saves dropped positions (debounced).
- Exposes `MK.boot = { state: 'idle'|'loading'|'mounted'|'error', error }`.
- Is robust to everything around the extension lifecycle:
  - double injection
  - **orphaning after an extension reload/update**: a new boot gets a unique token and dispatches
    `document` CustomEvent `mochi-kitten:takeover`; the old instance unmounts itself (no animation),
    stops listening, and removes stray `<mochi-kitten>` hosts; the new one always re-injects heavy
    scripts once in its own lifetime
  - `chrome.runtime` becoming invalid
- Until `MK.App` exists, it fails gracefully.

**Popup:** as §0.2. Writes settings through `MK.settings` and reflects external changes live.

**Icons:**
- 16/32/48/128 px PNGs of a recognisable kitten head (warm ginger, simple and crisp at 16 px), drawn
  as SVG and rasterised with `tools/chrome.mjs` (transparent background)
- plus grey "off" variants

**tools/e2e.mjs:** a scenario runner (pass/fail table + screenshots in `artifacts/e2e/`) with at least:
1. Off by default: no host.
2. Enabling via storage mounts within 3 s.
3. The popup page works (open `chrome-extension://<id>/popup/popup.html` as a tab, toggle, pick a coat,
   check storage).
4. A strict-CSP page renders the kitten (non-transparent pixels where the canvas is).
5. Hide-on-this-site.
6. Disabling unmounts and removes the host within 4 s.
7. Pre-existing tabs: open the tab first, then `browser.loadExtension`, enable, and the kitten appears.
8. Reload/update the extension (`chrome.runtime.reload()` or `loadExtension` again): still exactly one
   working kitten.
9. Page clicks pass through the empty parts of the canvas box.
10. No extension errors in any scenario.

Interaction scenarios (click → meow state, drag → carried → land and position saved, petting → purr)
are written now and expected to pass once [life] lands. Mark them `pending` if `MK.App` is a stub.

### 4.4 [life] Overlay, interaction, behaviour brain, sound, effects
**Owns:** `kitten/sound.js`, `app/overlay.js`, `app/effects.js`, `app/interaction.js`, `app/brain.js`,
`app/main.js`, `demo/playground.*`, `tools/shots-app.mjs`. **Starts after [model] and [motion] finish.**

**Build `MK.App`** (§3.4) on `MK.KittenView` + `MK.Animator`:
- overlay and host as specified
- canvas placement from `anim.position`: the root x is stripped before `view.setPose`; while airborne,
  `setGround(-y)` and the canvas rises with the kitten
- the pointer policy and hit-testing
- petting detection on head and back: stroke distance accumulated over a window, then
  `anim.setPetting` with decay
- click/rapid-click/drag/long-press
- `setLookTarget` from the cursor, converted to stage cm (cursor above the page plane in front of the
  kitten)
- the brain: the behaviour schedule of §0.1, with sleep after inactivity, wake rules, hunting when the
  cursor plays near the floor, roaming only if enabled, bounds from the viewport width, and window
  resize
- `prefers-reduced-motion`
- visibility pause; ≤ 20 fps asleep; `quality: 'auto'` step-down from measured frame times
- `unmount` leaves (exit) then frees everything
- WebGL unsupported or context lost: a graceful fallback (no kitten, one console warning, no crash)

**Sound:** `MK.Sound.create({ enabled })` → `{ unlock(), mew(kind), purr(on, level), thump(), setEnabled(b), dispose() }`.
- formant-synthesised kitten mews (high, short, rising-falling, nasal), trill, and a believable purr
  (~25 Hz pulses, inhale/exhale cycle, soft)
- unlocked only inside a pointerdown handler

**Effects:** soft CSS hearts and z's in the shadow root via a constructable stylesheet; capped count;
removed on `animationend`. (Superseded in M3, see below.)

**M3 Sound (frozen shape; `kitten/sound.js`, Web Audio synthesis only, no audio files):**
```js
const sound = MK.Sound.create({ enabled, seed });
sound.enabled, sound.unlocked
sound.unlock()                        // inside a user-activation handler; creates/resumes the context only if enabled
sound.mew(kind /* 'mew'|'meow'|'trill' */, { dur, peakAt, level } = {}) → bool
sound.purr(on, level)                 // starts/stops the purr bed (phases follow purrBreath, fallback self-timer)
sound.purrBreath(phase /* 'out'|'in' */, dur, level)   // one phase of length dur, 25 ms in / 35 ms out envelope;
                                      // dur ≤ buffer → its first dur s; longer → its middle 60 % loops with 20 ms crossfades;
                                      // never a silent gap inside a phase
sound.thump(impact)                   // ignored below 0.25, ≥ 0.6 s apart
sound.cancel()                        // fade the running one-shot over 40 ms
sound.suspend(), sound.resume()       // main calls them on visibility hidden / visible
sound.setEnabled(b)                   // off: fade 30 ms, close()
sound.dispose()                       // fade, close()
sound.debug() → { stub: false, created, state, unlocked, enabled, calls: [{ kind, t }], purring, phases, thumps,
                  nodesLive, contextsCreated, contextsClosed, deviceError }
MK.Sound.render(kind, seed, opts) → Promise<Float32Array>   // OfflineAudioContext, tests only
```
- Nothing is created or played unless `enabled` and (`unlocked` or `navigator.userActivation.hasBeenActive`), and only
  in answer to a kitten interaction (click, stroke, drop); no document or window listeners inside `sound.js`.
- Caps (also enforced by the brain): ≤ 6 calls per rolling 60 s, ≥ 0.9 s apart, above 3 in 10 s only 50 % of
  clicks; click mix mew 65 % / meow 35 %; rapid clicks (3 within 1.2 s) → trill.

**M3 Effects (frozen shape; `app/effects.js`):** pooled inline-SVG hearts and z's in the overlay's fx layer, moved
by `tick` on the App's (sim) clock — no stylesheet keyframes driving their motion and no `animationend` — so they
are deterministic under the manual clock, strict-CSP safe and pause with the loop. Small and calm: hearts
10.6-12.9 px, one every ~1.15 s while purring, ≤ 3 alive; z's while asleep, timed on the breath exhale.
```js
const fx = MK.Effects.create({ layer, enabled, seed });
fx.tick(dt, {
  crown: { x, y }, head: { x, y },    // css px in the fx layer frame (= client px: the layer sits at the fixed host's
                                      // origin); crown = midpoint of the ear roots
  side,                               // −1 | 1: the side the face points to
  pxPerCm, purr, level, asleep,       // purr = anim.state 'purr' or purring; asleep = anim.state === 'sleep'
  exhale,                             // true on the frame a breath 'out' event arrived
  suppress,                           // exit, carried, fall, airborne
  reduced, minY, vw,                  // minY: no particle above this client y (main passes overlay.top + 2); vw: viewport width
});
fx.setEnabled(b); fx.dispose(); fx.info() → { stub: false, palette, alive, hearts, zs, nodes, spawned, last: { kind, x, y, t } }
```

**Playground** (`demo/playground.html`): a realistic fake article page plus `shim.js`, which fakes
`chrome.storage` / `chrome.runtime`, and loads the heavy scripts in order. Mount the app and add a debug
panel (state, fps, force actions, change settings). `tools/shots-app.mjs` captures the kitten on the
page in each behaviour.

**Motion M1 additions:**
- Brain: click → `anim.request('wander', { homeX, seed, duration: 10, lookAt })` when `anim.supports('wander')`
  (else the walkTo-leg fallback); hover dwell 0.45 s (drift ≤ 12 px, 0.15 s leave grace) → shuffle-bag action
  via `anim.request(kind, { look })` (first after mount = dance, no immediate repeats), ≤ 2 calm extras while
  the pointer rests, generation tokens on every async continuation; a click during a wander = 0.8 s glance.
- Tests: `tools/app-unit.mjs` (node, fake animator `tools/app-fake-animator.mjs`), `tools/app-leak.mjs`
  (20 mount/unmount cycles), `tools/app-record.mjs` (deterministic page recordings); e2e full scenarios
  `hover-action`, `click-wander`, `click-wander-reduced`, `drag-no-click`, `hover-blur-return`; click-meow /
  drag-carry-land / pet-purr report `pending` with a reason in M1. M2 adds (tools/app-e2e-m2.mjs, registered by e2e.mjs)
  `page-slip`, `canvas-inside`, `resize-mid-wander`, `hover-new-kinds`, `interrupt-all`, `hover-readable` (see §3.4 Tools (App, M2)).
- Playground: `demo/playground.html` (+ `playground.js`, `playground.css`, `shim.js`) runs the real App from
  file:// with URL params `seed, x, size, coat, quality, action=wander|hover[:kind], t, freeze, panel, footer`.
- Effects and sound stay no-op stubs with the final factory shape in M1.

**Done when:**
- every behaviour of §0.1 is reachable and looks right in screenshots
- pointer pass-through works
- there are no leaks after 20 mount/unmount cycles (all GL objects deleted, no listeners left —
  instrument it)
- no console errors

### 4.5 [integrate] Wire everything, verify end-to-end
**Starts after everyone else.**
- Make `tools/e2e.mjs` pass fully against the real extension (fix contract mismatches in whichever file
  is wrong, with minimal edits).
- Add the popup's live 3D preview (the kitten sits and breathes in the current coat and sleeps when off;
  low quality; stops when the popup closes).
- Capture final hero screenshots of the kitten on a realistic page in its main behaviours into
  `artifacts/final/`.
- Polish the README (install via "Load unpacked", features, controls, privacy: no network and no data
  collection, dev tools).

## 5. M3 merge deltas (lead, INTEG, 2026-12-05)
Each builder wrote its SPEC changes in its own SPEC-DELTA.md during M3. They are folded in here verbatim, one
subsection per owner, and amend the sections they name (§1.x / §3.x refer to the M3 brief and to §3.3/§3.4 here).
Where a delta and an earlier section disagree, the delta wins for M3. Lead decisions on open requests are in §5.11.

### 5.1 From B0-TOOLS
**SPEC delta from TOOLS (B0b) — for SEAM to fold into SPEC §6 (lab tools); additive to brief §1.1**
- Descriptor option generators (tools/kinds/*.json "opts"/"pre[].opts"): besides literals and {"$rand": [lo, hi]},
  the tools accept {"$int": [lo, hi]} (integer, inclusive) and {"$pick": [a, b, ...]}.
- motion-readability metric table (names usable in "readability" rows): eyeAperturePx, lidClosure, mouthOpenPx,
  chinDropPx, pawAboveFloorPx, silhouetteHeightPx, silhouetteWidthPx, earTipTravelPx, earTipYPx, rumpAboveWithersPx,
  headDropPx, headYPx, rootRisePx, chestDropPx, pelvisXPx, tailTipTravelPx, bodyRollDeg, pawsUpPx, jawRad, plus the M2
  per-kind metrics kept in core.json. Rows: {metric, min|max|in, tol?, each?, at? | window?: [t0, t1], agg?}. Unknown
  metric = "not measured" (reported, not a pass).
- motion-interrupt: exit 1 only for pack-kind own failures or broken descriptor files; core failures are reported
  (--strict gates them). motion-fuzz: --trace=<file> [--trace-from=F --trace-to=F] writes a per-10-frame pose hash +
  request log for diffing two trees.

### 5.2 From SFX
**SFX SPEC delta (M3): proposed wording for SPEC §4.4 Sound / Effects (SEAM owns SPEC.md)**

These describe what `kitten/sound.js` and `app/effects.js` now do. Brief §1.5 / §1.6 stay the contract; the items
below are additions or precise readings of it.

#### Sound (§1.5)
1. `MK.Sound.render(kind, seed, opts) → Promise<Float32Array>`; the array also carries `.sr`, `.info`, `.nodes`,
   `.t0` (the render start offset, 0.05 s). Extra dev kinds: `purrPhase` (one phase of exactly `opts.dur` s,
   `opts.phase` 'out' | 'in'), `sleepy`. `opts.limiter: true` adds the live limiter to an offline render.
2. Caps inside `sound` (brief §2.5): ≤ 6 calls per rolling 60 s and ≥ 0.9 s between calls, except a `trill` may
   follow a call after ≥ 0.25 s (the burst answer replaces the running call, which fades over 40 ms). A refused
   call returns false (`debug().capped`, `dropped`).
3. `thump(impact)`: ignored below 0.25, ≥ 0.6 s apart (wall clock).
4. Purr level: `purr(on, level)` / `purrBreath(phase, dur, level)` take the FINAL purr level that the App computes
   (brief §2.5: 0.35 + 0.65·petLevel, 0.5 after 45 s). Loudness is linear in it (level 0.35 ≈ −9.5 dB under 1);
   brightness follows the pet level it came from, (level − 0.35)/0.65. `sound` also caps the level at 0.5 after 45 s
   of continuous purr (a duplicate of the App's rule, harmless).
5. `purrBreath(phase, dur, level)`: starts one phase now (scheduled at currentTime + 0.01, crossfaded 20 ms into the
   previous phase) of length dur + 0.03 s (covers the next event's frame jitter). The self-timer (exhale 0.80 s,
   inhale 0.64 s, 1.40 s/cycle) pauses while breath events arrive and resumes 2.5 s after the last one.
6. Lifecycle accounting: `setEnabled(false)` / `dispose()` count the context closed and every node released at
   once (`debug().contextsClosed`, `nodesLive` = 0 right after the call); the 30 ms fade then runs and `close()`
   follows at 32 ms. A new context is possible immediately after (≤ 1 open per tab still holds).
7. Bus: soft clip (identity below 0.4) → DynamicsCompressor (−10 dB, knee 0, ratio 20, 3 ms, 120 ms) → a fixed
   gain that undoes the compressor's automatic make-up gain (Chrome adds (1/fullRangeGain)^0.6 ≈ +5.7 dB at these
   settings), so the chain is unity below the threshold and the calibrated peaks hold. Plus the overlap ceiling
   (−14 dBFS) from the early build: overlapping voices are ducked so their nominal peak bounds sum to ≤ 0.2.
8. `debug()` = { stub:false, created (bool), state, unlocked, enabled, hidden, disposed, calls: [{ kind, t, level,
   dur }], purring, purrWant, purrLevel, purrCapped, phases, thumps, nodesLive, contextsCreated, contextsClosed,
   deviceError, dropped, capped, stolen, ducked, voices, purrLive, purrPool, purrSynthMs, sampleRate }.
9. Activation: where `navigator.userActivation` exists it is the authority for creating or resuming the context
   (`isActive || hasBeenActive`); `unlocked` only counts where the API is missing. An unlock() from a handler without
   a real activation (an emulated touch in pet-touch did this) creates nothing, so Chrome never logs "The
   AudioContext was not allowed to start" (the e2e no-errors gate caught 9 of those).
10. Meow level: the flat-fall contour family (20 % of meows) gets +2 dB (`R.flatFallMeowGain` 1.26); it peaked
   ~2.2 dB under the −16 dBFS target, outside the brief's ±1.5 dB. All families now within ±1.5 dB (8 seeds).
11. `suspend()` while hidden refuses every call (returns false, nothing queued); `resume()` restarts only a wanted
   purr; other sounds resume the context lazily.

#### Effects (§1.6)
1. `fx.info()` = { stub:false, enabled, palette, alive, hearts, zs, nodes, spawned, writes (style writes in the last
   tick), last: { kind, x, y, t } | null }. `fx.clear()` hides all live particles. `MK.Effects.H / Z / RM / PAL`
   expose the tuning tables (read-only use).
2. Optional `ctx.cursorX`: when present, hearts start 0.45 cm away from the cursor side (brief §3.10 "bias away
   from the cursor"); main.js does not pass it yet.
3. Palette: sampled once per episode at the first glyph's mid-flight point (spawn point raised by half the rise),
   not at the head: over a light footer strip on a dark page the head point picked the wrong palette.
4. Z's: first 1.5 s after `asleep`, then on each exhale at least 1.2 s after the previous z; an exhale that comes
   sooner is served 1.2 s after the previous z (A-REST sleeps at 24 breaths/min = 2.5 s cycles; without this the
   "≥ 2 more within 5 s" check can miss); fallback 2.5 s without breath events; reduced: every 4.8 s.
5. Z spawn offset re-checked on the real curl (brief §3.10 asks for it): `Z.up` = 3.7 cm above the head bone (the
   brief's 2.6 cm started the z on the ears of the curled kitten), `Z.side` 1.2 cm kept. Hearts: `H.up` 1.2 cm
   above the crown (the brief's 0.9 cm started new hearts on the forehead of the A-PET sit; the crown is the
   ear-bone-root midpoint, below the visible head top). Hearts still top out under the canvas top (≈ 18.6 cm).

### 5.3 From A-REST
**A-REST SPEC delta / requests (SEAM owns SPEC.md; the lead decides)**

1. Lie-down turns in place ON THE BELLY (paws stay tucked, root yaw driven 0 -> +-1.0 rad over 1.3 s from the loaf), not
   "rise front first + turn with stepping". Reason (measured): any fore-leg override whose weight crosses 0.3 while the
   kitten STANDS pops the shoulder 0.8-1.7 cm/frame. animator.js reachGuard() skips legs with cur[LEGW] > 0.3, so the
   scapula() fixed point is iterated twice (reachGuard + legs) for planted fore legs but once for overridden ones
   (logged sx 0.322 -> 0.251 with two calls vs 0.35 with one). CORE REQUEST (lead): make the two paths consistent (e.g.
   always run the same number of scapula() iterations, or iterate to convergence). A-SELF's stretchWake shows the same
   pop (forearm 0.67 cm/frame from the plain sit, 1.33 from the loaf, 2.5 from the curl) and will keep it until then.
2. Wake approach/full swivel back to face the viewer on the belly during the uncurl (same reason), then the core sit.
3. Curl numbers differ from brief §3.2 for clearance (minY >= -0.3) and to show the face: hipY -2.15 (not -2.85),
   eN rest-18 deg (not -40), hP 0.10 (not 0.20), eC 15 / e2 9 deg, roll 0; tail tWrap -1.3 s + tSide -1.4 s (camera-side
   flank). S1 "tail tip z >= chest z - 0.5" is NOT reachable with this rig's ~6.5 cm tail (best -2.1, shipped -3.7):
   needs a longer tail or a different criterion (look team / lead).
4. Loaf numbers: hipY -2.2, eP 5 / e1 9 / e2 14 / eC 20 deg, eN rest+3 deg, fore tuck (+-1.15, 1.6, 1.35, -2.4, d 1),
   hind paws at the sit's spots, tail tLift 0.05 / tWrap 0.7 / tCurl 0.3. One loaf everywhere: the rest life hook lays it
   over the core loaf targets whenever posture === 'loaf' (also under other packs' tasks).
5. Rest life hook behaviours other builders see: lifted while carried/airborne from a loaf/curl -> posture 'sit' (hangs
   and lands like a kitten lifted from the sit) and a pack-turned yaw eases to 0; a non-walking task taking over a
   pack-turned kitten swivels it back to yaw 0; leaving loaf/curl for the sit eases sitW (omega 1.8 -> 7 over 2 s) and
   releases the fore paws fast (core sit otherwise whips the tail tip 0.75 cm/frame).
6. Sleep breathing: the core breath moves the withers only 0.03 cm, so the rest pack adds its own back-rise layer
   (hipY 0.062, eC 2.1 deg, e2 1.4 deg x sin(breath) x breathAmp x breathDepth): asleep period 2.5 s, p-p 0.25 cm.
   Breath precedence kept: while purring only breathDepth is written.
7. anim.debug.sleep = { phase: settle|drowsy|lie|sleep|stir|wake|'', sub: shift|turn|hip|front|curl|tail|'', t, dream,
   drowsyDur, lieDur, side, blinks, nods, sighs, earFlicks[2], dreams, purring, breathRate, breathAmp, breathDepth }.

### 5.4 From A-SELF
**A-SELF SPEC delta (M3) — for SEAM/lead to fold into SPEC §3.3 (request kinds table)**

All four kinds are in `kitten/kinds-self.js` (pack `self`), `ready: true`. Frozen-interface opts are kept; additions are optional.

| kind | opts (additions in bold) | behaviour / resolution | labels |
|---|---|---|---|
| `yawn` (override, `flags.override`) | `{ fromLie? }` (head lift × 0.7) | 2.4 s timeline (brief §3.4), resolves `done` at 2.4 s; posture-agnostic overlay (sit, stand, loaf, lying). `JAW_MAX = 0.32` constant at the top of the file (0.60 once the mouth interior ships) | `yawn` |
| `stretchWake` | `{ side?: ±1, hind?: bool, **short?: bool**, **hold?: s**, **seed?** }` | from the loaf / curl (posture `loaf`/`sleep`) or the sit. `hind` undefined → p 0.6 (A-REST passes it explicitly). **`short: true` = the approach-wake hold 0.9-1.2 s** (otherwise 1.38-1.8 s from lying, 1.58-1.8 s from the sit); `hold` overrides both (clamped 0.5-2.5). Yaw changes ≤ 0.16 rad during the stretch (only when it lay side-on, |yaw| > 0.3); the second hind leg / the hind stretch are dropped when the total would pass ~6.4 s. Ends in the home sit facing the viewer. `flags.reduced = 'slowBlink'` | `stretch` |
| `groomSit` | `{ variant: 'face' \| 'chest', wipes?: bool, **seed?** }` (`shoulder` → face until M4) | face 4-9 s (wipes) / 2.9-3.5 s (`wipes: false`), chest 3.3-4.3 s; reduced motion forces face + `wipes: false`. Starts with a sit sub-task if not sitting. Sets a task look target at the work (see lead request 2). Ends in the home sit | `groom` |
| `roamTo` | `{ x, speed?, pauses?: n \| [{kind, dur}], end?: 'sit' \| 'loaf', faceYaw?, **seed?** }` | x clamped to the walking bounds (`boundsOverride` honoured). Default speed 8.5-11 cm/s; **`speed > 12` = the brisk carry walk-home**: no pauses, own speed profile (accel 50 / decel ~42 cm/s²), cruise solved so the walk takes ≈ d/speed but **capped at 16.5 cm/s** (18 slipped 0.32 cm in the lab), walking gait only (never `trot`). `pauses` number → 0-2 stops (sniff p 0.6 / lookAround), none for legs < 8 cm, ≤ 1 for < 14 cm; array → kinds/durations taken from it. `faceYaw` clamped ±0.8 rad. `end: 'loaf'` resolves once the loaf has settled (sub-task `loaf`, or 2.0 s); the brain should `request('loaf')` afterwards to hold it (A-REST's loaf holds). `flags.loco` | `sit` (perk) → `stand` (rise) → `walk` / `sniff` / `lookAround` / `turn` (U-turn) → `turn` (face) → `sit` → `loaf` |

Measured (tools/motion-self.mjs, seeds 1-10, all PASS): Y1 dur 2.42 s, jaw peak 0.322, lidU 1.0 at the peak, head +19.5° (+13.6° fromLie), close 0.27 s.
T1 chest joint 2.65 cm, pelvis +1.0 cm vs the stand, yaw change 0, slip ≤ 0.10 cm, totals 4.5-6.5 s (short 3.5-4.7 s).
G1 paw-to-mouth ≤ 0.48 cm, licks 3.26-3.56/s, wipe paw min z 0.96-1.08 cm (ear base 1.15) and 0.67-0.95 cm above the eye, chest head elevation −52.6°.
R2 end error ≤ 0.06 cm, faceYaw error ≤ 0.5°, slip ≤ 0.06 cm; 15 cm walk-home moves 1.38-1.63 s (see NOTES: 1.2 s is not reachable slip-safe from a sit).

### 5.5 From A-PET
**A-PET SPEC delta (for SEAM / lead; SPEC.md is not edited here)**

No change to the frozen interface (brief §1). Additions inside it:

1. `anim.debug.pet` (registered through `c.debug('pet', ...)`) returns
   `{ lean, bunts, blinks, kneads, quivers, licks, eng, purrLevel, followYaw, kneading, kneadAmt, active, layer }`.
   The brief §1.2 fixes `{ lean, bunts, blinks }`; the rest are extra read-only fields.
   - `purrLevel` is 1 while purring, 0.7 from 45 s of petting (P8), and 0 when not purring. Sound may read it for the 0.7x purr level.
   - `layer` is > 0 while the pet layer still writes anything. Tests use it.
2. Purr breathing while `c.purring`: the pack sets `c.breathRate` for each breath half (inhale 51.7/min, so 0.58 s; exhale 38.5/min, so 0.78 s; cycle 1.36 s) and sets `c.breathAmp` to 1.
   The rate switches one frame before a half starts, so the `breath` event's `dur` is that half's real length (0.58 or 0.78).
   `breath.rate` therefore alternates between 51.7 and 38.5 while purring. When the purr stops, the pack hands back `breathRate = null` and `breathAmp = 1`.
3. The pack writes three spring rates on `c.omg` and puts back the PDEF default (x0.8 in reduced motion) as soon as it stops:
   - `hY` and `hR` are raised to 14 while engaged. This gives the 0.1 s rub-follow lag.
   - `tTip` is raised to 260 during a standing quiver burst. Without this, the 9-11 Hz quiver is filtered out by the spring at 6.
   - A `restoreOmega()` in a running task overrides these for one frame only.
4. While engaged (awake, not reduced), the `life` hook removes the cursor gaze (`life.gazeY` / `gazeP`) from the head. The hand is the cursor, and turning the head toward a point on its own crown would whip the head around. The eyes still follow the cursor.
5. `tools/kinds/pet.json` has one entry, kind `pet`. `supports('pet')` is false, so motion-fuzz, motion-interrupt and motion-readability report it `pending`.
   The entry has a `petting` field (level and a swept head hand). It describes how a tool should drive `setPetting` on a sit; no tool reads it yet.
   Request for the lead (owner of the three tools): teach them the `petting` field. Until then, `tools/motion-pet.mjs` runs the pet interrupt sweep itself.

#### Changes the lead has to accept (motion-pack-identity)
- Case `pet`: DIFF in pose and labels. This is intended, because the pack replaces the core pet block (`petReplace`).
- Seam check "purr off after setPetting(0): default ...": it expects 1.0 s with all packs loaded. The pet pack sets the brief's 0.65 s at create, so the check sees 0.650.
  The core default of 1.0 is unchanged; only the check's expectation needs to say "0.65 with the pet pack".

### 5.6 From A-CARRY
**A-CARRY SPEC delta and core-sync request (M3)**

#### 1. Core sync request for the lead (animator.js, SEAM/lead-owned)

The brief's §3.8 C1/C2 (front paws leave first, hinds 0.12 s later; hind legs drawn up and tucked; tail tip in front of
the hind paws; hangLow 11-13.5) cannot be done from a pack on the frozen core: `legs()` in `kitten/animator.js` replaces
every paw with a fixed formula whenever `hang > 0.01` (`// dangling: paws hang below the shoulders/hips`) and ignores
the per-leg overrides. The hanging yaw is also fixed (`R.yaw*(1-hang) + 0.3*hang`), so "± 15° toward travel" is
impossible from a pack.

Proposed patch (4 lines + 2 ctx accessors, identity-safe: both default off, so every M2 hash stays equal):
`artifacts/motion-m3/a-carry/core-request/animator.dangle.patch` (full patched copy beside it, `animator.js`).

- `c.dangleOff` (bool, default false): while hanging, the built-in dangle paw formula is skipped and the normal per-leg
  override path (LEGW/X/Y/Z/M/D, root/body frame) places the paws. The carry pack sets it once at create.
- `c.hangYaw` (rad, clamped ±0.6, default 0): extra yaw while hanging: `R.yaw*(1-hang) + (0.3 + hangYaw)*hang`.

The carry pack feature-detects both (`'dangleOff' in c`, `'hangYaw' in c`). Without them it keeps the built-in dangle
legs and the fixed 17° yaw. Everything else (pendulum, lift-off rotation, face, tail, righting, landing, recovery,
reduced motion) works on the frozen core. `tools/motion-carry.mjs` reports the rows that need the patch as `pending`.

| tools/motion-carry.mjs | frozen core (stage) | with the patch (`--core=…/core-request/animator.js`) |
|---|---|---|
| result | 55 PASS, 0 FAIL, 6 pending | 61 PASS, 0 FAIL, 0 pending |
| hind paws vs M2 straight hang | +0.11 cm (pending) | +3.3 cm |
| lift-off order | front and hind leave together (pending) | front 0.03 s, hind 0.17 s |
| pickup paw pop (Δ velocity) | 0.80 cm/frame (pending; M2 2.6-7.4 cm) | ≤ 0.5 |
| hangLow | 14.0 (pending range) | 13.2 |
| tail tip in front of the hind paws | no (pending) | yes |
| set-down slip | 0.41 cm (pending) | 0.03 cm |

#### 2. Numbers that differ from the brief (§3.8), with reasons

- **Pendulum damping ζ 0.30, not 0.16.** With ζ 0.16 the brief's own step check fails by construction: the stop of the
  +10 cm/0.1 s step re-excites the swing (back swing 26° instead of −6..−10°, still 6° after 1.3 s). ζ 0.30 gives the
  lag lobe 29.7° (peak 22-30 ✓), the swing-through 23° at 0.37 s, the back swing −9.0° at 0.65 s (−6..−10 ✓) and
  < 3° from 1.3 s ✓; 60 vs 144 Hz identical (27.7/27.6 → now 29.7/29.7).
- **Soft limit**: linear up to 17.5° then `17.5° + 17.5°·tanh((|θ| − 17.5°)/17.5°)`, hard 35° (the brief's
  `35°·tanh(θ/35°)` already compresses by 12 % at 20°, which cost the step check its peak).
- **Trail 4.2° per 50 cm/s** (brief 5° ± 2): steady 50 cm/s gives −4.8° (in tolerance) and keeps the step lag lobe ≤ 30°.
- **Scruff follow**: τ 35 ms as the brief says, but τ 100 ms → 35 ms over the first 0.35 s of a carry, so the App's
  first clamp jump (sit scruff ≈ 9 cm → hangLow + 0.5) lifts the kitten instead of popping it. The pack owns the grab
  point while carried (it writes `R.grabX/Y` and keeps its own dt-based velocity/acceleration); `c.pivot` is not used,
  because overwriting the grab point would corrupt the core's `c.pivot` estimate (see NOTES).
- **Set-down (h < 2 cm)**: the front end is lowered over 0.6 s on the hind paws (0.4 s on the frozen core); each paw is
  let down over 0.15 s. A 0.1 s set-down rotated the body 76° on the floor in 6 frames (4-7 cm joint steps).
- **Breathing while carried**: the pack sets `c.breathRate = 30`, `c.breathAmp = 1.2` while held (not purring) and
  restores `null`/1 at the drop. §1.1 breath precedence names the pet and rest packs only; this adds "carry owns
  breathRate/breathAmp while carried". Purring cannot happen while carried (core).
- **"Held still > 4 s: p 0.3 tiny mew"**: the animator only does the slow blink; the mew is the brain's call
  (`anim.debug.carry.still` gives the seconds held still). The ~7 s lazy hind-paw paddle is in.

#### 3. SPEC text (for SEAM's SPEC.md, §3.3 carry)

`anim.debug.carry` → `{ theta, omega, phase ('idle'|'lift'|'dangle'|'fall'|'recover'), trail, still, hangLow, dangle,
yaw, h, tFall, impact, frontFirstMs }`. `anim.hangLow` = 13.2 with the core sync, 14.0 without. `drop` accepts
`{ vx, vy, x }` (vx clamped ±60 cm/s, vy ±40; `x` used by the reduced descent); modes by the release height h of the
lowest point: full righting (h ≥ 8 cm), plop (2-8), set-down (< 2, hind paws first).

### 5.7 From APP-INPUT
**APP-INPUT SPEC delta (for SEAM / lead; SPEC §3.4 "Interaction" and "Overlay")**

Every item extends the frozen §1.3 interface. Nothing in it changes.

#### Interaction (`app/interaction.js`)
- `MK.Interaction.create({ overlay, hit, onPress, onGesture, head?, neckBaseY? })`
  - `hit(x, y)` may return `{ part, point, bone?, neckY? }` (§1.3) **or** a bare part string (M2 callers and
    app-unit). `input.hitNow()` still returns the part string. The new `input.hitInfo()` returns `{ part, point }`.
  - Optional `head()` returns `[x, y]` or `{ x, y }` in css px: the head point for `cursorDist` and `calm.nearMoveT`.
    A caller can instead call `input.setHead(x, y)`. With neither, the fallback is the canvas centre line, 10 cm
    above the floor line.
  - Optional `neckBaseY()` returns the stage-cm y of the neck base. A `body` hit is a petting zone when
    `point.y ≥ neckBaseY − 2.5`. Without it, a `body` hit counts only when its `bone` matches
    `neck|scapula|chest`. Head and back hits always count.
- Events: as in §1.3. `click` gains `n`. Also new: `drag-move`, `drag-end { x, y, vx, vy, cancel }`, `pet-start { part }`
  and `pet-end`.
  - `cancel` is false only for a plain pointerup. Every other end path sets it true: pointercancel,
    lostpointercapture, blur, hidden, pagehide, a move with `buttons === 0`, and the 10 s watchdog.
  - The first click after a moved press is swallowed: a window capture listener stops it and calls preventDefault
    within 400 ms.
- `input.state` adds these fields. It is one reused object, so read it rather than keeping it:
  - `pointerType`, `buttons`, `cursorDist` (`Infinity` when unknown), `dragging`
  - `pet { active, level, hand: { part, point } | null, sessions }`
  - `calm { scrollT, keyT, selecting, nearMoveT }`: sim-time seconds, 1e9 = never
- `input.debug()` returns `{ touchCapture, features: ['click-n','drag-move','drag-end','pet','touch','calm','cursorDist'],
  simT, dragging, down, pet: { active, level, sessions, reversals, candidate, soft, path, hold }, burst, anchorPath, s }`.
- `input.synth` adds `press(x, y, type?)`, `release(x?, y?)`, `cancel()` and `stroke({ x, y, amp, period, dur, dir: 'h'|'v'|'c' })`.
  Strokes run on the sim clock. `input.rec` is a dev-only sample recorder: set it to an array to record.
- `MK.Interaction.strokeDetector.create({ s })` is pure and allocates nothing per sample. Its methods are
  `.sample(x, y, t, inZone)`, `.update(t)`, `.press(t)`, `.blur(t)`, `.holdStart(t)`, `.holdEnd(t)` and `.reset()`.
  `PARAMS` exports the constants.

### Stroke detector: one deliberate difference from §3.7
§3.7 asks for the principal axis of the last 0.6 s. I built that first, and it **missed circular rubs**: the
principal axis turns with the hand, so the projected velocity never changes sign. A reversal is now a **turn of the
leg**: the smoothed velocity (τ 40 ms) points back along the leg vector (from the last turn point to the leg's
farthest point) by more than 8·s px/s. The excursion is that farthest distance, and the new turn point is the
farthest point. The leg is its own stroke axis, so the detector gives:

| stroke | turns |
|---|---|
| horizontal, vertical, diagonal | one at each end |
| circular rub | every half turn (excursion = the diameter) |
| small wobble on the minor axis | none |

Two more rules:
- A leg starts when the pointer enters the zone, and the velocity resets at that moment. In headless Chrome the jump
  onto the head otherwise made the first leg's excursion larger than 260 px or produced false early turns.

Every other §3.7 number is as written:
- excursion 14·s-260·s px; interval 0.12-1.2 s; window 1.5 s; ≥ 2 reversals; path ≥ 90·s px; mean speed
  40·s-1200·s px/s; cover ≥ 60 %
- level formula with a 0.35 floor from activation; attack τ 0.15 s; grace 0.30 s; release 0.10 s, ramped from the
  nominal end time
- near-zone 14·s px for 0.35 s
- touch: 1 reversal or 60·s px; rest level 0.45 for ≤ 3 s

### Dwell coexistence (§3.7, input-unit checks)
- **Re-anchor.** The dwell re-anchors when the path since the anchor exceeds 40·s px. This path is measured through
  a 2·s px deadband: resting-hand jitter adds almost nothing, while a scrub adds its travel. With raw path, ±3 px
  jitter at 50 Hz re-anchored the dwell and delayed hover-rest.
- **Freeze.** The dwell freezes while any of these holds:
  - a qualifying reversal in the last 0.8 s
  - a small continuous scrub in the last 0.8 s: excursion ≥ 9·s px, ≥ 3 samples per leg, interval 0.12-1.2 s
  - a live session or a level above 0

  The ≥ 3 samples rule keeps M2 app-unit test 2 green: that test makes discrete 13 px jumps every 0.2 s and then
  rests.

#### Overlay (`app/overlay.js`)
- `ov.setCursor('grab' | 'grabbing')` and the `ov.cursor` getter. The cursor is `grab` while interactive (it was
  `pointer`) and `grabbing` during a drag; the interaction sets it. SPEC §3.4 already says "grab returns with carry".

#### Touch (frozen gating, as written in §1.3)
- Gating: `(any-pointer: coarse)` OR `navigator.maxTouchPoints > 0`, re-evaluated on the query's `change`.
- Detection: a touch on the kitten comes from the **window** pointerdown (capture) with a rect check and a hit test.
  The canvas stays pointer-events: none on touch because a touch never hovers.
- `touchstart` (capture, non-passive) calls preventDefault when a touch press is live or a hit lands on the kitten.
- `onGesture` runs on the touch pointerup.

### 5.8 From APP-BRAIN
**APP-BRAIN SPEC delta (M3) — for SEAM / the lead to fold into SPEC §3.4 (MK.Brain)**

All additive to the frozen brief §1.4 contract; nothing frozen changes.

#### MK.Brain.create / setWorld
- `setWorld` also reads optional `pxPerCm`, `pxX` (css px per stage cm, vertical / horizontal), `homeMin`, `homeMax`
  (the home range a carry landing is clamped into; default `minX` / `maxX`, which means "no walk-home"). APP-MAIN
  must pass `homeMin`/`homeMax` (its hMin/hMax minus the image offset b) for §2.6 walk-home to happen.
- `floorCm` defaults to `maxX − minX` when absent.

#### New read-only members
- `brain.restX`: the current rest spot (stage cm). A roam moves it; the saved home (`world.homeX`) never changes by a
  roam. The next click wander starts from and returns to `restX`. `setWorld` with a different `homeX` resets it.
  Main must not snap the kitten to `homeX` on layout while `restX ≠ homeX` (snap to `restX` instead).
- `brain.thumpOk`: true while a carry drop is in its fall/landing (thump gate; main may use its own carry flag).
- `brain.purrLevel(petLevel)`: 0.35 + 0.65·L; 0.5 after 45 s of continuous purr (main may compute it itself).
- `brain.features` = `info().features` = `['brain-sleep', 'brain-pet', 'brain-carry']`.
- `brain.settings` ({ roam, sound }, live copy).

#### Events used
- `drag-end` / `drag-move`: the brain prefers main's `vxCm` / `vyCm` (stage cm/s, y up); else converts
  `vx / pxX` and `−vy / pxPerCm`. Drop opts = `{ vx: clamp(0.5·vxCm, ±60), vy: clamp(0.5·vyCm, ±40) }`;
  reduced = `{ vx: 0, vy: 0, x: clamp(x, homeMin, homeMax) }`.
- `click.n` (burst count) is used when present; otherwise the brain counts presses within 1.2 s and 12 px itself.
- `ctx.calm.nearMoveT`: a "real near move" this frame = `nearMoveT < dt + 1 ms` and `cursorDist ≤ 150`. APP-INPUT must
  set `nearMoveT` to 0 on the frame a real pointermove (coordinates changed) within 400 px arrives. Without `calm`
  the brain falls back to a change of `ctx.cursor` between frames.

#### Behaviour notes (choices inside the brief's freedom)
- Self acts never start while the pointer rests on the kitten (`ctx.over`): the M2 hover/extras policy owns that time
  (keeps the M2 "dance + 2 calm extras in 20 s" rule).
- Awake acts are only drawn if their nominal length fits before quiet 30 (loaf at 30 ± 1 s), and no act starts within
  4 s of the sleep becoming due, so the sleep starts on time (± 0.2 s).
- A roam that ends in the loaf (p 0.3) is an awake loaf: the normal act weights stay; only the timeline loaf
  (quiet ≥ 30) restricts acts to look (a brain look-target sweep, no request: the loaf is kept) and yawn
  (`yawn { fromLoaf: true }`; A-SELF: please keep the loaf; if the yawn ends in the sit the brain re-loafs).
- Roam opts: `{ x, speed 8.5-11, pauses 0-2, end 'sit' (p 0.7) | 'loaf', faceYaw }`, faceYaw in radians, 0 (p 0.7)
  or ±25-35° toward the page centre, positive = toward +x (same sign as `anim.facing`).
- The loaf sits up 1 s after a real move within 150 px (ux §3.2 "sit up after 1 s").
- The trill of a fast burst (3 presses within 0.9 s) is held until 0.9 s after the previous vocal (cap), never dropped.

### 5.9 From APP-MAIN
**APP-MAIN SPEC delta (M3) — for SEAM/lead to fold into SPEC §3.4 / §0.2**

All additive; nothing in the frozen brief §1 interface changes.

#### MK.App (app/main.js)
- `MK.App.sleepGate(acc, frameMs) → { render, acc, dtMs }` (pure, §3.11): acc += frameMs; render when acc ≥ 49 ms,
  then acc = 0 and dtMs = the accumulated time the frame's `anim.update` gets (≤ 0.1 s).
- `MK.App.frameGate(asleep, acc, frameMs)`: the tick's decision (awake → always render with dtMs = frameMs, acc 0;
  asleep → sleepGate). `MK.App.SLEEP_GATE = 49`. The tick uses an allocation-free variant of the same code.
- Asleep = `anim.state === 'sleep'` (label only; drowsy / lie / stir / wake run at full rate).

#### Brain wiring (§1.4)
- `brain.setWorld({ vwCm, homeX, minX, maxX, floorCm, pxPerCm, pxX })`: `pxPerCm` (vertical css px per cm) and `pxX`
  (horizontal page px per stage cm) are extra, so the brain can convert css-px quantities if it wants.
- Drag events keep their frozen payload; main adds `vxCm`, `vyCm` (stage cm/s, y up) to every `drag-move` and
  `drag-end` event before `brain.update` (the drop's release velocity in the animator's units: vxCm = vx / pxX,
  vyCm = −vy / pxPerCm). The brain may use these instead of converting px/s itself.
- `ctx.pet.hand` = `{ part, point: [x, y, z], x, y, z }` (stage cm): input's `{ part, point }` plus x/y/z aliases so
  it can be passed straight to `anim.setPetting(level, hand)`.
- Pet fallback: until `brain.info().features` contains `'brain-pet'`, main itself calls
  `anim.setPetting(input.state.pet.level, hand)` while `input.state.pet.active` (and once with 0 at the end).
- `onHomeChange(x)` is applied after `brain.update` returns: home fraction = (x + b/pxX) / vwCm, layout without
  snapping the kitten, then `onPositionChange({ x: frac, facing: 0 })` once.
- `hit(clientX, clientY)` → `{ part, point, bone, neckY }`, point = renderer hit point + (eye, canvas rise, 0) = stage cm,
  neckY = stage y of the neck base. `MK.Interaction.create` also gets `head()` (css px of the projected head bone, cached
  per setPose) and `neckBaseY()` (APP-INPUT's optional opts); `ctx.cursorDist` = `input.state.cursorDist`.
- `MK.debug.press(x, y, type) / release(x, y) / cancel() / stroke(o)` = `input.synth.*`; `MK.debug.head` = info().head.

#### Carry placement (§3.8 App)
- Scruff target = pointer + grip offset; offset starts at (projected scruff − pointer) and follows a critically damped
  spring (ω 14 rad/s, exact step) to (0, +5 css px). x = (px − b − c)/pxX; y = (vh − py + err)/pxPerCm − FLOOR_LIFT,
  err = the camera's perspective error at the scruff's height in the risen canvas (keeps the scruff under the pointer).
- Clamps: x ∈ [minX + 2, maxX − 2], y ∈ [hangLow + 0.5, vh/pxPerCm − 4.5], tightened by the kitten's measured
  extents (previous frame): its top (+ the camera's perspective at that height) stays 1.2 cm under the viewport top and
  its lowest point 0.9 cm above the floor (e2e carry-clamp: 0 frames out, lowest 0.54 cm); lift-off: when the grabbed scruff starts
  below hangLow + 0.5 (a sitting kitten's scruff ≈ 9-10 cm) the low clamp rises to it by smoothstep over 0.35 s.
- Carry mode = from the first `carried` frame until the root is back on the floor after the drop. In carry mode the
  canvas top = base − min(R.y·pxPerCm, base) (device-px snapped, never above the viewport top), the pose keeps
  R.y − rise, `view.setGround(−rise)`; the eye eases onto the root (τ 0.15 s), c leaks to 0; pcReset at both ends.
- The thump plays only for a `land` in carry mode with impact ≥ 0.25.

#### Sound / effects wiring
- `mouth` → `sound.mew(kind, { dur, peakAt, level })`, level = the event's level, else the level of the brain's
  `onVocal` that caused it. Purr level = 0.35 + 0.65·input pet level (1 when unknown), 0.5 after 45 s of purr.
- Hidden → `sound.suspend()`; visible → `sound.resume()` only while purring.
- `MK.debug.vocal(kind, level)` = the brain's onVocal path (anim.vocalize → mouth → sound); `MK.debug.sleepGate`.

#### info()
New fields: `features`, `idle`, `voice` (brain), `pet` (brain pet + `{ input, fed, purring, purrT }`), `carry` (brain
carry + `{ live, carried, y, rise, risePx, hangLow, grip, target, homeWrites }`), `sleep` (brain sleep + `gate { acc,
skips, renders }`), `cursorDist`, `calm`.

#### Popup (§1.7 / SPEC §0.2)
- Status off: "<name> is off". Sub-notes under the three switches (`#sound-note`, `#roam-note`, `#effects-note`,
  ASCII apostrophe in "z's"). Tip: `#tip-carry` is empty and hidden while `SHOW_CARRY_TIP = false` (popup.js); the lead
  flips the constant at INTEG once `drag-carry-land` passes, which inserts " · drag to carry" before the shortcut.
  With it shown the tip is 2 lines at 320 px (tip side padding 20 → 12 px).
- The toolbar title ("napping") is background.js and unchanged.

### 5.10 From APP-E2E
**APP-E2E SPEC delta (M3) — for SEAM/lead to fold into SPEC §4.3 (e2e)**

1. `tools/e2e.mjs` scenario(): optional 5th argument `{ timeoutMs }` (default 90 s). The M3 long scenarios use 150-300 s
   (reduced-all 300 s: 10 sim minutes on the manual clock).
2. New route `/carrytext`: four copies of the article in 19 px text from the top with no click strip, so the kitten sits
   and is carried over selectable text (carry-over-text).
3. click-meow, drag-carry-land and pet-purr (M1-pending) now run the M3 bodies from `tools/app-e2e-m3.mjs` (needs-guarded,
   manual clock). drag-no-click: a press + 40 px move is now a carry; it waits for the drop and checks home moved < 60 px;
   the document-level click check runs once APP-INPUT reports feature `drag-end`.
4. popup: version-aware. With the M3 copy ("Mochi is off") it checks the tip (pet · walk · trick [· drag to carry]
   [· Alt+Shift+K or ⌥⇧K]), the three sub-notes, no "meow" and no "napping"; with the M2 copy it keeps the M2 checks and,
   in full mode only, ends `pending` (needs unmet: popup M3 copy). Shell mode stays an M2-compatible regression.
5. M3 kernel conventions (app-e2e-m3.mjs): labels = `MK.debug.brain.label` per frame (sim time), requests via a wrapper on
   `anim.request`, sound timing via wrappers on `sound.mew/purr/purrBreath/thump/unlock`, "played" from `sound.debug()`;
   t0 of the idle timeline = `clock.t − brain.info().idle.quiet`; page box = rendered joints/tails projected through
   `view.world` (includes the carry rise and lazy camera) padded by bone radius; "low" = anim.extents minY in anim space
   (checked after the 0.35 s lift-off); scruff = main.js's definition (neck→head 0.75 + 1.6 cm); "hearts moving" = any
   visible fx-layer node whose translate changes > 0.5 px during its life; screenshots render one frame first.
6. Spec questions raised (not changed): idle-sleep-wake "sit ≤ 8 s after the move" vs the approach wake's default
   stretch (rise ≈ 4 s + stretchWake ≈ 5.4 s ⇒ 10-11.4 s); roam-calm "locomotion ≤ 10 % of the first 30 s" fails for
   seeds whose first act is an early roam (seed 12: 11.8 %); drag-carry-edge "lands there" interpreted as the root at the
   bounds edge (≥ maxX − 2 cm), since a pointer 2 cm inside the viewport is beyond the root bounds.

### 5.11 Lead decisions at the M3 merge (INTEG)
- Accepted: `motion-pack-identity` case `pet` differs by design (A-PET replaces the core pet block); the tool now lists
  it as ACCEPTED and the seam's "core default purr-off 1.0 s" check runs with no packs loaded (the pet pack sets 0.65).
- Applied A-CARRY's core request (§5.6): `c.dangleOff` and `c.hangYaw` in `kitten/animator.js` (both default off; M2
  kinds stay bit-identical; motion-carry 61/0/0).
- `roamTo { end: 'loaf' }` resolves 2.4 s into its loaf phase (the rest pack's loaf holds until the next request);
  the rest life hook keeps the loaf shape afterwards.
- Popup: "drag to carry" shown (`SHOW_CARRY_TIP = true`) after e2e `drag-carry-land` passed.
- Open for M4 (not decided here): the wake length (brief approach 4.5-6 s vs ≈ 9 s built), the walk-home after a
  carry (brief ≤ 3 s after release vs ≈ 5.2 s), the curl's page size (brief 50-80 × 110-130 px vs ≈ 92 × 98 px).
