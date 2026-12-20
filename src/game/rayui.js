import * as THREE from 'three';
import { GeoBuilder } from '../engine/geo-builder.js';
import { PAL, UI, font, ToyMaterial, roundedBox, domeCap } from '../engine/toy.js';
import { roundRect, wrapLines, fillRich, measureRich, shade, inkOn } from '../engine/ui.js';

export { roundRect, wrapLines, fillRich, measureRich };

// Shared scratch objects: the UI runs every frame, so no allocations in update().
const _local = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _hitPoint = new THREE.Vector3();
const _center = new THREE.Vector3();
const _hit = { board: null, distance: 0, u: 0, v: 0 };
const _bhit = { btn: null, distance: 0 };

// Pointing rules (they keep a press meant for an object from clicking the UI behind it).
const NEAR_BLOCK = 0.10; // metres: a hand this close to a grabbable is reaching, not pointing
const DWELL_FRAMES = 4; // the ray must rest on a target this long before a press counts
const STABLE_FRAMES = 8; // a pinch moves the ray: a press still counts for the target aimed at just before
const BUTTON_FAR = 3; // metres

/**
 * Rounded-rectangle hover marker drawn analytically (thick glowing outline +
 * faint fill), so it hugs cards of any size with crisp round corners. Only
 * visible while something is hovered.
 */
function makeHoverMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uSize: { value: new THREE.Vector2(1, 1) },
      uRadius: { value: 0.02 },
      uColor: { value: new THREE.Color(0xffc928) },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
    fragmentShader: /* glsl */`
      uniform vec2 uSize; uniform float uRadius; uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 p = ( vUv - 0.5 ) * uSize;
        vec2 q = abs( p ) - uSize * 0.5 + uRadius;
        float d = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 ) - uRadius;
        float aa = max( fwidth( d ), 0.0002 );
        float inside = 1.0 - smoothstep( -aa, 0.0, d );
        float ring = smoothstep( -0.0075 - aa, -0.0075, d ) * inside;
        float a = ring * 0.95 + inside * 0.2;
        gl_FragColor = vec4( mix( uColor, vec3( 1.0 ), ring * 0.25 ), a );
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * Chunky frame behind a board: a rounded slab in the equipment colour with
 * yellow bolts, optionally standing on wooden legs (local y down to `floorY`).
 * One merged, vertex-coloured mesh = one draw call.
 */
function makeFrame({ width, height, margin, color, legs, bolts }) {
  const gb = new GeoBuilder();
  const D = 0.04;
  const W = width + margin * 2, H = height + margin * 2;
  gb.add(roundedBox(W, H, D, 0.03, 3), color, [0, 0, -D / 2 - 0.0015]);
  if (bolts) {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const g = domeCap(0.011, 0.006, 12, 3);
      g.rotateX(Math.PI / 2);
      gb.add(g, PAL.bolt, [sx * (W / 2 - margin * 0.52), sy * (H / 2 - margin * 0.52), -0.0015]);
    }
  }
  if (legs) {
    for (const leg of legs) {
      const top = -H / 2 + 0.06, len = top - leg.floor;
      gb.add(roundedBox(0.07, len, 0.05, 0.02, 2), PAL.wood, [leg.x, top - len / 2, -D - 0.022]);
      gb.add(roundedBox(0.16, 0.05, 0.32, 0.022, 2), PAL.woodMid, [leg.x, leg.floor + 0.025, -D + 0.02]);
    }
  }
  const mesh = gb.build(new ToyMaterial({ vertexColors: true, shadow: false, gloss: 0.25, rim: 0.4 }), 'board-frame');
  mesh.matrixAutoUpdate = true;
  return mesh;
}

/**
 * A flat board drawn on a canvas, with rectangular hit regions that can be
 * selected by pointing (controller / hand ray + trigger / pinch), by poking it
 * with a fingertip, or by a desktop mouse click.
 *
 * Draw calls: the canvas plane (opaque, alpha-tested round corners: no
 * blending), the frame (optional) and a hover marker that is only visible
 * while something is hovered.
 */
export class RayBoard {
  constructor({ width, height, ppm = 1000, name = 'board', mipmaps = true, frame = PAL.frame, margin = 0.022, legs = null, bolts = true }) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * ppm);
    this.canvas.height = Math.round(height * ppm);
    this.W = this.canvas.width;
    this.H = this.canvas.height;
    this.ppm = ppm;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    // Mipmaps keep text crisp-but-not-shimmering at a metre or more; boards are
    // redrawn rarely so the regeneration cost doesn't matter.
    this.texture.generateMipmaps = mipmaps;
    this.texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, alphaTest: 0.5, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    this.mesh.name = name;
    this.mesh.userData.board = this;

    if (frame !== null) {
      this.frame = makeFrame({ width, height, margin, color: frame, legs, bolts });
      this.mesh.add(this.frame);
    }

    this.highlight = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), makeHoverMaterial());
    this.highlight.position.z = 0.003;
    this.highlight.visible = false;
    this.highlight.renderOrder = 11;
    this.mesh.add(this.highlight);

    this.regions = []; // { id, x, y, w, h, enabled, data, r }
    this.hovered = null;
    this.hoverSeen = false;
    this.onSelect = null; // (region, manip|null) => void
    this.poke = new Map(); // manip -> previous local z of the fingertip
    // Refreshed once per frame by RayUI.update().
    this.shown = false;
    this.inverse = new THREE.Matrix4();
    this.quaternion = new THREE.Quaternion();
  }

  get visible() { return this.mesh.visible; }
  set visible(v) { this.mesh.visible = v; if (!v) this.setHover(null); }

  /** Paper background with round corners (transparent outside: alpha-tested away). */
  paper(color = UI.paper, radius = 30) {
    const { ctx, W, H } = this;
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 0, 0, W, H, radius);
    ctx.fillStyle = color;
    ctx.fill();
  }

  /** Region list in canvas pixels (origin top-left). */
  setRegions(list) {
    this.regions = list;
    if (this.hovered && !list.includes(this.hovered)) this.setHover(null);
  }

  regionAtUV(u, v) {
    const x = u * this.W, y = (1 - v) * this.H;
    for (let i = 0; i < this.regions.length; i++) {
      const r = this.regions[i];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r;
    }
    return null;
  }

  regionAtLocal(lx, ly) {
    return this.regionAtUV(lx / this.width + 0.5, ly / this.height + 0.5);
  }

  setHover(region) {
    if (region && region.enabled === false) region = null;
    if (region === this.hovered) return;
    this.hovered = region;
    if (!region) { this.highlight.visible = false; return; }
    const sx = this.width / this.W, sy = this.height / this.H;
    const grow = 0.008; // the marker sits just outside the card
    const w = region.w * sx + grow, h = region.h * sy + grow;
    this.highlight.scale.set(w, h, 1);
    this.highlight.position.x = (region.x + region.w / 2) * sx - this.width / 2;
    this.highlight.position.y = this.height / 2 - (region.y + region.h / 2) * sy;
    const u = this.highlight.material.uniforms;
    u.uSize.value.set(w, h);
    u.uRadius.value = Math.min((region.r ?? 22) * sx + grow / 2, w / 2, h / 2);
    u.uColor.value.setHex(region.hoverColor ?? 0xff8c26);
    this.highlight.visible = true;
  }

  select(region, manip) {
    if (!region || region.enabled === false) return;
    if (this.onSelect) this.onSelect(region, manip);
  }

  commit() { this.texture.needsUpdate = true; }
}

/**
 * Drives a set of RayBoards (and the physical push buttons) from the
 * manipulators each frame. Must run before GrabSystem.update(): when the UI
 * uses a trigger/pinch press it clears manip.grabStarted so the same press
 * doesn't also grab an object.
 *
 * A ray press counts only when all of these hold:
 *  - the hand is in a pointing pose (not closing into a fist) and holds nothing;
 *  - it is not next to a grabbable object (then the press is for that object);
 *  - no grabbable object sits in front of the target along the ray;
 *  - the ray has rested on that target for a few frames.
 */
export class RayUI {
  constructor(scene, grab) {
    this.grab = grab;
    this.boards = [];
    this.dots = new Map(); // manip -> dot mesh
    // Pointer dot: white with a navy ring, readable on paper and on colours alike.
    const dot = new GeoBuilder();
    dot.add(new THREE.CircleGeometry(0.0085, 20), PAL.ink);
    dot.add(new THREE.CircleGeometry(0.0055, 20), 0xffffff, [0, 0, 0.0002]);
    this.dotGeo = dot.buildGeometry();
    this.dotMat = new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, toneMapped: false });
    this.scene = scene;
    /** Objects with a `.buttons` array (see Props.button) that the ray can press. */
    this.buttonSources = [];
    this.frame = 0;
  }

  add(board) { this.boards.push(board); return board; }

  dotFor(manip) {
    let d = this.dots.get(manip);
    if (!d) {
      d = new THREE.Mesh(this.dotGeo, this.dotMat);
      d.renderOrder = 14;
      d.visible = false;
      this.scene.add(d);
      this.dots.set(manip, d);
      manip._ui = { key: null, dwell: 0, stableFrame: -100, board: null, region: null, btn: null };
    }
    return d;
  }

  /** Per-frame board transforms (boards rarely move; this keeps the casts allocation-free). */
  prepare() {
    for (let i = 0; i < this.boards.length; i++) {
      const b = this.boards[i];
      b.hoverSeen = false;
      b.shown = b.mesh.visible && isShown(b.mesh);
      if (!b.shown) continue;
      b.mesh.updateWorldMatrix(true, false);
      b.inverse.copy(b.mesh.matrixWorld).invert();
      b.quaternion.setFromRotationMatrix(b.mesh.matrixWorld);
    }
  }

  /** Nearest board hit along a ray (front faces only), or null. Writes the point into _hitPoint. */
  cast(origin, direction, far = 6) {
    let best = null, bestDist = far;
    for (let i = 0; i < this.boards.length; i++) {
      const b = this.boards[i];
      if (!b.shown) continue;
      _local.copy(origin).applyMatrix4(b.inverse);
      _dir.copy(direction).transformDirection(b.inverse);
      if (_dir.z > -1e-6 || _local.z <= 0) continue;
      const t = -_local.z / _dir.z;
      if (t >= bestDist) continue;
      const x = _local.x + _dir.x * t, y = _local.y + _dir.y * t;
      if (Math.abs(x) > b.width / 2 || Math.abs(y) > b.height / 2) continue;
      bestDist = t;
      best = _hit;
      best.board = b; best.distance = t; best.u = x / b.width + 0.5; best.v = y / b.height + 0.5;
    }
    if (best) _hitPoint.copy(direction).multiplyScalar(bestDist).add(origin);
    return best;
  }

  /** Nearest push button whose cap the ray passes through, or null. */
  castButtons(origin, direction, far) {
    let best = null, bestDist = far;
    for (let s = 0; s < this.buttonSources.length; s++) {
      const list = this.buttonSources[s].buttons;
      for (let i = 0; i < list.length; i++) {
        const btn = list[i];
        if (btn.enabled === false || !btn.group.visible) continue;
        _center.set(0, 0.035, 0).applyMatrix4(btn.group.matrixWorld);
        _center.sub(origin);
        const t = _center.dot(direction);
        if (t <= 0.02 || t >= bestDist) continue;
        const r = btn.radius * 1.3 + 0.005;
        if (_center.lengthSq() - t * t > r * r) continue;
        bestDist = t;
        best = _bhit;
        best.btn = btn; best.distance = t;
      }
    }
    return best;
  }

  /** Hide every pointer dot (e.g. when the XR session ends). */
  hideDots() { for (const d of this.dots.values()) d.visible = false; }

  update(manips, clickRay) {
    this.frame++;
    this.prepare();

    for (let i = 0; i < manips.length; i++) {
      const m = manips[i];
      const xr = m.mode === 'controller' || m.mode === 'hand';
      const dot = xr ? this.dotFor(m) : null;
      const ui = m._ui;
      if (dot) dot.visible = false;
      m.uiHitDistance = Infinity;
      m.uiAim = false;
      if (!m.active || m.tracked === false) { if (ui) { ui.key = null; ui.dwell = 0; ui.stableFrame = -100; } continue; }

      // Fingertip / controller-tip poke: select when the tip crosses the board plane.
      if (xr && !m.held) this.pokeBoards(m);

      if (m.held || !m.rayValid) { if (ui) { ui.key = null; ui.dwell = 0; } continue; }
      const hit = this.cast(m.rayOrigin, m.rayDirection);
      if (!xr) {
        // Desktop mouse: hover highlight only (clicks arrive as clickRay).
        const r = hit ? hit.board.regionAtUV(hit.u, hit.v) : null;
        if (r && r.enabled !== false) { hit.board.setHover(r); hit.board.hoverSeen = true; }
        continue;
      }
      if (hit) m.uiHitDistance = hit.distance; // boards block distance grabs behind them (see GrabSystem)
      const bhit = this.castButtons(m.rayOrigin, m.rayDirection, hit ? hit.distance : BUTTON_FAR);
      if (!hit && !bhit) { ui.key = null; ui.dwell = 0; continue; }
      const distance = bhit ? bhit.distance : hit.distance;

      // May this hand use the pointer right now?
      const reaching = (m.nearDistance ?? Infinity) < NEAR_BLOCK || (m.hovered && !m.hoverDistant);
      const canPoint = m.pointing !== false && !reaching;
      if (canPoint) {
        const region = bhit ? null : hit.board.regionAtUV(hit.u, hit.v);
        const liveRegion = region && region.enabled !== false ? region : null;
        const key = bhit ? bhit.btn : (liveRegion || hit.board);
        if (key === ui.key) ui.dwell++; else { ui.key = key; ui.dwell = 0; }
        if (ui.dwell >= DWELL_FRAMES) {
          ui.stableFrame = this.frame;
          ui.btn = bhit ? bhit.btn : null;
          ui.board = bhit ? null : hit.board;
          ui.region = liveRegion;
        }
        // Feedback: highlight, a dot on the target and (drawn by XRInput) the ray up to it.
        m.uiAim = true;
        m.uiAimDistance = distance;
        if (bhit) {
          dot.position.copy(m.rayDirection).multiplyScalar(distance).add(m.rayOrigin);
          dot.quaternion.setFromRotationMatrix(bhit.btn.group.matrixWorld);
          dot.rotateX(-Math.PI / 2); // the circle faces +Z; a button's top faces its +Y
        } else {
          if (liveRegion) { hit.board.setHover(liveRegion); hit.board.hoverSeen = true; }
          dot.position.copy(_hitPoint);
          dot.quaternion.copy(hit.board.quaternion);
        }
        dot.translateZ(0.004);
        dot.visible = true;
      } else { ui.key = null; ui.dwell = 0; }

      if (m.grabStarted) {
        // Something grabbable in front of the target wins the press.
        const cand = this.grab.findCandidate(m);
        if (cand && (!cand.distant || cand.distance < distance)) continue;
        // Otherwise the press ends here: it is never also a grab, and it acts
        // only when it was a deliberate, steady aim.
        m.grabStarted = false;
        if (!canPoint || this.frame - ui.stableFrame > STABLE_FRAMES) continue;
        if (ui.btn) {
          ui.btn.press();
          ui.btn.cap.position.y = 0.022;
          m.pulse(0.4, 25);
        } else if (ui.region) {
          ui.board.select(ui.region, m);
          m.pulse(0.4, 25);
        }
        ui.stableFrame = -100; // one press, one action
        ui.dwell = 0;
      }
    }

    if (clickRay && !clickRay.consumed) {
      const hit = this.cast(clickRay.origin, clickRay.direction);
      if (hit) {
        clickRay.consumed = true;
        const region = hit.board.regionAtUV(hit.u, hit.v);
        if (region) hit.board.select(region, null);
      }
    }

    for (let i = 0; i < this.boards.length; i++) {
      const b = this.boards[i];
      if (!b.hoverSeen && b.hovered) b.setHover(null);
    }
  }

  pokeBoards(m) {
    for (let i = 0; i < this.boards.length; i++) {
      const b = this.boards[i];
      if (!b.shown) { b.poke.delete(m); continue; }
      _local.copy(m.tip).applyMatrix4(b.inverse);
      const inside = Math.abs(_local.x) < b.width / 2 && Math.abs(_local.y) < b.height / 2;
      const prev = b.poke.get(m);
      const z = _local.z - m.tipRadius;
      if (!inside || z > 0.08 || z < -0.1) { b.poke.delete(m); continue; }
      b.poke.set(m, z);
      if (prev !== undefined && prev > 0.002 && z <= 0.002) {
        const region = b.regionAtLocal(_local.x, _local.y);
        if (region && region.enabled !== false) {
          b.select(region, m);
          m.pulse(0.5, 30);
        }
      }
    }
  }
}

function isShown(obj) {
  for (let o = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}

// ---------- Canvas drawing helpers shared by the boards ----------

/** Five-point star with soft round points. */
export function star(ctx, cx, cy, r, filled, color = UI.yellow) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.5 : r;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3, r * 0.34);
  ctx.strokeStyle = filled ? '#f29a0b' : '#e3dccb';
  ctx.stroke();
  ctx.fillStyle = filled ? color : '#f1ebdc';
  ctx.fill();
  if (filled) {
    ctx.lineWidth = Math.max(2, r * 0.14);
    ctx.strokeStyle = color;
    ctx.stroke();
  }
}

export function checkMark(ctx, cx, cy, r, color = UI.green) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.45, cy + r * 0.04);
  ctx.lineTo(cx - r * 0.12, cy + r * 0.38);
  ctx.lineTo(cx + r * 0.5, cy - r * 0.32);
  ctx.lineWidth = r * 0.3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
}

export function padlock(ctx, cx, cy, s, color = UI.lockedInk) {
  ctx.lineWidth = s * 0.17;
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy - s * 0.12, s * 0.28, Math.PI, 0);
  ctx.lineTo(cx + s * 0.28, cy + s * 0.08);
  ctx.moveTo(cx - s * 0.28, cy - s * 0.12);
  ctx.lineTo(cx - s * 0.28, cy + s * 0.08);
  ctx.stroke();
  roundRect(ctx, cx - s * 0.46, cy + s * 0.02, s * 0.92, s * 0.66, s * 0.16);
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * Card with a darker "lip" underneath (reads as a pressable, moulded tile).
 * Leaves the path of the face as the current path.
 */
export function card(ctx, x, y, w, h, r, fill, lip = 8, lipColor = null) {
  if (lip > 0) {
    roundRect(ctx, x, y + lip, w, h, r);
    ctx.fillStyle = lipColor || shade(fill, 0.78);
    ctx.fill();
  }
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Solid pill (fully rounded ends). */
export function pill(ctx, x, y, w, h, color) {
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Chunky rounded button drawn on a board; returns a region. */
export function drawChip(ctx, { id, x, y, w, h, label, color = UI.blue, text = null, enabled = true, font: size = 40, data = null, hoverColor }) {
  const lip = Math.round(h * 0.1);
  const face = enabled ? color : '#ece6d8';
  card(ctx, x, y, w, h - lip, (h - lip) * 0.42, face, lip, enabled ? shade(color, 0.72) : '#ddd5c2');
  ctx.fillStyle = enabled ? (text || inkOn(color)) : '#b9b19e';
  let fs = size;
  ctx.font = font(600, fs);
  while (measureRich(ctx, label, fs) > w - 28 && fs > 14) { fs -= 2; ctx.font = font(600, fs); }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  fillRich(ctx, label, x + w / 2, y + (h - lip) / 2 + fs * 0.05, fs);
  ctx.textAlign = 'left';
  return { id, x, y, w, h, enabled, data, hoverColor, r: (h - lip) * 0.42 };
}

export function formatTime(s) {
  if (s == null || !Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m ? `${m}:${String(sec).padStart(2, '0')}` : `${s.toFixed(1)} s`;
}
