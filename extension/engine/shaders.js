// engine/shaders.js — GLSL ES 3.00 sources for the kitten renderer (owner: [model]).
//
// Uniform blocks (std140), bound by renderer.js:
//   Frame (binding 0): camera, lights, global params      Bones (binding 1): 43 dual quaternions (2 vec4 each)
//   Coat  (binding 2): 16 vec4 written by MK.Coats (see kitten/coats.js for the order)
// Programs: body (opaque base pass of the furry skin), shell (instanced fur shells), eye, parts (tongue/teeth),
// whisker (screen-space ribbons), ground (soft contact + capsule shadows). All fragment outputs are
// premultiplied-alpha sRGB; lighting happens in linear space.
(function (MK) {
  'use strict';

  const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
`;

  const BLOCKS = `
layout(std140) uniform Frame {
  mat4 uViewProj;
  vec4 uCamPos;     // xyz camera position (cm), w exposure
  vec4 uKeyDir;     // xyz unit vector toward the key light, w intensity
  vec4 uKeyCol;
  vec4 uRimDir;     // xyz toward the rim/back light, w intensity
  vec4 uRimCol;
  vec4 uSky;        // hemisphere ambient (sky)
  vec4 uGroundCol;  // hemisphere ambient (ground bounce)
  vec4 uParams;     // x furPuff, y shell count, z ground y, w time
  vec4 uParams2;    // x pupil, y whiskers, z debug mode, w fur-length scale
  vec4 uViewport;   // x width px, y height px, z dpr, w projection[1][1]
  vec4 uLids;       // lid rotations (rad about X): upperL, lowerL, upperR, lowerR
  vec4 uOcc[4];     // [push-r3 body] world occluder spheres (xyz centre, w radius): head, chest, mid torso, pelvis
};
// [push-r3 body] analytic occlusion by the big volumes: the head over the throat/chest, the torso over the belly and the
// inner legs (sky AO, x) and their soft key-light shadow (y); a point inside a volume's own coat is skipped. Plus a soft
// contact darkening near the ground.
vec2 volOcc(vec3 p, vec3 n) {
  float ao = 1.0, sh = 1.0;
  for (int i = 0; i < 4; i++) {
    vec3 d = uOcc[i].xyz - p;
    float r = max(length(d), 1e-3), R = uOcc[i].w;
    float w = smoothstep(R * 1.12, R * 1.45, r);
    ao *= 1.0 - w * min(R * R / (r * r), 1.0) * smoothstep(-0.25, 0.75, dot(n, d / r)) * 0.95;   // [push-r9 body] .85 -> .95: deeper shade under the head / between the legs
    float t = dot(d, uKeyDir.xyz);
    if (t > 0.0) sh *= 1.0 - w * (1.0 - smoothstep(R * 0.5, R * 1.2, length(d - uKeyDir.xyz * t))) * 0.85;   // [push-r9 body] .75 -> .85
  }
  ao *= mix(0.62, 1.0, smoothstep(0.0, 1.8, p.y - uParams.z));
  return vec2(ao, sh);
}
`;

  const BONES = `
layout(std140) uniform Bones { vec4 uDQ[86]; };
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 dqPoint(vec4 r, vec4 d, vec3 p) {
  vec3 t = 2.0 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz));
  return qrot(r, p) + t;
}
void skinDQ(uvec4 j, vec4 w, out vec4 r, out vec4 d) {
  vec4 r0 = uDQ[j.x * 2u], d0 = uDQ[j.x * 2u + 1u];
  vec4 r1 = uDQ[j.y * 2u], d1 = uDQ[j.y * 2u + 1u];
  vec4 r2 = uDQ[j.z * 2u], d2 = uDQ[j.z * 2u + 1u];
  vec4 r3 = uDQ[j.w * 2u], d3 = uDQ[j.w * 2u + 1u];
  float w1 = dot(r0, r1) < 0.0 ? -w.y : w.y;
  float w2 = dot(r0, r2) < 0.0 ? -w.z : w.z;
  float w3 = dot(r0, r3) < 0.0 ? -w.w : w.w;
  r = r0 * w.x + r1 * w1 + r2 * w2 + r3 * w3;
  d = d0 * w.x + d1 * w1 + d2 * w2 + d3 * w3;
  float l = length(r);
  r /= l; d /= l;
}
// [push-r2 anatomy] PATTERN SPACE: every procedural coat mask / landmark in this file is authored in the round-1 bind
// space. patP maps a current bind point there (skeleton landmarks.pattern, injected as PM_* defines): inverse head
// similarity inside the head, and the undone leg drop / torso z-scale / shorter, lower tail on the body.
// [push-r5 anatomy] the round-5 lower face (lower nose, higher pads / mouth / chin) -> its round-4 place, so the masks
// below (authored for round 4) follow the moved features. JS twin: tools/build-mesh.mjs faceUnwarp().
const float F5_YN[6] = PM5_YN;
const float F5_YO[6] = PM5_YO;
vec3 faceUnwarp(vec3 p0) {
  vec3 q = (p0 - PM_HO) / PM_S;
  if (q.y > F5_YN[0] || q.y < F5_YN[5]) return p0;
  float w = (1.0 - smoothstep(PM5_W.x, PM5_W.y, abs(q.x))) * smoothstep(PM5_W.z, PM5_W.w, q.z);
  if (w <= 0.0) return p0;
  float yo = q.y;
  for (int i = 0; i < 5; i++) {
    if (q.y <= F5_YN[i] && q.y >= F5_YN[i + 1]) yo = mix(F5_YO[i], F5_YO[i + 1], (q.y - F5_YN[i]) / (F5_YN[i + 1] - F5_YN[i]));
  }
  q.z += w * PM5_DZ.x * smoothstep(PM5_DZ.y, PM5_DZ.z, q.y) * (1.0 - PM5_DZ2.y * smoothstep(PM5_DZ.z, PM5_DZ2.x, q.y));
  q.y = mix(q.y, yo, w);
  return PM_HO + q * PM_S;
}
vec3 patP(vec3 p0) {
  p0 = faceUnwarp(p0);
  // [push-r3 anatomy] round 3 -> round 2 on the body first (shorter legs / torso / tail; skeleton pattern.r3)
  vec3 p = p0;
  p.y = p0.y >= PM3_LEGTOP - PM3_DROP ? p0.y + PM3_DROP : (p0.y > 0.5 ? 0.5 + (p0.y - 0.5) * (PM3_LEGTOP - 0.5) / (PM3_LEGTOP - PM3_DROP - 0.5) : p0.y);
  p.z = p0.z < PM3_TAILZ ? PM3_TAILZ2 + (p0.z - PM3_TAILZ) * PM3_TAILS : PM3_ZC + (p0.z - PM3_ZC) / PM3_ZS;
  vec3 b = p;
  float tz = p.z - PM_TAILZ;
  if (tz < 0.0) {
    float s = -tz;
    b.z = PM_TAILZO + tz * PM_TAILS;
    b.y += 0.1316 * s + 0.0303 * s * s - 0.1304 * PM_TAILS * s;   // the round-2 tail droops more
  } else {
    b.z = PM_ZC + (p.z - PM_ZC) / PM_ZS;
  }
  b.y = b.y >= PM_LEGTOP ? b.y + PM_DROP : (b.y > 0.5 ? 0.5 + (b.y - 0.5) * (PM_LEGTOP + PM_DROP - 0.5) / (PM_LEGTOP - 0.5) : b.y);
  vec3 hq = (p0 - PM_HO - PM_S * vec3(0.0, -0.1, -0.85)) / (PM_S * vec3(2.5, 2.3, 2.4));
  float wH = 1.0 - smoothstep(0.85, 1.1, length(hq));
  return mix(b, PM_HOO + (p0 - PM_HO) / PM_S, wH);
}
`;

  const COAT = `
layout(std140) uniform Coat {
  vec4 cBase; vec4 cStripe; vec4 cLight; vec4 cPatchA; vec4 cPatchB; vec4 cPoint; vec4 cNose; vec4 cPad;
  vec4 cEar; vec4 cTip; vec4 cIrisIn; vec4 cIrisOut; vec4 cWhisker;
  vec4 cA;   // x stripes, y white-spot threshold, z calico patches, w siamese points
  vec4 cB;   // x agouti ticking, y dorsal stripe, z face marks, w gloss
  vec4 cC;   // x leg rings, y tail rings, z spot edge softness, w cream (not white) ventral
};
uniform sampler3D uNoise;
// [push-r5 face] lid-margin pigment: dark brown on dark coats, pinkish brown on light ones (photo: 47-110 sRGB, never black)
#define LID_MARGIN_COL mix(vec3(0.03, 0.022, 0.02), vec3(0.055, 0.033, 0.026),   /* [push-r11 face] light coats .085/.048/.036 -> darker: the photos' near-black rim */ smoothstep(0.06, 0.25, dot(cBase.rgb, vec3(0.3, 0.55, 0.15))))

// [push-r9 body] 0 at close-up .. 1 at page size (few px per cm); set by the caller before coatColor()
float gMinify = 0.0;
vec3 gRaw = vec3(0.0);   // [face] raw bind position of the shaded point (set by the caller): the mouth is drawn in it, not in pattern space
// [push-r10 body] brown-tabby saddle weight from the last coatColor() call (strand tips use it)
float gSad = 0.0;
float band(float ph, float duty, float soft) {
  float d = abs(fract(ph) - 0.5) * 2.0;            // 0 at a band centre, 1 half-way between bands
  return 1.0 - smoothstep(duty - soft, duty + soft, d);
}

// [look-B] white muzzle (whisker pads + lip band + chin + a faint bridge blaze) in bind space of the new head
// [push-r6 face] top / front of the lower lip in pattern space (probed: y 6.2-6.31, z 5.7-6.9 at |x| < 0.45)
#define LIPDK(p) max(ellM(vec3(abs((p).x), (p).y, (p).z), vec3(0.0, 6.22, 6.65), vec3(0.62, 0.115, 0.72)), ellM(vec3(abs((p).x), (p).y, (p).z), vec3(0.0, 6.4, 4.7), vec3(0.66, 0.13, 0.9)))   // + the lip margin by the cut (pattern z ~4-5.3)
#define SMILE 0.0
#define NOSE_SC 1.25
#define NOSE_RIM 0.1
#define NOSE_HOLE 0.35
#define BRIDGE_PINK 1.0
#define LIP_PINK 0.3
#define NOSE_GROOVE 0.0
#define NOSE_LOWDK 0.97
#define BRIDGE_H 0.7
#define NOSE_RELIEF 0.0
#define NOSE_SL 0.45
#define NOSE_B0 0.12
#define MOUTH_Y 1.0
#define MOUTH_NB -1.12
#define MOUTH_ZB 0.9     // depth window behind the nose front
#define MOUTH_GAP 0.14
#define MOUTH_W 0.34
#define MOUTH_D 0.13
#define MOUTH_T 0.03
#define MOUTH_COL vec3(0.45,0.13,0.12)
#define NOSTRIL_C vec2(0.16,0.03)
#define EYE_RING 0.6
#define EAR_TINT 0.55
#define FH_K 0.5
#define FH_TOP 9.2
#define FH_WASH 0.5
#define FH_SOFT 1.6
#define FH_FADE 0.5
#define MOUTH_PINK 0.6
#define MOUTH_PINK_C vec3(0.0,6.72,7.35)
#define MOUTH_PINK_R vec3(0.42,0.42,0.85)
#define SMILE_K 7.5
#define SMILE_Y 6.42
#define SMILE_C 0.2
#define SMILE_W 0.42
#define SMILE_DBG 0.0
#define MUZZLE_W 0.6
#define SMILE_T 0.035
#define SMILE_COL vec3(0.22, 0.12, 0.11)
#define SMILE_PH 0.0
#define SMILE_PHTOP 6.9
#define LIPDK_MUL 0.0
#define CHIN_DIFF 0.35
#define DARK_SHEEN vec3(0.056, 0.058, 0.064)   /* [push-r11 face] (0.05,0.046,0.042) -> cooler, a touch brighter: sky sheen carries the planes of a black face */   // [push-r8 face] shadow-side sheen on near-black fur
#define CHIN_AO 0.9
float ellM(vec3 p, vec3 c, vec3 r) { vec3 q = (p - c) / r; return 1.0 - smoothstep(0.55, 1.0, dot(q, q)); }
// [push-r8 face] the small pale chin under the pads: soft bounce from the chest fills its ambient shade (AO only, no diffuse
// lift: a lit chin pad was r7's mistake)
float chinLift(vec3 p) { vec3 q = (vec3(abs(p.x), p.y, p.z) - vec3(0.0, 6.15, 6.0)) / vec3(0.8, 0.55, 0.75); return (1.0 - smoothstep(0.1, 1.4, dot(q, q))) * smoothstep(0.8, 0.15, abs(p.x)) * smoothstep(6.5, 6.2, p.y); }
float muzzleMask(vec3 p) {
  vec3 a = vec3(abs(p.x), p.y, p.z);
  // [push-r1 face] pads + lip + a small receding chin as ONE soft gradient (no separate white blobs)
  // [push-r2 face] softer pad edge (no stuck-on moustache), weaker chin and cheeks
  vec3 qp = (a - vec3(0.3, 6.8, 5.9)) / vec3(0.8, 0.62, 0.64);
  float m = 0.86 * (1.0 - smoothstep(0.12, 1.3, dot(qp, qp)));               // whisker pads + upper lip ([push-r3 face] 0.92 -> 0.86, fades over twice the radius)
  m = max(m, 0.82 * ellM(a, vec3(0.0, 6.4, 5.5), vec3(0.34, 0.26, 0.42)));   // [push-r10 face] 0.62 -> 0.82: a clean small white chin (was a grey-brown smudge)   // small chin, set back and up ([push-r3 face] smaller, 0.72 -> 0.62)
  m = max(m, 0.86 * ellM(a, vec3(0.0, 6.58, 5.68), vec3(0.62, 0.3, 0.5)));   // [push-r10 face] 0.7 -> 0.86    // [push-r3 face] one continuous pale band from the pads into the chin (no dark gap)
  m = max(m, 0.8 * ellM(a, vec3(0.42, 6.4, 5.45), vec3(0.42, 0.32, 0.45)));  // mouth corners: pads flow into the chin
  m = max(m, 0.76 * ellM(a, vec3(0.0, 7.6, 6.25), vec3(0.4, 0.42, 0.7)));    // [refine] softer, shorter blaze above the nose only; [push-r6 repair] x r 0.3 -> 0.4: a soft wedge, not a painted stripe
  m = max(m, 0.55 * ellM(a, vec3(0.7, 7.38, 5.6), vec3(0.6, 0.42, 0.6)));   // pale cheeks below the eyes (blends into the pads)
  // [push-r4 face] the white starts right under the nose leather (philtrum and upper pads; the round-3 face sits at z ~7.3-7.7)
  // [push-r4 repair] wide soft falloff on these two (their narrow ellM edge drew a flat, crisp top line under the nose)
  vec3 q1 = (a - vec3(0.1, 6.94, 7.42)) / vec3(0.48, 0.3, 0.44), q2 = (a - vec3(0.42, 6.84, 7.3)) / vec3(0.6, 0.44, 0.57);
  m = max(m, 0.95 * (1.0 - smoothstep(0.15, 1.25, dot(q1, q1))));
  m = max(m, 0.9 * (1.0 - smoothstep(0.2, 1.3, dot(q2, q2))));
  m = max(m, 0.6 * ellM(a, vec3(0.0, 6.36, 6.5), vec3(0.8, 0.14, 1.0)));   // [push-r6 face] 0.9/0.22 -> 0.6/0.14: no separate pale lip band   // [push-r4 face] lip line under the pads: white, so pads and chin read as one muzzle
  // [push-r5 repair] the round-5 whisker pads (flatter, higher, just under the nose) land at pattern z ~7.1-7.3 after
  // faceUnwarp: only their lower edge was white (a thin lip line, tuxedo lost its mask). Cover the pad fronts again.
  vec3 q3 = (a - vec3(0.44, 6.94, 7.1)) / vec3(0.95, 0.55, 0.8);
  m = max(m, 0.98 * (1.0 - smoothstep(0.35, 1.25, dot(q3, q3))));
  // [push-r6 face] the round-6 pads (lower, rounder lobes) land at pattern y ~6.45-6.95, z ~7.6-7.8: their lower half had
  // no white at all (small, flat white pads). Cover the whole lobe, soft-edged, back to round 4's visual size.
  vec3 q4 = (a - vec3(0.36, 6.66, 7.62)) / vec3(0.88, 0.5, 0.62);
  m = max(m, 0.98 * (1.0 - smoothstep(0.3, 1.35, dot(q4, q4))));
  // the outer sides of the lobes (outside the faceUnwarp z-shift, pattern z ~6.0-6.6): round 4's muzzle white reached
  // round them to the cheeks; without it the white read as a narrow moustache under the nose
  vec3 q5 = (a - vec3(0.85, 6.8, 6.35)) / vec3(0.55, 0.5, 0.8);
  m = max(m, 0.92 * (1.0 - smoothstep(0.3, 1.35, dot(q5, q5))));
  // and up the sides of the nose leather toward the inner eye corners (round 4's white framed the nose)
  vec3 q6 = (a - vec3(0.45, 7.3, 7.15)) / vec3(0.38, 0.3, 0.6);
  m = max(m, 0.88 * (1.0 - smoothstep(0.3, 1.35, dot(q6, q6))));
  // right under and beside the nose leather (pattern y ~6.9-7.15, z ~7.5-7.8): the white meets the leather (the tuxedo
  // had a black wedge round the bottom of the nose, ginger a coat-coloured ring)
  vec3 q7 = (a - vec3(0.12, 7.02, 7.68)) / vec3(0.5, 0.26, 0.4);
  m = max(m, 0.98 * (1.0 - smoothstep(0.3, 1.3, dot(q7, q7))));
  // [push-r12 face] the alar side of the nose (between q6 and q7): the tuxedo showed a black wedge beside the nostril
  vec3 q8 = (a - vec3(0.34, 7.2, 7.5)) / vec3(0.3, 0.25, 0.35);
  m = max(m, 0.95 * (1.0 - smoothstep(0.3, 1.3, dot(q8, q8))));
  return m;
}
// [refine] chin -> throat -> chest bib (graft of variant A's chin-throat grading, extended down the chest)
float bibMask(vec3 p, vec4 nB) {
  vec3 a = vec3(abs(p.x) / max(cEar.a, 0.3), p.y, p.z);   // [push-r1 body] per-coat bib width
  float m = ellM(a, vec3(0.0, 5.75, 4.55), vec3(0.95, 0.9, 0.85));                 // throat under the chin
  m = max(m, ellM(a, vec3(0.0, 5.95, 4.95), vec3(0.7, 0.55, 0.6)));                 // joins the chin white to the throat
  m = max(m, ellM(a, vec3(0.0, 4.45, 3.7), vec3(1.25, 1.4, 1.0)));                 // chest between the forelegs
  return m * smoothstep(0.2, 0.55, m + (nB.g - 0.5) * 0.5);
}
// chin / lip fur is short on kittens: keeps the chin from reading as a beard lump
float chinShort(vec3 p) { return max(ellM(vec3(abs(p.x), p.y, p.z), vec3(0.0, 6.2, 5.75), vec3(0.85, 0.5, 0.8)), 0.8 * ellM(vec3(abs(p.x), p.y, p.z), vec3(0.0, 5.95, 5.0), vec3(0.8, 0.45, 0.7))); }

// [push-r1 face] the lip crease under the whisker pads: lit softly through the white fur (no grey moustache shadow)
// [push-r6 repair] the hollow under each eye and beside the nose bridge left by the slimmer round-6 cheeks/zygoma
float underEye(vec3 p) { vec3 e = p.x > 0.0 ? EYE_L : EYE_R; vec3 c = vec3(e.x * 0.8, e.y - 1.15 * EYE_RADIUS, e.z + 0.15 * EYE_RADIUS);
  vec3 q = (p - c) / (EYE_RADIUS * vec3(1.6, 1.0, 1.4)); return 1.0 - smoothstep(0.35, 1.0, dot(q, q)); }
