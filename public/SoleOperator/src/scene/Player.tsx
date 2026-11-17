import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { CART_OFFSET, CART_SPEED, CART_SPRINT, cartInteractable, followPlayer } from '../game/cart';
import { isDown, keyboardDir } from '../game/input';
import { player, simHost } from '../game/runtime';
import { hasTool } from '../sim';
import { arrive, enterCorridor } from '../game/worldController';
import { useApp } from '../state/app';
import { useLogistics } from '../state/logistics';
import { useMode } from '../state/mode';
import { useWorld } from '../state/world';
import { PALETTE } from '../styles/palette';
import { isWalkable, rectContains, slideMove } from '../world/geometry';
import type { Interactable } from '../world/types';
import { useCrewCharacter } from './crew/Character';
import { lookFor } from './crew/looks';
import { glowTexture } from './textures';
import { stage } from './stage';

const WALK_SPEED = 4.2; // m/s: 140 m of corridor ≈ 33 s, as on the map
const SPRINT_SPEED = 7;
/** Collision radius while pushing the cart (it's wider than the Operator). */
const PUSH_RADIUS = 0.85;

function angleLerp(a: number, b: number, t: number) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

/** The Operator: movement, animation, selection ring, interact detection and space triggers. */
export function Player({
  interactables,
  coreAt,
  roomId = null,
}: {
  interactables: Interactable[];
  coreAt?: { x: number; z: number };
  /** Room the player is in (null in corridors); used for the cart interactable. */
  roomId?: string | null;
}) {
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const look = useMemo(() => lookFor(0, 'operator'), []);
  const operator = useCrewCharacter(look, 0);
  const fired = useRef(false);
  const pushing = useLogistics((s) => s.cart.attached);

  const mats = useMemo(
    () => ({
      ring: new THREE.MeshBasicMaterial({
        color: new THREE.Color(PALETTE.player).multiplyScalar(2.2),
        toneMapped: false,
        transparent: true,
        opacity: 0.9,
      }),
      shadow: new THREE.MeshBasicMaterial({
        map: glowTexture(),
        color: '#000000',
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    }),
    [],
  );

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const layout = stage.layout;
    const g = root.current;
    if (!layout || !g) return;
    const menuOpen = useApp.getState().overlay !== null;

    // --- Movement -----------------------------------------------------------
    let dir: { x: number; z: number } | null = null;
    const controlling = useMode.getState().mode.kind !== 'walk';
    if (!player.locked && !menuOpen && !controlling) {
      const k = keyboardDir();
      if (k) {
        dir = k;
        player.path = [];
      } else if (player.path.length) {
        const next = player.path[0]!;
        const dx = next.x - player.pos.x;
        const dz = next.z - player.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.15) player.path.shift();
        else dir = { x: dx / dist, z: dz / dist };
      }
    }

    const sprinting = !!dir && isDown('ShiftLeft', 'ShiftRight') && player.stamina > 0.02;
    const speed = pushing ? (sprinting ? CART_SPRINT : CART_SPEED) : sprinting ? SPRINT_SPEED : WALK_SPEED;
    player.stamina = THREE.MathUtils.clamp(player.stamina + (sprinting ? -0.16 : 0.09) * dt, 0, 1);

    if (dir) {
      const step = speed * dt;
      const next = player.path[0];
      const remaining = next ? Math.hypot(next.x - player.pos.x, next.z - player.pos.z) : Infinity;
      const s = Math.min(step, remaining);
      let moved = slideMove(
        layout,
        player.pos,
        { x: dir.x * s, z: dir.z * s },
        pushing ? PUSH_RADIUS : undefined,
      );
      if (pushing) {
        // The cart rides in front: don't let its nose go through a wall or into the pool.
        const nose = {
          x: moved.x + Math.sin(player.yaw) * CART_OFFSET,
          z: moved.z + Math.cos(player.yaw) * CART_OFFSET,
        };
        if (!isWalkable(layout, nose, 0.55)) moved = player.pos;
      }
      const actual = Math.hypot(moved.x - player.pos.x, moved.z - player.pos.z);
      if (actual < s * 0.2 && player.path.length) player.path = []; // blocked: give up the click target
      player.pos = moved;
      player.speed = actual / dt;
      player.yaw = angleLerp(player.yaw, Math.atan2(dir.x, dir.z), 1 - Math.exp(-dt * (pushing ? 5 : 14)));
    } else {
      player.speed = 0;
    }

    if (pushing) followPlayer();
    g.position.set(player.pos.x, 0, player.pos.z);
    body.current!.rotation.y = player.yaw;

    // --- Operator animation (procedural, see scene/crew/body.ts) ----------------
    operator?.update(dt, {
      speed: player.speed,
      push: pushing ? 1 : 0,
      hold: controlling ? 1 : 0,
    });
    const pulse = 1 + Math.sin(state.clock.elapsedTime * 3) * 0.06;
    ring.current!.scale.setScalar(pulse);

    // --- Nearest interactable (store write only when it changes) ----------------
    let best: Interactable | null = null;
    let bestD = Infinity;
    const cart = controlling ? null : cartInteractable(roomId);
    for (const it of controlling ? [] : cart ? [...interactables, cart] : interactables) {
      const d = Math.hypot(it.position.x - player.pos.x, it.position.z - player.pos.z);
      if (d <= it.radius && d < bestD) ((best = it), (bestD = d));
    }
    const cur = useWorld.getState().near;
    if (cur?.id !== best?.id || cur?.verb !== best?.verb) useWorld.setState({ near: best });

    // --- Space triggers (door stubs, corridor ends) ------------------------------
    if (!player.locked && !fired.current) {
      for (const t of layout.triggers) {
        if (!rectContains(t.rect, player.pos)) continue;
        fired.current = true;
        if (t.action.type === 'enterCorridor') enterCorridor(t.action.corridor);
        else arrive(t.action.room, t.action.corridor);
        break;
      }
    }

    // --- Dose placeholder: rises near the core. TODO(sim): move dosimetry into the sim. ---
    if (coreAt && !menuOpen) {
      const d = Math.hypot(player.pos.x - coreAt.x, player.pos.z - coreAt.z);
      player.dose += dt * 0.006 * Math.max(0, 1 - d / 12) ** 2 * (hasTool(simHost.state, 'hazmat') ? 0.5 : 1);
    }
  });

  return (
    <group ref={root}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.015, 0]} material={mats.shadow}>
        <planeGeometry args={[1.5, 1.5]} />
      </mesh>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]} material={mats.ring}>
        <ringGeometry args={[0.58, 0.68, 48]} />
      </mesh>
      <group ref={body}>{operator && <primitive object={operator.root} />}</group>
    </group>
  );
}

