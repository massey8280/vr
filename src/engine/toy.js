import * as THREE from 'three';

// ============================================================================
//  "Toy workshop" look: palette, lighting recipe, the one lit material used by
//  everything dynamic, the baked-lighting function used by everything static,
//  and the chunky rounded geometry helpers. See STYLE.md for the rules.
// ============================================================================

/** Curated palette (sRGB hex). Calm, light surroundings; saturated interactive things. */
export const PAL = {
  // --- surroundings (low saturation, high value) ---
  wall: 0xfff2d8,       // warm cream plaster
  wallShade: 0xfbe6c2,
  wainscot: 0xa9dccb,   // soft mint boards
  wainscotAlt: 0xb7e4d4,
  trim: 0xfffaf0,       // rails, skirting, window frame
  ceiling: 0xfffaf0,
  floorA: 0xf2c690,     // honey planks, three tones
  floorB: 0xecbb80,
  floorC: 0xf7d2a2,
  rugA: 0xfff6e2,
  rugB: 0xffd9a0,
  rugC: 0xa6dbe8,
  rugD: 0xff9d8a,
  skyTop: 0x3fa9ff,
  skyLow: 0xc8eeff,
  cloud: 0xffffff,
  hillA: 0x8ed66b,
  hillB: 0x6cc35c,
  // --- furniture / equipment (mid value, one family) ---
  wood: 0xf3cf98,       // light birch
  woodMid: 0xe0aa6a,
  woodDark: 0xb7794a,
  frame: 0x3b82d6,      // painted bench frame, console body
  frameDark: 0x2c62b0,
  mat: 0xd9eefb,        // blueprint work mat on the bench
  bolt: 0xffcf3a,
  slate: 0x5d70ad,      // friendly replacement for "dark grey machinery"
  // --- interactive primaries (saturated) ---
  red: 0xff4d4d,
  orange: 0xff8c26,
  yellow: 0xffc928,
  green: 0x33c96b,
  teal: 0x14c2b3,
  blue: 0x2f8dff,
  purple: 0x9a68ff,
  pink: 0xff6fae,
  white: 0xfffdf6,
  grey: 0x98a2b8,
  metal: 0xb4bfd4,
  // --- ink ---
  ink: 0x2c3154,
};

/** CSS versions for canvas drawing. */
export const css = (hex) => '#' + hex.toString(16).padStart(6, '0');

// ---------------------------------------------------------------------------
// Lighting recipe: ONE warm key light (high, from the front-left so the faces
// the player sees are lit and shadows fall right under things), a blue sky
// fill from above and a warm bounce from the floor. Nothing is ever black: the
// darkest value of a surface is albedo * ground ≈ 40 %.
// The same numbers drive the three lights (for ToyMaterial) and bakeLight()
// (for static vertex-coloured geometry), so baked and live objects match.
// ---------------------------------------------------------------------------
export const LIGHT = {
  sunDir: new THREE.Vector3(-0.5, 0.82, 0.28).normalize(), // towards the light
  sun: new THREE.Color().setRGB(0.60, 0.555, 0.47),          // linear, already scaled
  sky: new THREE.Color().setRGB(0.47, 0.535, 0.60),
  ground: new THREE.Color().setRGB(0.50, 0.415, 0.33),
  wrap: 0.45,
};

/**
 * Adds the scene lights that implement LIGHT for ToyMaterial (and any stock three material).
 * `shadowBox` (THREE.Box3, world space) is the only volume that casts / receives
 * live shadows: the orthographic shadow camera is fitted tightly around it, with
 * its long side along world x, so a small non-square map is enough.
 */