float lipCrease(vec3 p) { return ellM(vec3(abs(p.x), p.y, p.z), vec3(0.0, 6.42, 5.62), vec3(0.8, 0.26, 0.55)); }
// Procedural coat in bind-pose space. p: bind position (cm), n: bind normal, spot/point: baked potentials,
// h: height along the hair (0 root .. 1 tip), sid: per-strand random.
vec3 coatColor(vec3 p, vec3 n, float spot, float point, float h, float sid, float ear) {
  vec4 nA = texture(uNoise, p * (1.0 / 15.0));
  vec4 nB = texture(uNoise, p * (1.0 / 4.6) + 0.37);
  float tail = smoothstep(-5.7, -6.7, p.z) * smoothstep(4.45, 5.25, p.y);
  float headR = smoothstep(2.45, 3.35, p.z) * smoothstep(6.75, 7.55, p.y);
  float leg = smoothstep(3.8, 3.0, p.y) * (1.0 - tail);
  // [push-r3 body] after the round-2/3 leg maps the y threshold only reaches the lower ~1 cm of the forelegs: also take the
  // baked limb potential (forearm / shin / paw part of 'point'), below the face
  leg = max(leg, smoothstep(0.15, 0.5, point) * smoothstep(5.2, 4.2, p.y) * (1.0 - tail));   // [push-r4 body] reach the elbow (bars were only on the lower forelegs)
  float torso = clamp(1.0 - tail - headR - leg, 0.0, 1.0);
  float warp = (nA.g - 0.5) * 1.9 + (nB.g - 0.5) * 0.6;

  // --- tabby markings
  // [refine] graft of variant A: softer bars, broken up and varied in strength by noise (no zebra-regular waves)
  float bars = band(p.z / 1.1 + warp * 0.8 + (nB.r - 0.5) * 0.45 + (7.05 - p.y) * 0.12, 0.44, mix(0.26, 0.17, step(0.5, cBase.a))) * smoothstep(0.66, 0.36, spot)
             * (0.7 + 0.3 * nB.b) * mix(0.6, 1.0, smoothstep(0.1, 0.55, nA.b + 0.2)) * (0.8 + 0.2 * smoothstep(0.3, 0.8, sid + h * 0.3));   // [push-r1 body] stronger floor
  float dorsal = smoothstep(0.85, 0.25, abs(p.x)) * smoothstep(0.2, 0.65, n.y) * cB.y;
  // [push-r2 body] break the bars into fragments (kitten stripes are broken and partly hidden by the fluff)
  float brk = texture(uNoise, p * (1.0 / 1.9) + 0.71).r;
  bars *= mix(0.58, 1.0, smoothstep(0.32, 0.62, brk + (nA.b - 0.5) * 0.3));   // [push-r4 body] floor 0.42 -> 0.58: readable bars
  // [push-r6 body] no body bars on the lower head (below headR's y edge the torso weight reached the cheeks and jaw: a z-band
  // sliced through the round head side drew a closed oval in front of the ear base in profile - the 'temple ring')
  float sTorso = max(bars, dorsal) * cPatchA.a * (1.0 - smoothstep(2.5, 3.4, p.z) * smoothstep(5.9, 6.8, p.y));
  float outer = 0.55 + 0.45 * smoothstep(-0.3, 0.5, n.x * sign(p.x));
  float sLeg = band(p.y / 0.75 + warp * 0.35, 0.36, 0.16) * mix(0.7, 1.0, smoothstep(0.3, 0.6, brk)) * cC.x * outer * mix(1.0, smoothstep(0.85, 0.55, spot), cPad.a);
  float sTail = max(band(p.z / 1.1 + warp * 0.25, 0.42, 0.15), smoothstep(-12.5, -13.3, p.z)) * cC.y * 0.6;   // [push-r1 body] rings match the body bars
  // [push-r11 body] the head marks are evaluated only where headR > 0 (strand VS calls coatColor per vertex: body hairs skip them)
  float sHead = 0.0;
  if (headR > 0.0) {
  float fore = smoothstep(8.53, 8.9, p.y) * smoothstep(4.59, 5.41, p.z);
  float bold = max(cB.z - 1.0, 0.0);   // [push-r3 body] faceMarks > 1: broader, bolder head bars (brown tabby reference)
  // [push-r2 face] soft 'M': the outer lines fan out toward the ear bases, wide soft edges, lower contrast (no painted pinstripes)
  // [push-r5 face] only the centre line and ONE fanning pair (the periodic band drew a 5-7 bar 'barcode'), broken hair by hair
  // [push-r8 face] near-parallel lines (the 0.25 + 0.9|x| fan made them meet between the brows: a frowning V); the centre line
  // stops ~1.5 mm higher above the bridge (fore 8.43 -> 8.53); r6 strength and width kept, broken along their length by brk
  float mPh = abs(p.x) / 0.34 + 0.5 - (p.y - 8.61) * (0.07 + 0.25 * abs(p.x)) + (nB.g - 0.5) * 0.6;
  // [push-r8 repair] the centre line uses a SIGNED phase (its noise shift folded through |x| split it into two edges that
  // rejoined: an almond loop / 'third eye' at page size); one tapered stroke that wanders a little sideways
  float mPhC = p.x / 0.34 + 0.5 + (nB.g - 0.5) * 0.35;
  float mDuty = 0.3 + 0.12 * (nB.b - 0.5) + 0.2 * bold + 0.1 * gMinify;   // [push-r12 body] .34 -> .3: thinner lines (the pair read as racing stripes)
  float mSoft = (0.24 - 0.1 * min(bold, 1.0) * (1.0 - gMinify) + 0.12 * gMinify) * FH_SOFT;   // [push-r12 body] bold (brown tabby): crisper lines at hero
  // [push-r13 face] ginger / non-bold: a soft M, not three racing stripes - the centre line 30 % fainter, the inner pair fades out
  // before it reaches the inner canthi and hands over to a brow arc over each eye (mArc below)
  float mCenK = bold > 0.0 ? 1.0 : 0.7;
  if (bold <= 0.0) mPh -= smoothstep(8.85, 9.75, p.y) * 0.55;   // the pair fans out toward the ear bases above the brows (M arms, not parallel bars)
  float mPairK = bold > 0.0 ? 1.0 : mix(0.3, 1.0, smoothstep(8.7, 9.05, p.y));
  float mBand = max(band(mPhC, mDuty, mSoft) * (1.0 - smoothstep(0.45, 0.7, abs(mPhC - 0.5))) * mCenK, band(mPh, mDuty, mSoft) * smoothstep(0.85, 1.05, mPh) * mix(0.8, 1.0, smoothstep(0.3, 0.6, nB.r)) * mPairK);   // [push-r11 body] .55-.9 -> .8-1 (r9 definition)   // [push-r10 body] outer pair fainter, broken
  float mLines = FH_K * (1.0 - smoothstep(FH_TOP - 0.25, FH_TOP + FH_FADE, p.y)) * mix(1.0, 0.35, smoothstep(FH_TOP - 0.25, FH_TOP + FH_FADE, p.y) * step(0.001, FH_FADE)) * mBand * fore * smoothstep(1.15, 0.5, abs(p.x)) * smoothstep(0.25, 0.55, nB.a + 0.2) * 0.95   // [push-r9 face] back to the r6 strength .78 -> .95 (r8 forehead read washed out); [push-r8 repair] .95 -> .78: the parallel bars read bold and hard at page size (judges: softer forehead = gentler)
               * mix(smoothstep(2.15, 1.8, mPh), 0.42 * smoothstep(2.6, 2.3, mPh) * smoothstep(0.35, 0.6, nB.r), smoothstep(1.55, 1.85, mPh)) * mix(0.75, 1.3, smoothstep(0.2, 0.65, sid)) * mix(0.88, 1.2, smoothstep(0.3, 0.62, brk));   // [push-r12 body] + a fainter, broken second pair (density, not boldness)   // [push-r9 face] less broken (.8 -> .88)
  // [push-r6 body] crown lines only over the top of the head: the lateral ones (constant-x bands) wrapped round the side of the
  // head as a closed oval in front of the ear base in profile (the 'temple ring'); fade them by the side normal and |x|
  float crown = band(p.x / mix(0.38, 0.3, min(bold, 1.0)) + 0.5 + warp * 0.12, 0.24 + 0.12 * bold, 0.09 + 0.04 * bold) * smoothstep(8.91, 9.51, p.y) * smoothstep(5.19, 4.44, p.z)   // [push-r11 body] bold: narrower, denser crown lines (ref: many thin black lines)   // [push-r11 repair] comment moved after the expression (it swallowed the crown limits -> nose-bridge streak)
              * smoothstep(0.25, 0.6, n.y) * smoothstep(1.45, 0.95, abs(p.x));
  float nape = band(p.x / 0.41 + 0.5 + warp * 0.1, 0.32, 0.1) * smoothstep(0.1, 0.6, n.y) * smoothstep(1.6, 1.0, abs(p.x)) * smoothstep(3.69, 2.94, p.z) * (1.0 - tail);
  // [push-r4 face] ONE cheek line from the outer eye corner back and slightly down (the periodic band drew several parallel
  // lines under and beside the round-3/4 eyes). Parametrised by azimuth round the head so it follows the cheek's curve.
  float cphi = atan(abs(p.x), p.z - 3.4);
  float cyc = 8.44 - (cphi - 0.7) * 1.25 + warp * 0.05;   // runs back AND down across the cheek (a level line read as a spectacle arm)
  float cde = distance(p, p.x > 0.0 ? EYE_L : EYE_R);
  // [push-r5 anatomy] shorter (ends 1.22 -> 1.06 rad): in profile its back end curled up under the ear base and closed into
  // a ring (the 'temple whorl')
  float cheek = (1.0 - smoothstep(0.035 + 0.03 * bold, 0.09 + 0.05 * bold, abs(p.y - cyc))) * smoothstep(0.62, 0.74, cphi) * smoothstep(1.06, 0.86, cphi)
              * smoothstep(EYE_RADIUS + 0.1, EYE_RADIUS + 0.3, cde) * mix(0.35, 0.68, smoothstep(0.3, 0.7, nB.b));
  // [push-r11 body] ginger / non-bold tabbies: the canthus line a bit wider and stronger, plus a fainter second bar under it (photo cheek bars)
  if (bold <= 0.0 && cphi > 0.6 && headR > 0.0) {
    cheek = max(cheek * 1.25, (1.0 - smoothstep(0.03, 0.1, abs(p.y - cyc))) * smoothstep(0.6, 0.72, cphi) * smoothstep(1.06, 0.86, cphi) * smoothstep(EYE_RADIUS + 0.1, EYE_RADIUS + 0.3, cde) * 0.55);
    cheek = max(cheek, 0.5 * (1.0 - smoothstep(0.03, 0.11, abs(p.y - cyc + 0.4))) * smoothstep(0.7, 0.84, cphi) * smoothstep(1.2, 0.98, cphi) * mix(0.6, 1.0, smoothstep(0.3, 0.7, brk)));
  }
  if (bold <= 0.0) cheek = min(cheek * mix(1.75, 1.4, gMinify) * mix(0.72, 1.0, smoothstep(0.25, 0.7, nB.r)), 0.85);   // [push-r11 repair] x2.6 saturated the bars into hard charcoal marker strokes (silver) / a tired under-eye line in profile: x1.75, broken by noise, capped   // [push-r11 body] readable canthus line + cheek bar (photo); softer at page size
  if (bold <= 0.0) cheek *= mix(0.6, 1.3, smoothstep(0.05, 0.12, cStripe.r - cStripe.b));   // [push-r12 body] ginger: readable dark cheek bars (photo); silver: its two thin bars softer
  if (bold > 0.0) cheek = max(cheek, 0.55 * (1.0 - smoothstep(0.05, 0.14, abs(p.y - cyc + 0.42))) * smoothstep(0.8, 0.92, cphi) * smoothstep(1.25, 1.02, cphi));
  // [push-r13 face] the M's outer legs: a broken arc over each eye, strongest over the inner-upper lid, thinning out toward the
  // outer canthus where the cheek line takes over (ginger / non-bold only)
  float mArc = 0.0;
  if (bold <= 0.0) {
    vec3 aC = p.x > 0.0 ? EYE_L : EYE_R;
    float aq = atan(p.y - aC.y, abs(p.x) - abs(aC.x));   // 0 lateral, pi/2 over the eye, pi medial
    float ar = 1.0 - smoothstep(0.035, 0.1, abs(cde - (EYE_RADIUS + 0.34 + 0.05 * (nB.g - 0.5))));
    mArc = ar * smoothstep(0.5, 1.1, aq) * smoothstep(2.35, 1.85, aq) * mix(0.8, 0.5, smoothstep(1.5, 2.2, aq))   // an arch peaking over the eye (a medially-strong stroke read as a frown)
        
         * mix(0.55, 1.0, smoothstep(0.3, 0.62, brk)) * smoothstep(0.25, 0.55, nB.a + 0.2) * 0.75
         * smoothstep(0.05, 0.12, cStripe.r - cStripe.b);   // [push-r13 repair] ginger only (silver: the half-strength arc read as a thin worried brow line)   // silver (grey stripes on pale ground): half, no drawn eyebrow
  }
  mLines *= smoothstep(EYE_RADIUS + 0.12, EYE_RADIUS + 0.42, cde);   // [push-r13 repair] the M's legs stop short of the eyes (the bold tabby's outer leg ran into the inner canthus: a frown stroke)
  sHead = min(1.0, 1.35 * max(max(max(mLines, mArc), crown * 0.8), max(cheek * 0.95, nape)) * cB.z * smoothstep(0.9, 0.6, spot) * (0.7 + 0.3 * nB.g));
  sHead *= mix(1.0, 0.55, gMinify * (1.0 - step(0.01, bold)) * fore);   // [push-r9 body] page size: the forehead lines read as soft deeper-orange bands, not drawn rust bars
  }
  float stripes = clamp(torso * sTorso + leg * sLeg + tail * sTail + headR * sHead, 0.0, 1.0) * cA.x * (1.0 - ear);
  // [push-r5 body] stripes made of hairs, not paint: per-strand strength (shells / skin pass sid 0.5 -> x1.0)
  // [push-r6 body] on the forehead and crown the stripe hairs spread wider (crisp dark hairs inside a line, pale hairs between)
  float shK = headR * smoothstep(8.2, 8.7, p.y) * (1.0 - ear);
  stripes = clamp(stripes * mix(mix(0.7, 0.45, shK), mix(1.3, 1.7, shK), sid == 0.5 ? 0.5 : fract(sid * 23.17 + 0.31)), 0.0, 1.0);

  vec3 base = cBase.rgb;
  // agouti ticking: banded hairs (dark root, light band, dark tip)
  float tick = smoothstep(0.42, 0.58, h) * smoothstep(0.93, 0.76, h);
  base = mix(base, cTip.rgb, tick * cB.x * 0.75);
  base = mix(base, cStripe.rgb, smoothstep(0.86, 1.0, h) * cB.x * 0.45);
  base *= mix(1.0, 0.8 + 0.4 * nB.a, 0.35);                          // gentle large-scale variation
  // [look-B] countershading: deeper, more saturated colour on the crown, nape and back; paler cheeks and flanks
  float topSide = smoothstep(-0.1, 0.85, n.y) * (0.6 + 0.4 * smoothstep(7.6, 9.6, p.y) * headR + 0.4 * torso);
  vec3 deep = mix(base * 0.72, base * base / max(dot(base, vec3(0.333)), 0.02) * 0.78, 0.4);   // [push-r1 body] mostly darker, a little richer
  base = mix(base, deep, clamp(topSide * cB.y * 0.45, 0.0, 1.0));
  // [push-r10 body] saturated (ginger) head bars: a deeper warm orange, not rust-red (read as painted red lines at page size)
  float hsK = headR * smoothstep(0.05, 0.12, cStripe.r - cStripe.b) * (1.0 - ear) * mix(0.22, 0.75, gMinify);   // [push-r11 body] hero/near .55 -> .22: r9's defined bars, a touch warmer than rust; page size unchanged
  vec3 col = mix(base, mix(cStripe.rgb, cBase.rgb * vec3(0.56, 0.42, 0.32), hsK), stripes);
  // [push-r3 body] dark agouti saddle (brown tabby reference: near-black back and flanks with grey ticking, paler head)
  gSad = 0.0;
  if (cBase.a > 0.0) {
    float sad = (torso * smoothstep(5.7, 4.6, p.z) + tail * 0.85 + leg * 0.55 * smoothstep(1.6, 3.4, p.y)) * smoothstep(-0.85, 0.05, n.y) * (0.9 + 0.2 * nA.b);
    vec3 sadCol = mix(cStripe.rgb * 1.3, cTip.rgb * 0.5, (0.035 + 0.08 * tick * cB.x) * mix(1.0, 0.6, smoothstep(0.2, 0.8, n.y)));   // [push-r10 body] .4+.4 -> .2+.3 (linear: the ticked mix read mid taupe; reference back is near-black)   // [push-r9 body] flanks: more ticked agouti between the bars (bars need a lighter ground to read)   // [push-r9 body] 1.7/.32 -> 1.3/.36, mix .85 -> .95: lit, the saddle read mid grey-brown (reference: near-black back with ticking)
    col = mix(col, sadCol, clamp(sad, 0.0, 1.0) * cBase.a * 0.95);
    gSad = clamp(sad, 0.0, 1.0) * min(cBase.a, 1.0);
    // [push-r5 body] the saddle painted over the torso bars (plain flanks): lighter ticked agouti, then the bars again on top
    float bodyBars = clamp(torso * sTorso + leg * sLeg + tail * sTail, 0.0, 1.0) * cA.x;
    col = mix(col, cStripe.rgb * 0.5, smoothstep(0.15, 0.55, bodyBars) * clamp(sad, 0.0, 1.0) * 0.97 * cBase.a);   // [push-r9 body] darker bar cores, ticked ground between them (the soft wide bars covered the whole flank)
  }
  // [look-B] tabby forehead cap: the front of the crown between the ears is a darker, warmer patch
  // [push-r5 body] wider lateral falloff, weaker and noise-broken (its hard edge split the brown-tabby head in two halves in 3/4)
  float cap = smoothstep(8.7, 9.35, p.y) * smoothstep(-0.3, 0.5, n.z + 0.4 * n.y) * smoothstep(1.9 + 0.3 * (nB.r - 0.5), 0.7, abs(p.x)) * headR * cB.z;
  col = mix(col, cStripe.rgb, cap * mix(0.75, 0.5, step(1.2, cB.z)) * (0.45 + 0.55 * nB.g) * (1.0 - ear));

  // [push-r2 body] brown tabby: rufous-ochre around the nose leather, along the bridge and under the eyes
  if (cB.x > 0.75 && headR > 0.0) {   // [push-r11 body] face-only work skipped off the head
    vec3 aq = vec3(abs(p.x), p.y, p.z);
    // [push-r3 body] the round-3 face sits ~0.6 cm further forward in pattern space: ochre only along the nose bridge and a
    // thin band under the eyes (the old pad-side ellipsoid made two orange smudges beside the nose), desaturated
    aq -= vec3(0.0, -0.25, 0.6);
    float ruf = ellM(aq, vec3(0.0, 7.9, 6.05), vec3(0.2, 0.42, 0.45));
    ruf = max(ruf, 0.6 * ellM(aq, vec3(0.85, 8.0, 5.6), vec3(0.55, 0.2, 0.5)));
    col = mix(col, cTip.rgb * vec3(1.12, 0.86, 0.62), ruf * (1.0 - 0.6 * stripes) * 0.3 * (0.8 + 0.4 * nB.g));
    // [push-r4 body] warm tan agouti round the eyes and over the muzzle (the face read cool grey next to the photo)
    float tan = ellM(vec3(abs(p.x), p.y, p.z), vec3(0.75, 7.75, 6.2), vec3(1.25, 0.95, 1.0)) * headR;
    col = mix(col, col * vec3(1.22, 1.04, 0.84) + vec3(0.025, 0.012, 0.0), tan * (1.0 - 0.7 * stripes) * 0.55);
  }
  // [push-r5 body] ginger face value map (reference ginger kittens): a pale cream blaze up the bridge between the eyes, pale
  // inner eye corners and under-eye / pad zone, richer rufous on the outer cheek and the crown. Gives the face its coarse
  // light/dark structure (the cheeks and forehead read as one flat orange field) by lightening the centre, not darkening lines.
  if (cC.w > 0.5 && cB.x < 0.3 && cA.z == 0.0 && cA.w == 0.0) {
    vec3 a3 = vec3(abs(p.x), p.y, p.z);
    float brkF = 0.75 + 0.5 * nB.g;
    if (headR > 0.0) {   // [push-r11 body] face value map only on the head
    vec3 qb = (a3 - vec3(0.0, 8.0, 6.1)) / vec3(0.26, 0.75, 1.0), qc = (a3 - vec3(0.5, 8.12, 5.95)) / vec3(0.26, 0.28, 0.7);
    float blaze = (1.0 - smoothstep(0.15, 1.3, dot(qb, qb))) * smoothstep(8.95, 8.4, p.y);   // wide soft falloff (no painted edge)
    blaze = max(blaze, 0.6 * (1.0 - smoothstep(0.15, 1.3, dot(qc, qc))));                      // inner eye corners
    vec3 qu = (a3 - vec3(0.95, 7.62, 5.75)) / vec3(0.62, 0.32, 0.75);
    float under = 1.0 - smoothstep(0.2, 1.3, dot(qu, qu));                                       // under the eye, into the pads
    float pale = clamp(max(blaze * 0.66, under * 0.36) * brkF, 0.0, 0.75) * headR;
    col = mix(col, mix(col, cLight.rgb * vec3(1.02, 0.99, 0.94), 0.85), pale * (1.0 - 0.6 * stripes));
    float ruf = max(ellM(a3, vec3(2.2, 7.75, 4.6), vec3(1.0, 1.05, 1.5)), 0.8 * smoothstep(9.0, 9.7, p.y) * smoothstep(5.3, 4.4, p.z)) * headR * (1.0 - ear);
    col = mix(col, col * vec3(0.9, 0.76, 0.66), ruf * 0.55 * brkF);
    }
    // [push-r6 body] forehead (ginger photos): pale cream ground between crisp, deeper rufous lines - the forehead read as one
    // mid-orange field (photo p10/p90 there: ~(89,47,28) / (208,178,146); render ~(149,90,58) / (198,143,105))
    // [push-r6 body] ginger body bars a step less saturated (the head lines keep their rufous)
    float gBars = clamp(torso * sTorso + leg * sLeg + tail * sTail, 0.0, 1.0) * cA.x * (1.0 - ear);
    col = mix(col, mix(vec3(dot(col, vec3(0.3, 0.59, 0.11))), col, 0.72) * 1.05, gBars * 0.7);
    if (headR > 0.0) {
    float fz = smoothstep(8.3, 8.85, p.y) * smoothstep(4.2, 5.0, p.z) * smoothstep(1.7, 0.9, a3.x) * headR * (1.0 - ear);
    col = mix(col, min(col * vec3(1.3, 1.27, 1.17) + vec3(0.02, 0.015, 0.005), vec3(1.0)), fz * (1.0 - smoothstep(0.12, 0.5, stripes)) * (0.4 + 0.45 * nB.b));   // warm, same-hue lift (a cream mix read as a dusty pale cap at page size)
    col = mix(col, cStripe.rgb * vec3(1.05, 0.92, 0.85), fz * smoothstep(0.2, 0.7, stripes) * 0.8);
    }
  }
  // calico: orange / black patches over the white spotting
  if (cA.z > 0.0) {
    // [push-r4 body] large irregular patches: a low-frequency field stretched along the body and domain-warped, with
    // ragged edges from the finer noise (the isotropic field made round polka dots)
    vec3 pq = p * vec3(1.0 / 19.0, 1.0 / 17.0, 1.0 / 30.0) + vec3(warp * 0.035, 0.0, (nB.r - 0.5) * 0.08) + vec3(0.41, 0.27, 0.62);
    float pa = mix(nA.r, texture(uNoise, pq).r, 0.6) + (nB.g - 0.5) * 0.3 - 0.01;
    vec3 patchCol = mix(cPatchB.rgb, cPatchA.rgb, smoothstep(0.46, 0.54, pa));
    float orange = smoothstep(0.46, 0.54, pa);
    patchCol = mix(patchCol, cStripe.rgb, stripes * orange);
    col = mix(col, patchCol, cA.z);
  }
  // siamese: darker points on the cool extremities, faint body shading
  if (cA.w > 0.0) {
    // [refine] graft of variant A: the mask (muzzle, whisker pads, around the eyes; nose tip ~ (0, 7.43, 6.65)) plus dark ears
    // [push-r5 repair] a little stronger round the eyes, plus a muzzle term on the round-5 pads (pattern z ~7.1-7.3)
    float mask = smoothstep(2.4, 1.1, length((p - vec3(0.0, 7.75, 6.0)) * vec3(0.85, 1.0, 1.0)) + (nB.g - 0.5) * 0.3);
    mask = max(mask, smoothstep(1.25, 0.55, length((p - vec3(0.0, 7.05, 7.05)) * vec3(0.8, 1.0, 1.0)) + (nB.g - 0.5) * 0.2));
    float pt = max(smoothstep(0.3, 0.95, point + (nB.r - 0.5) * 0.16), max(mask, ear)) * 0.92;
    vec3 body = cBase.rgb * (1.0 - 0.16 * smoothstep(0.2, 0.9, n.y) * torso);
    col = mix(body, cPoint.rgb, pt * cA.w);
  }
  // white spotting (or cream ventral on tabbies)
  float spotN = spot + (nB.r - 0.5) * 0.16 + (nA.a - 0.5) * 0.12;
  float mzW = muzzleMask(p) * mix(1.0, MUZZLE_W, smoothstep(0.72, 0.78, cA.y));   // [face T2] softer cream muzzle, except on coats with white spotting (tuxedo, calico keep their white pads)
  // [push-r4 repair] per-strand jitter across the muzzle edge: white roots and coat-coloured strands interleave there
  // (a common threshold drew one clean line, a pasted-on moustache)
  float mzEdge = smoothstep(0.1, 0.5, mzW) * (1.0 - smoothstep(0.75, 0.98, mzW)) * mix(0.22, 1.0, smoothstep(0.03, 0.07, dot(cBase.rgb, vec3(0.333))));   // [push-r8 face] 0.08-0.2 gate -> ~1/4 strength on near-black coats: the brown tabby (0.08) and tuxedo had no hairy edge (pasted-on patch)
  // [push-r10 face] tuxedo (dark coat with white spotting): a wider white muzzle, past the pads (a narrow white strip split by the lip line)
  float tuxK = (1.0 - smoothstep(0.03, 0.08, dot(cBase.rgb, vec3(0.333)))) * (1.0 - step(0.8, cA.y));
  spotN = max(spotN, mzW * (0.98 + (nB.b - 0.5) * 0.2) * (1.0 + 0.22 * tuxK * smoothstep(NOSE_Y0 + 0.05, NOSE_Y0 - 0.25, p.y)) + (sid - 0.5) * 0.42 * mzEdge + (nB.a - 0.5) * 0.2 * mzEdge);
  spotN = max(spotN, bibMask(p, nB) * (0.94 + (nB.r - 0.5) * 0.25));
  spotN = max(spotN, tuxK * 0.9 * ellM(vec3(abs(p.x), p.y, p.z), vec3(0.5, 6.45, 5.45), vec3(0.72, 0.42, 0.62)));
  spotN = max(spotN, tuxK * 0.92 * ellM(vec3(abs(p.x), p.y, p.z), vec3(0.0, 6.25, 6.6), vec3(0.7, 0.3, 0.9)));   // [push-r12 face] tuxedo: white across the lip line (black hairs drew a dark mouth line under the pads)   // [push-r10 face] tuxedo: white mouth corners join pads to chin (no dark crease)
  // [push-r5 body] calico: the white spotting always covers the nose surround and the whisker pads (small black / orange
  // patch islands beside the nose and on the lip read as dirt on the sweet white muzzle)
  if (cA.z > 0.0) {
    vec3 qz = (vec3(abs(p.x), p.y, p.z) - vec3(0.5, NOSE_Y0 - 0.02, NOSE_Z0 - 0.45)) / vec3(1.15, 0.85, 1.1);   // [push-r6 face] wider: joins the cheek white to the muzzle (no dark fleck beside the nose, no white island)
    spotN = max(spotN, (1.0 - smoothstep(0.35, 1.2, dot(qz, qz))) * 1.05);
  }
  float wSoft = cC.z + mix(0.0, 0.12, smoothstep(0.03, 0.07, dot(cBase.rgb, vec3(0.333)))) * smoothstep(0.2, 0.6, mzW);   // [push-r8 face] a feathered muzzle edge
  float white = smoothstep(cA.y - wSoft, cA.y + wSoft, spotN) * mix(1.0, cPad.a, leg);   // [push-r1 body] cream toes, not socks
  white *= 1.0 - cA.w;   // [push-r5 repair] colourpoint coats have no white spotting: the (widened) muzzle white had bleached the siamese mask
  // cream ventral (tabbies): a wide soft lightening that fades the white areas into the coat (fuzzy edges)
  col = mix(col, mix(col, cLight.rgb, 0.7), smoothstep(cA.y - 0.32, cA.y - 0.02, spotN) * 0.55 * cC.w * (1.0 - stripes * 0.5) * mix(1.0, cPad.a, leg));
  // [push-r9 body] ginger: belly and the underside of the body / inner legs pale toward cream (side view read one ruddy value
  // from back to belly; the reference golden kitten is cream underneath)
  if (cC.w > 0.5 && cB.x < 0.3 && cA.z == 0.0 && cA.w == 0.0)
  {
    col = mix(col, mix(col, mix(cLight.rgb * vec3(1.0, 0.95, 0.85), cBase.rgb, 0.3), 0.6), smoothstep(0.2, -0.6, n.y) * clamp(torso + 0.55 * leg, 0.0, 1.0) * (1.0 - tail) * 0.66 * (1.0 - gMinify) * (1.0 - 0.4 * stripes));   // [push-r11 body] 0/-.7 -> .2/-.6: the cream reaches the lower flank (side view read one ruddy value)
    // [push-r11 body] lower legs and the front of the forearms pale toward cream (reference golden kitten: pale legs, soft bars)
    if (leg > 0.0 && p.y < 3.2) col = mix(col, mix(col, mix(cLight.rgb * vec3(1.0, 0.94, 0.82), cBase.rgb, 0.4), 0.5), leg * smoothstep(3.2, 1.6, p.y) * (1.0 - tail) * (1.0 - 0.3 * gMinify) * (1.0 - 0.5 * stripes));
  }   // [push-r10 body] a warm cream (cool cLight read grey), higher up the flank (-.15 -> 0), legs .3 -> .55
  // [push-r3 face] ginger/tabby whisker pads: cream, a step paler than the cheeks, fading into them (the baked white spot
  // made a stuck-on white block); located from the nose landmarks since the round-3 face moved forward
  float padZ = ellM(vec3(abs(p.x), p.y, p.z), vec3(0.32, NOSE_Y0 - 0.42, NOSE_Z0 - 0.25), vec3(0.75, 0.55, 0.7));
  col = mix(col, cLight.rgb, white * (1.0 - 0.35 * padZ * cC.w));   // [push-r3 face] tabby/ginger pads: cream, a step paler than the cheeks (not a stuck-on white block)
  col = mix(col, mix(cLight.rgb, cBase.rgb, 0.42), white * max(mzW, padZ) * 0.5);
  // [push-r4 repair] a wide pale gradient round the muzzle on cream-ventral coats: the photo's white muzzle fades through
  // pale cream cheeks and bridge into the coat (the hard orange|white step read as a pasted-on cotton moustache)
  {
    vec3 qh = (vec3(abs(p.x), p.y, p.z) - vec3(0.4, 7.0, NOSE_Z0 - 0.15)) / vec3(1.35, 1.0, 1.05);
    float halo = (1.0 - smoothstep(0.2, 1.6, dot(qh, qh))) * (1.0 - white) * (0.75 + 0.5 * (sid - 0.5));
    col = mix(col, mix(col, cLight.rgb, 0.6), halo * 0.8 * cC.w * (1.0 - 0.5 * stripes) * smoothstep(0.03, 0.2, dot(cBase.rgb, vec3(0.333))));   /* [push-r8 face] 0.08 -> 0.03: a faint cream halo on the brown tabby too */   // not on dark coats (a grey smudge on black fur)
  }   // [push-r2 face] muzzle white is a soft cream, not paper white ([push-r3 face] warmer on coats without white spotting: pads only a little paler than the cheeks)
  // lighter hair tips (sun-bleached / warm undertone in dark coats), per-strand variation
  col = mix(col, cTip.rgb * (0.65 + 0.35 * col / max(cBase.rgb, vec3(0.02))), smoothstep(0.55, 1.0, h) * cTip.a * (1.0 - white) * (1.0 - stripes * 0.7) * (cB.x > 0.0 ? 0.0 : 1.0));
  col *= 0.86 + 0.28 * sid;
  // [push-r4 face] the small receding chin sits in the shade of the pads (no second lit white pillow under the moustache)
  // [push-r8 face] 0.52 over (0.8,0.45,0.65) -> 0.2 over (0.5,0.25,0.4): only the crease right under the pads (the broad 52 % shade
  // read as a grey, pushed-out lower lip: a pout). The chin is not lit (no pale pillow), it just keeps its own colour.
  col *= 1.0 - 0.2 * LIPDK_MUL * ellM(vec3(abs(p.x), p.y, p.z), vec3(0.0, 6.15, 6.05), vec3(0.5, 0.25, 0.4));
  // the chin sits back in the shade of the whisker pads (keeps the muzzle from reading as a white grin)
  // [push-r6 face] the lower lip's short hairs are darker than the pads (the lit pale lip ledge showed in lookUp). The lip
  // edge lands at pattern y < 6.2, z ~7.3-7.6 after faceUnwarp (the chin front is at z ~6.0, the pad fronts at y > 6.35)
  col = mix(col, col * vec3(0.68, 0.64, 0.62), 0.5 * LIPDK_MUL * LIPDK(p) * smoothstep(0.62, 0.15, abs(p.x)));
  if (FH_WASH > 0.0) {   // [face] the orange cap: forehead and crown, fading down toward the brows and out to the temples
    float wm = smoothstep(8.45, 9.15, p.y) * smoothstep(1.55, 0.55, abs(p.x)) * smoothstep(3.6, 4.8, p.z) * (1.0 - ear);
    col = mix(col, mix(col, cStripe.rgb, 0.55), FH_WASH * wm);
  }
  if (EAR_TINT > 0.0) col = mix(col, cStripe.rgb * 1.08, EAR_TINT * ear);   // [face] orange backs of the ears
  if (MOUTH_PINK > 0.0) col = mix(col, cNose.rgb * vec3(1.02, 0.9, 0.92) * 1.15, MOUTH_PINK * ellM(vec3(abs(p.x), p.y, p.z), MOUTH_PINK_C, MOUTH_PINK_R));
  if (LIP_PINK > 0.0) col = mix(col, cNose.rgb * vec3(1.0, 0.86, 0.86) * 1.08, LIP_PINK * LIPDK(p) * smoothstep(0.5, 0.08, abs(p.x)));
  // [face-sample] a soft cat smile: the lower outline of each whisker pad as one 'w' curve, corners turned up
  if (SMILE > 0.0) {
    float u = abs(p.x);
    float yl = SMILE_Y + SMILE_K * (u - SMILE_C) * (u - SMILE_C);
    float th = SMILE_T + 0.012 * smoothstep(0.1, 0.4, u);
    float ln = (1.0 - smoothstep(th * 0.5, th, abs(p.y - yl))) * (1.0 - smoothstep(SMILE_W - 0.08, SMILE_W, u)) * smoothstep(6.55, 6.95, p.z);
    float y0 = SMILE_Y + SMILE_K * SMILE_C * SMILE_C;
    ln = max(ln, SMILE_PH * (1.0 - smoothstep(0.012, 0.024, u)) * smoothstep(y0 - 0.02, y0 + 0.02, p.y) * (1.0 - smoothstep(SMILE_PHTOP - 0.04, SMILE_PHTOP, p.y)) * smoothstep(6.55, 6.95, p.z));
    vec3 lc = mix(SMILE_COL, vec3(1.0, 0.0, 0.0), SMILE_DBG);
    col = mix(col, lc, SMILE * ln);
  }
  if (MOUTH_Y > 0.0) {   // [face] cat mouth: philtrum line from the nose, then two arms down and out
    vec3 r = gRaw;
    float nb = NOSE_Y0 + MOUTH_NB, ym = nb - MOUTH_GAP, u = abs(r.x);
    float ph = (1.0 - smoothstep(MOUTH_T * 0.5, MOUTH_T, u)) * smoothstep(ym - 0.01, ym + 0.01, r.y) * (1.0 - smoothstep(nb - 0.01, nb + 0.02, r.y));
    float ya = ym - MOUTH_D * pow(clamp(u / MOUTH_W, 0.0, 1.0), 0.75);
    float arm = (1.0 - smoothstep(MOUTH_T * 0.5, MOUTH_T, abs(r.y - ya))) * (1.0 - smoothstep(MOUTH_W * 0.8, MOUTH_W, u));
    col = mix(col, MOUTH_COL, MOUTH_Y * max(ph, arm) * smoothstep(NOSE_Z0 - MOUTH_ZB, NOSE_Z0 - MOUTH_ZB + 0.3, r.z));
  }
  if (BRIDGE_PINK > 0.0) {   // [face] bare pink skin up the bridge, fading into the fur (photo: the pink runs up between the eyes)
    float yb = p.y - NOSE_Y0 - 0.33 * NOSE_SC;   // 0.33 = NOSE_TOP (defined further down)
    float br = (1.0 - smoothstep(0.05, 0.17, abs(p.x) + 0.25 * max(yb, 0.0))) * smoothstep(-0.06, 0.02, yb) * (1.0 - smoothstep(0.12, BRIDGE_H, yb)) * smoothstep(NOSE_Z0 - 0.35, NOSE_Z0 + 0.05, p.z);
    col = mix(col, cNose.rgb * vec3(1.05, 0.98, 1.0) * 1.12, BRIDGE_PINK * br);
  }   // [push-r6 repair] lighter, fades out at the corners (read as a drawn pouty lip line with hooked ends)
  return col;
}