/** Click target pin and a dashed line from the player to it. */
export function MoveIndicator() {
  const pin = useRef<THREE.Mesh>(null);
  const line = useMemo(() => {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const mat = new THREE.LineDashedMaterial({
      color: new THREE.Color(PALETTE.cyan).multiplyScalar(1.6),
      dashSize: 0.35,
      gapSize: 0.25,
      toneMapped: false,
      transparent: true,
      opacity: 0.85,
    });
    return new THREE.Line(geo, mat);
  }, []);

  useFrame((state) => {
    const target = player.path.at(-1);
    const visible = !!target;
    line.visible = visible;
    if (pin.current) pin.current.visible = visible;
    if (!target) return;
    const pos = line.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, player.pos.x, 0.05, player.pos.z);
    pos.setXYZ(1, target.x, 0.05, target.z);
    pos.needsUpdate = true;
    line.computeLineDistances();
    pin.current!.position.set(target.x, 0.04, target.z);
    pin.current!.scale.setScalar(1 + Math.sin(state.clock.elapsedTime * 6) * 0.12);
  });

  return (
    <>
      <primitive object={line} />
      <mesh ref={pin} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.25, 0.36, 32]} />
        <meshBasicMaterial color={new THREE.Color(PALETTE.cyan).multiplyScalar(2)} toneMapped={false} />
      </mesh>
    </>
  );
}