export function addToyLights(group, shadowBox, { texel = 0.0034 } = {}) {
  const hemi = new THREE.HemisphereLight();
  hemi.color.copy(LIGHT.sky);
  hemi.groundColor.copy(LIGHT.ground);
  hemi.intensity = Math.PI; // three divides by PI in the Lambert BRDF
  const sun = new THREE.DirectionalLight();
  sun.color.copy(LIGHT.sun);
  sun.intensity = Math.PI;
  const target = shadowBox.getCenter(new THREE.Vector3());
  sun.position.copy(target).addScaledVector(LIGHT.sunDir, 3);
  sun.target.position.copy(target);
  sun.castShadow = true;
  group.add(hemi, sun, sun.target);

  // Fit the shadow camera to the box.
  const cam = sun.shadow.camera;
  cam.up.set(1, 0, 0);
  cam.position.copy(sun.position);
  cam.lookAt(target);
  cam.updateMatrixWorld(true);
  const inv = cam.matrixWorld.clone().invert();
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity), v = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? shadowBox.max.x : shadowBox.min.x, i & 2 ? shadowBox.max.y : shadowBox.min.y, i & 4 ? shadowBox.max.z : shadowBox.min.z).applyMatrix4(inv);
    lo.min(v); hi.max(v);
  }
  cam.left = lo.x; cam.right = hi.x;
  cam.bottom = lo.y; cam.top = hi.y;
  cam.near = Math.max(0.1, -hi.z - 0.05); cam.far = -lo.z + 0.05;
  cam.updateProjectionMatrix();
  const pow2 = (n) => Math.min(1024, Math.max(128, 2 ** Math.ceil(Math.log2(n))));
  sun.shadow.mapSize.set(pow2((hi.x - lo.x) / texel), pow2((hi.y - lo.y) / texel));
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.006;
  sun.shadow.radius = 1.3; // in texels: offset of the 4 taps (see toyShadow)
  return { hemi, sun };
}

const _n = new THREE.Vector3();
/**
 * Baked version of the ToyMaterial lighting: out = albedo * (hemi + sun * wrap²) * ao.
 * All colours linear. Used for static, merged, vertex-coloured geometry that is
 * then drawn with MeshBasicMaterial (the cheapest shader there is).
 */
export function bakeLight(out, albedo, nx, ny, nz, ao = 1) {
  const L = LIGHT.sunDir, w = LIGHT.wrap;
  let d = (nx * L.x + ny * L.y + nz * L.z + w) / (1 + w);
  d = d < 0 ? 0 : d * d;
  const h = ny * 0.5 + 0.5;
  const s = LIGHT.sun, k = LIGHT.sky, g = LIGHT.ground;
  out.r = albedo.r * (g.r + (k.r - g.r) * h + s.r * d) * ao;
  out.g = albedo.g * (g.g + (k.g - g.g) * h + s.g * d) * ao;
  out.b = albedo.b * (g.b + (k.b - g.b) * h + s.b * d) * ao;
  return out;
}

// ---------------------------------------------------------------------------
// ToyMaterial: MeshLambertMaterial with the BRDF swapped for a soft "painted
// wood / soft plastic" response:
//   * wrapped, squared diffuse (soft terminator, no harsh black side)
//   * one cheap Blinn highlight (toyGloss) for the plastic feel
//   * a fresnel rim tinted by the ambient light (toyRim) that separates objects
//     from the background; the rim also brightens with emissive, so the grab
//     highlight (GrabSystem raises emissiveIntensity) reads as a glowing outline
//   * shadows: 4 hardware-PCF taps instead of three's 5 noisy Vogel taps, and
//     `shadow: false` removes every trace of shadow code from the program.
// Keeps .color / .emissive / .emissiveIntensity / .map / .opacity / vertexColors.
// ---------------------------------------------------------------------------
const LAMBERT_PARS = /* glsl */`
uniform float toyGloss;
uniform float toyRim;
varying vec3 vViewPosition;
struct LambertMaterial {
	vec3 diffuseColor;
	float specularStrength;
};
void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
	float ndl = dot( geometryNormal, directLight.direction );
	float w = clamp( ( ndl + TOY_WRAP ) / ( 1.0 + TOY_WRAP ), 0.0, 1.0 );
	reflectedLight.directDiffuse += ( w * w ) * directLight.color * BRDF_Lambert( material.diffuseColor );
	vec3 h = normalize( directLight.direction + geometryViewDir );
	float s = pow( max( dot( geometryNormal, h ), 0.0 ), 48.0 );
	reflectedLight.directDiffuse += directLight.color * ( s * toyGloss * RECIPROCAL_PI );
}
void RE_IndirectDiffuse_Lambert( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
	float f = 1.0 - max( dot( geometryNormal, geometryViewDir ), 0.0 );
	f = f * f * f;
	reflectedLight.indirectDiffuse += irradiance * RECIPROCAL_PI * ( material.diffuseColor + ( toyRim * f ) * ( material.diffuseColor * 0.5 + 0.5 ) );
	toyFresnel = f;
}
#define RE_Direct				RE_Direct_Lambert
#define RE_IndirectDiffuse		RE_IndirectDiffuse_Lambert
`;

