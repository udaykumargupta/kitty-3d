# REALISM.md — look target for "Mochi" v2 (photoreal, small, cute kitten)

This file is the source of truth for the realism phase. SPEC.md §1–§3 still bind (constraints and contracts); where SPEC.md
describes the kitten's look or proportions, this file wins.

## 0. What the user asked (Dec 3)

After seeing the first renders: *"The kitten doesn't look realistic, can you make it super realistic … take inspiration from
real kitten images, I want a small cute one … let's first make a perfect cat, then we will add movements to it."*
They supplied three photos and a YouTube Short. So this phase is **appearance only**: static poses (demo/model-poses.js)
plus whatever subtle life is needed to evaluate it. The motion system (extension/kitten/ik.js, gait.js, animator.js) is
paused — do not edit it.

What reads as "not realistic" in the v1 renders (artifacts/preview/stills/, artifacts/model/round-dev/):
- adult-cat proportions: small head, long legs and neck, long body; "Scottish fold" ear silhouettes from some angles
- cartoon eyes: big saturated irises with a thick dark outline, protruding like glued-on balls, no depth
- fur reads as a smooth painted velvet shell: no individual hairs, no wispy silhouette, no depth/self-shadowing
- coat patterns are flat, regular, saturated paint strokes; black coat looks glossy like latex
- ears look like flat pink plastic cones; mouth interior is a pink blob; lighting is flat studio light

## 1. References (reference/, git-ignored — study only)

Open them with the Read tool. **Never** use them as textures, never trace or embed them, never ship them.
Sources and licences: reference/SOURCES.md.

| file | use it for |
|---|---|
| user/ginger-walking-toward.png | **primary look target** and the default `ginger` coat: ~6–7 week ginger tabby walking toward the camera, front paw raised. Blue-grey eyes, big ears with pale furnishings, M on the forehead, white muzzle/chin, very wispy fluffy coat |
| user/brown-tabby-looking-up.png | face structure from slightly above, big ears with tufts, grey-green eyes, whiskers, mouth slightly open, thin legs → `brown-tabby` |
| user/calico-lying-toe-beans.png | very young white/grey/cream kitten: white fluff, dark-blue eyes, ear interior, pink toe beans → `white`, `calico` |
| online/commons-7wk-1.png | fluffy ~8-week tabby with white chest, **sitting** — the sit pose and chest ruff |
| online/commons-7wk-2.png | face close-up with sleepy eyes: fur detail around eyes, whisker pads, whiskers |
| video/zoom-golden-kitten-side-walk.png | **side view on all fours** of a tiny plush kitten — proportions: huge round head, tiny muzzle, short chunky legs, round body, short fluffy tail |
| video/zoom-white-kitten-front.png, video/frame-*.png | overall plushness and roundness. NOTE: the Short is very likely **AI-generated** (kittens "dancing" upright). Use it for proportions/plushness only, never for behaviour |
| online/commons-side-0.png | an older (~4–5 month) kitten walking in profile — gait/profile study for the later motion phase; too leggy for our age target |

## 2. The target kitten

A **~7-week-old domestic shorthair kitten** — small, round, fluffy and soft, with a big round head, big ears, big eyes,
a tiny muzzle, short legs and plump paws. Cute comes from *baby proportions*, not from cartoon features: every feature
must look like a real kitten photographed in soft daylight.

## 3. Anatomy targets (anatomy phase)

Coordinates as in kitten/skeleton.js (cm; +Y up; the kitten faces +Z; its left is +X). Approximate — the references are the
final judge; measure them (ratios) and record what you adopt in artifacts/anatomy/measurements.md.