// [push-r2 body] multiple-scattering colour of a fibre coat: ~albedo^1.6, renormalised so it keeps the hue but adds saturation
vec3 msAlb(vec3 a) { return pow(max(a, vec3(0.0)), vec3(1.16)) * (1.0 / max(pow(max(max(a.r, a.g), a.b), 0.16), 0.05)); }   // [push-r9 body] 1.22 -> 1.16: shaded ginger read ruddy   // [push-r3 body] 1.4 -> 1.22: less added saturation (ginger read too orange)
// [push-r8 body] position along the ear axis in pattern space: 0 at the base .. 1 at the tip
float earT(vec3 p) { vec3 eb = vec3(1.72, 9.73, 3.97), ea = (0.9 * vec3(1.73, 3.17, -0.2)); return dot(vec3(abs(p.x), p.y, p.z) - eb, ea) / dot(ea, ea); }
vec3 hemi(vec3 n) { return mix(uGroundCol.rgb, uSky.rgb, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)); }
// [push-r8 body] light (white / cream) fur: a warm-neutral fill from the camera side on the key's shadow side only, and the
// weight that switches it (and the shallower self-shadowing of bright fur) on. Real white fur scatters so much light that its
// shadow side stays warm and soft; ours drew a hard grey terminator down the white kitten's face at page size.
#define LIGHT_FILL 0.55
#define FACE_FLOW 1.5
#define CHEEK_TUFT 0.85
#define GUARD_FRAC 0.05   // [push-r11 body] share of head-outline hairs that are long pale guard hairs
#define GUARD_LEN 0.85   // [push-r11 repair] 1.3 -> 0.85: long straight strands read as scruffy antennae at hero
float lightAlb(vec3 a) { return LIGHT_FILL * smoothstep(0.45, 0.75, dot(a, vec3(0.3, 0.55, 0.15))); }   // [push-r8 body] 0.55: at full strength the hero white coat went flat
vec3 camFill(vec3 n, vec3 v, float ndl) { return vec3(0.24, 0.23, 0.215) * sqrt(max(dot(n, v), 0.0)) * (1.0 - smoothstep(-0.3, 0.4, ndl)); }
// [push-r8 face] near-black fur: a soft grazing sheen on the key's shadow side (fresnel on the hair), so the far cheek and the
// turned-away planes keep their form (black / tuxedo far face read as one flat dark band and the far eye sank into it)
vec3 darkSheen(vec3 alb, vec3 n, vec3 v, float ndl) {
  float dk = 1.0 - smoothstep(0.03, 0.12, dot(alb, vec3(0.3, 0.55, 0.15)));
  float g = 1.0 - abs(dot(n, v));
  return DARK_SHEEN * dk * mix(0.45, 1.0, smoothstep(0.3, 0.9, g)) * (1.0 - smoothstep(-0.05, 0.6, ndl));   // [push-r8 repair] also a little on the facing planes and overlapping the terminator: the black face split into a lit half and a flat dark half at page size
}
// the chin under the pads: the sheen must not light its down-facing ledge into a grey pout pad
float chinZone(vec3 p) { vec3 q = (vec3(abs(p.x), p.y, p.z) - vec3(0.0, 5.85, 5.7)) / vec3(1.7, 1.05, 1.5); return 1.0 - smoothstep(0.05, 1.0, dot(q, q)); }

vec3 toneMap(vec3 c) {
  c *= uCamPos.w;
  // gentle filmic shoulder (keeps white fur from clipping), linear toe
  // [push-r5 body] C1-continuous exponential shoulder above x = 0.8 (y 0.743, slope 0.70): the old curve reached 1.0 at
  // x ~1.27 and clipped white / cream fur into a flat glowing pillow; now x 1.3 -> 0.93, x 2 -> 0.99 (mid-tones unchanged)
  vec3 x = max(c, vec3(0.0));
  vec3 lo = x / (1.0 + 0.22 * x * x) * (1.0 + 0.06);
  vec3 hi = 1.0 - 0.257 * exp(-2.724 * (x - 0.8));
  return mix(lo, hi, step(0.8, x));
}
vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
`;

  // ------------------------------------------------------------------ furry skin (base + shells)
  const BODY_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aComb;
layout(location = 3) in uvec4 aBones;
layout(location = 4) in vec4 aWeights;
layout(location = 5) in vec4 aFur;
layout(location = 6) in vec4 aCoat;
out vec3 vWorld;
out vec3 vN;
out vec3 vT;
out vec3 vBind;
out vec3 vRaw;
out vec3 vBindN;
out vec4 vFur;
out vec4 vCoat;
out float vH;
out vec2 vOcc;
out vec3 vVb;              // [push-r8 body] view direction in bind space (ear: profile vs front)
flat out int vPart;
void main() {
  vec4 r, d;
  skinDQ(aBones, aWeights, r, d);
  vec3 p = dqPoint(r, d, aPos);
  vec3 n = normalize(qrot(r, aNormal));
  // [push-r4 face] lid rows tucked under the face skin sink 0.2 mm so the skin wins the depth test (pale lid islands
  // z-fought through the face round the eye: the 'bare wedges' at the canthi)
  if (int(aCoat.z * 255.0 + 0.5) == 2) {
    float lc = smoothstep(0.15, 0.9, (aPos.x > 0.0 ? uLids.x - uLids.y : uLids.z - uLids.w) / 1.36);   // [push-r4 face] lid closure
    p -= n * (0.02 + 0.015 * lc) * (1.0 - smoothstep(0.0, 0.08, aCoat.w));   // closed lids sit flat in the face (no puffy pillows)
  }
  vec3 c = qrot(r, aComb);
  float puff = uParams.x;
  float L = aFur.x * FUR_SCALE * uParams2.w * (1.0 + 0.45 * puff);
  vec3 t = n;
  float h = 0.0;
#ifdef SHELL
  h = (float(gl_InstanceID) + 1.0) / uParams.y;
  { vec3 pp = patP(aPos); float de = distance(pp, pp.x > 0.0 ? EYE_L : EYE_R);
    if (int(aCoat.z * 255.0 + 0.5) != 2) L *= smoothstep(EYE_RADIUS + 0.1, EYE_RADIUS + 0.45, de); }   // [push-r2 face] socket shells must not fold over the opened eye
  float lean = aFur.w * (1.0 - 0.7 * puff);
  p += n * (L * h * (1.0 - 0.55 * lean)) + c * (L * lean * 0.9 * h * h) + vec3(0.0, -1.0, 0.0) * (L * 0.16 * h * h);
  t = normalize(n * (1.0 - 0.55 * lean) + c * (lean * 1.8 * h) + vec3(0.0, -0.32 * h, 0.0));
#endif
  vWorld = p; vN = n; vT = t; vBind = patP(aPos); vRaw = aPos; vBindN = aNormal; vFur = aFur; vCoat = aCoat; vH = h;
  vOcc = volOcc(p, n);
  vVb = qrot(vec4(-r.xyz, r.w), uCamPos.xyz - p);
  vPart = int(aCoat.z * 255.0 + 0.5);
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

  // shared fragment code for the furry skin
  const SKIN_VARYINGS = `
in vec3 vWorld;
in vec3 vN;
in vec3 vT;
in vec3 vBind;
in vec3 vRaw;
in vec3 vBindN;
in vec4 vFur;
in vec4 vCoat;
in float vH;
in vec2 vOcc;
in vec3 vVb;
flat in int vPart;
out vec4 outColor;

`;
  const SKIN_COMMON_FNS = `
#define NOSE_TOP 0.27
// nose leather: rounded inverted triangle on the front of the nose, nostrils, philtrum (bind space)
float noseMask(vec3 p, vec3 n) {
  if (p.z < NOSE_Z0 || n.z < 0.05) return 0.0;
  vec2 q = vec2(abs(p.x), p.y - NOSE_Y0) / NOSE_SC;
  float side = q.x - NOSE_B0 - NOSE_SL * q.y;         // slanted sides; [push-r5 face] a narrow rounded bottom (room for the nostrils), not a point
  float top = q.y - NOSE_TOP + 0.025 * (texture(uNoise, p * 30.0).r - 0.5) - 0.015 * cos(q.x * 9.0);   // [push-r6 face] lower, flatter top (0.43 -> NOSE_TOP): a small shield, not a tall bead   // [push-r5 face] fur-broken top edge (two soft lobes)
  float d = max(side * 0.76, -q.y - 0.03);
  // [push-r3 face] the top edge fades into the short bridge fur over ~0.08 cm instead of a ruler-straight line
  return smoothstep(0.03, -0.02, d) * smoothstep(0.05, -0.05, top) * smoothstep(NOSE_Z0, NOSE_Z0 + 0.2, p.z);
}
float nostril(vec3 p) {
  // [look-B] slit nostrils running along the lower sides of the leather (cat nostrils open sideways)
  vec2 q = vec2(abs(p.x), p.y - NOSE_Y0) / NOSE_SC;
  float e = (q.x - NOSE_B0 - NOSE_SL * q.y + 0.03) * 0.76;
  // [push-r1 face] larger comma: a round opening low on each side whose slit curls up and out along the edge
  // [push-r3 face] small openings low on the sides with a short slit curling up the edge, read mostly as shadow
  // (the long dark commas on the top face read as frowning brows)
  float slit = smoothstep(0.014, 0.005, abs(e)) * smoothstep(0.06, 0.1, q.y) * smoothstep(0.17, 0.12, q.y);
  float bulb = smoothstep(0.04, 0.028, length((q - NOSTRIL_C) * vec2(1.5, 1.0)));   // [push-r5 face] crisp-edged openings low on the sides, inside the leather
  return max(slit * 0.7, bulb);
}
// toe beans on the soles; returns 1 on a pad
float padMask(vec3 p) {
  vec2 c = p.z > 0.0 ? PAW_FRONT : PAW_HIND;
  vec2 q = vec2(abs(p.x) - c.x, p.z - c.y);
  q.x *= sign(p.x);
  float m = 0.0;
  m = max(m, smoothstep(0.17, 0.13, length((q - vec2(0.17, 0.46)) * vec2(1.0, 0.85))));
  m = max(m, smoothstep(0.17, 0.13, length((q - vec2(-0.17, 0.46)) * vec2(1.0, 0.85))));
  m = max(m, smoothstep(0.16, 0.12, length((q - vec2(0.44, 0.25)) * vec2(1.0, 0.9))));
  m = max(m, smoothstep(0.16, 0.12, length((q - vec2(-0.44, 0.25)) * vec2(1.0, 0.9))));
  vec2 mq = q - vec2(0.0, -0.12);
  float main = length(mq * vec2(0.9, 1.25)) - 0.3 + 0.06 * smoothstep(0.0, 0.1, mq.y) * (1.0 - abs(mq.x) * 4.0);
  m = max(m, smoothstep(0.02, -0.02, main));
  return m;
}
// [push-r2 body] clefts between the toes on the top/front of the paws (shorter, shadowed fur): 3 per paw
float toeCleft(vec3 p) {
  if (p.y > 1.1) return 0.0;
  vec2 c = p.z > 0.0 ? PAW_FRONT : PAW_HIND;
  vec2 q = vec2(abs(p.x) - c.x, p.z - c.y);
  float r = length(q), a = atan(q.x, q.y);
  float g = 0.0;
  g = max(g, smoothstep(0.1, 0.03, abs(a) * r));
  g = max(g, smoothstep(0.1, 0.03, abs(a - 0.72) * r));
  g = max(g, smoothstep(0.1, 0.03, abs(a + 0.72) * r));
  return g * smoothstep(0.28, 0.48, r) * smoothstep(1.0, 0.62, p.y) * smoothstep(0.02, 0.18, p.y);
}