const SHADOW_PARS = /* glsl */`
#include <shadowmap_pars_fragment>
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 0
float toyShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
	shadowCoord.xyz /= shadowCoord.w;
	#ifdef USE_REVERSED_DEPTH_BUFFER
		shadowCoord.z -= shadowBias;
	#else
		shadowCoord.z += shadowBias;
	#endif
	if ( shadowCoord.x < 0.0 || shadowCoord.x > 1.0 || shadowCoord.y < 0.0 || shadowCoord.y > 1.0 || shadowCoord.z > 1.0 ) return 1.0;
	vec2 o = shadowRadius / shadowMapSize;
	float s = texture( shadowMap, vec3( shadowCoord.xy + vec2( -o.x, -o.y * 0.4 ), shadowCoord.z ) )
		+ texture( shadowMap, vec3( shadowCoord.xy + vec2( o.x * 0.4, -o.y ), shadowCoord.z ) )
		+ texture( shadowMap, vec3( shadowCoord.xy + vec2( o.x, o.y * 0.4 ), shadowCoord.z ) )
		+ texture( shadowMap, vec3( shadowCoord.xy + vec2( -o.x * 0.4, o.y ), shadowCoord.z ) );
	return mix( 1.0, s * 0.25, shadowIntensity );
}
#endif
`;

