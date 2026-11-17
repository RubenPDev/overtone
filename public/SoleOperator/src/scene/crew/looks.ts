/**
 * Crew looks. Every character is one of three exported bases (Luis, Tom, Sam:
 * the same rig, slightly different bodies and hair) recoloured per material
 * slot. Slot ids match tools/export_crew.py.
 */
export type CrewBase = 'luis' | 'tom' | 'sam';
export const CREW_BASES: CrewBase[] = ['luis', 'tom', 'sam'];

export const SLOT = {
  skin: 0,
  top: 1,
  pants: 2,
  shoes: 3,
  hair: 4,
  accent: 5,
  hat: 6,
  vest: 7,
  reflective: 8,
  leather: 9,
  pouch: 10,
  steel: 11,
} as const;
export const SLOT_COUNT = 16;
/** Hard hat, hi-vis vest and tool belt. */
export const KIT_SLOTS = [SLOT.hat, SLOT.vest, SLOT.reflective, SLOT.leather, SLOT.pouch, SLOT.steel];

/** Default colours per base, from the Blender materials (sRGB). */
const BASE_PALETTE: Record<CrewBase, string[]> = {
  luis: [
    '#c68a5e',
    '#3c6db0',
    '#8b7b5a',
    '#6b4a2a',
    '#2a1b12',
    '#888888',
    '#f5b800',
    '#ff6a00',
    '#dadde0',
    '#3e2a1c',
    '#6b4423',
    '#9ea3a8',
  ],
  tom: [
    '#f0c4a0',
    '#5e6b73',
    '#2f3b4c',
    '#6b4a2a',
    '#c99a4e',
    '#888888',
    '#1f5fd6',
    '#d7f200',
    '#dadde0',
    '#3e2a1c',
    '#6b4423',
    '#9ea3a8',
  ],
  sam: [
    '#e3b08c',
    '#2e7d5b',
    '#34507a',
    '#f0f0f0',
    '#4a2e1c',
    '#888888',
    '#f5b800',
    '#ff6a00',
    '#dadde0',
    '#3e2a1c',
    '#6b4423',
    '#9ea3a8',
  ],
};

/** Roughness per slot. */
export const SLOT_ROUGHNESS = [0.72, 0.82, 0.86, 0.55, 0.9, 0.7, 0.32, 0.7, 0.3, 0.6, 0.8, 0.35];

export interface Look {
  base: CrewBase;
  /** sRGB colour per slot. */
  colors: string[];
  /** Slots left out of the mesh (accessories). */
  hide: number[];
  /** "Female" shape key weight, 0..1. */
  female: number;
  /** Height multiplier around 1.78 m. */
  height: number;
}

export type Role = 'operator' | 'scientist' | 'worker' | 'casual';

const SKIN = ['#f1c9a5', '#e8b98f', '#d9a27a', '#c68d63', '#a8714d', '#8d5a3b', '#6a4129', '#4f2f1f'];
const HAIR = ['#151515', '#2b2018', '#3d2a1c', '#5a3b22', '#8c6239', '#c99a4e', '#c9c3b8', '#7a2f1a'];
const SCI_PANTS = ['#2a2f38', '#3b4250', '#1f2a3a', '#4a4038', '#55606b', '#283044'];
const SCI_TOP = ['#eef1f4', '#e8ecef', '#f4f6f8', '#e2e8ee'];
const SHOES = ['#1b1f24', '#3a2a1e', '#6b4a2a', '#2a2f38', '#7a1f24'];
const WORK_TOP = ['#5e6b73', '#3c6db0', '#a8372d', '#4b5a3c', '#2f4f6f', '#6a6f75'];
const WORK_PANTS = ['#2f3b4c', '#8b7b5a', '#2a2f38', '#3a4656'];
const WORK_HAT = ['#f4f6f8', '#f4f6f8', '#1f5fd6', '#e9eef2', '#d23b2b'];
const WORK_VEST = ['#d7f200', '#d7f200', '#c8e600', '#ff7a1a'];
const CASUAL_TOP = ['#2e7d5b', '#c0503a', '#3d5fa8', '#d9a13b', '#7a4fa0', '#e3e6ea', '#2b2f35'];
const CASUAL_PANTS = ['#34507a', '#2a2f38', '#7a6a55', '#3a3f46', '#5a6e8a'];

/** Small deterministic PRNG so a seed always gives the same person. */
function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function lookFor(seed: number, role: Role): Look {
  const r = rng(seed * 7919 + role.length * 131);
  const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)]!;
  if (role === 'operator') {
    const colors = [...BASE_PALETTE.luis];
    colors[SLOT.pants] = '#2b3a52';
    colors[SLOT.hat] = '#f2b81f';
    return { base: 'luis', colors, hide: [], female: 0, height: 1 };
  }
  const base: CrewBase =
    role === 'scientist' ? (r() < 0.5 ? 'sam' : pick(['luis', 'tom'])) : pick(CREW_BASES);
  const colors = [...BASE_PALETTE[base]];
  colors[SLOT.skin] = pick(SKIN);
  colors[SLOT.hair] = pick(HAIR);
  colors[SLOT.shoes] = pick(SHOES);
  let hide: number[] = [];
  let female = r() < 0.45 ? 1 : 0;
  if (role === 'scientist') {
    colors[SLOT.top] = pick(SCI_TOP);
    colors[SLOT.pants] = pick(SCI_PANTS);
    hide = KIT_SLOTS;
  } else if (role === 'worker') {
    colors[SLOT.top] = pick(WORK_TOP);
    colors[SLOT.pants] = pick(WORK_PANTS);
    colors[SLOT.hat] = pick(WORK_HAT);
    colors[SLOT.vest] = pick(WORK_VEST);
    female = r() < 0.3 ? 1 : 0;
  } else {
    colors[SLOT.top] = pick(CASUAL_TOP);
    colors[SLOT.pants] = pick(CASUAL_PANTS);
    hide = KIT_SLOTS;
  }
  return { base, colors, hide, female, height: 0.95 + r() * 0.08 - female * 0.03 };
}

export function lookKey(l: Look) {
  return `${l.base}|${l.colors.join(',')}|${l.hide.join(',')}|${l.female}|${l.height.toFixed(3)}`;
}