// dark lining around the eyes (skin and the shortest fur), as on real cats
// [push-r1 face] was a dark lining; real kittens have a pale 'goggles' ring of short cream fur around each eye
// (multiplier on the coat colour: lightens toward cLight; a thin darker 'mascara' trace stays at the outer corner)
float eyeLining(vec3 p, float strength) { return 1.0; }
vec3 eyeRing(vec3 p, vec3 col) {
  vec3 e = p.x > 0.0 ? EYE_L : EYE_R;
  float d = distance(p, e);
  vec4 nz = texture(uNoise, p * 1.7 + 0.21);
  float ring = smoothstep(EYE_RADIUS + 0.34, EYE_RADIUS + 0.02, d + (nz.r - 0.5) * 0.14) * smoothstep(EYE_RADIUS + 0.03, EYE_RADIUS + 0.11, d) * 0.8;   // [push-r13 repair] one broad falloff from the margin outward at ~half strength (the R+.1..+.17 band read as a pale 'goggle' annulus at page size)   // [push-r2 face] narrower   // [push-r13 face] inner edge R-.02..+.08 -> R+.1..+.17: no pale/orange band hugging the dark margin (sticker outline)
  float lat = (abs(p.x) - abs(e.x));                                    // + toward the outer corner
  float mascara = smoothstep(0.25, 0.45, lat) * smoothstep(0.7, 0.45, lat) * smoothstep(0.1, 0.0, abs(p.y - e.y - 0.02 - 0.12 * (lat - 0.3))) * (1.0 - gMinify);   // [push-r12 face] lat .3-1.25 -> .25-.7, gone at page size: a dark 'eyeliner wing' at page 2x
  float upE = smoothstep(0.02, 0.3, p.y - e.y);   // [push-r12 face] above the eye: the brow fur hoods the upper lid
  ring *= mix(1.0, 0.45, upE);                     // no pale 'goggle' arc over the eye (it lifted the eye out of the face); the pale spectacles stay below
  col = mix(col, mix(col, cLight.rgb, 0.6), ring * EYE_RING * cB.z * (1.0 - mascara));   // [push-r11 repair] 0.34 -> 0.26: the brighter ring read startled   // [push-r11 face] 0.22 -> 0.34: the photos' pale 'spectacles' frame the dark rim   // [push-r2 face] 0.5 -> 0.22: no goggles
  col *= 1.0 - 0.16 * upE * smoothstep(EYE_RADIUS + 0.32, EYE_RADIUS + 0.06, d);   // [push-r12 face] soft brow-overhang shade on the fur right over the upper lid
  // [push-r12 face] the outer canthus sits in a soft shade (the corner skin is no longer carved into a groove, so it faced the key as a pale blob)
  col *= 1.0 - 0.28 * smoothstep(EYE_RADIUS + 0.5, EYE_RADIUS + 0.12, d) * smoothstep(0.0, 0.3, lat) * smoothstep(0.45, 0.1, abs(p.y - e.y - 0.05));
  return mix(col, col * mix(vec3(1.0), cStripe.rgb / max(cBase.rgb, vec3(0.02)), 0.75), mascara * cB.z * 0.3);   // [push-r12 face] 0.65 -> 0.3
}
struct Skin { vec3 col; float bare; float gloss; float trans; float h; };   // [push-r5 face] h: relief height (cm) for the bump
Skin bareSkin(vec3 p, vec3 n, vec4 coat, vec4 fur, int part) {
  Skin s;
  s.col = cNose.rgb; s.bare = 0.0; s.gloss = 0.0; s.trans = 0.0; s.h = 0.0;
  if (part == 0) {
    float nm = noseMask(p, n);
    if (nm > 0.0) {
      // leather: darker rim and fine cobbled texture, nostrils at the lower sides
      // [look-B] leather: fine cobbled texture, lighter domed centre, darker rose rim, darker toward the nostrils,
      // a dark philtrum groove under the point, moist sheen
      // [push-r1 face] cobbles ~0.5 mm (p*18) over a softer large mottle, about +-25%
      float cob = texture(uNoise, p * 18.0).b * 0.65 + texture(uNoise, p * 6.5).b * 0.35;
      vec2 q = vec2(abs(p.x), p.y - NOSE_Y0) / NOSE_SC;
      float dIn = max((q.x - NOSE_B0 - NOSE_SL * q.y) * 0.76, max(q.y - NOSE_TOP, -q.y - 0.03));   // < 0 inside the leather
      float rim = smoothstep(-0.13, 0.0, dIn);
      vec3 c = cNose.rgb * (0.72 + 0.56 * cob);
      c *= mix(1.08, NOSE_LOWDK, smoothstep(0.38, 0.08, q.y));                          // darker low, toward the nostrils
      c *= mix(0.94, 1.04, smoothstep(0.1, 0.36, q.y) * smoothstep(0.2, 0.02, q.x - 0.5 * q.y));   // [push-r3 face] domed: lighter top centre ([push-r6 face] 0.88/1.12 -> 0.94/1.04: no lit ball)
      c = mix(c, cNose.rgb * vec3(0.5, 0.34, 0.33), rim * NOSE_RIM * smoothstep(0.3, 0.14, q.y));   // [push-r11 face] .55/.4/.4 @.75 -> darker leather rim (photo: brick-pink with a darker edge)   // darker rose rim (not along the feathered top) ([push-r6 face] softer, less red)
      c = mix(c, cNose.rgb * vec3(0.3, 0.16, 0.16), smoothstep(0.03, 0.008, q.x) * smoothstep(0.1, 0.0, q.y) * NOSE_GROOVE);   // [push-r5 face] 0.8 -> 0.45: the groove is mostly relief now
      float nos = nostril(p);
      s.col = mix(c, cNose.rgb * mix(vec3(0.1, 0.055, 0.05), vec3(0.55, 0.3, 0.3), 1.0 - NOSE_HOLE / 0.9), nos * NOSE_HOLE);
      // [push-r5 face] relief (cm): domed leather, philtrum groove, nostril wings round recessed openings, fine cobbles
      float dr = clamp(length((q - vec2(0.0, 0.19)) / vec2(0.34, 0.22)), 0.0, 1.0);
      float dome = 0.012 * (1.0 - dr * dr);   // [push-r6 face] 0.03 -> 0.012: a lower dome (the leather read as a bead)
      float groove = 0.01 * smoothstep(0.035, 0.0, q.x) * smoothstep(0.2, 0.02, q.y);
      float ala = 0.01 * smoothstep(0.1, 0.035, length((q - vec2(0.12, 0.1)) * vec2(1.0, 1.35)));
      s.h = (dome - groove + ala - 0.025 * nos + 0.0015 * (cob - 0.5)) * NOSE_RELIEF;
      s.bare = smoothstep(0.0, 0.6, nm); s.gloss = 0.12 * (1.0 - 0.5 * rim);   // [push-r6 face] 0.42 -> 0.12: matte leather (a glossy bead looked stuck on)
    }
    float sole = coat.w;
    if (sole > 0.01) {
      float pm = padMask(p) * sole;
      if (pm > s.bare) { s.col = cPad.rgb; s.bare = pm; s.gloss = 0.25; }
    }
  } else if (part == 1) {
    // inner pinna: matte pink skin with faint vessels, a little darker deep in the cup
    float ves = texture(uNoise, p * vec3(4.8, 2.1, 4.8)).g;   // [push-r6 face] finer (x3): the low-frequency noise drew one big mauve band
    // [push-r1 face] warm thin skin: deeper in the cavity it is darker and redder, a faint vessel mottling
    vec3 ec = cEar.rgb * (0.94 + 0.12 * ves);
    // [push-r11 face] living skin, not rubber: soft blotchy value mottling plus a few thin, faint vessels running up the cup
    float emo = texture(uNoise, p * vec3(1.7, 0.9, 1.7) + 0.37).b;
    float evn = texture(uNoise, p * vec3(5.5, 1.6, 5.5) + 0.11).r;
    float vein = smoothstep(0.9, 0.985, 1.0 - abs(2.0 * evn - 1.0)) * smoothstep(0.15, 0.45, fur.y) * smoothstep(0.95, 0.7, fur.y);
    ec *= (0.9 + 0.2 * emo);
    ec = mix(ec, ec * vec3(0.8, 0.55, 0.55), 0.35 * vein);
    ec = mix(ec * vec3(0.84, 0.64, 0.56), ec, smoothstep(0.25, 0.85, fur.y));   // [push-r6 face] warm peach-pink cup (0.72/0.48/0.48 read mauve-grey)
    ec = mix(ec, vec3(dot(ec, vec3(0.3, 0.5, 0.2))) * vec3(1.1, 0.96, 0.86), 0.12);   // [push-r6 face] 0.18 -> 0.12, warmer grey   // [push-r2 face] dusty skin pink, not candy ([push-r5 repair] 0.3 -> 0.18: the deeper round-5 cup went grey)
    ec = mix(ec, vec3(dot(ec, vec3(0.3, 0.5, 0.2))) * vec3(1.12, 0.95, 0.82), 0.15);   // [push-r9 face] ~15 % toward peach: less candy pink
    s.col = ec * mix(0.62, 0.95, fur.y); s.bare = coat.w; s.gloss = 0.04; s.trans = 0.85;   // [push-r3 face] less dark in the cup, more light through the thin skin
  } else if (part == 2) {
    // lid margin: a thin dark brown line right at the edge that blends into the fur (no hard outline)
    // lid: coat-toned skin under sparse short hairs, a thin dark margin only at the very edge, moist but not glossy
    // [push-r1 face] pale lid skin (the 'goggles' tone), a hair-thin dark margin only at the very edge, moist line
    // [push-r2 face] the whole rolled rim is dark pigmented skin (no pale 'gasket'); wet meniscus at the very edge
    vec3 lidSkin = mix(cBase.rgb, cStripe.rgb, 0.5) * 0.5;
    lidSkin = mix(vec3(dot(lidSkin, vec3(0.3, 0.55, 0.15))), lidSkin, 0.45) * 0.85;
    lidSkin = mix(lidSkin, vec3(0.06, 0.052, 0.048), smoothstep(0.3, 0.1, dot(cBase.rgb, vec3(0.3, 0.55, 0.15))));   // [push-r13 repair] dark coats: near-black lid skin (a warm lid ring read as orange eyeliner on black / tuxedo)   // [push-r13 face] less saturated, a touch darker: no bright orange line outside the dark margin (sticker outline at page size)
    // [push-r5 face] a thin dark-BROWN margin (pinkish brown on light coats) only on the outer ~35 % of the rim, not a black bezel
    float dk = max(smoothstep(0.76, 0.95, coat.w),   /* [push-r11 face] 0.82 -> 0.76: a slightly wider rim */ 0.7 * smoothstep(0.03, 0.008, fur.x));
    s.col = mix(lidSkin, LID_MARGIN_COL, dk);
    s.bare = max(smoothstep(0.7, 0.9, coat.w), 0.85 * smoothstep(0.03, 0.008, fur.x)); s.gloss = 0.22 * smoothstep(0.9, 1.0, coat.w);   // [push-r3 face] only the rolled margin is bare; [push-r5] 0.4 -> 0.22 (grey sheen strip)
  } else {
    float depth = fur.y;                         // baked: 0.9 at the lips .. 0.15 deep in the throat
    // [push-r1 face] dark mouth: dusky lips falling off quickly to a near-black cavity (no bright pink blob)
    // [push-r5 repair] the round-5 mouth cut sits further forward / higher: most of the visible pocket floor has depth > 0.9,
    // so the dusky-pink lip tone filled the opening as a pink slab. Only the very rim is dusky now; darker, less saturated.
    // [push-r6 face] dark neutral brown-grey (the dusky-red rim with a 0.35 sheen read as a lipstick slot in lookUp); only a
    // hint of muted pink tongue deep inside, no lit lip rim
    s.col = mix(vec3(0.022, 0.016, 0.015), vec3(0.075, 0.056, 0.052), smoothstep(0.86, 1.0, depth));
    // [push-r6 repair] the closed mouth's corners showed the near-black rim as a drawn pencil line with hooked ends: the very rim
    // is fur-shadow brown again (neutral, not the old dusky red), most toward the commissures
    s.col = mix(s.col, vec3(0.15, 0.115, 0.1), smoothstep(0.93, 1.0, depth) * mix(0.55, 1.0, smoothstep(0.2, 0.5, abs(p.x))));
    s.col = mix(s.col, vec3(0.12, 0.05, 0.05), 0.5 * smoothstep(0.3, 0.5, depth) * smoothstep(0.8, 0.6, depth));
    s.bare = 1.0; s.gloss = 0.06;
  }
  return s;
}
`;

  const BASE_FS = `
uniform sampler2D uStrands;
void main() {
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;      // only the double-sided mouth pocket shows back faces
  vec3 V = normalize(uCamPos.xyz - vWorld);
  vec3 bn = normalize(vBindN);
  float ao = mix(0.25, 1.0, vFur.y) * vOcc.x;
  ao = mix(ao, max(ao, 0.82), lipCrease(vBind) * (vPart == 0 ? 1.0 : 0.0));   // [push-r10 face] floor 0.7 -> 0.82: no dark slit under the pads
  Skin sk = bareSkin(vBind, bn, vCoat, vFur, vPart);
  // [push-r6 repair] with the pads lowered, the outside (back faces) of the mouth pocket pokes through the skin at the
  // commissures of the closed mouth: near-black hooked 'pencil' ends on the lip line. Shade those as coat seen face-on.
  if (vPart == 3) { float cz = smoothstep(0.15, 0.35, abs(vBind.x)) * smoothstep(0.55, 0.75, vFur.y); sk.bare *= 1.0 - cz; N = normalize(mix(N, V, 0.8 * cz)); ao = mix(ao, max(ao, 0.8), cz); }
  {
    // [push-r5 face] screen-space surface-gradient bump of the nose leather relief (sk.h, cm)
    vec3 dpx = dFdx(vWorld), dpy = dFdy(vWorld);
    vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
    float det = dot(dpx, r1);
    vec3 g = sign(det) * (dFdx(sk.h) * r1 + dFdy(sk.h) * r2) / max(abs(det), 1e-12);
    if (sk.h != 0.0 || length(g) > 0.0) N = normalize(N - g * sk.bare);
  }
  vec3 L = uKeyDir.xyz;
  float ndl = dot(N, L);
  // furry base = the dense roots of the coat (dark, self-shadowed)
  float ear = vPart == 1 ? 1.0 : 0.0;
  gMinify = smoothstep(40.0, 22.0, uViewport.y * 0.5 * uViewport.w * gl_FragCoord.w);
  gRaw = vRaw;
  vec3 albedo = coatColor(vBind, bn, vCoat.x, vCoat.y, 0.15, 0.5, ear) * (1.0 - 0.18 * ear);
  albedo = eyeRing(vBind, albedo);
  // [push-r6 face] the top of the lower lip (seen only when the jaw opens) is dark pigmented skin, not a pale lit ledge
  float tuxL = (1.0 - smoothstep(0.03, 0.08, dot(cBase.rgb, vec3(0.333)))) * (1.0 - step(0.8, cA.y));
  if (tuxL > 0.0) tuxL *= smoothstep(0.7, 0.9, muzzleMask(vBind));   // [push-r12 face] tuxedo: the white muzzle hides the mouth line
  if (vPart == 0) albedo = mix(albedo, albedo * vec3(0.45, 0.4, 0.38), 0.7 * LIPDK_MUL * LIPDK(vBind) * smoothstep(0.66, 0.25, abs(vBind.x)) * (1.0 - 0.6 * tuxL));   // [push-r6 repair] corner fade
  // [push-r2 face] the socket wall between the lids and the face coat sits in shadow (no pale band beside the far eye)
  if (vPart == 0) { float de = distance(vBind, vBind.x > 0.0 ? EYE_L : EYE_R); albedo *= mix(0.8, 1.0, smoothstep(EYE_RADIUS + 0.04, EYE_RADIUS + 0.2, de)); }   // [push-r3 face] 0.4 -> 0.8: no cavity wall any more, only the skin under the lid margin
  float furLen = vFur.x * FUR_SCALE;
  float rootDark = mix(1.0, 0.5, smoothstep(0.02, 0.35, furLen)) * (1.0 - 0.45 * toeCleft(vBind));   // [push-r2 body] toe clefts
  // [push-r8 body] (r7 step 9) the edge-on lifts fade out toward the ear root: below ~0.3 of the ear the rim seen edge-on drew
  // a pale tan blade down the side of the head in profile
  float earUp = vPart == 1 ? mix(0.55, 1.0, smoothstep(0.08, 0.32, earT(vBind))) : 0.0;   // [push-r11 face] half lift down to the root: the near ear's back edge drew a hard dark C in cmp-side
  if (vPart == 1) { float eo = 1.0 - abs(dot(N, V)); rootDark = max(rootDark, mix(0.85, 1.0, eo) * earUp); ao = max(ao, mix(0.65, 0.95, eo) * earUp); }
  if (vPart == 1) { float eoE = smoothstep(0.45, 0.9, 1.0 - abs(dot(N, V))); vec3 rimT = mix(vec3(dot(cBase.rgb, vec3(0.3, 0.55, 0.15))), cBase.rgb, 0.55) * 0.78; albedo = mix(albedo, rimT, 0.7 * eoE);
    // [push-r13 repair] the rolled helix seen face-on (normal across the ear plane, furred outer skin): a softer, darker,
    // less saturated coat tone instead of an evenly lit pale-orange tube (piping along the leading edge)
    vec3 eU = normalize(vec3(1.73, 3.17, -0.2)), eF = normalize(vec3(0.8, 0.08, 1.0) - eU * dot(vec3(0.8, 0.08, 1.0), eU));
    vec3 nq = normalize(vec3(vBindN.x * sign(vBind.x), vBindN.y, vBindN.z));
    float helix = (1.0 - smoothstep(0.25, 0.6, abs(dot(nq, eF)))) * (1.0 - smoothstep(0.1, 0.4, vCoat.w)) * smoothstep(0.05, 0.25, earT(vBind));
    albedo = mix(albedo, rimT * 0.8, 0.8 * helix * (1.0 - 0.5 * eoE)); }   // [push-r13 repair] toward a darker, less saturated coat tone (.5 x cBase*.85 left a saturated orange piping on the rolled helix)   // [push-r13 body] grazing rim only, toward the coat's darker base (the profile term + cLight whitened the whole near ear back)   // [push-r12 body] the pinna's edge seen edge-on takes the ear-back fur's tone (a saturated coat-coloured C line ran down the near ear in profile)
  float lightA = lightAlb(albedo);   // [push-r8 body] white fur: shallow shade
  rootDark = mix(rootDark, max(rootDark, 0.85), lightA); ao = mix(ao, max(ao, 0.75), lightA);   // thin ear rim: lit through, never a dark outline ([push-r4 face] edge-on rim fully lifted)
  vec3 diff = uKeyCol.rgb * uKeyDir.w * clamp((ndl + 0.3) / 1.3, 0.0, 1.0) * vOcc.y;
  // [push-r4 repair] the thin pinna seen edge-on is lit through (the unlit back sheet drew a hard dark strip along the
  // ear's rear edge in profile and round the rim in front views)
  float farES = vPart == 1 ? smoothstep(0.2, 0.6, -normalize(vVb).x * sign(vBind.x)) : 0.0;   // [push-r11 face] far ear (camera on its medial side): in the head's shade, no lit-through glow (ghost card in cmp-side)
  if (vPart == 1) diff = max(diff, uKeyCol.rgb * uKeyDir.w * max(0.35, 0.62 * smoothstep(0.35, 0.92, 1.0 - abs(dot(N, V)))) * earUp * (1.0 - 0.6 * farES));   // [push-r5 body] floor .55 -> .35 (the back read as a pale card)   // the shaded back of the pinna glows through too
  vec3 furCol = albedo * rootDark * (diff * mix(0.7, 1.0, ao) + hemi(N) * ao * 0.7 + camFill(N, V, ndl) * ao * lightA) + msAlb(albedo) * rootDark * (hemi(N) * ao * 0.26 + uKeyCol.rgb * uKeyDir.w * 0.25 * smoothstep(-0.45, 0.35, ndl) * (1.0 - rootDark));   // [push-r2 body] multiple scattering
  // bare skin: soft wrap diffuse, a little sheen, translucency for the thin ears
  vec3 skinDiff = uKeyCol.rgb * uKeyDir.w * clamp((ndl + 0.3) / 1.3, 0.0, 1.0);
  vec3 skinCol = sk.col * (skinDiff + hemi(N) * ao);
  vec3 H = normalize(L + V);
  skinCol += uKeyCol.rgb * uKeyDir.w * pow(max(dot(N, H), 0.0), mix(12.0, 90.0, sk.gloss)) * sk.gloss * 0.35 * ao;
  skinCol += uKeyCol.rgb * uKeyDir.w * pow(max(dot(N, H), 0.0), 120.0) * 0.25 * smoothstep(0.3, 0.42, sk.gloss) * ao;   // [push-r1 face] moist nose sheen
  skinCol += uKeyCol.rgb * uKeyDir.w * pow(max(dot(N, H), 0.0), 400.0) * 0.6 * smoothstep(0.3, 0.42, sk.gloss) * ao;   // [push-r5 face] tiny wet glints on the cobbles
  // [push-r8 body] seen at a grazing angle (profile) the pinna reads as an opaque furred coat-coloured ear, not lit-through pink
  float earGraz = 0.0;
  if (vPart == 1) { vec3 vb = normalize(vVb); earGraz = max(smoothstep(0.3, 0.85, 1.0 - abs(dot(N, V))), smoothstep(0.55, 0.85, abs(vb.x))); }
  if (sk.trans > 0.0) {
    float back = (1.0 - 0.85 * earGraz) * pow(clamp(dot(-V, L), 0.0, 1.0), 2.0) + 0.6 * pow(clamp(dot(-N, L), 0.0, 1.0), 1.5);
    skinCol += sk.col * vec3(1.0, 0.45, 0.35) * back * uKeyDir.w * 0.42 * (1.0 - 0.7 * farES);   // [push-r2 face] less glowing pink
    skinCol += (1.0 - 0.85 * earGraz) * sk.col * vec3(1.0, 0.5, 0.36) * sk.trans * 0.3 * uKeyDir.w * clamp(0.75 - ndl, 0.0, 1.0) * (1.0 - 0.7 * farES);   // [push-r1 face] scatter through the thin pinna ([push-r6 face] 0.22 -> 0.3, wider, peach: the shaded cup read mauve-grey)
    vec3 rb = uRimCol.rgb * uRimDir.w * pow(clamp(dot(-N, uRimDir.xyz), 0.0, 1.0), 1.5);
    skinCol += (1.0 - 0.85 * earGraz) * sk.col * vec3(1.0, 0.5, 0.4) * rb * 0.8 * (1.0 - 0.7 * farES);
  }
  if (vPart == 1 && sk.bare > 0.0) {
    // [push-r13 body] deep fold of the cup: the bare middle of the lower / mid cup sits in its own shadow (flat pale-pink card)
    { float etF = earT(vBind); float fn = texture(uNoise, vBind * vec3(9.0, 1.6, 9.0)).r;
      float fold = smoothstep(0.55, 0.95, sk.bare) * smoothstep(0.02, 0.18, etF) * (1.0 - smoothstep(0.42, 0.7, etF)) * (1.0 - 0.7 * earGraz);
      skinCol *= mix(vec3(1.0), mix(0.5, 0.72, fn) * vec3(0.95, 0.88, 0.86), fold); }
    // [push-r8 body] inner pinna under its fur: at a grazing angle (profile) the short coat and the furnishings cover the cup,
    // so it reads as the coat's own (slightly lighter) fur, opaque and shaded like the head - never a salmon card. Lower cup
    // carries a fringe in front views too; the pink stays only deep in the upper cup.
    float et = earT(vBind);
    // [push-r9 repair] tip .28 -> .1: the occluded, coat-coloured veil drew a dark sawtooth band inside the ginger ear tip
    // [push-r9 face] front veil never fully clears: ~55 % in the lower cup to ~28 % near the tip, broken by streaky hair-scale
    // noise (the clean ramp drew a hard pink/fur boundary and a bald candy-pink upper cup)
    float vn = texture(uNoise, vBind * vec3(7.0, 2.2, 7.0)).r * 0.6 + texture(uNoise, vBind * 2.3).r * 0.4;
    float veil = max(0.9 * smoothstep(0.3, 0.85, 1.0 - abs(dot(N, V))), mix(0.58, 0.1, smoothstep(0.1, 0.85, et)) * (0.55 + 0.9 * vn));
    vec3 furnA = mix(albedo / max(1.0 - 0.18, 0.5), cLight.rgb, 0.3);
    vec3 furnLit = furnA * (max(skinDiff * vOcc.y * mix(0.75, 1.0, ao), uKeyCol.rgb * uKeyDir.w * 0.4 * earGraz * clamp(ndl + 0.2, 0.0, 1.0) * (1.0 - 0.6 * farES)) + hemi(N) * ao * 0.7) + msAlb(furnA) * hemi(N) * ao * 0.2;
    skinCol = mix(skinCol, furnLit, clamp(veil, 0.0, 0.92));
  }
  vec3 col = mix(furCol, skinCol, sk.bare);
  if (uParams2.z > 0.5) {
    // debug: clay / weights
    float c = clamp((ndl + 0.4) / 1.4, 0.0, 1.0) * 0.75 + 0.2 * ao;
    col = vec3(c) * (uParams2.z > 1.5 && uParams2.z < 2.5 ? vec3(vFur.x * 2.0, ao, 0.5) : vec3(0.85, 0.82, 0.78));
    if (uParams2.z > 2.5) {
      if (!gl_FrontFacing) col = vec3(0.9, 0.1, 0.1);
      else if (vPart == 3) col = vec3(0.2, 0.4, 0.9) * c;
      else if (vPart == 1) col = vec3(0.3, 0.8, 0.3) * c;
      else if (vPart == 2) col = vec3(0.8, 0.7, 0.1) * c;
    }
  }
  outColor = vec4(toSRGB(toneMap(col)), 1.0);
}
`;

  const SHELL_FS = `
