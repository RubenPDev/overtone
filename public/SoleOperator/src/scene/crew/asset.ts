import { useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CREW_BASES, type CrewBase } from './looks';

/**
 * The crew model (public/models/crew.glb, exported by tools/export_crew.py):
 * per base a rig node holding the 43-bone skeleton, the full skinned mesh and a
 * decimated LOD for the instanced background crew.
 *
 * Loading starts as soon as this module is imported and never suspends React:
 * characters simply appear once the file has arrived.
 */
export const CREW_URL = `${import.meta.env.BASE_URL}models/crew.glb`;

/** Rest-pose data shared by every copy of a base's rig. */
export interface RigTemplate {
  /** Bone names (glTF suffixes stripped) in depth-first order: parents before children. */
  names: string[];
  /** Index of each bone's parent in `names`, or -1 when the parent is the rig node. */
  parent: number[];
  restLocal: THREE.Quaternion[];
  /** Rest orientation in character space (the rig node's parent space). */
  restWorld: THREE.Quaternion[];
  /** Rest direction of each bone (its +Y) in character space. */
  restDir: THREE.Vector3[];
  rigQuat: THREE.Quaternion;
  index: Record<string, number>;
  hipsRest: THREE.Vector3;
  /** Converts a character-space offset into the hips' parent space. */
  hipsParentInv: THREE.Quaternion;
  hipsParentScale: number;
}

export interface CrewBaseAsset {
  rig: THREE.Object3D;
  mesh: THREE.SkinnedMesh;
  lod: THREE.SkinnedMesh;
  template: RigTemplate;
}

export type CrewAsset = Record<CrewBase, CrewBaseAsset>;

const bare = (name: string) => name.replace(/_\d+$/, '').replace(/\./g, '');

function buildTemplate(rig: THREE.Object3D): RigTemplate {
  const bones: THREE.Bone[] = [];
  const visit = (o: THREE.Object3D) => {
    for (const c of o.children) {
      if ((c as THREE.Bone).isBone) {
        bones.push(c as THREE.Bone);
        visit(c);
      }
    }
  };
  visit(rig);
  const names = bones.map((b) => bare(b.name));
  const index: Record<string, number> = {};
  names.forEach((n, i) => (index[n] = i));
  const parent = bones.map((b) => bones.indexOf(b.parent as THREE.Bone));
  const restLocal = bones.map((b) => b.quaternion.clone());
  const rigQuat = rig.quaternion.clone();
  const restWorld: THREE.Quaternion[] = [];
  const restDir: THREE.Vector3[] = [];
  bones.forEach((_, i) => {
    const p = parent[i]!;
    const w = (p < 0 ? rigQuat.clone() : restWorld[p]!.clone()).multiply(restLocal[i]!);
    restWorld.push(w);
    restDir.push(new THREE.Vector3(0, 1, 0).applyQuaternion(w));
  });
  const hips = bones[index.Hips!]!;
  const hp = parent[index.Hips!]!;
  let scale = rig.scale.x;
  for (let b: THREE.Object3D | null = hips.parent; b && b !== rig; b = b.parent) scale *= b.scale.x;
  return {
    names,
    parent,
    restLocal,
    restWorld,
    restDir,
    rigQuat,
    index,
    hipsRest: hips.position.clone(),
    hipsParentInv: (hp < 0 ? rigQuat : restWorld[hp]!).clone().invert(),
    hipsParentScale: scale,
  };
}

function prepare(gltf: { scene: THREE.Object3D }): CrewAsset {
  const out = {} as CrewAsset;
  for (const base of CREW_BASES) {
    const rig = gltf.scene.getObjectByName(`${base}_rig`);
    if (!rig) throw new Error(`crew.glb: missing ${base}_rig`);
    let mesh: THREE.SkinnedMesh | null = null;
    let lod: THREE.SkinnedMesh | null = null;
    rig.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      // The slot id rides in COLOR_0's red channel; rename it so three never treats it as a colour.
      const geo = m.geometry;
      const c = geo.getAttribute('color');
      if (c) {
        geo.setAttribute('slot', c);
        geo.deleteAttribute('color');
      }
      if (bare(m.name) === base) mesh = m;
      else if (bare(m.name) === `${base}_lod`) lod = m;
    });
    if (!mesh || !lod) throw new Error(`crew.glb: missing meshes for ${base}`);
    rig.removeFromParent();
    rig.position.set(0, 0, 0);
    rig.updateMatrixWorld(true);
    out[base] = { rig, mesh, lod, template: buildTemplate(rig) };
  }
  return out;
}

let asset: CrewAsset | null = null;
let failed = false;
const listeners = new Set<() => void>();

export const crewReady = new GLTFLoader()
  .loadAsync(CREW_URL)
  .then((gltf) => {
    asset = prepare(gltf);
    listeners.forEach((l) => l());
    return asset;
  })
  .catch((e: unknown) => {
    failed = true;
    console.error('[crew] failed to load', e);
    listeners.forEach((l) => l());
    return null;
  });

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The crew asset once loaded, else null. */
export function useCrewAsset(): CrewAsset | null {
  return useSyncExternalStore(subscribe, () => asset);
}

export function crewAsset() {
  return asset;
}

export function crewFailed() {
  return failed;
}
