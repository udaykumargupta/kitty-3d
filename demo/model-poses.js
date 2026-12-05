// demo/model-poses.js — [model] deformation-test poses built from direct bone rotations on the frozen skeleton.
// (Dev-only. The real animation system is [motion]'s kitten/animator.js.)
//
// globalThis.MochiModelPoses = { names, build(name) → pose, ground(pose, view) }
// Poses are written as world-space aims ("point this bone along that direction") resolved parent-first into
// local rotations with MK.Skeleton.setEuler-compatible quaternions, plus a few direct Euler rotations.
(function () {
  'use strict';
  const MK = globalThis.MochiKitten;
  const S = MK.Skeleton;
  const M = MK.math;
  const sk = S.get();
  const I = sk.index;
  const world = new Float32Array(16 * sk.count);

  function worldRot(pose, i) {
    S.forward(sk, pose, world);
    return M.mat4.getRotation([0, 0, 0, 1], world.subarray(16 * i, 16 * i + 16));
  }
  /** Rotate bone `name` so its rest direction points along world `dir` (shortest arc in the parent frame). */
  function aim(pose, name, dir, twist = 0) {
    const i = I[name];
    const p = sk.parent[i];
    const pr = p >= 0 ? worldRot(pose, p) : [0, 0, 0, 1];
    const rest = M.vec3.normalize([0, 0, 0], M.vec3.sub([0, 0, 0], sk.restTail(i), sk.restHead(i)));
    const d = M.vec3.normalize([0, 0, 0], dir);
    const local = M.vec3.transformQuat([0, 0, 0], d, M.quat.conjugate([0, 0, 0, 1], pr));
    const q = M.quat.fromTo([0, 0, 0, 1], rest, local);
    if (twist) M.quat.multiply(q, M.quat.setAxisAngle([0, 0, 0, 1], local, twist), q);
    pose.rot.set(q, 4 * i);
  }
  const euler = (pose, name, x, y = 0, z = 0) => S.setEuler(pose, I[name], x, y, z);
  const legs = (pose, side, dirs) => {
    const s = side === 'L' ? 1 : -1;
    for (const [bone, d] of dirs) aim(pose, bone + side, [d[0] * s, d[1], d[2]]);
  };
  const deg = Math.PI / 180;
  const fromAngle = (a) => [0, Math.sin(a * deg), Math.cos(a * deg)];   // forward, `a` degrees above horizontal

  const POSES = {
    stand(p) { return p; },

    sit(p) {
      // classic sit: rump on the floor, back rising ~45°, chest fairly upright, front legs vertical columns,
      // hind legs folded with the hocks and metatarsi flat on the floor, tail curled around the left side
      // [push-r2 anatomy] a lower, more compact kitten sit (was 32/44/52/57/58: an upright 'meerkat' column): the back
      // rises less steeply, the chest leans over the front paws and the neck lifts the big head
      aim(p, 'pelvis', fromAngle(22));
      aim(p, 'spine1', fromAngle(31));
      aim(p, 'spine2', fromAngle(39));
      aim(p, 'chest', fromAngle(48));
      aim(p, 'neck', fromAngle(74));
      aim(p, 'head', fromAngle(0));
      for (const s of ['L', 'R']) {
        legs(p, s, [
          ['scapula', [0.12, -1, 0.22]], ['upperArm', [0.02, -1, -0.16]], ['forearm', [-0.01, -1, 0.08]],
          ['hand', [0, -0.72, 0.7]], ['fingers', [0, -0.1, 1]],
          ['thigh', [0.2, 0.16, 1]], ['shin', [0.06, -0.82, -1]], ['foot', [0.03, -0.06, 1]], ['toes', [0, -0.1, 1]],
        ]);
      }
      const tail = [[0, -0.8, -1], [0.35, -0.35, -1], [0.85, -0.12, -0.55], [1, -0.05, 0.05], [0.75, 0, 0.66], [0.4, 0, 1], [0.15, 0, 1], [0.0, 0, 1]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      p.pupil = 0.62;   // [push-r6 face] sit: a little more wide-eyed than the 0.55 default (the shader adds +0.06: looks like 0.68 under the round-5 mapping)
      return p;
    },

    crouch(p) {
      // hunting crouch: belly close to the floor, shoulder blades up, elbows bent back, hocks slightly raised,
      // head low and forward, pupils wide, whiskers forward, tail low
      aim(p, 'pelvis', fromAngle(2));
      aim(p, 'spine1', fromAngle(-2));
      aim(p, 'spine2', fromAngle(-5));
      aim(p, 'chest', fromAngle(-6));
      aim(p, 'neck', fromAngle(16));
      aim(p, 'head', fromAngle(-4));
      p.pupil = 0.95;
      p.whiskers = 0.8;
      for (const s of ['L', 'R']) {
        legs(p, s, [
          ['scapula', [0.1, -0.55, 0.85]], ['upperArm', [0.06, -0.42, -1]], ['forearm', [0, -0.78, 1]],
          ['hand', [0, -0.75, 0.66]], ['fingers', [0, -0.12, 1]],
          ['thigh', [0.14, -0.42, 1]], ['shin', [0.05, -0.55, -1]], ['foot', [0, -0.85, 0.52]], ['toes', [0, -0.1, 1]],
        ]);
      }
      const tail = [[0, -0.3, -1], [0, -0.28, -1], [0, -0.22, -1], [0, -0.15, -1], [0, -0.08, -1], [0, 0.0, -1], [0, 0.12, -1], [0, 0.3, -1]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      return p;
    },

    loaf(p) {
      // loaf: lying on the belly, forearms folded flat under the chest with the paws tucked back, hind legs folded
      // under the body, tail wrapped along the left side
      aim(p, 'pelvis', fromAngle(6));
      aim(p, 'spine1', fromAngle(2));
      aim(p, 'spine2', fromAngle(-2));
      aim(p, 'chest', fromAngle(2));
      aim(p, 'neck', fromAngle(38));
      aim(p, 'head', fromAngle(1));
      for (const s of ['L', 'R']) {
        legs(p, s, [
          ['scapula', [0.12, -1, 0.1]], ['upperArm', [0.08, -0.55, -1]], ['forearm', [-0.25, -0.12, 1]],
          ['hand', [-0.15, -0.55, -0.8]], ['fingers', [-0.1, -0.2, -1]],
          ['thigh', [0.22, -0.35, 1]], ['shin', [0.06, -0.18, -1]], ['foot', [-0.05, -0.15, 1]], ['toes', [-0.15, -0.1, 1]],
        ]);
      }
      const tail = [[0.1, -0.7, -1], [0.45, -0.3, -1], [0.95, -0.1, -0.45], [1, 0, 0.25], [0.8, 0, 0.75], [0.35, 0, 1], [0.1, 0, 1], [0, 0, 1]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      euler(p, 'lidUpperL', 0.06); euler(p, 'lidUpperR', 0.06);   // [push-r2 face] 0.22 -> 0.06: alert, wide-eyed
      p.whiskers = -0.3;
      return p;
    },

    // --- reference-matched presets (tools/ref-cameras.json) -------------------------------------------------
    walkToward(p) {
      // user/ginger-walking-toward.png: walking toward the camera, the right front paw reaching forward to land,
      // the left front leg pushing back, head a little low with the gaze up at the camera
      aim(p, 'pelvis', fromAngle(8));
      aim(p, 'spine1', fromAngle(3));
      aim(p, 'spine2', fromAngle(-4));
      aim(p, 'chest', fromAngle(-6));
      aim(p, 'neck', fromAngle(48));
      aim(p, 'head', fromAngle(-12));
      S.rotateBone(p, I.head, M.quat.setAxisAngle([0, 0, 0, 1], [0, 1, 0], -0.3));   // face turned to the camera
      euler(p, 'eyeL', -0.12, -0.05, 0); euler(p, 'eyeR', -0.12, -0.05, 0);
      legs(p, 'R', [['scapula', [0.12, -1, 0.5]], ['upperArm', [0.05, -1, 0.12]], ['forearm', [-0.03, -1, 0.62]],
        ['hand', [0, -0.7, 0.75]], ['fingers', [0, -0.25, 1]]]);
      legs(p, 'L', [['scapula', [0.1, -1, 0.1]], ['upperArm', [0.04, -1, -0.62]], ['forearm', [0.0, -1, -0.12]],
        ['hand', [0, -0.55, 0.55]], ['fingers', [0, -0.12, 1]]]);
      legs(p, 'L', [['thigh', [0.12, -1, 0.95]], ['shin', [0.03, -0.62, -1]], ['foot', [0, -1, 0.35]], ['toes', [0, -0.12, 1]]]);
      legs(p, 'R', [['thigh', [0.12, -1, 0.3]], ['shin', [0.03, -0.8, -1]], ['foot', [0, -1, -0.15]], ['toes', [0, -0.12, 1]]]);
      const tail = [[0.05, -0.45, -1], [0.1, -0.36, -1], [0.12, -0.26, -1], [0.1, -0.16, -1], [0.05, -0.06, -1], [0, 0.04, -1], [-0.05, 0.14, -1], [-0.1, 0.26, -1]];   // [push-r2 anatomy] lower
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      p.pupil = 0.62;   // [push-r5 face] 0.7 -> 0.6: photo pupils ~45-55 % of the iris; [push-r6 face] 0.6 -> 0.62 (+0.06 shader offset: a little more wide-eyed)
      return p;
    },

    sideWalk(p) {
      // video/zoom-golden-kitten-side-walk.png: profile walk, left fore forward / right fore back, left hind back /
      // right hind forward (lateral sequence), head level, tail low
      aim(p, 'pelvis', fromAngle(6));
      aim(p, 'spine1', fromAngle(2));
      aim(p, 'spine2', fromAngle(-3));
      aim(p, 'chest', fromAngle(-2));
      // [push-r3 anatomy] like the reference, the head turns ~25 deg toward the viewer (the kitten's left)
      aim(p, 'neck', [0.12, Math.sin(55 * deg), Math.cos(55 * deg)]);
      aim(p, 'head', [0.45, -0.05, 0.9]);
      legs(p, 'L', [['scapula', [0.1, -1, 0.45]], ['upperArm', [0.04, -1, 0.0]], ['forearm', [-0.02, -1, 0.42]],
        ['hand', [0, -0.75, 0.66]], ['fingers', [0, -0.15, 1]]]);
      legs(p, 'R', [['scapula', [0.1, -1, 0.12]], ['upperArm', [0.04, -1, -0.55]], ['forearm', [0.0, -1, -0.2]],
        ['hand', [0, -0.6, 0.5]], ['fingers', [0, -0.1, 1]]]);
      legs(p, 'R', [['thigh', [0.12, -1, 0.9]], ['shin', [0.03, -0.7, -1]], ['foot', [0, -1, 0.3]], ['toes', [0, -0.12, 1]]]);
      legs(p, 'L', [['thigh', [0.12, -1, 0.25]], ['shin', [0.03, -0.75, -1]], ['foot', [0, -1, -0.25]], ['toes', [0, -0.12, 1]]]);
      // [push-r2 anatomy] short tail carried low, the tip just lifting
      const tail = [[0, -0.62, -1], [0, -0.55, -1], [0, -0.46, -1], [0, -0.36, -1], [0, -0.26, -1], [0, -0.16, -1], [0, -0.05, -1], [0, 0.08, -1]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      return p;
    },

    lookUp(p) {
      // user/brown-tabby-looking-up.png: standing square, neck raised, head tipped back ~35°, mouth just open,
      // ears forward, eyes looking up
      aim(p, 'pelvis', fromAngle(4));
      aim(p, 'spine1', fromAngle(2));
      aim(p, 'spine2', fromAngle(2));
      aim(p, 'chest', fromAngle(8));
      aim(p, 'neck', fromAngle(70));
      aim(p, 'head', fromAngle(32));
      euler(p, 'eyeL', -0.15, 0, 0); euler(p, 'eyeR', -0.15, 0, 0);
      euler(p, 'jaw', 0.03, 0, 0);   // [push-r10 face] 0.05 -> 0.03: the lip floor seen from above read as a dark wedge; [push-r6 anatomy] 0.09 -> 0.05: a small gape like round 4's (the forward round-5/6 lip shows every degree); [push-r5 repair] 0.16 -> 0.09: the round-5 mouth cut sits further forward, the wider gape showed the mouth floor as a pink slab
      p.pupil = 0.78;
      p.whiskers = 0.3;
      const tail = [[0, -0.6, -1], [0, -0.5, -1], [0, -0.4, -1], [0, -0.3, -1], [0, -0.2, -1], [0, -0.1, -1], [0, 0.0, -1], [0, 0.1, -1]];   // [push-r2 anatomy] low
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      return p;
    },

    headTurn(p) {
      euler(p, 'neck', 0.05, 0.45, 0.0);
      euler(p, 'head', 0.1, 0.5, 0.35);
      euler(p, 'eyeL', 0, 0.15, 0); euler(p, 'eyeR', 0, 0.15, 0);
      euler(p, 'earL', 0, -0.35, 0); euler(p, 'earR', -0.15, 0.2, 0);
      return p;
    },

    mouthOpen(p) {
      euler(p, 'neck', -0.12, 0, 0);
      euler(p, 'head', -0.18, 0, 0);
      euler(p, 'jaw', 0.46, 0, 0);
      euler(p, 'tongue', 0.08, 0, 0);
      euler(p, 'lidUpperL', 0.18); euler(p, 'lidUpperR', 0.18);
      p.whiskers = 0.4;
      return p;
    },

    eyesClosed(p) {
      // fully closed with the current lid geometry: upper +0.76 rad, lower -0.6 rad (edges meet slightly below centre)
      euler(p, 'lidUpperL', 0.76); euler(p, 'lidUpperR', 0.76);
      euler(p, 'lidLowerL', -0.6); euler(p, 'lidLowerR', -0.6);
      euler(p, 'head', 0.12, 0, 0);
      p.whiskers = -0.6;
      return p;
    },

    pawLift(p) {
      POSES.sit(p);
      // right front paw raised to the mouth for grooming, head turned down to meet it
      legs(p, 'R', [['scapula', [0.05, -0.85, 0.6]], ['upperArm', [0.15, -0.35, 1]], ['forearm', [0.25, 1, 0.25]],
        ['hand', [0.35, 0.55, -0.5]], ['fingers', [0.3, 0.1, -1]]]);
      euler(p, 'head', 0.55, -0.35, -0.25);
      euler(p, 'jaw', 0.18);
      euler(p, 'tongue', 0.12);
      return p;
    },

    tailUp(p) {
      const tail = [[0, 1, -0.3], [0, 1, -0.05], [0, 1, 0.12], [0, 0.95, 0.3], [0, 0.75, 0.7], [0, 0.25, 1], [0, -0.35, 1], [0, -0.85, 0.5]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      euler(p, 'earL', 0, -0.1, 0); euler(p, 'earR', 0, 0.1, 0);
      return p;
    },

    dangle(p) {
      // picked up by the scruff: body hangs vertically below the neck; legs relaxed, slightly bent and paws
      // curled; tail hangs and curls forward a little; ears back
      aim(p, 'pelvis', [0, 1, 0.18]);
      aim(p, 'spine1', [0, 1, 0.1]);
      aim(p, 'spine2', [0, 1, 0.02]);
      aim(p, 'chest', [0, 1, 0.0]);
      aim(p, 'neck', [0, 0.8, 0.6]);
      aim(p, 'head', fromAngle(-6));
      for (const s of ['L', 'R']) {
        legs(p, s, [
          ['scapula', [0.06, -0.35, 1]], ['upperArm', [0.06, -1, 0.12]], ['forearm', [0.0, -1, 0.42]],
          ['hand', [0, -0.85, 0.6]], ['fingers', [0, -0.55, 0.85]],
          ['thigh', [0.14, -1, 0.75]], ['shin', [0.06, -1, -0.3]], ['foot', [0.0, -1, 0.35]], ['toes', [0, -0.55, 0.85]],
        ]);
      }
      const tail = [[0, -1, -0.45], [0, -1, -0.25], [0, -1, -0.05], [0, -1, 0.1], [0.05, -1, 0.22], [0.1, -0.85, 0.45], [0.1, -0.6, 0.75], [0.05, -0.3, 1]];
      tail.forEach((d, k) => aim(p, `tail${k + 1}`, d));
      euler(p, 'earL', -0.45, -0.25, 0.2); euler(p, 'earR', -0.45, 0.25, -0.2);
      euler(p, 'lidUpperL', 0.05); euler(p, 'lidUpperR', 0.05);   // [push-r2 face] 0.12 -> 0.05
      p.whiskers = -0.5;
      return p;
    },
  };

  /** Lift/lower the root so the lowest point of the posed (CPU-skinned) furry skin touches y = 0 (+ lift). */
  function ground(pose, lift = 0) {
    const B = MK.KittenModel.body();
    S.forward(sk, pose, world);
    const pal = new Float32Array(16 * sk.count);
    S.skinning(sk, world, pal);
    let minY = Infinity;
    const [r0, rc] = B.ranges.body;
    const seen = new Uint8Array(B.count);
    for (let t = r0; t < r0 + rc; t++) {
      const v = B.indices[t];
      if (seen[v]) continue;
      seen[v] = 1;
      let y = 0;
      const px = B.positions[3 * v], py = B.positions[3 * v + 1], pz = B.positions[3 * v + 2];
      for (let k = 0; k < 4; k++) {
        const w = B.weights[4 * v + k] / 255;
        if (!w) continue;
        const m = 16 * B.bones[4 * v + k];
        y += w * (pal[m + 1] * px + pal[m + 5] * py + pal[m + 9] * pz + pal[m + 13]);
      }
      if (y < minY) minY = y;
    }
    pose.pos[1] += lift - minY + 0.02;
    return pose;
  }

  function build(name) {
    const p = S.createPose(sk);
    const fn = POSES[name] || POSES.stand;
    fn(p);
    return p;
  }

  globalThis.MochiModelPoses = { names: Object.keys(POSES), build, ground, aim };
})();
