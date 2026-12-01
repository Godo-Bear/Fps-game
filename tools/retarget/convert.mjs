import * as THREE from 'three';
import { io, graph, bindWorld } from './rig.mjs';
import { prune, dedup, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';

const [srcPath, tgtPath, outPath] = process.argv.slice(2);
const src = await io.read(srcPath);
const tgt = await io.read(tgtPath);
const S = graph(src), T = graph(tgt);
const sBind = bindWorld(src, S), tBind = bindWorld(tgt, T);
const byName = (doc, name) => doc.getRoot().listNodes().find((n) => n.getName() === name);
const suf = '_base_soldier1';
const tn = (b) => byName(tgt, `Bone${b === '' ? '' : '.' + b}${suf}`);

// target bone -> [new name, source bone]
const MAP = {
  '': ['Body', 'Body'], '001': ['Hips', 'Hips'], '002': ['Torso', 'Torso'], '003': ['Chest', 'Chest'], '004': ['Neck', 'Neck'], '005': ['Head', 'Head'],
};
const side = (s, sh, up, lo, wr, th, fing, leg) => {
  MAP[sh] = [`Shoulder.${s}`, `Shoulder.${s}`]; MAP[up] = [`UpperArm.${s}`, `UpperArm.${s}`]; MAP[lo] = [`LowerArm.${s}`, `LowerArm.${s}`]; MAP[wr] = [`Wrist.${s}`, `Wrist.${s}`];
  th.forEach((b, i) => (MAP[b] = [`Thumb${i + 1}.${s}`, `Thumb${i + 1}.${s}`]));
  ['Index', 'Middle', 'Ring', 'Pinky'].forEach((f, k) => fing[k].forEach((b, i) => (MAP[b] = [`${f}${i + 1}.${s}`, `${f}${i + 1}.${s}`])));
  MAP[leg[0]] = [`UpperLeg.${s}`, `UpperLeg.${s}`]; MAP[leg[1]] = [`LowerLeg.${s}`, `LowerLeg.${s}`]; MAP[leg[2]] = [`Foot.${s}`, `Foot.${s}`];
};
side('L', '006', '013', '014', '015', ['016', '017', '018'], [['019', '023', '027', '031'], ['020', '024', '028', '032'], ['021', '025', '029', '033'], ['022', '026', '030', '034']], ['007', '008', '009']);
side('R', '035', '036', '037', '038', ['039', '040', '041'], [['042', '046', '050', '054'], ['043', '047', '051', '055'], ['044', '048', '052', '056'], ['045', '049', '053', '057']], ['010', '011', '012']);

// pairs: target gltf node -> source gltf node
const pairs = new Map();
for (const [b, [, sname]] of Object.entries(MAP)) {
  const t = tn(b), s = byName(src, sname);
  if (!t || !s) throw new Error(`missing ${b} / ${sname}`);
  pairs.set(t, s);
}
const srcByName = (n) => byName(src, n);
// bone directions at bind, for lining the A-pose arms up with the T-pose ones (limbs only)
const CHILD = {};
for (const s of ['L', 'R']) {
  Object.assign(CHILD, { [`Shoulder.${s}`]: `UpperArm.${s}`, [`UpperArm.${s}`]: `LowerArm.${s}`, [`LowerArm.${s}`]: `Wrist.${s}`, [`Wrist.${s}`]: `Middle2.${s}`,
    [`UpperLeg.${s}`]: `LowerLeg.${s}`, [`Thumb1.${s}`]: `Thumb2.${s}`, [`Thumb2.${s}`]: `Thumb3.${s}` });
  for (const f of ['Index', 'Middle', 'Ring', 'Pinky']) for (let i = 1; i < 4; i++) CHILD[`${f}${i}.${s}`] = `${f}${i + 1}.${s}`;
}
const INHERIT = {}; // end bones: their parent's alignment
for (const s of ['L', 'R']) Object.assign(INHERIT, { [`LowerLeg.${s}`]: `UpperLeg.${s}`, [`Foot.${s}`]: `UpperLeg.${s}`, [`Thumb3.${s}`]: `Thumb2.${s}`, ...Object.fromEntries(['Index', 'Middle', 'Ring', 'Pinky'].map((f) => [`${f}4.${s}`, `${f}3.${s}`])) });
const nameOfT = new Map(); for (const [b, [nn]] of Object.entries(MAP)) nameOfT.set(tn(b), nn);
const tByNew = new Map([...nameOfT].map(([n, nn]) => [nn, n]));
const pos = (m) => new THREE.Vector3().setFromMatrixPosition(m);
const rot = (m) => { const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); m.decompose(p, q, sc); return q; };
const align = new Map();
for (const [t, nn] of nameOfT) {
  const c = CHILD[nn];
  if (!c) continue;
  const dt = pos(tBind.get(tByNew.get(c))).sub(pos(tBind.get(t))).normalize();
  const ds = pos(sBind.get(srcByName(c))).sub(pos(sBind.get(srcByName(nn)))).normalize();
  align.set(nn, new THREE.Quaternion().setFromUnitVectors(dt, ds));
}
for (const [nn, from] of Object.entries(INHERIT)) align.set(nn, align.get(from));
const ratio = pos(tBind.get(tByNew.get('UpperLeg.L'))).y / pos(sBind.get(srcByName('UpperLeg.L'))).y;
console.log('height ratio', ratio.toFixed(3));

