import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { CrewAsset, RigTemplate } from './asset';
import { crewMaterial } from './material';
import { SLOT_COUNT, type CrewBase, type Look } from './looks';

/** Real-world height of a look with height 1 (the model is 1 unit tall). */
export const CREW_HEIGHT = 1.78;

/**
 * What a character is doing. Weights are 0..1 and blend freely; the motion
 * smooths them, so callers can just set targets every frame.
 */
export interface Drive {
  /** Ground speed in m/s; the walk cycle is driven by distance, so feet don't slide. */
  speed: number;
  sit?: number;
  /** Hands on a keyboard / desk. */
  type?: number;
  /** Arms forward, leaning into the transfer cart. */
  push?: number;
  /** Standing at a console, hands on the controls. */
  hold?: number;
  /** Reading a clipboard held in the right hand. */
  clip?: number;
  /** Head yaw, radians (left positive). */
  look?: number;
}

/** Smoothed pose state; one per character. */
export class Motion {
  t = 0;
  phase = 0;
  walk = 0;
  run = 0;
  sit = 0;
  type = 0;
  push = 0;
  hold = 0;
  clip = 0;
  look = 0;
  constructor(
    public seed = 0,
    init?: Drive,
  ) {
    this.t = seed * 3.7;
    if (init) {
      this.sit = init.sit ?? 0;
      this.type = init.type ?? 0;
      this.push = init.push ?? 0;
      this.hold = init.hold ?? 0;
      this.clip = init.clip ?? 0;
      this.look = init.look ?? 0;
    }
  }
  update(dt: number, d: Drive) {
    this.t += dt;
    const cycle = 1.3 + 0.25 * d.speed; // metres per stride (two steps)
    this.phase += ((d.speed * dt) / cycle) * Math.PI * 2;
    const k = 1 - Math.exp(-dt * 7);
    const kSlow = 1 - Math.exp(-dt * 4);
    this.walk += (THREE.MathUtils.clamp(d.speed / 0.8, 0, 1) - this.walk) * k;
    this.run += (THREE.MathUtils.clamp((d.speed - 2.6) / 3.5, 0, 1) - this.run) * k;
    this.sit += ((d.sit ?? 0) - this.sit) * kSlow;
    this.type += ((d.type ?? 0) - this.type) * kSlow;
    this.push += ((d.push ?? 0) - this.push) * k;
    this.hold += ((d.hold ?? 0) - this.hold) * kSlow;
    this.clip += ((d.clip ?? 0) - this.clip) * kSlow;
    this.look += ((d.look ?? 0) - this.look) * (1 - Math.exp(-dt * 3));
  }
}

// --- Pose ---------------------------------------------------------------------

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Quaternion();
const _b = new THREE.Quaternion();
const _inv = new THREE.Quaternion();
const _off = new THREE.Vector3();
const _torso = new THREE.Quaternion();

/** out = qy(yaw) * qx(pitch) */
function yawPitch(out: THREE.Quaternion, yaw: number, pitch: number) {
  _a.setFromAxisAngle(Y, yaw);
  _b.setFromAxisAngle(X, pitch);
  return out.multiplyQuaternions(_a, _b);
}

/** three's GLTFLoader drops the dots from node names ("UpperArm.L" → "UpperArmL"). */
const idx = (t: RigTemplate, name: string) => {
  const i = t.index[name.replace(/\./g, '')];
  if (i === undefined) throw new Error(`crew rig: no bone ${name}`);
  return i;
};

const alignCache = new WeakMap<RigTemplate, Record<string, THREE.Quaternion>>();
/** Rotations that bring the A-pose arms down to the sides. */
function aligns(t: RigTemplate) {
  let a = alignCache.get(t);
  if (a) return a;
  a = {};
  for (const [side, sgn] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    const down = new THREE.Vector3(sgn * 0.13, -1, 0.03).normalize();
    for (const part of ['UpperArm', 'LowerArm']) {
      const i = idx(t, `${part}.${side}`);
      a[`${part}.${side}`] = new THREE.Quaternion().setFromUnitVectors(t.restDir[i]!, down);
    }
  }
  alignCache.set(t, a);
  return a;
}

/** A posable copy of one base's rig and mesh. */
export class CrewBody {
  readonly root = new THREE.Group();
  readonly rig: THREE.Object3D;
  readonly mesh: THREE.SkinnedMesh;
  readonly bones: THREE.Bone[];
  readonly template: RigTemplate;
  private world: THREE.Quaternion[];
  private q: (THREE.Quaternion | null)[];
  private align: Record<string, THREE.Quaternion>;

