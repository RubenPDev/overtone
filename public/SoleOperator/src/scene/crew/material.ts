import * as THREE from 'three';
import { SLOT, SLOT_COUNT, SLOT_ROUGHNESS, type Look } from './looks';

/**
 * Crew materials. The mesh carries a per-vertex slot id (skin, top, vest...);
 * the shader swaps the diffuse colour and roughness for that slot's entry in a
 * palette. Skinned characters keep the palette in a uniform array; the
 * instanced background crew read theirs from a texture row picked per
 * instance. Alpha 0 in a palette entry means "hidden" (instanced crew only;
 * skinned characters have hidden slots cut out of their index buffer).
 */
export function paletteOf(look: Look): THREE.Vector4[] {
  const c = new THREE.Color();
  return Array.from({ length: SLOT_COUNT }, (_, i) => {
    c.set(look.colors[i] ?? '#888888');
    const hidden = look.hide.includes(i);
    return new THREE.Vector4(c.r, c.g, c.b, hidden ? 0 : (SLOT_ROUGHNESS[i] ?? 0.8));
  });
}

const VERT_HEAD = /* glsl */ `
attribute vec4 slot;
varying float vSlot;
#ifdef CREW_INSTANCED
attribute float aLook;
varying float vLook;
#endif
`;

const FRAG_HEAD = /* glsl */ `
varying float vSlot;
#ifdef CREW_INSTANCED
uniform sampler2D uPaletteTex;
varying float vLook;
#else
uniform vec4 uPalette[${SLOT_COUNT}];
#endif
`;

function patch(shader: THREE.WebGLProgramParametersWithUniforms, instanced: boolean) {
  shader.vertexShader =
    VERT_HEAD +
    shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
    vSlot = slot.r * ${(SLOT_COUNT - 1).toFixed(1)};
    ${instanced ? 'vLook = aLook;' : ''}`,
    );
  shader.fragmentShader =
    FRAG_HEAD +
    shader.fragmentShader
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      int crewSlot = int(vSlot + 0.5);
      ${
        instanced
          ? 'vec4 crewCol = texelFetch(uPaletteTex, ivec2(crewSlot, int(vLook + 0.5)), 0);'
          : 'vec4 crewCol = uPalette[crewSlot];'
      }
      if (crewCol.a < 0.01) discard;
      diffuseColor.rgb = crewCol.rgb;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n  roughnessFactor = crewCol.a;',
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
      if (crewSlot == ${SLOT.reflective}) totalEmissiveRadiance += crewCol.rgb * 0.35;`,
      );
}

/** Material for one skinned character. */
export function crewMaterial(look: Look) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
  const palette = paletteOf(look);
  m.userData.palette = palette;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uPalette = { value: palette };
    patch(shader, false);
  };
  m.customProgramCacheKey = () => 'crew-skinned';
  return m;
}

/** Material for an instanced crowd; `looks` become rows of the palette texture. */
export function crewCrowdMaterial(looks: Look[]) {
  const data = new Float32Array(SLOT_COUNT * looks.length * 4);
  looks.forEach((l, row) => paletteOf(l).forEach((v, i) => v.toArray(data, (row * SLOT_COUNT + i) * 4)));
  const tex = new THREE.DataTexture(data, SLOT_COUNT, looks.length, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
  m.defines = { CREW_INSTANCED: '' };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uPaletteTex = { value: tex };
    patch(shader, true);
  };
  m.customProgramCacheKey = () => 'crew-instanced';
  m.userData.paletteTex = tex;
  return m;
}