| feature | target (fur included unless noted) |
|---|---|
| nose tip → base of tail | ≈ 17 cm (v1 ≈ 25 cm). The head stays about the same absolute size while body and legs shrink |
| head | length (back of skull → nose tip) ≈ 5.2 cm, width at the cheeks ≈ 5.2–5.5 cm, ≈ 30 % of nose→tail-base length. High round dome, broad forehead |
| muzzle | very short: eye front → nose tip ≈ 1.0 cm. Round whisker pads, small slightly receding chin, short straight nose bridge with a slight stop at the eyes |
| nose leather | ≈ 0.7 cm wide, small inverted triangle with nostril curls and a philtrum groove |
| eyes | visible opening ≈ 1.25 × 1.1 cm (round-almond), eyeball radius ≈ 0.62 cm, gap between inner corners ≈ 1.1 cm, centres at ≈ 55 % of head height from the chin, facing forward with ≈ 10° outward splay and outer corners tilted up ≈ 5°. Lids wrap the eyeball; it never protrudes |
| ears | height ≈ 2.8–3.0 cm, base width ≈ 2.6 cm, set wide (10 and 2 o'clock), slight outward tilt, open to the front, rounded tips, thin (≈ 1–1.5 mm at the rim) with a real inner cavity |
| neck | short; hidden by the ruff in neutral poses |
| torso | round and deep, slight pot belly, back line nearly level, chest width ≈ 5 cm, round rump |
| shoulder / hip height | ≈ 8.5 cm each; belly clearance ≈ 3.5–4 cm |
| front legs | elbow → ground ≈ 4.2 cm, forearm ≈ 1.4 cm thick, visible wrist |
| hind legs | full round thigh, high hock, metatarsus ≈ 2.8 cm |
| paws | round and plump, ≈ 1.6 cm wide, toes slightly separated, toe-bean pads underneath |
| tail | ≈ 9–10 cm (≈ 55 % of body length), ≈ 1.4 cm thick at the base tapering to ≈ 0.8 cm, rounded fluffy tip |
| fur length | face 0.3–0.5 (around eyes/nose 0.15–0.3), cheeks 0.6, body 0.9–1.1, chest ruff and belly 1.3–1.6, tail 1.1–1.4, legs 0.5–0.7, paws 0.3, ear backs 0.2; pale ear furnishings 0.8–1.2 |

## 4. Look targets (look-dev phase)

**Fur** — the coat is a soft cloud with real depth:
- Fine individual hairs visible on the surface up close, and a wispy halo of flyaways at the silhouette (head top,
  cheeks, chest, backs of the legs, tail). No visible shell layering ("stepping") at silhouettes.
- Flow follows anatomy: out from the nose, back over the head, down the back and legs; cheeks fan outward; chest ruff swirls.
- Slight clumping into tufts (chest, belly, cheeks, tail); a little gravity; kitten fluff is slightly unruly.
- Colour is never flat paint: per-strand value/hue jitter; darker roots and lighter tips (agouti banding) on tabbies;
  translucent lighter guard-hair tips; tabby stripes soft-edged and broken by the fur.
- Shading: anisotropic strand lighting (Kajiya-Kay/Marschner-like — a white primary highlight shifted toward the tips, a
  coloured secondary), soft wrap diffuse, darker deep fur (self-shadowing/AO with depth), light glowing through
  silhouette hairs when back-lit. Never plastic, glossy or wet-looking (the black coat especially).

**Eyes** (the biggest realism tell):
- Kitten colour at this age: blue-grey/slate with a lighter ring near the pupil and faint green/amber flecks (the
  brown-tabby reference is turning grey-green). Per-coat eye colours may stay as SPEC §3.7 but desaturated and age-correct.
- Structure: a clear cornea dome that refracts the iris (visible depth/parallax), radial iris fibres and a darker limbal
  ring, a large round-ish pupil indoors (55–70 % of the iris) driven by pose.pupil, crisp window-shaped catch-lights
  plus a soft environment reflection, a moist lower-lid line. The eye sits *in* the head: lids cover the eyeball
  edge, fur overlaps the lid margins, the lid margin is a thin dark line — no thick outline, no googly protrusion.

**Ears**: thin, translucent pink skin with faint veins, long pale furnishings inside the rim and base, short fur on the
back, rounded tips, light transmission when back-lit.

**Nose / mouth**: small nose leather (pink for ginger/white/calico, brick or dark for tabby/black) with nostrils and a
slight moist sheen; the mouth line hidden under the whisker pads; when open: pink gums and tongue, tiny needle teeth.

**Whiskers**: about 12 per side in 4 rows, long (up to ~1.2× head width), thin, white (dark roots allowed on dark coats),
gently curved forward, translucent tips; 2–3 eyebrow whiskers above each eye, a couple of cheek and chin whiskers.

**Paws**: round and fluffy, tufts between the toes, toe beans pink (ginger/white/calico) or dark (black/tabby).

**Coats**: keep all 8 (SPEC §3.7), re-tuned to the new look. Sample ginger, brown-tabby, white and calico colours from the
references *with code* (crop regions → robust mean/percentiles in linear space), not by eye.

**Lighting and output**: soft natural light (big window key, sky fill, warm bounce), ambient occlusion and soft contact
shadows under the body and paws; consistent over white and dark pages; linear lighting, tone mapping, sRGB output,
premultiplied alpha (transparent canvas over the page).

**Quality levels**: page tiers high/medium/low (medium ≤ 4 ms GPU at a 384×240 css canvas, dpr 2, on this machine), plus a
`hero` level for screenshots and the popup preview that may be much heavier.

## 5. How the result is judged

1. **Reference-matched comparisons**: for each reference, render the kitten with the matching coat, pose, camera angle and
   a neutral backdrop of similar tone, and compose `reference | render` at the same height. Required set:
   (a) side view vs video/zoom-golden-kitten-side-walk.png, (b) 3/4 front walking toward the camera vs
   user/ginger-walking-toward.png, (c) looking up vs user/brown-tabby-looking-up.png, (d) sitting vs
   online/commons-7wk-1.png, (e) face close-up vs the user photos.
2. **Silhouette test**: black clay silhouettes vs the references from the same angle — proportions must match.
3. **Close-up test**: the face at ~1200 px tall holds up (eyes, nose, whiskers, ear interiors, fur detail).
4. **Page test**: the kitten at real page size (384×240 css, medium quality) over a white article page and a dark page.
5. **The bar**: at thumbnail size a viewer should hesitate over which image is the photo; up close it should look like a
   high-end film/game creature, never like a toy, plush or cartoon.

## 6. Constraints (unchanged)

Zero third-party code or assets; WebGL2; classic scripts on globalThis.MochiKitten; no network; no git commits; keep the
MK.KittenView contract (SPEC §3.2); keep the skeleton's bone names, hierarchy and axis/sign conventions (the anatomy
phase may move landmarks and radii, and must keep tools/unit-foundation.mjs passing).