  constructor(asset: CrewAsset, base: CrewBase, which: 'mesh' | 'lod' = 'mesh') {
    const src = asset[base];
    this.template = src.template;
    this.rig = cloneSkinned(src.rig);
    let mesh: THREE.SkinnedMesh | null = null;
    const drop: THREE.Object3D[] = [];
    const wanted = which === 'mesh' ? src.mesh.name : src.lod.name;
    this.rig.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      if (m.name === wanted) mesh = m;
      else drop.push(m);
    });
    drop.forEach((d) => d.removeFromParent());
    this.mesh = mesh!;
    const byName: Record<string, THREE.Bone> = {};
    this.rig.traverse((o) => {
      if ((o as THREE.Bone).isBone) byName[o.name.replace(/_\d+$/, '').replace(/\./g, '')] = o as THREE.Bone;
    });
    this.bones = this.template.names.map((n) => byName[n]!);
    this.world = this.template.names.map(() => new THREE.Quaternion());
    this.q = this.template.names.map(() => null);
    this.align = aligns(this.template);
    this.root.add(this.rig);
  }

  private set(name: string) {
    const i = idx(this.template, name);
    return (this.q[i] ??= new THREE.Quaternion());
  }

  /** Procedural animation: walk/run cycle, idle, sitting, typing, pushing, console work, clipboard. */
  pose(m: Motion) {
    const t = this.template;
    const sit = m.sit;
    const a = m.walk * (1 - sit);
    const r = m.run;
    const ph = m.phase;
    const sinL = Math.sin(ph);
    const amp = (0.42 + 0.2 * r) * a;
    const busy = Math.min(1, m.type + m.push + m.hold + m.clip);
    const twist = -0.09 * a * sinL;
    const breath = 0.02 * Math.sin(m.t * 1.6);
    const sway = (1 - a) * (1 - sit) * 0.006 * Math.sin(m.t * 0.7);
    const bob = (0.01 + 0.02 * r) * a * Math.abs(sinL);
    const lean = 0.08 * r + 0.22 * m.push + 0.1 * m.type + 0.05 * m.hold + 0.04 * m.clip;
    const nod = 0.32 * m.clip + 0.14 * m.type + 0.08 * m.hold;
    const look = m.look + (1 - busy) * (1 - a) * 0.25 * Math.sin(m.t * 0.37);

    // Torso
    yawPitch(this.set('Hips'), twist, lean * 0.2);
    yawPitch(this.set('Spine'), twist * 0.5, lean * 0.45);
    yawPitch(this.set('Chest'), twist * 0.1, lean * 0.75 + breath * 0.3);
    yawPitch(this.set('UpperChest'), -twist * 0.2, lean + breath * 0.5);
    yawPitch(this.set('Neck'), look * 0.4, lean * 0.4 + nod * 0.4);
    yawPitch(this.set('Head'), look, lean * 0.2 + nod);

    // Arms: torso frame, then pitch (forward negative), then hang alignment.
    for (const [side, sgn] of [
      ['L', 1],
      ['R', -1],
    ] as const) {
      const swing = sgn * 0.8 * amp * sinL * (1 - busy);
      const clip = side === 'R' ? m.clip : m.clip * 0.75;
      const up = swing - 0.5 * m.type - 1.0 * m.push - 0.55 * m.hold - 0.45 * clip;
      const elbow =
        (0.12 + 0.35 * a + 0.5 * r) * (1 - busy) + 1.3 * m.type + 0.4 * m.push + 0.95 * m.hold + 1.45 * clip;
      const inward = sgn * (0.2 * m.type + 0.12 * m.hold + 0.3 * clip);
      const torso = yawPitch(_torso, -twist * 0.2, lean);
      const upper = this.set(`UpperArm.${side}`);
      upper.copy(torso).multiply(_a.setFromAxisAngle(Y, -inward)).multiply(_b.setFromAxisAngle(X, up));
      const lower = this.set(`LowerArm.${side}`).copy(upper);
      lower.multiply(_a.setFromAxisAngle(X, -elbow)).multiply(this.align[`LowerArm.${side}`]!);
      upper.multiply(this.align[`UpperArm.${side}`]!);
      const flutter = m.type * 0.08 * Math.sin(m.t * (9 + sgn) + sgn);
      this.set(`Hand.${side}`).copy(lower).premultiply(_a.setFromAxisAngle(X, flutter));
    }

    // Legs
    for (const [side, sgn, off] of [
      ['L', 1, 0],
      ['R', -1, Math.PI],
    ] as const) {
      const s = Math.sin(ph + off);
      const c = Math.cos(ph + off);
      const thigh = -amp * s - 1.45 * sit;
      const knee = a * (0.08 + (0.55 + 0.45 * r) * Math.max(0, c)) + 1.45 * sit;
      const foot = a * (0.5 * Math.max(0, -s) * Math.max(0, c) - 0.15 * Math.max(0, s));
      const yaw = twist + sgn * 0.1 * sit;
      yawPitch(this.set(`UpperLeg.${side}`), yaw, thigh);
      yawPitch(this.set(`LowerLeg.${side}`), yaw, thigh + knee);
      yawPitch(this.set(`Foot.${side}`), yaw, foot);
    }

    // Hips height: bob, idle sway, sitting down.
    const hips = this.bones[idx(t, 'Hips')]!;
    _off.set(sway, -bob - 0.17 * sit, -0.035 * sit);
    _off.applyQuaternion(t.hipsParentInv).divideScalar(t.hipsParentScale);
    hips.position.copy(t.hipsRest).add(_off);

    this.apply();
  }

  /** Turn character-space rotations into local bone rotations, parents first. */
  private apply() {
    const t = this.template;
    for (let i = 0; i < this.bones.length; i++) {
      const p = t.parent[i]!;
      const parentW = p < 0 ? t.rigQuat : this.world[p]!;
      const q = this.q[i];
      if (q) {
        this.world[i]!.multiplyQuaternions(q, t.restWorld[i]!);
        this.bones[i]!.quaternion.multiplyQuaternions(_inv.copy(parentW).invert(), this.world[i]!);
      } else {
        this.world[i]!.multiplyQuaternions(parentW, t.restLocal[i]!);
      }
    }
  }

  dispose() {
    this.mesh.skeleton.dispose();
  }
}

