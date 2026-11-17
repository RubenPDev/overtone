import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useCrewCharacter } from './crew/Character';
import type { CrewCharacter } from './crew/body';
import { CREW_HEIGHT } from './crew/body';
import { lookFor, type Look, type Role } from './crew/looks';
import { std } from './materials';

export type Outfit = 'scientist' | 'worker' | 'casual';

const roleOf = (o: Outfit): Role => o;

function useLook(seed: number, outfit: Outfit, look?: Look) {
  return useMemo(() => look ?? lookFor(seed, roleOf(outfit)), [seed, outfit, look]);
}

/** Clipboard in the character's right hand (model units: the rig is 1 unit tall). */
function useClipboard(ch: CrewCharacter | null, on: boolean) {
  useEffect(() => {
    if (!ch || !on) return;
    const k = 1 / CREW_HEIGHT;
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.24 * k, 0.02 * k, 0.32 * k),
      std({ color: '#8a6a3a', roughness: 0.7 }),
    );
    const paper = new THREE.Mesh(
      new THREE.BoxGeometry(0.2 * k, 0.004 * k, 0.26 * k),
      std({ color: '#eef1f4', roughness: 0.9 }),
    );
    paper.position.y = 0.012 * k;
    board.add(paper);
    board.position.set(0, 0.07 * k, 0.12 * k);
    board.rotation.set(0.25, 0, 0);
    ch.bone('Hand.R').add(board);
    return () => {
      board.removeFromParent();
      board.geometry.dispose();
      paper.geometry.dispose();
    };
  }, [ch, on]);
}

/** A desk chair (character faces +z, chair under them). */
function Chair() {
  const mat = useMemo(() => std({ color: '#2d3540', roughness: 0.7 }), []);
  return (
    <group>
      <mesh position={[0, 0.45, -0.05]} material={mat} castShadow>
        <boxGeometry args={[0.55, 0.08, 0.55]} />
      </mesh>
      <mesh position={[0, 0.8, -0.32]} material={mat} castShadow>
        <boxGeometry args={[0.55, 0.65, 0.08]} />
      </mesh>
      <mesh position={[0, 0.22, -0.05]} material={mat}>
        <cylinderGeometry args={[0.04, 0.04, 0.44, 8]} />
      </mesh>
    </group>
  );
}

/** Seated crew member typing at a desk, glancing around now and then. */
export function SeatedNpc({
  x,
  z,
  yaw,
  seed,
  outfit = 'scientist',
  look,
}: {
  x: number;
  z: number;
  yaw: number;
  seed: number;
  outfit?: Outfit;
  look?: Look;
}) {
  const l = useLook(seed, outfit, look);
  const ch = useCrewCharacter(l, seed, { speed: 0, sit: 1, type: 1 });
  useFrame((s, dt) => {
    if (!ch) return;
    const t = s.clock.elapsedTime + seed * 1.7;
    // Mostly typing; every so often sits back and looks round.
    const glance = Math.max(0, Math.sin(t * 0.21)) > 0.85;
    ch.update(Math.min(dt, 0.1), {
      speed: 0,
      sit: 1,
      type: glance ? 0.25 : 1,
      look: glance ? Math.sin(t * 0.5) * 0.7 : Math.sin(t * 0.5) * 0.12,
    });
  });
  return (
    <group position={[x, 0, z]} rotation={[0, yaw, 0]}>
      <Chair />
      {ch && <primitive object={ch.root} position={[0, 0, 0.02]} />}
    </group>
  );
}

/** Standing crew member idling in place: shifts weight, looks around, maybe reads a clipboard. */
export function StandingNpc({
  x,
  z,
  yaw,
  seed,
  outfit = 'worker',
  clipboard = false,
  look,
}: {
  x: number;
  z: number;
  yaw: number;
  seed: number;
  outfit?: Outfit;
  clipboard?: boolean;
  look?: Look;
}) {
  const l = useLook(seed, outfit, look);
  const ch = useCrewCharacter(l, seed, { speed: 0, clip: clipboard ? 1 : 0 });
  useClipboard(ch, clipboard);
  useFrame((s, dt) => {
    if (!ch) return;
    const t = s.clock.elapsedTime + seed * 2.3;
    ch.update(Math.min(dt, 0.1), {
      speed: 0,
      clip: clipboard ? 1 : 0,
      look: clipboard ? Math.sin(t * 0.3) * 0.15 : Math.sin(t * 0.45) * 0.5,
    });
  });
  return (
    <group position={[x, 0, z]} rotation={[0, yaw, 0]}>
      {ch && <primitive object={ch.root} />}
    </group>
  );
}

/**
 * Crew member walking a loop of waypoints, pausing at each.
 * TODO(npc): navmesh paths, schedules, avoiding the player.
 */
export function WalkingNpc({
  path,
  seed,
  outfit = 'worker',
  speed = 1.25,
  pause = 2.5,
  look,
}: {
  path: { x: number; z: number }[];
  seed: number;
  outfit?: Outfit;
  speed?: number;
  pause?: number;
  look?: Look;
}) {
  const root = useRef<THREE.Group>(null);
  const l = useLook(seed, outfit, look);
  const ch = useCrewCharacter(l, seed);
  const st = useRef({ i: 0, x: path[0]!.x, z: path[0]!.z, wait: 0, yaw: 0, v: 0 });
  useFrame((s, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const w = st.current;
    const target = path[(w.i + 1) % path.length]!;
    let v = 0;
    if (w.wait > 0) w.wait -= dt;
    else {
      const dx = target.x - w.x;
      const dz = target.z - w.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.05) {
        w.i = (w.i + 1) % path.length;
        w.wait = pause;
      } else {
        // Ease in and out of each leg so the stride blends rather than pops.
        const want = Math.min(speed, d * 1.5 + 0.3);
        w.v += (want - w.v) * (1 - Math.exp(-dt * 4));
        const step = Math.min(d, w.v * dt);
        w.x += (dx / d) * step;
        w.z += (dz / d) * step;
        const yaw = Math.atan2(dx, dz);
        w.yaw += Math.atan2(Math.sin(yaw - w.yaw), Math.cos(yaw - w.yaw)) * (1 - Math.exp(-dt * 6));
        v = step / dt;
      }
    }
    if (v === 0) w.v = 0;
    const t = s.clock.elapsedTime + seed;
    ch?.update(dt, { speed: v, look: v > 0 ? 0 : Math.sin(t * 0.6) * 0.5 });
    if (root.current) {
      root.current.position.set(w.x, 0, w.z);
      root.current.rotation.y = w.yaw;
    }
  });
  return <group ref={root}>{ch && <primitive object={ch.root} />}</group>;
}