uniform sampler2D uStrands;
uniform vec4 uCovFit;      // coverage(h) ~ cubic fit of the strand texture's coverage curve (see model.js)
const float TILE = 1.12;   // cm covered by one strand-texture tile
float coverage(float h) { return clamp(uCovFit.x + h * (uCovFit.y + h * (uCovFit.z + h * uCovFit.w)), 0.0, 1.0) * (1.0 - smoothstep(0.7, 0.95, h)); }
void main() {
  float furLen = vFur.x * FUR_SCALE * uParams2.w;
  if (furLen < 0.01) discard;
  vec3 bn = normalize(vBindN);
  Skin sk = bareSkin(vBind, bn, vCoat, vFur, vPart);
  if (sk.bare > 0.995) discard;
  if (vPart == 1) discard;   // [look-B] ears: strands only (stacked shells on the thin rim read as a dark outline)
  float h = vH;
  // How minified is the strand texture? (texels per pixel) — far away the strands average into coverage.
  float rho = max(length(dFdx(vBind)), length(dFdy(vBind))) / TILE * 256.0;
  float far = smoothstep(2.6, 4.9, log2(max(rho, 1e-4)));
  // keep discrete strands longer for hair tips seen edge-on: that is what makes a fluffy fringe
  float edgeOn = 1.0 - abs(dot(normalize(vN), normalize(uCamPos.xyz - vWorld)));
  far *= 1.0 - 0.6 * smoothstep(0.55, 0.9, edgeOn) * smoothstep(0.3, 0.8, h);
  // [push-r8 face] (r7 port) short face fur seen end-on: shell cross-sections drew pale fish-scale dots round the eyes
  float shortF = smoothstep(0.3, 0.14, furLen) * (vPart == 0 ? 1.0 : 0.0) * (1.0 - smoothstep(0.55, 0.9, edgeOn));
  far = max(far, 0.8 * shortF);
  vec3 q = vBind / TILE;
  float a;
  float sid = 0.5;
  float gapS = 0.0;   // [push-r6 body] 0 at a tuft centre, 1 in the valley between tufts
  if (far < 0.999) {
    // triplanar strand lookup at the ROOT (bind) position: strands stay coherent across shells and poses.
    // A first fetch reads the clump offset; higher shells are pulled toward the clump centre (soft tufts).
    vec3 w = pow(abs(bn), vec3(5.0));
    w /= max(max(w.x, w.y), w.z);
    float clump = (0.3 + 0.7 * smoothstep(0.35, 1.3, furLen)) * pow(h, 1.3) * (30.0 / 256.0) * 0.8;
    vec2 uvx = q.zy, uvy = q.xz + vec2(0.31, 0.57), uvz = q.xy + vec2(0.73, 0.19);
    vec4 s = vec4(0.0);
    if (w.x > 0.02) { vec4 r0 = texture(uStrands, uvx); vec4 t = texture(uStrands, uvx + (r0.ba * 2.0 - 1.0) * clump); s = max(s, t * w.x); sid = r0.r; }
    if (w.y > 0.02) { vec4 r0 = texture(uStrands, uvy); vec4 t = texture(uStrands, uvy + (r0.ba * 2.0 - 1.0) * clump); s = max(s, t * w.y); sid = w.y > w.x ? r0.r : sid; }
    if (w.z > 0.02) { vec4 r0 = texture(uStrands, uvz); vec4 t = texture(uStrands, uvz + (r0.ba * 2.0 - 1.0) * clump); s = max(s, t * w.z); sid = w.z > max(w.x, w.y) ? r0.r : sid; }
    float aa = max(fwidth(s.r) * 0.75, 0.03);
    a = max(smoothstep(h - aa, h + aa, s.r), smoothstep(h - aa, h + aa, s.g));
    sid = fract(sid * 7.13 + 0.3);
    { vec3 wq = w / (w.x + w.y + w.z); vec2 cb = wq.x * texture(uStrands, uvx).ba + wq.y * texture(uStrands, uvy).ba + wq.z * texture(uStrands, uvz).ba; gapS = smoothstep(0.25, 0.8, length(cb * 2.0 - 1.0)); }
  } else {
    a = 0.0;
  }
  if (far > 0.001) {
    // keep the tufts when minified: coverage is higher near clump centres, lower between them
    float cdist = length(texture(uStrands, q.xz + vec2(0.31, 0.57)).ba * 2.0 - 1.0);
    a = mix(a, clamp(coverage(h) * (1.05 + (0.55 - cdist) * 2.0 * h), 0.0, 1.0), far);   // [push-r5 body] 1.2 -> 2.0: tufts survive minification
    sid = mix(sid, 0.5, far);
  }
  a *= vFur.z * (1.0 - sk.bare) * smoothstep(0.01, 0.08, furLen);
  // the outermost shells thin out (tapered tips), the innermost are nearly opaque
  a *= 1.0 - smoothstep(0.8, 1.0, h) * 0.45;
  // [push-r5 body] longer body fur: thinner outer shells, so the strand tufts and their gaps carry the surface (the shells
  // filled every gap with a smooth felt)
  a *= mix(1.0, 0.72, smoothstep(0.4, 1.0, h) * smoothstep(0.35, 0.7, furLen) * (1.0 - smoothstep(6.6, 7.4, vBind.y) * smoothstep(2.4, 3.4, vBind.z)));
  float tcl = toeCleft(vBind);   // [push-r2 body] toe clefts: the outer shells part between the toes
  a *= 1.0 - 0.8 * tcl * smoothstep(0.15, 0.5, h);
  if (a < 0.004) discard;

  vec3 N = normalize(vN);
  vec3 T = normalize(vT);
  vec3 V = normalize(uCamPos.xyz - vWorld);
  vec3 L = uKeyDir.xyz;
  float ear = vPart == 1 ? 1.0 : 0.0;
  gMinify = smoothstep(40.0, 22.0, uViewport.y * 0.5 * uViewport.w * gl_FragCoord.w);
  gRaw = vRaw;
  vec3 albedo = eyeRing(vBind, coatColor(vBind, bn, vCoat.x, vCoat.y, h, sid, ear)) * (1.0 - 0.15 * ear);
  // inner-ear furnishings (inner pinna vertices carry density < 1): pale, fine, translucent hairs
  float furnish = vPart == 1 ? step(vFur.z, 0.95) : 0.0;
  albedo = mix(albedo, mix(albedo, vec3(0.74, 0.66, 0.56), 0.65) * (0.8 + 0.25 * sid), furnish);
  // [push-r6 body] crisp fur on pale / tabby coats: per-hair value (sid) and shaded valleys between tufts on fur over ~0.25 cm
  // (gated off dark coats: no grizzle on black / tuxedo)
  float litS = smoothstep(0.04, 0.14, dot(albedo, vec3(0.3, 0.55, 0.15))) * (1.0 - far) * (1.0 - furnish);
  albedo *= mix(1.0, 0.86 + 0.28 * sid, litS * smoothstep(0.12, 0.3, furLen) * (sid == 0.5 ? 0.0 : 1.0));
  float gapK = gapS * litS * smoothstep(0.2, 0.38, furLen) * (1.0 - h);
  float ao = mix(0.3, 1.0, vFur.y) * (1.0 - 0.6 * tcl) * mix(1.0, vOcc.x, 0.85) * (1.0 - 0.3 * gapK);
  float ndl = dot(N, L);
  float tl = dot(T, L);
  float kk = sqrt(max(0.0, 1.0 - tl * tl));
  float diffN = clamp((ndl + 0.35) / 1.35, 0.0, 1.0);
  float diff = mix(diffN, kk * diffN, 0.3);
  { float ue = underEye(vBind) * (vPart == 0 ? 1.0 : 0.0); ao = mix(ao, max(ao, 0.85), ue); diff = mix(diff, max(diff, 0.5), ue); }   // [push-r6 repair] no grey eye bags
  { float cl = chinLift(vBind) * (vPart == 0 ? 1.0 : 0.0) * smoothstep(0.1, 0.4, dot(albedo, vec3(0.3, 0.55, 0.15))); ao = mix(ao, max(ao, CHIN_AO), cl); diff = mix(diff, max(diff, CHIN_DIFF), cl); }   // [push-r8 face] pale chins: soft fill (bounce from the chest)
  float depth = mix(mix(0.42, 0.72, shortF), 1.0, smoothstep(0.0, 1.0, h)) * (1.0 - 0.38 * gapK);                 // fibres shadow each other
  float lightA = lightAlb(albedo);   // [push-r8 body] white fur: shallow shade + warm camera-side fill
  depth = mix(depth, max(depth, 0.8), lightA); ao = mix(ao, max(ao, 0.75), lightA);
  float lightReach = mix(1.0, smoothstep(-0.5, 0.6, ndl), 0.45 * (1.0 - h)) * vOcc.y;
  vec3 col = albedo * uKeyCol.rgb * uKeyDir.w * diff * depth * lightReach * mix(0.75, 1.0, ao);
  col += albedo * hemi(N) * ao * mix(0.5, 1.0, h) * 0.7 + msAlb(albedo) * hemi(N) * ao * 0.26 * mix(0.5, 1.0, h);
  col += (albedo + 0.3 * msAlb(albedo)) * camFill(N, V, ndl) * mix(0.6, 1.0, ao) * mix(0.6, 1.0, h) * lightA;
  col += darkSheen(albedo, N, V, ndl) * h * mix(0.5, 1.0, ao) * (1.0 - 0.9 * chinZone(vBind) * (vPart == 0 ? 1.0 : 0.0));   // [push-r8 face]
  col += uKeyCol.rgb * uKeyDir.w * msAlb(albedo) * (1.0 - depth * lightReach) * 0.16 * smoothstep(-0.45, 0.35, ndl) * mix(0.6, 1.0, ao);   // [push-r2 body] multiple scattering
  // Kajiya-Kay highlights: a white primary and a coloured secondary lobe, shifted along the strand
  vec3 Hv = normalize(L + V);
  vec3 T1 = normalize(T + N * 0.1);
  vec3 T2 = normalize(T - N * 0.15);
  float t1 = dot(T1, Hv), t2 = dot(T2, Hv);
  float s1 = pow(sqrt(max(0.0, 1.0 - t1 * t1)), 110.0);
  float s2 = pow(sqrt(max(0.0, 1.0 - t2 * t2)), 26.0);
  float specMask = smoothstep(-0.25, 0.45, ndl) * h * ao;
  // [push-r4 repair] short face hair: the white lobe on the dotted shell cross-sections drew a salt-and-pepper speckle on dark
  // coats (black / tuxedo cheeks and orbits); short hair keeps a weak, mostly coloured sheen
  float shortK = mix(0.35, 1.0, smoothstep(0.25, 0.6, furLen));
  col += uKeyCol.rgb * uKeyDir.w * (s1 * (0.035 + 0.11 * cB.w) * shortK + s2 * 0.16 * (albedo + 0.04 * cB.w * shortK)) * specMask;
  // rim / back-scatter halo where the fur meets the silhouette
  float ndv = abs(dot(N, V));
  float edge = pow(1.0 - ndv, 2.5);
  float rimL = clamp((dot(N, uRimDir.xyz) + 0.35) / 1.35, 0.0, 1.0);
  float rimAmt = vPart == 1 ? 0.35 : 1.0;   // thin ears: a weaker halo (their glow comes from transmission)
  col += uRimCol.rgb * uRimDir.w * (albedo * 0.85 + 0.006) * edge * rimL * h * rimAmt * mix(0.35, 1.1, sid) * 0.8;   // [push-r3 body] broken, weaker shell halo (was a smooth plush glow)
  col += uKeyCol.rgb * uKeyDir.w * albedo * pow(clamp(dot(-V, L), 0.0, 1.0), 3.0) * edge * 0.6 * h;
  if (uParams2.z > 0.5) col = vec3(0.6) * diffN + 0.2;
  outColor = vec4(toSRGB(toneMap(col)) * a, a);
}
`;

  // ------------------------------------------------------------------ eyes
  const EYE_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aBone;
layout(location = 3) in vec3 aLocal;
layout(location = 4) in float aSide;
uniform vec3 uEyeAxes[6];   // per eye (0 = left, 1 = right): lateral S, up U, forward F (bind space)
out vec3 vWorld;
out vec3 vN;
out vec3 vLocal;
out vec3 vS;
out vec3 vU;
out vec3 vF;
flat out float vSide;
void main() {
  int b = int(aBone + 0.5);
  vec4 r = uDQ[2 * b], d = uDQ[2 * b + 1];
  int e = int(aSide + 0.5);
  // [push-r3 face] the proud cornea is pressed flat where a lid covers it (lids hug the cornea when open and
  // slide over it when they close; tools/build-mesh.mjs lidEdge/CORNEA)
  vec3 bp = aPos, bn = aNormal;
  {
    float rl = length(aLocal);
    float lam = atan(aLocal.x, aLocal.z), beta = asin(clamp(aLocal.y / max(rl, 1e-4), -1.0, 1.0));
    // [push-r4 anatomy] lid shape from tools/build-mesh.mjs LID via MeshData.eye.lid (engine/renderer.js LID_* defines)
    float lamC = clamp(lam, -LID_MED, LID_LAM);
    float t = abs(lamC) / (lamC < 0.0 ? LID_MED : LID_LAM);
    float c = pow(max(0.0, 1.0 - t * t), lamC < 0.0 ? LID_EXP : LID_EXPL);
    float notch = LID_NOTCH * (1.0 - smoothstep(-0.88, -0.45, lamC));
    vec2 rot = e == 0 ? uLids.xy : uLids.zw;
    float eu = LID_UP * c + LID_TILT * lam - notch - rot.x;
    float el = -LID_LO * c + LID_TILT * lam - notch - rot.y;
    float cov = max(smoothstep(eu, eu + 0.07, beta), 1.0 - smoothstep(el - 0.07, el, beta));
    float rt = 0.97 + 0.004 / EYE_RADIUS;
    if (cov > 0.0 && rl > rt) {
      vec3 C = aPos - (uEyeAxes[3 * e] * aLocal.x + uEyeAxes[3 * e + 1] * aLocal.y + uEyeAxes[3 * e + 2] * aLocal.z) * EYE_RADIUS;
      bp = C + (aPos - C) * mix(1.0, rt / rl, cov);
      bn = normalize(mix(aNormal, normalize(aPos - C), cov));
    }
  }
  vec3 p = dqPoint(r, d, bp);
  vS = qrot(r, uEyeAxes[3 * e]); vU = qrot(r, uEyeAxes[3 * e + 1]); vF = qrot(r, uEyeAxes[3 * e + 2]);
  vN = qrot(r, bn);
  vLocal = aLocal; vWorld = p; vSide = aSide;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

  const EYE_FS = `
in vec3 vWorld;
in vec3 vN;
in vec3 vLocal;
in vec3 vS;
in vec3 vU;
in vec3 vF;
flat in float vSide;
out vec4 outColor;
uniform float uThetaC;
#define MARG_IN 0.0
#define MARG_OUT 0.05    // [push-r4 repair] 0.045 -> 0.075: soft margin; [push-r5 face] -> 0.05 with a brown, weaker margin
#define MARG_LID 0.07
#define CATCH_WORLD 0.9   // [push-r9 face] 0.3 -> 0.9: mostly the r6 world-fixed window again (its dome reflection is the soft slanted crescent)
#define CATCH_WORLD_OLD 0.3   // [push-r8 repair] 0.15 -> 0.3: a little more of the r6 world-fixed window up-left (slim streak on the dome, both eyes lit in front view)
#define CATCH_RC 0.7   // [push-r8 repair] window corner radius (fraction of the half size): a pill, not a softbox
#define CATCH_HALF vec2(0.11, 0.27)   // [push-r11 repair] back near the r10 size (the smaller catchlight read flat/dull)   // [push-r11 face] 0.11x0.27 -> a little smaller (it read as a white sticker)
#define CATCH_HALF_R10 vec2(0.11, 0.27)   // [push-r9 face] r6-like window, bent into a crescent in catchWin
#define CATCH_HALF_OLD vec2(0.09, 0.23)   // [push-r8 repair] (0.14, 0.18) -> a slim upright window: a natural streak on the dome
#define CATCH_S 1.0   // [push-r8 repair] 2.0 -> 1.0 (with the plain normal below): the scaled window drew a hard softbox square
#define CATCH_DEV 0.0   // [push-r8 repair] 0.8 -> 0: the steepened normal squashed the window into a square; the plain dome curves it into a streak
#define TEAR_C -0.03   // [push-r8 face] (r7 port) tear-film centre above the lower-lid edge
#define MARG_MED 0.55   // [push-r8 face] (r7 port) 0.6 -> 0.55: margin closes the iris before the inner-corner seam
#define MARG_LAT 0.84   // [push-r10 face] 0.9 -> 0.84: the margin closes the lateral canthus (a pale ball wedge showed past it)
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec3 envMap(vec3 R) {
  // soft daylight room: dark floor, warm walls, bright sky-lit ceiling, and a soft glow where the window is
  // ([push-r5 face] the window itself is now a separate crisp catchlight added after tone mapping, see catchWin)
  float up = R.y;
  vec3 c = mix(vec3(0.02, 0.018, 0.016), vec3(0.13, 0.12, 0.11), smoothstep(-0.3, 0.2, up));
  c = mix(c, vec3(0.24, 0.26, 0.29), smoothstep(0.25, 0.85, up));
  vec3 W = normalize(vec3(-0.5, 0.55, 0.67));
  c += vec3(0.5, 0.5, 0.48) * smoothstep(0.75, 0.97, dot(R, W));
  return c;
}
// [push-r5 face] crisp window catchlight: small, anti-aliased (fwidth) so it stays a clean 1.5-2 px dot at page size,
// with faint mullions only where the eye is big on screen
float catchWin(vec3 R, vec3 W, vec2 half_, float barsK) {
  vec3 Wx = normalize(cross(vec3(0.0, 1.0, 0.0), W)), Wy = cross(W, Wx);
  float dz = dot(R, W);
  vec2 uv = vec2(dot(R, Wx), dot(R, Wy)) / max(dz, 0.05);
  uv.x += 0.55 * uv.y * uv.y - 0.3 * uv.y;   // [push-r9 repair] bend 1.3 -> .55: a gently curved, slanted window (the sharp sickle read CG to the judges); [push-r9 face] bent, slightly slanted window: a soft crescent following the cornea, not an upright bar
  // [push-r9 face] a tapered ellipse (crescent once bent above) instead of the rounded box (r8: a hard upright pill)
  float wx = half_.x * (1.0 - 0.22 * clamp(uv.y * uv.y / (half_.y * half_.y), 0.0, 1.0)) + 1e-3;
  vec2 qe = abs(vec2(uv.x * half_.y / wx, uv.y));
  float e = pow(pow(qe.x, 3.0) + pow(qe.y, 3.0), 1.0 / 3.0) - half_.y;   // [push-r9 repair] superellipse: a rounded window pane, not a pointed sickle
  float aa = max(fwidth(e) * 0.75 + 0.004, 0.03);   // [push-r9 face] soft falloff at hero size (was fwidth-tight: a hard-edged bar); page size stays fwidth-limited
  // [push-r9 repair] the falloff is a ramp in display space: wider outside the edge at close range (blur ~ a lens/tear film),
  // squared so the sRGB curve does not turn it back into a hard rim (eye-macro read a white sticker); page size unchanged
  float big0 = smoothstep(0.004, 0.0015, fwidth(uv.x));
  float aaO = aa * mix(1.0, 2.4, big0), aaI = aa * mix(1.0, 1.6, big0);
  float win = smoothstep(aaO, -aaI, e);
  win = mix(win, win * win, big0) * step(0.0, dz);
  float bw = max(0.006, fwidth(uv.x) * 0.5);
  float bars = smoothstep(bw, bw * 0.4, abs(uv.x)) + smoothstep(bw, bw * 0.4, abs(uv.y + 0.03));
  float big = smoothstep(0.004, 0.0015, fwidth(uv.x));   // bars only in close-ups
  return win * (1.0 - barsK * big * clamp(bars, 0.0, 1.0));
}
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos.xyz - vWorld);
  mat3 toLocal = transpose(mat3(normalize(vS), normalize(vU), normalize(vF)));
  vec3 vl = toLocal * V;
  vec3 nl = toLocal * N;
  vec3 q = vLocal;                                   // eye-local position / radius (x lateral, y up, z forward)
  float cosT = q.z / max(length(q), 1e-4);
  float cosC = cos(uThetaC);
  float corneaW = smoothstep(cosC - 0.035, cosC + 0.02, cosT);
  // refraction through the cornea onto the recessed iris plane
  vec3 rd = refract(-vl, nl, 1.0 / 1.336);
  float zIris = cosC * 0.97 - 0.05;
  float t = (zIris - q.z) / min(rd.z, -0.08);
  vec2 ip = q.xy + rd.xy * t;
  float irisR = sin(uThetaC) * 0.97;
  float r = length(ip) / irisR;
  float ang = atan(ip.y, ip.x);
  // pupil: vertical slit .. large round-ish (kittens indoors: 55-70 % of the iris)
  float pup = clamp(uParams2.x, 0.0, 1.0);
  float tinyP = smoothstep(0.03, 0.09, length(fwidth(q)));   // [push-r11 face] eye only a few px wide (page size)
  float pageK = smoothstep(0.03, 0.055, length(fwidth(q)));   // [push-r11 repair] eye ~<40 px wide (page canvas): round-10 pupil
  float ph = (0.222 + 0.36 * pup) * mix(0.94, 1.0, pageK);   // [push-r11 repair] x0.8/.93 -> .9/.95: the smaller pupil read wary/startled (judges + hunter: less sweet)   // [push-r11 face] page size keeps a little more of the round-10 pupil (cuteness at page size)   // [push-r11 face] x0.8: refraction magnifies the iris ~1.46x, the pupil read 66 % of the iris height (photo ~45-50 %)
  // [push-r5 face] 0.22+0.42p -> 0.2+0.36p: photo pupils ~45-55 % of the iris (refraction magnifies it); [push-r6 face] +0.022 (= +0.06 pupil): the page (animator rest pupil 0.55) read small-pupilled
  float pw = ph * mix(0.12, 0.8, smoothstep(0.0, 0.5, pup));      // round-ish in soft indoor light, slit only when small ([push-r3 face] 0.94 -> 0.8: a slightly tall oval like the photos)
  vec2 pq = mix(ip, q.xy, 0.35 * (1.0 - pageK)) / irisR;   // [push-r11 repair] page size: full refraction magnification (round-10 pupil size; the parallax only read cross-eyed on near cameras)   // [push-r11 face] 35 % less refraction parallax for the pupil: converged eyes on a near camera read cross-eyed
  float pd = length(vec2(pq.x / pw, pq.y / ph));
  float pa = max(fwidth(pd) * 1.0, 0.028);   // [push-r11 repair] .035 -> .028: judges read the soft edge as a flat, less crisp eye   // [push-r11 face] 0.022 -> 0.035: a hole seen through glass, not a painted disc
  float pupil = smoothstep(1.0 + pa, 1.0 - pa, pd);   // [push-r5 face] crisp, anti-aliased pupil edge
  // iris: radial fibres (stroma), crypts, a lighter collarette ring around the pupil, faint flecks, soft limbal ring
  float rr = clamp((r - ph * 0.9) / max(1.0 - ph * 0.9, 0.05), 0.0, 1.0);    // 0 at the pupil edge .. 1 at the limbus
  // [push-r8 face] (r7 port) angular jitter in FIBRE-PERIOD units (a fixed 0.14 rad shifted the 48/57-per-turn fibres by a whole
  // period: wood grain and a whorl); fine fibres get a tiny radially smooth jitter, no spiral (r) term
  float jn = texture(uNoise, vec3(ang * (5.0 / 6.2831853), r * 0.18, vSide * 0.5 + 0.8)).r - 0.5;
  float angJ = ang + jn * 0.05;   // [push-r5 face] 0.35 -> 0.14: fibres run as radial spokes, not wood grain
  // [push-r6 face] whole periods per turn (13/26/57/48): no seam where atan wraps, and almost no spiral ('@' swirl in the far iris)
  float fib = texture(uNoise, vec3(angJ * (13.0 / 6.2831853), r * 0.25, vSide * 0.5 + 0.1)).b;
  float fibR = texture(uNoise, vec3(ang * (48.0 / 6.2831853) + jn * 0.12, r * 0.12, vSide * 0.5 + 0.7)).g;   // fine radial fibres
  float fib2 = texture(uNoise, vec3(angJ * (26.0 / 6.2831853), r * 0.7, vSide * 0.5 + 0.6)).g;
  float fib3 = texture(uNoise, vec3(ang * (57.0 / 6.2831853) + jn * 0.12, r * 1.4, vSide * 0.5 + 0.3)).r;
  float mott = texture(uNoise, vec3(ip * 1.6, vSide * 0.5 + 0.45)).g;   // [push-r8 face] 3.1 -> 1.6 (small blobs read as a whorl)   // cloudy kitten-iris mottling
  vec3 iris = mix(cIrisIn.rgb, cIrisOut.rgb, smoothstep(0.1, 0.9, rr + (fib - 0.5) * 0.25));
  float stroma = 0.62 + 0.4 * (fib - 0.25) + 0.25 * (fib2 - 0.5) + 0.22 * (fib3 - 0.5) + 0.22 * (fibR - 0.5);   // [push-r11 face] fine fibres 0.5/0.55 -> 0.22: bicycle spokes
  float cloud = texture(uNoise, vec3(ip * 0.9 + 0.3, vSide * 0.5 + 0.25)).b;   // [push-r11 face] low-frequency smoky clouding
  iris *= 0.4 * stroma * (0.85 + 0.3 * mott) * (0.62 + 0.76 * cloud);                                                    // [push-r5 face] 0.34 -> 0.4, more fibre contrast
  iris *= 1.0 - 0.35 * smoothstep(0.62, 0.8, fib2) * smoothstep(0.25, 0.6, rr);                  // crypts
  iris *= 1.0 + 0.3 * smoothstep(0.22, 0.0, abs(rr - 0.18 - (fib2 - 0.5) * 0.12));              // collarette
  iris = mix(iris, iris * vec3(1.05, 1.0, 0.7) * 1.15, smoothstep(0.62, 0.78, fib2) * 0.45 * (1.0 - rr)); // amber flecks
  // [push-r11 face] radial value ramp: the outer iris darker and greener, the inner third warmer and lighter (photo: smoky outside, amber-grey at the pupil)
  iris *= mix(vec3(1.0), vec3(0.6, 0.68, 0.64), smoothstep(0.45, 1.0, rr));
  iris = mix(iris, iris * vec3(1.2, 1.08, 0.82), smoothstep(0.38, 0.05, rr) * 0.6);
  iris *= mix(1.0, 0.5, smoothstep(0.74, 1.0, r));   // [push-r11 face] wider, darker limbal ring (0.88-1 -> 0.62)                                             // [push-r5 face] narrow limbal ring ([push-r6 face] 0.38 -> 0.62: the dark ring + bright rim read as a glass bead)
  iris *= mix(0.6, 1.0, smoothstep(0.0, 0.06, rr));                                             // pupil ruff
  iris *= mix(0.5, 1.0, smoothstep(0.15, 0.7, dot(normalize(vF), V)));   // [push-r11 face] eye near profile: the iris sinks into its socket and reads dark (photo side view), not a lit glass dome
  iris = mix(iris, vec3(0.003, 0.0033, 0.004), pupil);   // [push-r11 repair] .005 -> .003: the pupil read milky grey at 4x   // [push-r11 face] 0.0015 -> 0.005: deep, not ink-black
  // sclera (barely visible in cats)
  vec3 sclera = vec3(0.3, 0.22, 0.17);
  // [push-r2 face] caruncle / third-eyelid edge: moist dusky pink at the inner (medial) corner, darker toward the lids
  sclera = mix(sclera, vec3(0.42, 0.2, 0.18), smoothstep(-0.45, -0.8, q.x) * smoothstep(0.55, 0.1, abs(q.y + 0.08)));
  vec3 albedo = mix(sclera * 0.6, iris, corneaW * smoothstep(1.12, 1.0, r) + (1.0 - corneaW) * 0.0);
  // [push-r5 face] conjunctiva past the limbus: shaded, and a small dusky caruncle wedge at the inner corner (was sclera*0.16 = black hole)
  float caru = smoothstep(-0.5, -0.75, q.x) * smoothstep(0.35, 0.05, abs(q.y + 0.1));
  albedo = mix(albedo, mix(sclera * 0.4, vec3(0.3, 0.16, 0.15), caru), (1.0 - corneaW));
  // light reaching the iris (through the cornea) + ambient, shadowed by the lids and socket
  vec3 L = uKeyDir.xyz;
  vec3 Ll = toLocal * L;
  float lit = clamp(Ll.z * 0.6 + 0.55, 0.0, 1.0);
  float lidShadow = 1.0 - smoothstep(0.22, 0.72, q.y) * 0.3;    // [push-r5 face] 0.66 -> 0.3: brow ambient only; the lid contact shadow below follows the lid
  lidShadow *= 1.0 - smoothstep(0.35, 0.8, -q.y) * 0.2;
  lidShadow *= 1.0 - smoothstep(0.5, 0.85, abs(q.x)) * 0.25;   // [push-r5 face] 0.55 -> 0.25: dark iris sides added to the ring outline
  vec3 col = albedo * (uKeyCol.rgb * uKeyDir.w * lit * 0.55 + hemi(N) * 0.7) * lidShadow;   // iris sits in the shade of the brow
  // caustic glow on the iris opposite the light (light focused by the cornea)
  col += iris * (1.0 - pupil) * smoothstep(0.2, 0.9, r) * max(0.0, dot(normalize(ip + 1e-4), -normalize(Ll.xy + 1e-4))) * 0.35 * uKeyDir.w * lidShadow;
  // [push-r4 face] continuous dark lid margin hugging the whole opening, through both canthi (it existed only as separate
  // top/bottom arcs on the lid shells, so the iris met the fur as a hard coin edge at the corners), plus the upper-lid shade
  float marg, upSh, men, lamq, betq, tear, euqI;
  {
    lamq = atan(q.x, q.z); betq = asin(clamp(q.y / max(length(q), 1e-4), -1.0, 1.0));
    float lamC = clamp(lamq, -LID_MED, LID_LAM);
    float tq = abs(lamC) / (lamC < 0.0 ? LID_MED : LID_LAM);
    float cq = pow(max(0.0, 1.0 - tq * tq), lamC < 0.0 ? LID_EXP : LID_EXPL);
    vec2 rotq = vSide < 0.5 ? uLids.xy : uLids.zw;
    float euq = LID_UP * cq + LID_TILT * lamq - rotq.x, elq = -LID_LO * cq + LID_TILT * lamq - rotq.y;
    // visible edge: the lid edges sit ~0.12 rad inside the formula (lid thickness + lash fur); the canthi are where the face
    // skin and fur cover the ball (~0.7 rad medially, ~0.88 laterally at mid height)
    float dArc = min(euq - betq, betq - elq) - MARG_LID;
    float dCan = (lamq < 0.0 ? MARG_MED : MARG_LAT) - abs(lamq) - 0.25 * betq * betq;
    float dIn = lamq < 0.0 ? min(dArc, dCan) : dArc;
    marg = 1.0 - smoothstep(MARG_IN, lamq < 0.0 ? mix(MARG_OUT, 0.1, smoothstep(0.2, 0.45, -lamq)) : MARG_OUT, dIn);   // [push-r8 face] (r7 port) soft medial margin
    // [push-r12 face] (r11 repair step 3, restored) lateral canthus: a soft shade that closes the corner instead of a
    // constant-longitude cut 0.05 rad wide (it drew a straight vertical seam across the iris near the outer corner)
    float mcq = 1.0 - smoothstep(0.0, 0.2, dCan);
    if (lamq >= 0.0) marg = max(marg, mcq * mcq);
    marg *= mix(0.25, 1.0, smoothstep(0.45, 0.85, abs(lamq) / (lamq < 0.0 ? MARG_MED : MARG_LAT)));   // [push-r4 repair] 0.35 -> 0.1 mid-arc: one lid line (two parallel arcs under the eye; heavy 'eyeliner' ring)   // the lid shells already draw the top/bottom arcs
    upSh = smoothstep(0.24, 0.0, euq - betq - MARG_LID);
    euqI = euq - (ip.y - q.y);   // [push-r11 face] lid height seen on the refracted iris plane   // [push-r5 face] soft contact shadow that follows the lid shape (and blinks)
    float dLo = betq - elq - MARG_LID;
    men = smoothstep(0.0, 0.012, dLo) * smoothstep(0.05, 0.022, dLo) * smoothstep(0.85, 0.4, abs(lamq) / LID_LAM);   // wet lower-lid meniscus
    tear = smoothstep(TEAR_C - 0.022, TEAR_C - 0.006, dLo) * smoothstep(TEAR_C + 0.014, TEAR_C + 0.002, dLo) * smoothstep(0.8, 0.35, abs(lamq) / LID_LAM);   // [push-r8 face] (r7 port) tear film on the visible lid edge
  }
  // [push-r11 face] the recessed iris sits in the upper lid's shade: a broad soft band over its top third (the iris, not the cornea)
  col *= 1.0 - 0.5 * smoothstep(0.62, 0.06, euqI - betq - MARG_LID) * corneaW * (1.0 - pupil);   // [push-r12 face] .38/.5 -> .5/.62: the brow and upper lid shade the eye (seated in the face)
  col *= 1.0 - 0.6 * upSh;   // [push-r10 face] 0.5 -> 0.6: the upper lid now overlaps the iris top and shades it
  col = mix(col, LID_MARGIN_COL * 0.28, marg * mix(0.6, 0.85, smoothstep(0.3, 0.5, -lamq)));   // [push-r8 face] (r7 port) inner corner in shade   // [push-r5 face] brown, 0.8 -> 0.6 (was near-black: eyeliner bezel)
  // wet cornea: environment reflection with Fresnel + a sharp catch-light
  vec3 R = reflect(-V, N);
  float F = 0.03 + 0.5 * pow(1.0 - max(dot(N, V), 0.0), 5.0);   // grazing cornea mostly hidden by the lids
  F *= mix(0.12, 1.0, corneaW) * (1.0 - 0.6 * marg);   // [push-r4 anatomy] no grey env sheen on the conjunctiva peeking out at the canthi
  float Fp = F * mix(1.0, 0.15, pupil * corneaW);   // [push-r12 face] 0.5 -> 0.15: no grey veil on the pupil   // [push-r5 face] keep the pupil inky
  col += envMap(reflect(-V, normalize(N + normalize(vU) * 0.7))) * 0.1 * men * (1.0 - pupil * corneaW) * (1.0 - marg);   // [push-r6 repair] no grey bar across the (bigger) pupil
  col = col * (1.0 - Fp) + envMap(R) * Fp * mix(0.55, 1.0, lidShadow);
  // [push-r11 face] clear dome over the iris: a broad, soft reflection of the bright room/ceiling over the upper cornea (also veils the top of the pupil)
  col += vec3(0.2, 0.215, 0.235) * 0.16 * mix(1.0, 0.35, tinyP) * smoothstep(-0.1, 0.8, R.y) * corneaW * (1.0 - marg) * (1.0 - 0.6 * upSh) * (1.0 - 0.95 * pupil * corneaW);   // [push-r12 face] not over the pupil (milky)
  // [push-r5 face] catchlights are added AFTER tone mapping (the curve would grey them): a crisp window, a tiny soft second
  // highlight (bounce from below-right) and a pinpoint key glint
  float vis = corneaW * (1.0 - marg) * mix(0.6, 1.0, lidShadow);
  // [push-r8 face] (r7 port) window placed relative to the VIEW (up-left of the camera): with the round cornea apex a world-fixed
  // window missed the far eye in 3/4 (one dead eye); the catchlight uses a normal with 1.8x its deviation from the eye axis
  // (the real cornea is more steeply curved than our dome). r6 window size and bars kept, corners a little rounder.
  vec3 upC = normalize(vec3(0.0, 1.0, 0.0) - V * V.y), rtC = cross(upC, V);
  vec3 Wc = normalize(mix(normalize(V * 0.8 + upC * 0.42 - rtC * 0.38), normalize(vec3(-0.5, 0.55, 0.67)), CATCH_WORLD));
  vec3 Fw = normalize(vF);
  // eye seen near profile: the steeper normal sheared the window into a big white parallelogram -> fade back to the plain normal
  float faceK = smoothstep(0.3, 0.75, dot(Fw, V));
  // [push-r9 face] an eye turned away from the camera (far eye in 3/4) pulls the window toward its own axis, so the
  // reflection lands inside the far cornea (reflect(-V, normalize(Fw + V)) == Fw) instead of on the masked limbus
  Wc = normalize(mix(Wc, Fw, 0.55 * smoothstep(0.97, 0.7, dot(Fw, V))));
  vec3 Ncl = normalize(N + (N - Fw * dot(N, Fw)) * CATCH_DEV * corneaW * faceK);
  vec3 Rcl = reflect(-V, Ncl);
  float tinyE = smoothstep(0.03, 0.09, length(fwidth(q)));
  // [push-r11 face] page size: the smaller r11 window covered too few pixels and the eyes lost their sparkle (less cute) -> r10 size there
  float cw = catchWin(Rcl, Wc, mix(CATCH_HALF, CATCH_HALF_R10 * 1.1, tinyE) * mix(1.0, CATCH_S, faceK), 0.35);
  float cwH = smoothstep(0.955, 0.998, dot(Rcl, Wc)); cwH *= cwH;   // [push-r11 face] faint bloom: the window seen through the tear film, not a cut-out
  // page size (eye a few px wide): the second highlight and the glint alias into a squiggle; keep the window's main lobe only
  cw *= mix(1.0, smoothstep(0.86, 0.94, dot(Rcl, Wc)), tinyE);
  float c2 = 0.5 * smoothstep(0.992, 0.999, dot(R, normalize(vec3(0.45, -0.25, 0.86)))) * (1.0 - pupil);   // [push-r11 face] never inside the pupil (glass-bead tell)
  float glint = pow(max(dot(R, L), 0.0), 1500.0);
  vec3 cl = vec3(0.94, 0.95, 0.97) * (mix(0.8, 0.92, tinyE) * cw + 0.09 * cwH * (1.0 - tinyE) + 0.16 * c2 * (1.0 - tinyE)) + uKeyCol.rgb * glint * 0.6 * (1.0 - tinyE);
  // [push-r9 repair] catchlight .92 -> .86 x (.94,.95,.97): just below pure white (a soft reflection, not a sticker)
  { float pupG = smoothstep(1.02, 1.3, pd); cl += vec3(0.62, 0.64, 0.66) * tear * 0.45 * pupG * corneaW * (1.0 - 0.6 * marg); }   // [push-r8 face] (r7 port) thin wet line on the lower lid, never across the pupil
  outColor = vec4(toSRGB(toneMap(col) + cl * vis), 1.0);
}
`;

  // ------------------------------------------------------------------ tongue / teeth
  const PARTS_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aBone;
layout(location = 3) in vec3 aLocal;
layout(location = 4) in float aMat;
out vec3 vWorld;
out vec3 vN;
out vec3 vLocal;
flat out float vMat;
void main() {
  int b = int(aBone + 0.5);
  vec4 r = uDQ[2 * b], d = uDQ[2 * b + 1];
  vec3 p = dqPoint(r, d, aPos);
  vN = qrot(r, aNormal); vWorld = p; vLocal = aLocal; vMat = aMat;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;
  const PARTS_FS = `