let _lightsBegin = null;
function lightsBeginChunk() {
  if (!_lightsBegin) {
    _lightsBegin = THREE.ShaderChunk.lights_fragment_begin.replace(
      /getShadow\( directionalShadowMap\[ i \]/g,
      'toyShadow( directionalShadowMap[ i ]',
    );
  }
  return _lightsBegin;
}

export class ToyMaterial extends THREE.MeshLambertMaterial {
  constructor(params = {}) {
    const { gloss = 0.3, rim = 0.5, shadow = true, ...rest } = params;
    super(rest);
    this.toyGloss = { value: gloss };
    this.toyRim = { value: rim };
    this.toyShadow = shadow;
  }

  get gloss() { return this.toyGloss.value; }
  set gloss(v) { this.toyGloss.value = v; }

  onBeforeCompile(shader) {
    shader.uniforms.toyGloss = this.toyGloss;
    shader.uniforms.toyRim = this.toyRim;
    const head = `#define TOY_WRAP ${LIGHT.wrap.toFixed(3)}\n` + (this.toyShadow ? '' : '#undef USE_SHADOWMAP\n');
    shader.vertexShader = head + shader.vertexShader;
    shader.fragmentShader = head + 'float toyFresnel = 0.0;\n' + shader.fragmentShader
      .replace('#include <lights_lambert_pars_fragment>', LAMBERT_PARS)
      .replace('#include <shadowmap_pars_fragment>', SHADOW_PARS)
      .replace('#include <lights_fragment_begin>', lightsBeginChunk())
      // Textured toys glow in their own printed colours (the grab highlight sets a
      // white emissive on them), instead of washing out to white.
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#if defined( USE_MAP ) && ! defined( USE_EMISSIVEMAP )\n\ttotalEmissiveRadiance *= sampledDiffuseColor.rgb;\n#endif')
      .replace(
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
        // Emissive = glow: the colour itself plus a bright halo at grazing angles.
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance * ( 1.0 + 2.5 * toyFresnel ) + toyFresnel * dot( totalEmissiveRadiance, vec3( 0.6 ) );',
      );
  }

  customProgramCacheKey() { return this.toyShadow ? 'toy-s' : 'toy-n'; }

  copy(source) {
    super.copy(source);
    this.toyGloss = { value: source.toyGloss ? source.toyGloss.value : 0.3 };
    this.toyRim = { value: source.toyRim ? source.toyRim.value : 0.5 };
    this.toyShadow = source.toyShadow !== false;
    return this;
  }
}

const _hsl = { h: 0, s: 0, l: 0 };
const _col = new THREE.Color();
/**
 * Old levels paint machinery in dark greys (0x2a303c, 0x3a4152...). In the toy
 * look those become a friendly slate blue of matching lightness; everything
 * else passes through untouched.
 */
export function friendly(color) {
  _col.set(color);
  _col.getHSL(_hsl, THREE.SRGBColorSpace);
  if (_hsl.s > 0.34 || _hsl.l > 0.5) return _col.getHex(THREE.SRGBColorSpace);
  const slate = new THREE.Color(PAL.slate);
  const t = { h: 0, s: 0, l: 0 };
  slate.getHSL(t, THREE.SRGBColorSpace);
  _col.setHSL(t.h, t.s * (0.75 + _hsl.l * 0.5), 0.40 + _hsl.l * 0.5, THREE.SRGBColorSpace);
  return _col.getHex(THREE.SRGBColorSpace);
}

/**
 * Drop-in for `new THREE.MeshStandardMaterial({...})`: accepts the same
 * parameters (roughness / metalness are translated into gloss) and returns a
 * ToyMaterial. `raw: true` skips the dark-grey → slate remap.
 */
export function toyMat(params = {}) {
  const { roughness, metalness, raw = false, envMap, envMapIntensity, ...rest } = params;
  if (rest.gloss === undefined) {
    const r = roughness === undefined ? 0.55 : roughness;
    rest.gloss = Math.max(0.05, (1 - r) * 0.7 + (metalness || 0) * 0.35);
  }
  if (rest.color !== undefined && !raw && !rest.map) rest.color = friendly(rest.color);
  if (rest.transparent && rest.rim === undefined) rest.rim = 1.6; // glass: mostly visible by its rim
  return new ToyMaterial(rest);
}

// ---------------------------------------------------------------------------
// Geometry: nothing has razor edges. Every box is a rounded box, every
// cylinder has rounded rims. Segment counts are per-use so far-away or tiny
// things stay cheap.
// ---------------------------------------------------------------------------

function knots(half, r, seg) {
  const inner = [], tan = [];
  for (let k = 0; k <= seg; k++) { inner.push(-(half - r)); tan.push(Math.tan((-1 + k / seg) * Math.PI / 4)); }
  for (let k = 0; k <= seg; k++) { inner.push(half - r); tan.push(Math.tan((k / seg) * Math.PI / 4)); }
  return { inner, tan };
}

const AX = { x: 0, y: 1, z: 2 };
// Same face layout / UV orientation as THREE.BoxGeometry.
const FACES = [
  ['z', 'y', 'x', -1, -1, 1],
  ['z', 'y', 'x', 1, -1, -1],
  ['x', 'z', 'y', 1, 1, 1],
  ['x', 'z', 'y', 1, -1, -1],
  ['x', 'y', 'z', 1, -1, 1],
  ['x', 'y', 'z', -1, -1, -1],
];

/**
 * Box with rounded edges and corners (exact circular arcs, indexed, smooth
 * normals, per-face 0..1 UVs like BoxGeometry). seg = segments per rounded
 * corner: 1 = chamfer look (108 tris), 2 = 300 tris, 3 = 588 tris.
 */
export function roundedBox(w, h, d, r = 0.01, seg = 2) {
  const size = [w, h, d];
  r = Math.max(0, Math.min(r, w / 2, h / 2, d / 2));
  if (r < 1e-5) return new THREE.BoxGeometry(w, h, d);
  const n = 2 * seg + 2;
  const count = 6 * n * n;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  const idx = [];
  let v = 0;
  for (const [ua, va, wa, udir, vdir, wsign] of FACES) {
    const iu = AX[ua], iv = AX[va], iw = AX[wa];
    const ku = knots(size[iu] / 2, r, seg), kv = knots(size[iv] / 2, r, seg);
    const hw = size[iw] / 2 - r;
    const base = v;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const tu = ku.tan[x], tv = kv.tan[y];
        const inv = 1 / Math.hypot(tu, tv, 1);
        const du = tu * inv, dv = tv * inv, dw = inv;
        const pu = ku.inner[x] + r * du, pv = kv.inner[y] + r * dv, pw = hw + r * dw;
        pos[v * 3 + iu] = pu * udir; pos[v * 3 + iv] = pv * vdir; pos[v * 3 + iw] = pw * wsign;
        nor[v * 3 + iu] = du * udir; nor[v * 3 + iv] = dv * vdir; nor[v * 3 + iw] = dw * wsign;
        uv[v * 2] = pu / size[iu] + 0.5;
        uv[v * 2 + 1] = 1 - (pv / size[iv] + 0.5);
        v++;
      }
    }
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        const a = base + x + n * y, b = base + x + n * (y + 1), c = base + x + 1 + n * (y + 1), e = base + x + 1 + n * y;
        idx.push(a, b, e, b, c, e);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/** Radius that looks right for a box of this size ("chunky toy": ~14 % of the smallest side, capped). */
export function toyRadius(w, h, d, max = 0.014) {
  return Math.min(max, Math.min(w, h, d) * 0.3);
}

/** Upright cylinder with rounded rims (lathe). r = rim radius, optional different top/bottom rim. */
export function roundedCylinder(radius, height, r = 0.008, radial = 20, corner = 3) {
  r = Math.min(r, radius * 0.95, height / 2);
  const pts = [new THREE.Vector2(0, -height / 2)];
  for (let i = 0; i <= corner; i++) {
    const a = -Math.PI / 2 + (i / corner) * Math.PI / 2;
    pts.push(new THREE.Vector2(radius - r + Math.cos(a) * r, -height / 2 + r + Math.sin(a) * r));
  }
  for (let i = 0; i <= corner; i++) {
    const a = (i / corner) * Math.PI / 2;
    pts.push(new THREE.Vector2(radius - r + Math.cos(a) * r, height / 2 - r + Math.sin(a) * r));
  }
  pts.push(new THREE.Vector2(0, height / 2));
  const geo = new THREE.LatheGeometry(pts, radial);
  fixLatheCaps(geo, pts.length, radial, height);
  return geo;
}

/** Lathe normals at the axis point sideways; make the flat caps point straight up / down. */
function fixLatheCaps(geo, profile, radial, height) {
  const nor = geo.attributes.normal, pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = i % profile;
    if (k <= 1) nor.setXYZ(i, 0, -1, 0);
    else if (k >= profile - 2) nor.setXYZ(i, 0, 1, 0);
  }
  nor.needsUpdate = true;
}

