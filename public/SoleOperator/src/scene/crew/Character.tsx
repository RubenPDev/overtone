import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useCrewAsset, type CrewAsset } from './asset';
import { CREW_HEIGHT, CrewCharacter, posedGeometry, type Drive } from './body';
import { crewCrowdMaterial } from './material';
import { lookKey, type CrewBase, type Look } from './looks';

/** A character for this component's lifetime (null until crew.glb has loaded). */
export function useCrewCharacter(look: Look, seed = 0, init?: Drive) {
  const asset = useCrewAsset();
  const key = lookKey(look);
  const ch = useMemo(
    () => (asset ? new CrewCharacter(asset, look, seed, init) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asset, key, seed],
  );
  useEffect(() => () => ch?.dispose(), [ch]);
  return ch;
}

export interface CrowdMember {
  x: number;
  y?: number;
  z: number;
  /** Facing: the character looks along +z rotated by yaw. */
  yaw: number;
  look: Look;
}

export interface CrowdPose {
  key: string;
  drive: Drive;
}

export const SEATED_TYPING: CrowdPose = { key: 'seated-typing', drive: { speed: 0, sit: 1, type: 1 } };
export const STANDING_CONSOLE: CrowdPose = { key: 'standing-console', drive: { speed: 0, hold: 1 } };

/**
 * Many static crew in one pose: one InstancedMesh per base (the LOD mesh,
 * frozen in the pose on the CPU), each instance coloured by its own look.
 */
export function buildCrowd(asset: CrewAsset, members: CrowdMember[], pose: CrowdPose) {
  const group = new THREE.Group();
  const byBase = new Map<CrewBase, CrowdMember[]>();
  for (const m of members) byBase.set(m.look.base, [...(byBase.get(m.look.base) ?? []), m]);
  const dummy = new THREE.Object3D();
  for (const [base, list] of byBase) {
    const geo = posedGeometry(asset, base, pose.drive, pose.key).clone();
    const material = crewCrowdMaterial(list.map((m) => m.look));
    geo.setAttribute(
      'aLook',
      new THREE.InstancedBufferAttribute(
        Float32Array.from(list, (_, i) => i),
        1,
      ),
    );
    const im = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((m, i) => {
      dummy.position.set(m.x, m.y ?? 0, m.z);
      dummy.rotation.set(0, m.yaw, 0);
      dummy.scale.setScalar(CREW_HEIGHT * m.look.height);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    });
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.receiveShadow = true;
    group.add(im);
  }
  return group;
}

export function disposeCrowd(group: THREE.Group) {
  for (const o of group.children as THREE.InstancedMesh[]) {
    o.geometry.dispose();
    const m = o.material as THREE.Material;
    (m.userData.paletteTex as THREE.Texture | undefined)?.dispose();
    m.dispose();
  }
}

/** React wrapper for a static crowd; renders nothing until the model has loaded. */
export function CrewCrowd({ members, pose }: { members: CrowdMember[]; pose: CrowdPose }) {
  const asset = useCrewAsset();
  const group = useMemo(() => (asset ? buildCrowd(asset, members, pose) : null), [asset, members, pose]);
  useEffect(() => () => void (group && disposeCrowd(group)), [group]);
  return group ? <primitive object={group} /> : null;
}