in vec3 vWorld;
in vec3 vN;
in vec3 vLocal;
flat in float vMat;
out vec4 outColor;
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos.xyz - vWorld);
  vec3 L = uKeyDir.xyz;
  vec3 albedo;
  float gloss;
  if (vMat < 2.5) {
    // tongue: pink, papillae texture, darker toward the back
    float pap = texture(uNoise, vWorld * 0.9).b;
    albedo = vec3(0.72, 0.24, 0.27) * (0.85 + 0.3 * pap) * mix(0.45, 1.0, smoothstep(-1.0, 0.2, vLocal.x));
    gloss = 0.5;
  } else {
    albedo = vec3(0.82, 0.78, 0.7) * mix(0.8, 1.0, vLocal.x);
    gloss = 0.6;
  }
  // inside the mouth: shadowed
  // [push-r1 face] occlusion grows toward the back of the mouth; little sky reaches inside
  float occl = vMat < 2.5 ? mix(0.1, 0.3, smoothstep(-1.0, 0.2, vLocal.x)) : 0.5;
  vec3 col = albedo * (uKeyCol.rgb * uKeyDir.w * clamp((dot(N, L) + 0.4) / 1.4, 0.0, 1.0) * 0.6 + hemi(N) * 0.45) * occl;
  vec3 H = normalize(L + V);
  col += uKeyCol.rgb * pow(max(dot(N, H), 0.0), 60.0) * gloss * 0.25;
  outColor = vec4(toSRGB(toneMap(col)), 1.0);
}
`;

  // ------------------------------------------------------------------ whiskers
  const WHISKER_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aTan;
layout(location = 2) in vec3 aRoot;
layout(location = 3) in vec4 aInfo;    // t, side, kind, seed
uniform int uHeadBone;
out float vAlpha;
out float vEdge;
out float vT;
out float vSeed;
out vec3 vWorld;
out vec3 vTan;
out float vHalf;
vec3 rotY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
void main() {
  float t = aInfo.x, side = aInfo.y, kind = aInfo.z;
  float fan = uParams2.y;
  float sgn = aRoot.x > 0.0 ? 1.0 : -1.0;
  float amp = kind < 0.5 ? 0.38 : (kind < 1.5 ? 0.12 : 0.2);
  float ang = -fan * amp * sgn;
  vec3 rel = rotY(aPos - aRoot, ang);
  vec3 tan = rotY(aTan, ang);
  // swept-back whiskers also lie flatter against the face
  rel.y -= max(0.0, -fan) * 0.06 * t * length(rel);
  vec4 r = uDQ[2 * uHeadBone], d = uDQ[2 * uHeadBone + 1];
  vec3 p = dqPoint(r, d, aRoot + rel);
  vec3 T = normalize(qrot(r, tan));
  // [push-r5 face] a small bias toward the camera so cheek fur does not chop the whiskers into dashes (not at the root)
  p += normalize(uCamPos.xyz - p) * 0.1 * smoothstep(0.05, 0.2, t);
  vec4 c0 = uViewProj * vec4(p, 1.0);
  vec4 c1 = uViewProj * vec4(p + T * 0.2, 1.0);
  vec2 s0 = c0.xy / c0.w * uViewport.xy * 0.5;
  vec2 s1 = c1.xy / c1.w * uViewport.xy * 0.5;
  vec2 dir = normalize(s1 - s0 + vec2(1e-5));
  vec2 perp = vec2(-dir.y, dir.x);
  float worldW = mix(kind < 0.5 ? 0.016 : 0.012, 0.002, pow(t, 1.2));   // [push-r9 face] mystacial root 0.019 -> 0.016: fine round hairs, not flat ribbons   // [push-r8 face] finer (0.22 -> 0.19 mm root) and tapering sooner   // [push-r5 face] ~0.25 mm root, stays thick longer, fine tip
  worldW *= kind < 0.5 ? 0.7 + 0.5 * fract(aInfo.w * 5.37) : 1.0;   // [push-r10 face] per-whisker thickness 0.7-1.2x
  float pxPerCm = uViewport.y * 0.5 * uViewport.w / c0.w;
  float wPx = worldW * pxPerCm;
  // [push-r5 face] prefiltered line: a >= 1 px core with a 1 px box-filtered skirt each side (constant brightness, no dashes)
  float core = max(wPx, 1.0);
  float drawPx = core + 2.0;
  vAlpha = clamp(wPx / core, 0.0, 1.0) * 0.85 * (1.0 - smoothstep(0.35, 1.0, t) * 0.85);   // translucent toward the tip ([push-r8 face] outer half fades out)
  // [push-r8 face] brow and cheek whiskers: roots sink into the fur (fade in over the first quarter), cheek ones at 0.6
  if (kind > 0.5) vAlpha *= smoothstep(0.0, 0.28, t) * (kind < 1.5 ? 1.0 : 0.6);
  vEdge = side * drawPx * 0.5; vHalf = 0.5 * core; vT = t; vSeed = aInfo.w; vWorld = p; vTan = T;
  c0.xy += perp * side * drawPx * 0.5 / (uViewport.xy * 0.5) * c0.w;
  gl_Position = c0;
}
`;
  const WHISKER_FS = `
in float vAlpha;
in float vEdge;
in float vT;
in float vSeed;
in vec3 vWorld;
in vec3 vTan;
in float vHalf;
out vec4 outColor;
void main() {
  float a = vAlpha * clamp(vHalf + 0.5 - abs(vEdge), 0.0, 1.0);
  // [push-r9 face] round hair: a bright core with edges fading (cylinder profile, matters only where the whisker is > 2 px wide)
  float xr = clamp(abs(vEdge) / (vHalf + 0.5), 0.0, 1.0);
  a *= mix(1.0, 0.5, xr * xr);
  // [push-r9 face] translucent and irregular: per-whisker opacity, and finer still on dark coats (a bright harp on black)
  float darkCoat = 1.0 - smoothstep(0.06, 0.2, dot(cBase.rgb, vec3(0.3, 0.55, 0.15)));
  a *= mix(mix(0.82, 0.68, darkCoat), 1.0, fract(vSeed * 13.7)) * mix(1.0, 0.8, darkCoat);   // [push-r9 repair] pale coats .68 -> .82 floor: whiskers on ginger/white muzzles had faded out
  if (a < 0.003) discard;
  vec3 V = normalize(uCamPos.xyz - vWorld);
  vec3 L = uKeyDir.xyz;
  vec3 T = normalize(vTan);
  float tl = dot(T, L);
  vec3 base = cWhisker.rgb;
  if (vSeed < cWhisker.a) base = vec3(0.025, 0.02, 0.018);
  if (vSeed > 0.85 && cWhisker.a > 0.5) base = vec3(0.8, 0.78, 0.75);
  vec3 H = normalize(L + V);
  float th = dot(T, H);
  float spec = pow(sqrt(max(0.0, 1.0 - th * th)), 140.0);
  float back = pow(clamp(dot(-V, L), 0.0, 1.0), 3.0);
  // [push-r5 face] bright translucent keratin: more sky + key, a crisp glint along the curve, light through from behind
  vec3 col = base * (uKeyCol.rgb * uKeyDir.w * sqrt(max(0.0, 1.0 - tl * tl)) * 0.55 + uSky.rgb * mix(0.8, 0.65, darkCoat)) + uKeyCol.rgb * spec * 0.7 + base * uKeyCol.rgb * back * 0.4;
  col = max(col, base * 0.5);   // [push-r8 face] floor .8 -> .5 (tonal variation along the whisker)
  col *= (0.75 + 0.25 * fract(vSeed * 7.31)) * mix(0.82, 1.0, smoothstep(0.0, 0.3, vT));   // [push-r8 face] per-whisker brightness, slightly darker root third   // [push-r6 face] never darker than its own keratin: shaded brow whiskers drew grey scratches on white faces
  outColor = vec4(toSRGB(toneMap(col)) * a, a);
}
`;

  // ------------------------------------------------------------------ ground: contact AO + key-light capsule shadows
  const GROUND_VS = `
layout(location = 0) in vec2 aXZ;
out vec3 vWorld;
void main() {
  vec3 p = vec3(aXZ.x, uParams.z, aXZ.y);
  vWorld = p;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;
  const GROUND_FS = `
in vec3 vWorld;
out vec4 outColor;
uniform vec4 uCaps[64];
uniform int uCapCount;
uniform vec3 uShadowDir;
void main() {
  vec3 P = vWorld;
  float occ = 0.0;
  float sh = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= uCapCount) break;
    vec4 A = uCaps[2 * i], B = uCaps[2 * i + 1];
    vec3 a = A.xyz, b = B.xyz;
    vec3 ab = b - a;
    float t = clamp(dot(P - a, ab) / max(dot(ab, ab), 1e-5), 0.0, 1.0);
    float r = mix(A.w, B.w, t);
    vec3 c = a + ab * t;
    vec3 d = c - P;
    float dl = max(length(d), 1e-3);
    // ambient occlusion of a sphere over an upward-facing point, kept local (contact shadow)
    float o = 0.55 * pow(r / max(dl, r * 0.9), 1.6) * clamp(d.y / dl + 0.15, 0.0, 1.0) * (1.0 - smoothstep(r * 1.7, r * 3.8, dl));   // [push-r9 body] 2.0/4.5 -> 1.7/3.8: less wide grey smear
    o += 0.7 * pow(r / max(dl, r * 0.92), 5.0) * clamp(d.y / dl + 0.05, 0.0, 1.0) * (1.0 - smoothstep(r * 0.8, r * 1.9, abs(d.y)));   // [push-r9 body] crisp contact darkening right under paws / body touching the floor
    occ = 1.0 - (1.0 - occ) * (1.0 - clamp(o, 0.0, 0.62));
    // soft shadow along a nearly overhead light: closest approach of the ray to the segment
    vec3 rd = uShadowDir;
    vec3 w0 = P - a;
    float bb = dot(rd, ab), cc = dot(ab, ab), dd = dot(rd, w0), ee = dot(ab, w0);
    float den = max(cc - bb * bb, 1e-5);
    float tt = clamp((ee - bb * dd) / den, 0.0, 1.0);
    float ss = max(dot(a + ab * tt - P, rd), 0.0);
    float rr = mix(A.w, B.w, tt);
    float dist = length(P + rd * ss - (a + ab * tt));
    float pen = rr * 0.34 + ss * 0.16;   // [push-r9 body] penumbra ~25% tighter
    sh = max(sh, (1.0 - smoothstep(rr - pen * 0.5, rr + pen, dist)) * smoothstep(0.0, 1.2, ss));
  }
  float dark = 1.0 - (1.0 - clamp(occ, 0.0, 1.0) * 0.78) * (1.0 - sh * 0.26);
  // fade toward the edges of the shadow quad
  dark *= smoothstep(25.0, 17.0, abs(P.x)) * smoothstep(-33.0, -24.0, P.z) * smoothstep(21.0, 14.0, P.z);
  outColor = vec4(0.0, 0.0, 0.0, clamp(dark, 0.0, 0.85));
}
`;

  // ------------------------------------------------------------------ explicit hair strands (variant B: strands-first)
  // One instance per strand (kitten/model.js furStrands); gl_VertexID walks a camera-facing tapered ribbon of
  // uStrand.x segments (triangle strip). Colour, depth-in-coat self-shadow and AO are evaluated per vertex; the
  // anisotropic (Kajiya-Kay / Marschner-like R, TRT, TT) lighting per fragment. Drawn opaque with alpha-to-coverage
  // into the multisampled offscreen target: location 0 carries the coverage alpha, location 1 the colour (alpha 1),
  // so the MSAA resolve gives correctly premultiplied, order-independent hair.
  const STRAND_VS = `