/** Dome-topped button cap / knob: flat bottom, rounded top. */
export function domeCap(radius, height, radial = 20, steps = 5) {
  const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(radius, 0)];
  const rr = Math.min(radius, height) * 0.55;
  pts.push(new THREE.Vector2(radius, height - rr));
  for (let i = 1; i <= steps; i++) {
    const a = (i / steps) * Math.PI / 2;
    pts.push(new THREE.Vector2(radius - rr + Math.cos(a) * rr, height - rr + Math.sin(a) * rr));
  }
  pts.push(new THREE.Vector2(0, height + rr * 0.12));
  return new THREE.LatheGeometry(pts, radial);
}

/**
 * Soft blob for fake contact shadows / light pools: an ellipse whose alpha
 * fades from `alpha` in the middle to 0 at the rim (vertex alpha, no texture).
 * Lies in the XZ plane. Use with a vertex-coloured transparent MeshBasicMaterial.
 */
export function softBlob(rx, rz, color, alpha, { segments = 28, core = 0.45 } = {}) {
  const c = new THREE.Color(color);
  const pos = [0, 0, 0], col = [c.r, c.g, c.b, alpha], idx = [];
  for (let ring = 0; ring < 2; ring++) {
    const k = ring === 0 ? core : 1, a = ring === 0 ? alpha : 0;
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      pos.push(Math.cos(t) * rx * k, 0, Math.sin(t) * rz * k);
      col.push(c.r, c.g, c.b, a);
    }
  }
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    idx.push(0, 1 + j, 1 + i);
    idx.push(1 + i, 1 + j, 1 + segments + j, 1 + i, 1 + segments + j, 1 + segments + i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  return geo;
}