// --- Geometry variants -------------------------------------------------------

const variantCache = new WeakMap<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>();

/** The mesh's geometry without the triangles of hidden slots (shares vertex buffers). */
export function withoutSlots(geo: THREE.BufferGeometry, hide: number[]) {
  if (!hide.length) return geo;
  const key = [...hide].sort((x, y) => x - y).join(',');
  let cache = variantCache.get(geo);
  if (!cache) variantCache.set(geo, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const slot = geo.getAttribute('slot');
  const index = geo.getIndex()!;
  const keep: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const s = Math.round(slot.getX(index.getX(i)) * (SLOT_COUNT - 1));
    if (!hide.includes(s)) keep.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) out.setAttribute(name, attr);
  out.morphAttributes = geo.morphAttributes;
  out.morphTargetsRelative = geo.morphTargetsRelative;
  out.setIndex(keep);
  out.boundingSphere = geo.boundingSphere;
  out.boundingBox = geo.boundingBox;
  cache.set(key, out);
  return out;
}

// --- Characters ----------------------------------------------------------------

/** A full character: posable body dressed in a look. Add `root` to the scene. */
export class CrewCharacter {
  readonly body: CrewBody;
  readonly motion: Motion;
  readonly material: THREE.MeshStandardMaterial;
  get root() {
    return this.body.root;
  }

  constructor(asset: CrewAsset, look: Look, seed = 0, init?: Drive) {
    this.body = new CrewBody(asset, look.base, 'mesh');
    this.motion = new Motion(seed, init);
    this.material = crewMaterial(look);
    const mesh = this.body.mesh;
    mesh.geometry = withoutSlots(mesh.geometry, look.hide);
    mesh.material = this.material;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    if (mesh.morphTargetInfluences?.length) mesh.morphTargetInfluences[0] = look.female;
    this.body.root.scale.setScalar(CREW_HEIGHT * look.height);
    this.body.pose(this.motion);
  }

  update(dt: number, drive: Drive) {
    this.motion.update(dt, drive);
    this.body.pose(this.motion);
  }

  /** A bone to hang props on (clipboard, tools). */
  bone(name: string) {
    return this.body.bones[idx(this.body.template, name)]!;
  }

  dispose() {
    this.material.dispose();
    this.body.dispose();
  }
}

// --- Static poses for instancing -------------------------------------------------

const staticCache = new Map<string, THREE.BufferGeometry>();

/**
 * A base's LOD mesh frozen in a pose, as plain (unskinned) geometry in
 * character space at model scale (1 unit tall): for instanced background crew.
 */
export function posedGeometry(asset: CrewAsset, base: CrewBase, drive: Drive, key: string) {
  const ck = `${base}|${key}`;
  const hit = staticCache.get(ck);
  if (hit) return hit;
  const body = new CrewBody(asset, base, 'lod');
  const motion = new Motion(0, drive);
  body.pose(motion);
  body.root.updateMatrixWorld(true);
  const mesh = body.mesh;
  mesh.skeleton.update();
  const src = mesh.geometry;
  const pos = src.getAttribute('position');
  const out = new THREE.Float32BufferAttribute(pos.count * 3, 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out.setXYZ(i, v.x, v.y, v.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', out);
  geo.setAttribute('slot', src.getAttribute('slot'));
  geo.setIndex(src.getIndex());
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  body.dispose();
  staticCache.set(ck, geo);
  return geo;
}