#define BODY_LOCK 1.0
#define BODY_LEAN 0.35  // [push-r12 body] body coat lies closer along the flow
#define EAR_B vec3(1.72, 9.73, 3.97)   // [push-r12 body] ear base (pattern space, x mirrored)
#define EAR_A (0.9 * vec3(1.73, 3.17, -0.2))   // ear axis base -> tip
#define EAR_BR 1.25                    // reach of the root fur bridge (cm)
#define EAR_BRIDGE 1.0                 // extra length of the bridging hair
layout(location = 0) in vec3 aRootB;   // bind position (aRoot below is its pattern-space image, see patP)
layout(location = 1) in vec4 aNrm;
layout(location = 2) in vec4 aComb;
layout(location = 3) in uvec4 aBones;
layout(location = 4) in vec4 aWeights;
layout(location = 5) in vec4 aFur;
layout(location = 6) in vec4 aCoat;
layout(location = 7) in vec4 aClump;
layout(location = 8) in vec4 aRnd;
uniform vec4 uStrand;     // x segments, y root width (cm), z width multiplier (fewer strands -> wider), w min width px
uniform vec4 uStrand2;    // x clump strength, y self-shadow density (1/cm), z flyaway amount, w clump max (cm)
out vec3 vWorld;
out vec3 vT;
out vec3 vN;
out vec3 vAlb;
out vec4 vLit;            // x key visibility (self-shadow), y ambient occlusion, z h, w coverage alpha
out float vSmall;         // [push-r8 body] (r7 port b) page-size weight (coverage snapping in the FS)
out float vPaw;           // [push-r2 body] 1 on the paws (weaker rim / back-light halo)
out float vChin;          // [push-r8 face] chin zone weight (no dark sheen on the chin ledge)
out float vSheen;         // [push-r4 repair] per-strand gloss weight (short face hair: no sparkle)
out float vRimW;          // [push-r3 body] silhouette-halo weight: clumped, strong on the chest ruff / britches / cheeks, weak on legs and back
flat out int vKind;
float hsh(float x) { return fract(sin(x * 91.17 + 7.3) * 43758.5453); }
void main() {
  vec3 aRoot = patP(aRootB);
  int S = int(uStrand.x + 0.5);
  int k = gl_VertexID >> 1;
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  float h = float(k) / float(S);
  int kind = int(aRnd.z * 255.0 + 0.5);
  vKind = kind;
  vec3 bn = normalize(aNrm.xyz);
  int part = int(aCoat.z * 255.0 + 0.5);
  float len = aFur.x * FUR_SCALE * uParams2.w * (1.0 + 0.45 * uParams.x);
  if (kind != 2 && len < 0.015) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec4 r, d;
  skinDQ(aBones, aWeights, r, d);
  vec3 root = dqPoint(r, d, aRootB);
  vec3 n = normalize(qrot(r, bn));
  // [push-r8 body] (r7 port a) strands are vertex bound: a body root whose normal points well away from the camera is hidden
  // by the body (a hair of length L on a part of radius R clears the silhouette only within acos(R/(R+L)) of it)
  if (dot(n, normalize(uCamPos.xyz - root)) < -0.72 && part == 0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  Skin sk = bareSkin(aRoot, bn, aCoat, aFur, part);
  if (kind != 2 && sk.bare > 0.45) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec3 c = qrot(r, normalize(aComb.xyz));
  c = normalize(c - n * dot(c, n) + 1e-4);
  vec3 b = cross(n, c);
  float r1 = aRnd.x, r2 = aRnd.y, rw = aRnd.w;
  float lean = aFur.w * (1.0 - 0.7 * uParams.x);
  float L = len * (0.74 + 0.5 * rw) * (1.0 - 0.85 * chinShort(aRoot)) * (1.0 - 0.3 * ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.42, 6.75, 7.35), vec3(0.75, 0.45, 0.6)));   // [push-r2 face] short velvet pads, small chin ([push-r4 face] re-centred on the round-3/4 pads)
  if (part == 2) L *= 1.0 + 1.4 * smoothstep(0.15, 0.9, (aRoot.x > 0.0 ? uLids.x - uLids.y : uLids.z - uLids.w) / 1.36) * (1.0 - smoothstep(0.0, 0.04, aCoat.w)) * smoothstep(0.03, 0.07, len);   // [push-r4 face] closed lids wear the face's fur (no velvet pillows)
  float paw = smoothstep(1.35, 0.75, aRoot.y);   // [push-r2 body] paws: short, close fur (no glowing fuzz ball)
  vPaw = paw;
  vChin = chinZone(aRoot) * (kind == 0 && part != 2 ? 1.0 : 0.0);
  {
    vec3 ar = vec3(abs(aRoot.x), aRoot.y, aRoot.z);
    float rw0 = mix(0.18, 1.15, smoothstep(0.4, 0.85, hsh(aClump.w * 13.7 + 0.5)));            // clumps catch the light together ([push-r4 body] sparser: only scattered clumps glow, no even felt halo)
    rw0 *= mix(1.0, 0.5, smoothstep(3.6, 2.6, aRoot.y));                                         // legs: short close fur, little halo
    rw0 *= mix(1.0, 0.6, smoothstep(0.5, 0.85, bn.y) * smoothstep(3.5, 2.5, aRoot.z));           // back: lying coat
    float fluffy = max(ellM(ar, vec3(0.0, 5.2, 4.1), vec3(1.6, 1.3, 1.1)), max(ellM(ar, vec3(1.3, 3.9, -4.6), vec3(1.2, 1.1, 1.0)), ellM(ar, vec3(1.9, 7.4, 4.6), vec3(0.9, 0.9, 1.0))));
    vRimW = max(rw0, mix(rw0, 1.1, fluffy * (1.0 - 0.6 * ellM(ar, vec3(1.9, 7.4, 4.6), vec3(0.9, 0.9, 1.0)))));   // [push-r4 body] cheek tufts glow less (lion-mane halo)                                                    // chest ruff, britches, cheek tufts
  }
  // [push-r4 body] face and head fur shorter and sleeker (REALISM: face 0.3-0.5 cm, cheeks ~0.6): the long head coat drew a
  // lion-mane halo round the face; the crown and the lower cheek edge keep a little more length for the wispy outline
  if (kind != 2 && part != 1) {
    float faceM = smoothstep(2.4, 3.4, aRoot.z) * smoothstep(6.5, 7.3, aRoot.y);
    float keep = max(smoothstep(9.4, 10.0, aRoot.y), 0.5 * ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(2.0, 7.0, 4.2), vec3(0.8, 0.6, 1.0)));
    L *= 1.0 - 0.24 * faceM * (1.0 - keep);
  }
  if (kind != 2 && part == 1) L *= 1.3;   // [push-r5 body] ear backs: a furred back with a soft rim, not a flat card
  float tc = toeCleft(aRoot);
  L *= (1.0 - 0.22 * paw) * (1.0 - 0.75 * tc);
  // [push-r2 body] page size (few px per cm): silhouette strands a little shorter so their sub-pixel tips do not
  // dither into a speckled fringe through alpha-to-coverage (close-ups and hero shots are unaffected)
  vec4 clR = uViewProj * vec4(root, 1.0);
  float small = smoothstep(40.0, 22.0, uViewport.y * 0.5 * uViewport.w / clR.w);
  vSmall = small;
  float silR = 1.0 - abs(dot(n, normalize(uCamPos.xyz - root)));
  // [push-r3 body] page size: a sparse hashed ~3% of the longer body / cheek / ruff hairs stay as 1 px wisps that break the
  // silhouette (the uniform fade read as a felt toy); they are a little longer and are not faded
  float stray = step(0.988, hsh(r1 * 17.3 + rw * 3.1)) * step(0.45, len) * smoothstep(3.2, 3.8, aRoot.y) * smoothstep(7.0, 6.4, aRoot.y) * small * (kind == 2 ? 0.0 : 1.0);   // [push-r4 body] rarer, never on the head (1 px wisps round the face read scruffy)
  L *= mix(1.0 - 0.12 * small * smoothstep(0.6, 0.95, silR), 1.12, stray);
  // [push-r5 body] page size, legs and flanks only (head and chest ruff stay fluffy): a denser 2-4 px fringe instead of a
  // 6-10 px see-through glow - silhouette hairs a little shorter, their lower part more opaque, less leg halo
  float limbF = small * smoothstep(6.4, 5.6, aRoot.y) * (1.0 - ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.0, 5.2, 4.1), vec3(1.6, 1.3, 1.1))) * (kind == 2 ? 0.0 : 1.0) * (1.0 - stray);
  L *= 1.0 - 0.1 * limbF * smoothstep(0.6, 0.95, silR);
  vRimW *= 1.0 - 0.3 * limbF * smoothstep(3.6, 2.6, aRoot.y);
  float clumpK = uStrand2.x * (0.45 + 0.55 * smoothstep(0.3, 1.1, len));
  // [push-r8 body] (r7 body step 5) mid-distance locks on the longer body coat: stronger gathering, a per-lock lean and
  // darker valleys between locks, so the flanks / chest read as soft baby-fur locks, not an even combed plush
  float lockB = (kind == 0 || kind == 3) && part == 0 ? (1.0 - smoothstep(2.4, 3.4, aRoot.z) * smoothstep(6.5, 7.3, aRoot.y)) * smoothstep(0.3, 0.75, len) : 0.0;
  clumpK *= 1.0 + BODY_LOCK * lockB;
  lean = mix(lean, max(lean, 0.9), BODY_LEAN * lockB);
  clumpK = mix(clumpK, min(clumpK, 0.95), lockB);
  L *= 1.0 - 0.1 * lockB * smoothstep(0.6, 0.95, silR) * (1.0 - small);   // [push-r12 body] outermost body hairs a little shorter (tighter silhouette)   // [push-r12 body] tips gather onto the lock (no cross-over past the guide)
  if (kind == 0 && part == 0) clumpK *= 1.0 + 0.6 * smoothstep(2.4, 3.4, aRoot.z) * smoothstep(6.5, 7.3, aRoot.y);   // [push-r6 body] face hair gathers into small locks
  float jit = 0.2;
  float curlA = 0.05;
  float wMul = 1.0;
  if (kind == 1) { L *= 1.0 + 0.55 * uStrand2.z; clumpK *= 0.15; jit = 0.44; curlA = 0.12; wMul = 0.6;   // [push-r10 body] jit .55 -> .44, curl .16 -> .12: softer, less frizzy halo
    // [push-r9 body] back, flanks and haunches (behind the chest ruff): flyaways ~25 % shorter and calmer (static halo in profile)
    float bkF = smoothstep(3.2, 2.2, aRoot.z) * smoothstep(-6.0, -5.0, aRoot.z) * (1.0 - stray);
    L *= 1.0 - 0.33 * bkF; jit *= 1.0 - 0.35 * bkF;
    // [push-r11 body] head / face: flyaways shorter and calmer (the even glow round the head hid the single guard hairs)
    float hdF = smoothstep(1.4, 2.4, aRoot.z) * smoothstep(6.4, 7.2, aRoot.y);
    L *= 1.0 - 0.4 * hdF; jit *= 1.0 - 0.4 * hdF;
    // [push-r12 body] body flyaways (not the head / chest ruff): ~15 % shorter, calmer - the static halo round the body read as frizz
    float bdF = (1.0 - hdF) * (1.0 - ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.0, 5.2, 4.1), vec3(1.6, 1.3, 1.1)));
    L *= 1.0 - 0.15 * bdF; jit *= 1.0 - 0.3 * bdF;
    // [push-r13 body] half the flyaways go on the forehead / nose bridge (central head band) and the legs, where the photos
    // show smooth close-lying fur; the cheek ruff, chest and back keep theirs (even frizzy halo all round)
    float smoothZ = max(hdF * (1.0 - smoothstep(0.55, 1.1, abs(aRoot.x))), smoothstep(3.7, 2.7, aRoot.y));
    if (hsh(r1 * 41.3 + rw * 2.9) < 0.5 * smoothZ) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; } }   // [push-r10 body] .25/.3 -> .33/.35
  else if (kind == 3) { L *= 1.16; clumpK *= 0.6; jit = 0.28; wMul = 1.15; }
  else if (kind == 2) {
    // [push-r1 face] furnishings grow from the base and the inner rim of the lower pinna and never plume past the tip
    vec3 eb = vec3(1.72, 9.73, 3.97), ea = (0.9 * vec3(1.73, 3.17, -0.2));   // [push-r3 face] ear bone in pattern space (patP of skeleton earL head -> tail; [push-r5 anatomy] flared ear)
    float et = dot(vec3(abs(aRoot.x), aRoot.y, aRoot.z) - eb, ea) / dot(ea, ea);
    if (et > 0.66 + 0.24 * hsh(r1 * 31.7 + rw * 5.3)) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }   // [push-r9 repair] thins out gradually over et .52-.76 (r9 face's hard cull at .92 drew a pale streak + dark sawtooth edge up to the tip); [push-r9 face] 0.7 -> 0.92
    // [push-r5 body] fewer, longer, thicker furnishings gathered into tufts with shaded roots (thousands of sub-pixel hairs
    // averaged into a smooth white haze)
    L = 1.5 * (0.55 + 0.5 * rw) * mix(1.0, 0.45, smoothstep(0.4, 0.95, et));   // [push-r10 face] 1.25 -> 1.5, reaches higher (cull .52 -> .66): white furnishings fill the cup (reference ginger)
      // [push-r9 face] long fan from the lower cup, short fine hair near the tip
    // [push-r13 body] the tuft parameters had been swallowed into the comment above (furnishings fell back to coat defaults:
    // an even fine haze); restored, and the lower half of the cup grows longer pale fans (reference ginger / tabby cups)
    clumpK = 0.6; jit = 0.35; curlA = 0.1; wMul = 0.75; lean = 0.55;
    L *= 1.0 + 0.35 * (1.0 - smoothstep(0.25, 0.55, et));
  }
  // [push-r10 body] face-fur structure: low-frequency direction breaks (soft partings / swirls) over the cheeks, brow and
  // crown, and a few soft cheek tufts (gathered locks, a little longer, standing a touch and pointing out/back) - the face
  // read as an airbrushed even nap. Kept away from the eye rims, the whisker pads and the nose.
  float guardW = 0.0;
  if (kind == 0 && part == 0) {
    vec3 ar = vec3(abs(aRoot.x), aRoot.y, aRoot.z);
    float faceM = smoothstep(2.2, 3.2, aRoot.z) * smoothstep(6.6, 7.4, aRoot.y);
    float eyeD = distance(aRoot, aRoot.x > 0.0 ? EYE_L : EYE_R);
    float awayEye = smoothstep(EYE_RADIUS + 0.2, EYE_RADIUS + 0.55, eyeD);
    float padZ = max(ellM(ar, vec3(0.42, 6.7, 5.85), vec3(0.95, 0.65, 0.9)), ellM(ar, vec3(0.0, 7.4, 6.2), vec3(0.45, 0.6, 0.6)));
    float flowK = faceM * awayEye * (1.0 - padZ) * mix(1.0, 0.35, smoothstep(8.1, 8.6, aRoot.y) * smoothstep(1.3, 0.8, ar.x));   // [push-r11 body] forehead: calmer flow (direction breaks smeared the tabby lines)
    float ang = (texture(uNoise, aRoot * (1.0 / 1.3) + 0.71).g - 0.5) * FACE_FLOW * flowK;
    c = normalize(c * cos(ang) + b * sin(ang)); b = cross(n, c);
    float cheekZ = ellM(ar, vec3(1.85, 7.45, 4.65), vec3(0.75, 0.7, 0.85)) * awayEye * (1.0 - padZ);
    float tuft = cheekZ * smoothstep(0.55, 0.75, hsh(aClump.w * 5.31 + 0.17));
    vec3 outB = normalize(vec3(sign(aRoot.x) * 0.75, -0.25, -0.55));
    vec3 cT = outB - n * dot(outB, n);
    if (dot(cT, cT) > 1e-4) { c = normalize(mix(c, normalize(cT), 0.55 * tuft)); b = cross(n, c); }
    L *= 1.0 + CHEEK_TUFT * tuft;
    clumpK *= 1.0 + 1.2 * tuft;
    lean *= 1.0 - 0.22 * tuft;
    // a few longer pale guard hairs fanning off the cheeks (reference ginger / tabby)
    guardW = cheekZ * step(0.955, hsh(r1 * 41.3 + rw * 2.9)) * (1.0 - small);
    L *= 1.0 + 0.7 * guardW; jit += 0.15 * guardW; clumpK *= 1.0 - 0.8 * guardW;
  }
  // [push-r12 body] fur bridge over the ear roots: head hair just in front of / beside the ear base grows a little longer and
  // sweeps up along the ear, so the cranium outline never cuts a hard skull-cap contour across the pink cup
  if (kind != 2 && part == 0 && aRoot.y > 8.6) {
    vec3 ar = vec3(abs(aRoot.x), aRoot.y, aRoot.z);
    vec3 dE = ar - EAR_B;
    float erB = (1.0 - smoothstep(EAR_BR * 0.45, EAR_BR, length(dE * vec3(1.0, 1.4, 1.0)))) * smoothstep(-0.25, 0.2, dot(dE, EAR_A));
    if (erB > 0.0) {
      vec3 eaW = qrot(r, normalize(vec3(sign(aRoot.x) * EAR_A.x, EAR_A.y, EAR_A.z)));
      vec3 cE = eaW - n * dot(eaW, n);
      if (dot(cE, cE) > 1e-4) { c = normalize(mix(c, normalize(cE), 0.7 * erB)); b = cross(n, c); }
      L *= 1.0 + EAR_BRIDGE * erB; lean = mix(lean, 0.45, 0.5 * erB); clumpK *= 1.0 + 0.5 * erB;
    }
  }
  // [push-r11 body] sparse long pale GUARD hairs standing out of the cheek ruff, the jaw line and the head outline (ginger photo:
  // single crisp hairs crossing the face outline). Fine, straight, unclumped, leaning out/back; never at page size (1 px wisps
  // read scruffy) and never round the eyes, pads or nose.
  float guardO = 0.0;
  float gH = hsh(r2 * 57.1 + r1 * 13.7);
  if ((kind == 0 || kind == 3) && part == 0 && gH > 1.0 - 1.1 * GUARD_FRAC && aRoot.z > 1.4 && aRoot.y > 6.4 && small < 1.0) {   // cheap early-out: ~95 % of hairs skip
    vec3 ar = vec3(abs(aRoot.x), aRoot.y, aRoot.z);
    float headZ = smoothstep(1.4, 2.4, aRoot.z) * smoothstep(6.4, 7.2, aRoot.y);
    float eyeD = distance(aRoot, aRoot.x > 0.0 ? EYE_L : EYE_R);
    float padZ = max(ellM(ar, vec3(0.42, 6.7, 5.85), vec3(1.0, 0.7, 0.95)), ellM(ar, vec3(0.0, 7.4, 6.2), vec3(0.55, 0.75, 0.7)));
    float cheekS = smoothstep(1.0, 1.7, ar.x) * smoothstep(8.9, 8.3, aRoot.y);   // cheek ruff / jaw sides
    float crownS = smoothstep(9.3, 9.9, aRoot.y) * (1.0 - cheekS);                  // crown outline (sparser: upright dark wisps read scruffy)
    float zone = headZ * smoothstep(EYE_RADIUS + 0.3, EYE_RADIUS + 0.7, eyeD) * (1.0 - padZ);
    float gf = GUARD_FRAC * (1.1 * cheekS + 0.6 * smoothstep(1.0, 1.7, ar.x) * (1.0 - cheekS) * smoothstep(9.5, 9.0, aRoot.y)) * smoothstep(-0.4, -0.1, n.y);   // [push-r11 repair] no crown 'antennae', none hanging under the jaw: cheek ruff + side outline only
    guardO = zone * step(1.0 - gf, gH) * (1.0 - small);
    if (guardO > 0.0) {
      vec3 outG = normalize(vec3(sign(aRoot.x) * 0.85, 0.1 + 0.25 * crownS, -0.55 - 0.4 * crownS));
      vec3 cG = outG - n * dot(outG, n);
      if (dot(cG, cG) > 1e-4) { c = normalize(mix(c, normalize(cG), 0.6 * guardO)); b = cross(n, c); }
      L = max(L, 0.35) * (1.0 + GUARD_LEN * guardO); lean *= 1.0 - 0.45 * guardO; jit = mix(jit, 0.08, guardO); clumpK *= 1.0 - 0.9 * guardO;
      curlA = mix(curlA, 0.03, guardO); wMul *= mix(1.0, 0.95, guardO);
    }
  }
  float a1 = r1 * 6.2832, a2 = (aClump.w * 0.5 + 0.5) * 6.2832;
  vec3 j1 = c * cos(a1) + b * sin(a1);
  vec3 j2 = c * cos(a2) + b * sin(a2);
  // [push-r1 face] short face hair follows the comb closely (no hedgehog spikes around the eyes and nose)
  float combK = mix(0.3, 1.0, smoothstep(0.15, 0.6, len));
  vec3 dir0 = normalize(n * (1.0 - 0.55 * lean) + c * (0.6 * lean) + (j1 * jit + j2 * (0.22 + 0.16 * lockB)) * (kind == 0 ? combK : 1.0));
  if (kind == 2) dir0 = normalize(n * 0.85 + c * 0.75 + j1 * jit);   // [push-r3 face] tufts stand out of the cup (were a flat mat)
  // [push-r5 anatomy] the laid-down face hair (baked lean >= ~0.9) lies ~15-25 deg off the skin, so the brow, stop, socket and
  // muzzle break show through instead of a velvet pile filling every hollow
  if (kind == 0 && part != 1) dir0 = normalize(mix(dir0, normalize(c + 0.25 * n), 0.5 * smoothstep(0.82, 0.94, aFur.w) * (1.0 - guardO)));
  // [look-B] whisker-pad fur hangs down over the lip line (the mouth is hidden under the pads)
  float droop = max(ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.42, 6.66, 5.85), vec3(0.75, 0.4, 0.6)), 0.8 * ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.42, 6.52, 7.0), vec3(0.75, 0.3, 0.7)));   // [push-r4 face] + the round-3/4 pad underside
  if (kind != 2 && droop > 0.0) { dir0 = normalize(mix(dir0, normalize(vec3(sign(aRoot.x) * 0.45, -0.55, 0.6) + n * 0.4), 0.55 * droop)); L *= 1.0 + 0.35 * droop; }
  // chin fur brushes forward and up into the crease under the pads
  float chinUp = ellM(vec3(abs(aRoot.x), aRoot.y, aRoot.z), vec3(0.0, 6.3, 5.5), vec3(0.6, 0.3, 0.6));
  // [push-r1 face] chin fur lies back along the jaw toward the throat (forward-up chin fur read as a goatee tuft)
  if (kind != 2 && chinUp > 0.0) dir0 = normalize(mix(dir0, normalize(vec3(0.0, -0.45, -0.3) + n * 0.5), 0.6 * chinUp));
  vec3 off = qrot(r, aClump.xyz * uStrand2.w);
  float ph = r2 * 6.2832;
  vec3 curlV = b * cos(ph) + c * sin(ph);
  #define STRAND_P(hh) (root + L * (dir0 * (hh) + c * (0.5 * lean * (hh) * (hh)) + vec3(0.0, -0.16, 0.0) * (hh) * (hh)) + off * clumpK * pow((hh), 1.3) + curlV * (curlA * L * sin((hh) * 4.0 + ph) * (hh)))
  vec3 p = STRAND_P(h);
  vec3 p2 = STRAND_P(h + 0.03);
  vec3 T = normalize(p2 - p);
  // ribbon: camera facing, tapered, at least uStrand.w px wide (thinner hairs fade instead)
  vec4 cl = uViewProj * vec4(p, 1.0);
  vec4 cl2 = uViewProj * vec4(p + T * 0.05, 1.0);
  vec2 s0 = cl.xy / cl.w * uViewport.xy, s1 = cl2.xy / cl2.w * uViewport.xy;
  vec2 dir = normalize(s1 - s0 + vec2(1e-6, 0.0));
  vec2 perp = vec2(-dir.y, dir.x);
  float wCm = uStrand.y * uStrand.z * wMul * (0.7 + 0.6 * r2) * mix(1.0, 0.1, pow(h, 0.85));
  if (kind == 0) wCm *= mix(0.5, 1.0, smoothstep(0.2, 0.8, len));   // [push-r1 body] short face/paw hair is finer
  float pxPerCm = uViewport.y * 0.5 * uViewport.w / cl.w;
  float wPx = wCm * pxPerCm;
  // [refine] macro close-ups: real kitten hair is far finer than the width tuned for coverage at page size;
  // once a hair would be drawn wider than ~2.5 px, thin it (the undercoat shells keep the coat solid underneath)
  wPx *= mix(1.0, 0.45, smoothstep(2.5 * uStrand.w, 9.0 * uStrand.w, wPx));
  float drawPx = max(wPx, uStrand.w);
  float cov = wPx / drawPx;
  cov *= mix(1.0, mix(0.55, 1.0, smoothstep(0.15, 0.8, wPx)), small);   // [push-r2 body] sub-pixel tips fade out instead of speckling
  cov = mix(cov, max(cov, 0.6 * (1.0 - 0.5 * h)), stray);
  cov = mix(cov, max(cov, 0.6), limbF * (1.0 - smoothstep(0.45, 0.7, h)));   // [push-r5 body]
  cl.xy += perp * side * drawPx * 0.5 / (uViewport.xy * 0.5) * cl.w;
  gl_Position = cl;
  // colour along the hair
  float ear = part == 1 ? 1.0 : 0.0;
  // pattern lookup jittered per strand (~1.5 mm): stripe edges break up along the hair instead of reading as paint
  vec3 cp = aRoot + (vec3(hsh(r1 * 3.1), hsh(r2 * 5.7), hsh(rw * 9.3)) - 0.5) * 0.2;
  cp += aClump.xyz * uStrand2.w * mix(0.65, 0.35, step(0.5, cBase.a)) * lockB;   // [push-r13 body] brown tabby (saddle coat): weaker lock pull + crisper bar edges in coatColor (bars blurred into soft grey)
    // [push-r12 body] a lock takes its colour near its centre (big locks mixed the stripes into a haze)   // [push-r2 body] 0.12 -> 0.2: rougher stripe edges
  gMinify = small;
  gRaw = aRootB;
  vec3 alb = eyeRing(aRoot, coatColor(cp, bn, aCoat.x, aCoat.y, h, fract(r1 * 7.13 + r2), ear));
  if (kind == 2) alb = mix(alb, vec3(0.88, 0.82, 0.74), 0.85) * (0.85 + 0.3 * r2) * mix(0.9, 1.12, smoothstep(0.4, 1.0, h));   // [push-r5 body] bright tips
  if (kind == 2) alb = mix(mix(alb, cEar.rgb, 0.7), alb, smoothstep(0.15, 0.8, h));   // [push-r5 repair] 0.55/0.65 -> 0.7/0.8: warmer furnishings (the shaded cup read grey-blue)   // [push-r5 body] translucent roots take the pinna's pink   // pale cream furnishings ([push-r3 face] lighter: they read white in the photos)
  if (kind == 2) alb = mix(alb, alb * vec3(0.52, 0.49, 0.48), 1.0 - smoothstep(0.06, 0.2, dot(cBase.rgb, vec3(0.3, 0.55, 0.15))));   // [push-r9 repair] dusky grey furnishings on black / tuxedo (a bright cream slab with a cut-out edge)
  if (kind == 3) alb *= mix(1.0, 1.12, smoothstep(0.6, 1.0, h));
  // [push-r8 body] ear seen from the side: its fur and furnishings take the coat's colour and shading (no grey-white veil
  // over a pink card)
  float earSide = 0.0;
  if (part == 1) {
    vec3 vb = normalize(qrot(vec4(-r.xyz, r.w), uCamPos.xyz - root));
    earSide = smoothstep(0.55, 0.85, abs(vb.x));
    alb = mix(alb, mix(cBase.rgb, cLight.rgb, kind == 2 ? 0.3 : 0.45), earSide * (kind == 2 ? 0.9 : 0.35));
    // [push-r11 face] the FAR ear (camera on its medial side, e.g. cmp-side): its pale furnishings and lit-through look drew a
    // ghostly peach card above the head; it sits in the head's shadow and shows mostly coat-coloured back fur
    float farE = smoothstep(0.2, 0.6, -vb.x * sign(aRoot.x));
    alb = mix(alb, kind == 2 ? mix(alb, cBase.rgb, 0.85) * 0.7 : mix(alb, cBase.rgb, 0.4) * 0.82, farE);
  }
  if (part == 1 && kind != 2) alb = mix(alb, max(alb, vec3(0.8, 0.7, 0.58)), 0.1 * smoothstep(0.35, 1.0, h));   // [push-r12 body] .3 -> .1: pale rim tips drew a C line on the near ear in profile   // [push-r4 face] ear-rim hair tips pale and fuzzy (read as a dark outline)
  // [push-r5 body] tuft-scale value: each clump (guide seed aClump.w) gets its own value (+-12 %), hairs far from their guide
  // sit in the valley between tufts, and light tips on pale / tabby coats (the photo fur's light guard-hair tips over darker
  // gaps; one albedo per area read as felt). Mostly lightening, gated off dark coats (no grizzle on black / tuxedo).
  float gapV = 0.0, clLit = 1.0, litG = 0.0;
  if (kind != 2) {
    float lumA = dot(alb, vec3(0.3, 0.55, 0.15));
    float litC = smoothstep(0.04, 0.14, lumA);
    float sadK = min(1.0 - 0.7 * min(cBase.a, 1.0) * smoothstep(0.16, 0.06, lumA), 1.0 - 0.85 * gSad);   // [push-r10 body] + saddle mask   // [push-r9 body] brown-tabby saddle: fewer pale tips (the near-black back read grizzled mid-brown)
    litG = smoothstep(0.12, 0.3, lumA);   // [push-r6 body] pale / ginger coats only: crisp glints on short hair
    float faceF = smoothstep(2.4, 3.4, aRoot.z) * smoothstep(6.5, 7.3, aRoot.y);
    float eyeNr = faceF * (1.0 - smoothstep(EYE_RADIUS + 0.12, EYE_RADIUS + 0.45, distance(aRoot, aRoot.x > 0.0 ? EYE_L : EYE_R)));   // [push-r12 body] round the eye: no pale tips (salt speckle)
    float cv = hsh(aClump.w * 7.7 + 1.3);
    float clV = smoothstep(0.1, 0.4, len);
    alb *= mix(1.0, mix(0.85, 0.84, faceF) + mix(0.28, 0.3, faceF) * cv, clV * litC);   // body +-14 %, face +-10 % ([push-r6 body] face +-15 %)
    alb = mix(alb, max(alb, cTip.rgb * mix(0.9, 1.06, cv)), smoothstep(0.6, 1.0, h) * mix(0.32, 0.22, faceF) * litC * sadK * (1.0 - float(part == 1)) * (1.0 - eyeNr));
    gapV = smoothstep(0.25, 0.9, length(aClump.xyz) * uStrand2.w / mix(0.32, 0.5, lockB)) * smoothstep(mix(0.35, 0.14, faceF), mix(0.6, 0.34, faceF), len) * litC * mix(1.0, 0.85, faceF);   // [push-r11 body] face locks from ~0.15 cm (micro-shadow between locks)   // longer fur only ([push-r6 body] face/forehead from ~0.3 cm)
    clLit = mix(1.0, 0.86 + 0.26 * hsh(aClump.w * 3.9 + 0.7), clV * litC);   // tufts catch the key light unevenly
    // [push-r6 body] per-HAIR variation (the photo's crisp fur texture is single hairs of different value, not only tufts):
    // each hair +-13 % in value with a darker root, and a hashed ~18 % of 'guard' hairs carry a pale, crisp tip
    float hv = hsh(r1 * 23.1 + rw * 7.7), hg = hsh(r2 * 31.7 + r1 * 3.3);
    float hairK = litC * clV * (1.0 - float(part == 1)) * (kind == 0 || kind == 3 ? 1.0 : 0.5) * (1.0 - 0.7 * small);   // [push-r8 body] page size: per-hair noise -> pixel stipple
    alb *= mix(1.0, (0.82 + 0.36 * hv) * mix(0.8, 1.0, smoothstep(0.0, 0.45, h)), hairK);
    alb = mix(alb, max(alb, mix(cTip.rgb, cLight.rgb, 0.5) * 1.04), step(0.78, hg) * smoothstep(0.45, 0.95, h) * 0.45 * hairK * sadK * (1.0 - 0.5 * small) * (1.0 - eyeNr));   // [push-r13 body] guard pale tip .7 -> .45 (glitter specks on the dark page)
    alb = mix(alb, max(alb, mix(cLight.rgb, cTip.rgb, 0.35)), guardW * smoothstep(0.15, 0.6, h) * 0.75 * litC);   // [push-r10 body] pale cheek guard hairs
    alb = mix(alb, max(alb, mix(cLight.rgb, cTip.rgb, 0.4) * 1.02), guardO * smoothstep(0.08, 0.5, h) * 0.92 * litC * sadK);   // [push-r11 body] pale guard hairs (dark ones read scruffy)
  }
  // [push-r4 repair] short face/paw hair: its random directions turned the glossy sheen lobes into isolated bright specks
  // (salt-and-pepper on black / tuxedo cheeks); short hair keeps a soft, low-variance sheen
  vSheen = mix(mix(0.3, 0.8, litG), 1.0, smoothstep(0.25, 0.6, len));
  vSheen *= 1.0 - 0.55 * small;   // [push-r6 body] page size: the needle-sharp R lobe on sub-pixel hairs aliased into pale glitter specks (dark coats)   // [push-r6 body] pale coats: short face hair keeps a crisp glint (the salt-and-pepper was on dark coats)
  vAlb = alb;
  // self-shadowing: hair above this point along the key light (analytic depth in the coat) + the body terminator
  vec3 Lk = uKeyDir.xyz;
  float ndl = dot(n, Lk);
  float above = (1.0 - h) * L * aFur.z;
  float path = above / max(ndl + 0.3, 0.3);
  float vis = exp(-uStrand2.y * path) * smoothstep(-0.15, 0.35, ndl);
  float ao = mix(0.12, 1.0, aFur.y) * mix(mix(0.3, 0.55, smoothstep(0.6, 0.2, len)), 1.0, pow(h, 0.75));   // [push-r1 body] short hair: shallow coat, lighter roots
  { float lc = lipCrease(aRoot); ao = mix(ao, max(ao, 0.92), lc); vis = mix(vis, max(vis, 0.9), lc); }   // [push-r10 face] .85/.82 -> .92/.9   // [push-r3 face] no dark band between pads and chin
  { float ue = underEye(aRoot) * (kind == 0 && part != 2 ? 1.0 : 0.0); ao = mix(ao, max(ao, 0.85), ue); vis = mix(vis, max(vis, 0.6 * smoothstep(-0.3, 0.3, ndl) + 0.3), ue); }
  { float cl = chinLift(aRoot) * (kind == 0 && part != 2 ? 1.0 : 0.0) * smoothstep(0.1, 0.4, dot(alb, vec3(0.3, 0.55, 0.15))); ao = mix(ao, max(ao, CHIN_AO), cl); vis = mix(vis, max(vis, CHIN_DIFF), cl); }   // [push-r8 face] pale chins: soft fill (bounce from the chest)   // [push-r6 repair] no grey 'eye bags' in the hollow under the eye / beside the bridge
  { float sk2 = smoothstep(0.32, 0.08, len) * (kind == 0 && part != 2 ? 1.0 : 0.0) * smoothstep(4.2, 5.0, aRoot.y); /* [push-r2 body] face only: paws keep their self-shadow */ ao = mix(ao, max(ao, 0.6), sk2); vis = mix(vis, max(vis, 0.5), sk2); }   // [push-r11 body] .68/.55 -> .6/.5: a little depth inside the short face fur   // short face hair: little self-shadow
  if (kind == 2) { vis = mix(0.5 + 0.45 * vis * mix(0.7, 1.0, h), vis, earSide); ao = mix(max(ao, 0.6), ao, earSide) * mix(0.8, 1.0, h); }   // [push-r6 face] floors .36/.45 -> .5/.6: the shaded tufts drew a mauve-grey band across the cup   // [push-r5 body] floor .45 -> .3: tufts have shaded roots
  else if (part == 1) { vis = mix(0.5, 1.0, vis); ao = max(ao, 0.62); }   // [push-r5 body] .62/.72 -> .5/.62: the ear back read as a pale card   // thin ear: light passes through, no dark rim ([push-r4 face] lighter: the rim hairs read as a dark outline)
  else if (part == 2) { vis = max(vis, 0.35 * smoothstep(-0.15, 0.35, ndl)); ao = max(ao, 0.45); }   // [push-r3 face] lids are welded face skin: face-like hair shading (was ao <= 0.6, albedo x0.8)   // [push-r2 face] lid hairs sit in the brow shade (no cornflakes)   // [push-r1 body] lid-hair floor follows the terminator (no lit specks on the fill side)    // [push-r1 face] lid hairs: no dark fragments under the eye
  ao *= 1.0 - 0.75 * tc; vis *= 1.0 - 0.55 * tc;
  float sadL = step(0.5, cBase.a); vis *= mix(1.0, 0.56 - mix(0.17, 0.2, sadL) * lockB * BODY_LOCK, gapV * (1.0 - mix(0.92, 0.85, sadL) * h)) * clLit; ao *= mix(1.0, 0.68 - mix(0.13, 0.16, sadL) * lockB * BODY_LOCK, gapV * (1.0 - mix(0.92, 0.85, sadL) * h));   // [push-r13 repair] non-saddle coats: half the extra valley depth (ginger haunch stripes read as round dirty blotches)   // [push-r13 body] body locks: deeper, taller valleys (partings with self-shadow)   // [push-r9 body] .62/.74 -> .56/.68: deeper valleys between locks   // [push-r5 body] shaded valleys between tufts
  if (part == 1 && kind != 2) {
    // [push-r4 repair] ear hairs seen edge-on (the pinna's rim in profile / front views) pile up their dark roots into one
    // hard line: lift them to the lit-through tone of the thin rim
    float eoS = smoothstep(0.55, 0.95, 1.0 - abs(dot(n, normalize(uCamPos.xyz - root)))) * (1.0 - 0.35 * earSide);   // [push-r11 face] 0.7 -> 0.35: the near ear's back edge drew a dark C contour in cmp-side   // [push-r8 body] no pale rim line in profile
    ao = mix(ao, 1.0, 0.8 * eoS); vis = mix(vis, max(vis, 0.62), eoS);   // [push-r12 body] .85 -> .62: rim hairs no brighter than the ear back
  }
  if (kind != 2) { vec2 oc = volOcc(p, n); if (part == 1) oc = mix(oc, vec2(1.0), 0.75); /* [push-r4 repair] thin ear: no body occlusion (rim hairs read as a dark outline) */ ao *= mix(1.0, oc.x, 0.85); vis *= oc.y; }   // [push-r3 body] deep shade under the head / between the legs
  { float lightA = lightAlb(alb) * (kind == 2 ? 0.0 : 1.0); ao = mix(ao, max(ao, 0.75), lightA); vis = mix(vis, max(vis, 0.45 * smoothstep(-0.6, 0.3, dot(n, uKeyDir.xyz))), lightA); }   // [push-r8 body] white fur: shallow shade
  vLit = vec4(vis, ao, h, cov * (1.0 - 0.35 * smoothstep(0.75, 1.0, h)));
  vWorld = p; vT = T; vN = n;
}
`;
  const STRAND_FS = `