/** Flat star (or sun-burst) in the XY plane, facing +z. */
export function starGeometry(rOut, rIn, points = 5) {
  const s = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / points;
    const rr = i % 2 ? rIn : rOut;
    if (i) s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); else s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  s.closePath();
  return new THREE.ShapeGeometry(s);
}

// ---------------------------------------------------------------------------
// UI theme + font (canvas-drawn boards, labels).
// ---------------------------------------------------------------------------
export const UI = {
  family: 'Fredoka',
  paper: '#fff9ea',
  paperShade: '#f6e8c9',
  card: '#ffffff',
  ink: '#2c3154',
  inkSoft: '#6a7096',
  inkFaint: '#aab0cc',
  line: '#e7d9b8',
  orange: '#ff8c26',
  yellow: '#ffc928',
  green: '#27b860',
  greenSoft: '#d9f6e2',
  red: '#f2463f',
  redSoft: '#ffe1dd',
  blue: '#2f8dff',
  blueSoft: '#dcecff',
  teal: '#12b3a5',
  tealSoft: '#d3f4ef',
  purple: '#8b5cf0',
  locked: '#e9e6ee',
  lockedInk: '#a3a3ba',
};

/** Canvas font string in the game typeface. */
export const font = (weight, px) => `${weight} ${px}px ${UI.family}, "Baloo 2", "Nunito", system-ui, sans-serif`;

let _fontsPromise = null;
/**
 * Loads the vendored rounded display font (Fredoka, OFL) so canvases can draw
 * with it. Resolves either way: on failure the canvases fall back to system-ui.
 */
export function loadFonts(base = new URL('../../assets/fonts/', import.meta.url)) {
  if (_fontsPromise) return _fontsPromise;
  if (typeof FontFace === 'undefined' || !document.fonts) return (_fontsPromise = Promise.resolve(false));
  const faces = [
    new FontFace(UI.family, `url(${new URL('fredoka-latin-wght-normal.woff2', base)}) format("woff2")`, { weight: '300 700', unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' }),
    new FontFace(UI.family, `url(${new URL('fredoka-latin-ext-wght-normal.woff2', base)}) format("woff2")`, { weight: '300 700', unicodeRange: 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF' }),
  ];
  const timeout = new Promise(r => setTimeout(() => r(false), 4000));
  const load = Promise.all(faces.map(f => f.load().then(l => { document.fonts.add(l); return true; })))
    .then(() => true)
    .catch(() => false);
  _fontsPromise = Promise.race([load, timeout]);
  return _fontsPromise;
}