// ---- sampling the source clips
function sampler(anim) {
  const chans = anim.listChannels().map((c) => {
    const s = c.getSampler();
    return { node: S.map.get(c.getTargetNode()), path: c.getTargetPath(), times: s.getInput().getArray(), vals: s.getOutput().getArray(), step: s.getInterpolation() === 'STEP' };
  });
  const dur = Math.max(...chans.map((c) => c.times[c.times.length - 1]));
  return { dur, at(t) {
    for (const c of chans) {
      const n = c.path === 'rotation' ? 4 : 3;
      const ts = c.times;
      let i = 0; while (i < ts.length - 1 && ts[i + 1] <= t) i++;
      const j = Math.min(i + 1, ts.length - 1);
      const f = j === i || c.step ? 0 : Math.min(1, Math.max(0, (t - ts[i]) / (ts[j] - ts[i])));
      if (c.path === 'rotation') {
        const a = new THREE.Quaternion().fromArray(c.vals, i * 4), b = new THREE.Quaternion().fromArray(c.vals, j * 4);
        c.node.quaternion.copy(a.slerp(b, f));
      } else if (c.path === 'translation' || c.path === 'scale') {
        const a = new THREE.Vector3().fromArray(c.vals, i * 3), b = new THREE.Vector3().fromArray(c.vals, j * 3);
        c.node[c.path === 'translation' ? 'position' : 'scale'].copy(a.lerp(b, f));
      }
    }
    S.top.updateMatrixWorld(true);
  } };
}
// rest TRS of every source node (reset before each frame so channels a clip lacks stay at rest)
const sRest = new Map(); S.top.traverse((o) => sRest.set(o, [o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
const resetSrc = () => { for (const [o, [p, q, s]] of sRest) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); } };

// ---- the target: new hierarchy (feet under the rig's root joint, like the Quaternius rigs) + a shin-end marker
const rootJoint = byName(tgt, `base soldier1_rootJoint`);
const tRestWorld = new Map(); T.top.traverse((o) => tRestWorld.set(o, o.matrixWorld.clone()));
const gToO = T.map;
const parentOf = new Map(); for (const n of tgt.getRoot().listNodes()) for (const c of n.listChildren()) parentOf.set(c, n);
const joints = tgt.getRoot().listSkins()[0].listJoints();
const jointSet = new Set(joints);
// top-down order of joints in the ORIGINAL hierarchy
const order = []; (function walk(n) { if (jointSet.has(n)) order.push(n); n.listChildren().forEach(walk); })(rootJoint);
const feet = ['Foot.L', 'Foot.R'].map((n) => tByNew.get(n));
const newParent = (n) => (feet.includes(n) ? rootJoint : parentOf.get(n));

const CLIPS = ['Idle_Gun', 'Idle', 'Run', 'Run_Back', 'Run_Left', 'Run_Right', 'Walk', 'Death'];
const FPS = 30;
const baked = [];
const tBindQ = new Map([...tBind].map(([n, m]) => [n, rot(m)]));
const sBindQ = new Map([...sBind].map(([n, m]) => [n, rot(m)]));
const hipsT = tByNew.get('Hips'), bodyT = tByNew.get('Body');
const hipsBindT = pos(tBind.get(hipsT)), hipsBindS = pos(sBind.get(srcByName('Hips')));
for (const anim of src.getRoot().listAnimations()) {
  const name = anim.getName().replace(/^.*\|/, '');
  if (!CLIPS.includes(name)) continue;
  const smp = sampler(anim);
  const frames = Math.max(2, Math.round(smp.dur * FPS) + 1);
  const times = [], rots = new Map(joints.map((j) => [j, []])), trans = new Map([bodyT, ...feet].map((j) => [j, []]));
  for (let f = 0; f < frames; f++) {
    const t = Math.min(smp.dur, f / FPS);
    times.push(t);
    resetSrc(); smp.at(t);
    const W = new Map(); // target world matrices this frame
    const worldOf = (n) => W.get(n) || tRestWorld.get(gToO.get(n));
    for (const n of order) {
      const o = gToO.get(n);
      const pW = worldOf(parentOf.get(n));
      const restLocal = new THREE.Matrix4().compose(o.position, o.quaternion, o.scale);
      const fk = pW.clone().multiply(restLocal);
      const p = pos(fk), sc = new THREE.Vector3(); fk.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
      let q = rot(fk);
      const s = pairs.get(n);
      if (s) {
        const nn = nameOfT.get(n);
        const qs = rot(S.map.get(s).matrixWorld);
        const delta = qs.clone().multiply(sBindQ.get(s).clone().invert());
        q = delta.multiply((align.get(nn) || new THREE.Quaternion()).clone().multiply(tBindQ.get(n)));
      }
      let w = new THREE.Matrix4().compose(p, q, sc);
      if (n === bodyT) {
        // hips follow the source's hips (bobbing, crouching into the death fall)
        const want = hipsBindT.clone().add(pos(S.map.get(srcByName('Hips')).matrixWorld).sub(hipsBindS).multiplyScalar(ratio));
        const ho = gToO.get(hipsT);
        const hipNow = pos(w.clone().multiply(new THREE.Matrix4().compose(ho.position, ho.quaternion, ho.scale)));
        p.add(want.sub(hipNow));
        w = new THREE.Matrix4().compose(p, q, sc);
      }
      W.set(n, w);
    }
    for (const n of joints) {
      const local = worldOf(newParent(n)).clone().invert().multiply(W.get(n));
      const lp = new THREE.Vector3(), lq = new THREE.Quaternion(), ls = new THREE.Vector3();
      local.decompose(lp, lq, ls);
      const arr = rots.get(n);
      if (arr.length >= 4) { const prev = new THREE.Quaternion().fromArray(arr, arr.length - 4); if (prev.dot(lq) < 0) lq.set(-lq.x, -lq.y, -lq.z, -lq.w); }
      arr.push(...lq.toArray());
      if (trans.has(n)) trans.get(n).push(...lp.toArray());
    }
  }
  baked.push({ name, times, rots, trans });
  console.log('baked', name, frames, 'frames');
}

// ---- restructure: feet under the root joint (keeping their place), a shin-end marker on each lower leg
for (const f of feet) {
  const lower = parentOf.get(f);
  const marker = tgt.createNode(`${nameOfT.get(lower).replace('LowerLeg', 'ShinEnd')}`).setTranslation(f.getTranslation());
  lower.removeChild(f); lower.addChild(marker);
  const local = tRestWorld.get(gToO.get(rootJoint)).clone().invert().multiply(tRestWorld.get(gToO.get(f)));
  const lp = new THREE.Vector3(), lq = new THREE.Quaternion(), ls = new THREE.Vector3(); local.decompose(lp, lq, ls);
  f.setTranslation(lp.toArray()).setRotation(lq.toArray()).setScale(ls.toArray());
  rootJoint.addChild(f);
}
for (const [n, nn] of nameOfT) n.setName(nn);

// ---- animations: drop the old pose, add the baked clips
for (const a of tgt.getRoot().listAnimations()) a.dispose();
const buf = tgt.getRoot().listBuffers()[0];
for (const b of baked) {
  const anim = tgt.createAnimation(b.name);
  const input = tgt.createAccessor().setType('SCALAR').setArray(new Float32Array(b.times)).setBuffer(buf);
  const add = (node, path, arr, type) => {
    const out = tgt.createAccessor().setType(type).setArray(new Float32Array(arr)).setBuffer(buf);
    const s = tgt.createAnimationSampler().setInput(input).setOutput(out).setInterpolation('LINEAR');
    anim.addSampler(s).addChannel(tgt.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(s));
  };
  for (const [n, arr] of b.rots) add(n, 'rotation', arr, 'VEC4');
  for (const [n, arr] of b.trans) add(n, 'translation', arr, 'VEC3');
}

// ---- lighter: no AK (the game gives its own gun), no cameras, smaller pictures
for (const n of tgt.getRoot().listNodes()) if (/^AK74M/.test(n.getName()) || /^Camera/.test(n.getName())) n.dispose();
for (const c of tgt.getRoot().listCameras()) c.dispose();
for (const e of tgt.getRoot().listExtensionsUsed()) if (e.extensionName === 'KHR_materials_specular') e.dispose();
for (const m of tgt.getRoot().listMaterials()) { m.setOcclusionTexture(null); }
await tgt.transform(prune(), dedup());
await tgt.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 80 }));
await tgt.transform(prune());
await io.write(outPath, tgt);
console.log('written');