in vec3 vWorld;
in vec3 vT;
in vec3 vN;
in vec3 vAlb;
in vec4 vLit;
in float vSmall;
in float vPaw;
in float vChin;
in float vRimW;
in float vSheen;
flat in int vKind;
layout(location = 0) out vec4 outCoverage;
layout(location = 1) out vec4 outColor;
void main() {
  vec3 T = normalize(vT);
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos.xyz - vWorld);
  vec3 L = uKeyDir.xyz;
  vec3 alb = vAlb;
  float vis = vLit.x, ao = vLit.y, h = vLit.z;
  float tl = dot(T, L);
  float kd = sqrt(max(0.0, 1.0 - tl * tl));
  vec3 key = uKeyCol.rgb * uKeyDir.w;
  float wrapK = clamp((dot(N, L) + 0.25) / 1.25, 0.0, 1.0);   // [push-r1 body] body-normal wrap: fill side falls off
  vec3 col = alb * key * mix(1.0, kd, 0.5) * vis * mix(wrapK, 1.0, 0.25 * h);
  // [push-r2 body] multiple scattering inside the coat: light that diffused through many hairs is tinted by the
  // albedo again and again (albedo^n), so shaded fur stays warm and saturated instead of going grey
  col += key * msAlb(alb) * (1.0 - vis) * (0.15 + 0.2 * smoothstep(0.45, 0.8, dot(alb, vec3(0.333)))) * smoothstep(-0.45, 0.35, dot(N, L)) * mix(0.6, 1.0, ao);   // [push-r6 repair] light fur (white muzzle / white coat) scatters more into its shade: warm cream, not cold grey
  col += alb * hemi(N) * ao * 0.64 + msAlb(alb) * hemi(N) * ao * 0.24;   // [push-r9 body] .7/.26 -> .64/.24: key/fill ratio up
  col += (alb + 0.3 * msAlb(alb)) * camFill(N, V, dot(N, L)) * mix(0.6, 1.0, ao) * mix(0.55, 1.0, vis + 0.3 * h) * lightAlb(alb);   // [push-r8 body]
  { float midA = smoothstep(0.12, 0.26, dot(alb, vec3(0.3, 0.55, 0.15))) * (1.0 - lightAlb(alb) / LIGHT_FILL);   // [push-r10 body] mid coats (ginger): a soft camera-side bounce in the key's shade (the side view read ruddy brown)
    col += alb * camFill(N, V, dot(N, L)) * mix(0.6, 1.0, ao) * 0.55 * midA; }
  col += darkSheen(alb, N, V, dot(N, L)) * (0.4 + 0.6 * h) * mix(0.5, 1.0, ao) * (1.0 - 0.9 * vChin);   // [push-r8 face]
  // R (white, shifted toward the root) and TRT (coloured, shifted toward the tip) lobes
  vec3 H = normalize(L + V);
  vec3 T1 = normalize(T + N * 0.12), T2 = normalize(T - N * 0.2);
  float t1 = dot(T1, H), t2 = dot(T2, H);
  float sR = pow(sqrt(max(0.0, 1.0 - t1 * t1)), 140.0);
  float sTRT = pow(sqrt(max(0.0, 1.0 - t2 * t2)), 28.0);
  col += key * vis * (sR * (0.05 + 0.12 * cB.w) * vSheen + sTRT * 0.22 * alb) * smoothstep(0.1, 0.6, h + 0.2);
  // [push-r4 body] glossy dark coats (black / tuxedo): a broad, slightly warm sheen band along the comb shows the body's form
  // (a near-black coat with only the needle-sharp R lobe read as a formless blob); negligible on pale coats (gloss^2)
  float sRb = pow(sqrt(max(0.0, 1.0 - t1 * t1)), 10.0) * pow(max(dot(N, H), 0.0), 5.0);   // body-normal gated: highlights sit on the surfaces facing the key
  col += key * vis * sRb * (1.6 * cB.w * cB.w) * vSheen * vec3(1.0, 0.93, 0.85) * smoothstep(0.2, 0.7, h + 0.1);
  // TT: light through back-lit hairs (thin tips glow)
  float back = pow(clamp(dot(-V, L), 0.0, 1.0), 4.0);
  float ndv = abs(dot(N, V));
  // [push-r3 body] light behind the body is blocked by it: only fringe hairs (body normal turned away from the camera)
  // glow, clumped and weighted like the rim (the whole coat used to glow evenly -> plush)
  back *= mix(0.25, 1.0, smoothstep(0.25, 0.9, 1.0 - ndv)) * vRimW;
  col += key * alb * back * (0.25 + 0.75 * h) * 0.9 * mix(0.4, 1.0, vis) * (1.0 - 0.5 * vPaw);
  // rim light grazing the silhouette hairs
  float rimL = clamp((dot(N, uRimDir.xyz) + 0.3) / 1.3, 0.0, 1.0);
  col += uRimCol.rgb * uRimDir.w * alb * pow(1.0 - ndv, 3.0) * rimL * mix(0.55, 1.0, h) * 0.9 * (1.0 - 0.45 * vPaw) * vRimW;   // [push-r3 body] clumped, body-part weighted halo
  if (uParams2.z > 0.5) col = vec3(0.6) * vis + 0.2;
  // [push-r6 body] alpha-to-coverage on 4x MSAA: the hardware dithers fractional coverage with a fixed 2x2-pixel pattern
  // (a screen-door checker over the whole coat at page size). Quantise the alpha to whole samples ourselves with a per-pixel
  // hash (blue-ish noise, no 2-pixel period), so the hardware sees exact sample counts.
  float cvA = vLit.w;
  { vec2 fc = floor(gl_FragCoord.xy); float hq = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
    // [push-r8 body] (r7 port b) page size: a faint hair (< 1 sample) dithered per pixel into a dotted line of lone pale
    // specks. Snap it: the fading tip ends cleanly (no dots), the rest keeps at least one sample (an unbroken line)
    float q4 = cvA * 4.0;
    q4 = mix(q4, q4 < 0.6 ? 0.0 : max(q4, 1.0), step(0.5, vSmall));
    cvA = clamp(floor(q4 + hq * (1.0 - step(0.5, vSmall) * step(q4, 1.0))) * 0.25, 0.0, 1.0); }
  outCoverage = vec4(0.0, 0.0, 0.0, cvA);
  outColor = vec4(toSRGB(toneMap(col)), 1.0);
}
`;

  // ------------------------------------------------------------------ composite: offscreen (resolved) → canvas
  const COMPOSITE_VS = `
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;
  const COMPOSITE_FS = `
uniform sampler2D uSrc;
uniform vec2 uSrcTexel;    // 1 / source size
uniform float uScale;      // source px per output px (>= 1: box-filter down)
#ifndef GRADE_SAT
#define GRADE_SAT 1.3
#define GRADE_CON 1.12
#define GRADE_EXP 1.03
#endif
vec4 grade(vec4 c) {
  if (GRADE_SAT == 1.0 && GRADE_CON == 1.0 && GRADE_EXP == 1.0) return c;
  if (c.a <= 1e-4) return c;
  vec3 r = c.rgb / c.a * GRADE_EXP;
  float l = dot(r, vec3(0.299, 0.587, 0.114));
  r = mix(vec3(l), r, GRADE_SAT);
  r = (r - 0.5) * GRADE_CON + 0.5;
  return vec4(clamp(r, 0.0, 1.0) * c.a, c.a);
}
uniform float uSharp;      // [push-r5 body] contrast-adaptive sharpening (AMD CAS style), 0..0.35; < 0 = off
in vec2 vUV;
out vec4 outColor;
vec4 px(vec2 uv) {
  if (uScale <= 1.001) return texture(uSrc, uv);
  // 4 bilinear taps spread over the footprint of the output pixel (premultiplied colours average correctly)
  vec2 o = uSrcTexel * (uScale * 0.25);
  return 0.25 * (texture(uSrc, uv + vec2(-o.x, -o.y)) + texture(uSrc, uv + vec2(o.x, -o.y))
               + texture(uSrc, uv + vec2(-o.x, o.y)) + texture(uSrc, uv + vec2(o.x, o.y)));
}
void main() {
  vec4 c = px(vUV);
  if (uSharp < 0.0) { outColor = grade(c); return; }
  // neighbours one OUTPUT pixel away; for ss = 2 one bilinear fetch at a texel corner is the exact 2x2 box
  vec2 t = uSrcTexel * uScale;
  vec4 n = texture(uSrc, vUV + vec2(0.0, t.y)), s = texture(uSrc, vUV - vec2(0.0, t.y));
  vec4 e = texture(uSrc, vUV + vec2(t.x, 0.0)), w = texture(uSrc, vUV - vec2(t.x, 0.0));
  // [push-r5 body] alpha-to-coverage dithers partial hair coverage into a 2x2 checker (visible at dpr 2, and sharpening
  // would amplify it): a pixel that matches its diagonals but differs from its 4 edge neighbours is dither, not detail.
  // There the checker is cancelled (3x3 tent) and not sharpened. ss = 2 (hero) already averages it away.
  float dith = 0.0, iso = 0.0;
  vec4 tent = c;
  if (uScale <= 1.001) {
    vec4 d1 = texture(uSrc, vUV + t), d2 = texture(uSrc, vUV - t), d3 = texture(uSrc, vUV + vec2(t.x, -t.y)), d4 = texture(uSrc, vUV + vec2(-t.x, t.y));
    vec4 dg = 0.25 * (d1 + d2 + d3 + d4);
    vec4 pl = 0.25 * (n + s + e + w);
    float ck = length(c - pl), cd = length(c - dg);
    dith = smoothstep(0.01, 0.04, ck - 1.4 * cd);
    // sparse dither in the outer fringe: an isolated coverage dot (or hole) among all 8 neighbours; a whisker or hair line
    // always has a neighbour along it, so lines are left crisp
    float mx8 = max(max(max(n.a, s.a), max(e.a, w.a)), max(max(d1.a, d2.a), max(d3.a, d4.a)));
    float mn8 = min(min(min(n.a, s.a), min(e.a, w.a)), min(min(d1.a, d2.a), min(d3.a, d4.a)));
    iso = max(smoothstep(0.02, 0.1, c.a - mx8), smoothstep(0.02, 0.1, mn8 - c.a));
    tent = 0.25 * c + 0.5 * pl + 0.25 * dg;   // 3x3 tent: zero response to every 2-pixel-periodic pattern (the 2x2 dither cell)
  }
  vec3 mn = min(c.rgb, min(min(n.rgb, s.rgb), min(e.rgb, w.rgb)));
  vec3 mx = max(c.rgb, max(max(n.rgb, s.rgb), max(e.rgb, w.rgb)));
  // backs off on strong edges (lid margin, pupils, whiskers) and adds micro-contrast to the fur's low-contrast detail
  vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
  vec3 wgt = -amp / mix(8.0, 5.0, uSharp);
  // alpha-gated: never across the silhouette (no halo on the page, no boost of the sub-pixel hair-tip stipple)
  float aMin = min(c.a, min(min(n.a, s.a), min(e.a, w.a)));
  wgt *= smoothstep(0.9, 0.99, aMin) * (1.0 - dith);
  // [push-r9 body] page-size pepper: an isolated dark hair root (a pixel darker than all 4 neighbours) is noise, not detail.
  // It is never sharpened, and is pulled toward its neighbours; elsewhere the darkening lobe of the sharpen is halved.
  vec3 LW = vec3(0.3, 0.55, 0.15);
  vec4 nb = 0.25 * (n + s + e + w);
  float lc = dot(c.rgb, LW), lmn = min(min(dot(n.rgb, LW), dot(s.rgb, LW)), min(dot(e.rgb, LW), dot(w.rgb, LW)));
  float pit = smoothstep(0.004, 0.03, lmn - lc) * smoothstep(0.9, 0.99, aMin);
  wgt *= 1.0 - pit;
  vec3 rgb = (c.rgb + wgt * (n.rgb + s.rgb + e.rgb + w.rgb)) / (1.0 + 4.0 * wgt);
  rgb = c.rgb + max(rgb - c.rgb, 0.5 * (rgb - c.rgb));
  vec4 o = vec4(clamp(rgb, 0.0, c.a), c.a);
  o = mix(o, mix(c, nb, 0.65), pit);
  o = mix(o, tent, max(iso, dith));
  outColor = grade(o);
}
`;

  function body(shell) {
    return {
      vs: HEADER + BLOCKS + BONES + BODY_VS,
      fs: HEADER + BLOCKS + COAT + SKIN_VARYINGS + SKIN_COMMON_FNS + (shell ? SHELL_FS : BASE_FS),
    };
  }

  MK.Shaders = {
    body: () => body(false),
    shell: () => body(true),
    eye: () => ({ vs: HEADER + BLOCKS + BONES + EYE_VS, fs: HEADER + BLOCKS + COAT + EYE_FS }),
    parts: () => ({ vs: HEADER + BLOCKS + BONES + PARTS_VS, fs: HEADER + BLOCKS + COAT + PARTS_FS }),
    whisker: () => ({ vs: HEADER + BLOCKS + BONES + WHISKER_VS, fs: HEADER + BLOCKS + COAT + WHISKER_FS }),
    ground: () => ({ vs: HEADER + BLOCKS + GROUND_VS, fs: HEADER + BLOCKS + GROUND_FS }),
    strand: () => ({ vs: HEADER + BLOCKS + BONES + COAT + SKIN_COMMON_FNS + STRAND_VS, fs: HEADER + BLOCKS + COAT + STRAND_FS }),
    composite: () => ({ vs: HEADER + COMPOSITE_VS, fs: HEADER + COMPOSITE_FS }),
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
