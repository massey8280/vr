import * as THREE from 'three';

// Shared scratch objects: the UI runs every frame, so no allocations in update().
const _ray = new THREE.Raycaster();
const _hits = [];
const _local = new THREE.Vector3();
const _hitPoint = new THREE.Vector3();

/**
 * A flat board drawn on a canvas, with rectangular hit regions that can be
 * selected by pointing (controller / hand ray + trigger / pinch), by poking it
 * with a fingertip, or by a desktop mouse click. One mesh (one draw call) plus
 * a hover highlight quad that is only visible while something is hovered.
 */
export class RayBoard {
  constructor({ width, height, ppm = 1000, name = 'board', mipmaps = true }) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * ppm);
    this.canvas.height = Math.round(height * ppm);
    this.W = this.canvas.width;
    this.H = this.canvas.height;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    // Mipmaps keep text crisp-but-not-shimmering at a metre or more; boards are
    // redrawn rarely so the regeneration cost doesn't matter.
    this.texture.generateMipmaps = mipmaps;
    this.texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    this.mesh.name = name;
    this.mesh.renderOrder = 10;
    this.mesh.userData.board = this;

    this.highlight = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffd28a, transparent: true, opacity: 0.22, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }),
    );
    this.highlight.position.z = 0.002;
    this.highlight.visible = false;
    this.highlight.renderOrder = 11;
    this.mesh.add(this.highlight);

    this.regions = []; // { id, x, y, w, h, enabled, data }
    this.hovered = null;
    this.hoverSeen = false;
    this.onSelect = null; // (region, manip|null) => void
    this.poke = new Map(); // manip -> previous local z of the fingertip
  }

  get visible() { return this.mesh.visible; }
  set visible(v) { this.mesh.visible = v; if (!v) this.setHover(null); }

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
    this.highlight.scale.set(region.w * sx, region.h * sy, 1);
    this.highlight.position.x = (region.x + region.w / 2) * sx - this.width / 2;
    this.highlight.position.y = this.height / 2 - (region.y + region.h / 2) * sy;
    this.highlight.material.color.setHex(region.hoverColor ?? 0xffd28a);
    this.highlight.visible = true;
  }

  select(region, manip) {
    if (!region || region.enabled === false) return;
    if (this.onSelect) this.onSelect(region, manip);
  }

  commit() { this.texture.needsUpdate = true; }
}

/**
 * Drives a set of RayBoards from the manipulators each frame. Must run before
 * GrabSystem.update(): when the UI uses a trigger/pinch press it clears
 * manip.grabStarted so the same press doesn't also grab an object.
 */
export class RayUI {
  constructor(scene, grab) {
    this.grab = grab;
    this.boards = [];
    this.dots = new Map(); // manip -> dot mesh
    this.dotGeo = new THREE.CircleGeometry(0.008, 16);
    this.dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false });
    this.scene = scene;
  }

  add(board) { this.boards.push(board); return board; }

  dotFor(manip) {
    let d = this.dots.get(manip);
    if (!d) {
      d = new THREE.Mesh(this.dotGeo, this.dotMat);
      d.renderOrder = 12;
      d.visible = false;
      this.scene.add(d);
      this.dots.set(manip, d);
    }
    return d;
  }

  /** Nearest board hit along a ray, or null. Writes the point into _hitPoint. */
  cast(origin, direction, far = 6) {
    _ray.set(origin, direction);
    _ray.far = far;
    let best = null, bestDist = Infinity;
    for (let i = 0; i < this.boards.length; i++) {
      const b = this.boards[i];
      if (!b.mesh.visible || !isShown(b.mesh)) continue;
      _hits.length = 0;
      _ray.intersectObject(b.mesh, false, _hits);
      const h = _hits[0];
      if (h && h.distance < bestDist && h.uv) {
        bestDist = h.distance;
        best = { board: b, distance: h.distance, u: h.uv.x, v: h.uv.y };
        _hitPoint.copy(h.point);
      }
    }
    return best;
  }

  /** Hide every pointer dot (e.g. when the XR session ends). */
  hideDots() { for (const d of this.dots.values()) d.visible = false; }

  update(manips, clickRay) {
    for (let i = 0; i < this.boards.length; i++) this.boards[i].hoverSeen = false;

    for (let i = 0; i < manips.length; i++) {
      const m = manips[i];
      const xr = m.mode === 'controller' || m.mode === 'hand';
      const dot = xr ? this.dotFor(m) : null;
      if (dot) dot.visible = false;
      if (!m.active || m.tracked === false) continue;

      // Fingertip / controller-tip poke: select when the tip crosses the board plane.
      if (xr && !m.held) this.pokeBoards(m);

      m.uiHitDistance = Infinity;
      if (m.held || !m.rayValid) continue;
      const hit = this.cast(m.rayOrigin, m.rayDirection);
      if (!hit) continue;
      m.uiHitDistance = hit.distance; // boards block distance grabs behind them (see GrabSystem)
      const region = hit.board.regionAtUV(hit.u, hit.v);
      if (region && region.enabled !== false) { hit.board.setHover(region); hit.board.hoverSeen = true; }
      if (dot) {
        dot.position.copy(_hitPoint);
        hit.board.mesh.getWorldQuaternion(dot.quaternion);
        dot.translateZ(0.004);
        dot.visible = true;
      }
      // A closed-fist (palm) grab is not a pointing gesture: never a UI click.
      if (xr && m.grabStarted && (m.mode === 'controller' || m.allowDistant !== false)) {
        // Something grabbable in front of the board wins the press.
        const cand = this.grab.findCandidate(m);
        if (cand && (!cand.distant || cand.distance < hit.distance)) continue;
        m.grabStarted = false;
        if (region) {
          hit.board.select(region, m);
          m.pulse(0.4, 25);
        }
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
      if (!b.mesh.visible || !isShown(b.mesh)) { b.poke.delete(m); continue; }
      _local.copy(m.tip);
      b.mesh.worldToLocal(_local);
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

export function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Five-point star path. */
export function star(ctx, cx, cy, r, filled, color = '#ffd84a') {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
  if (filled) { ctx.fillStyle = color; ctx.fill(); }
  ctx.lineWidth = Math.max(2, r * 0.12);
  ctx.strokeStyle = filled ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.35)';
  ctx.stroke();
}

export function checkMark(ctx, cx, cy, r, color = '#7fe3a8') {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.5, cy + r * 0.02);
  ctx.lineTo(cx - r * 0.12, cy + r * 0.4);
  ctx.lineTo(cx + r * 0.55, cy - r * 0.38);
  ctx.lineWidth = r * 0.24;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0e1a14';
  ctx.stroke();
}

export function padlock(ctx, cx, cy, s, color = '#8e97a8') {
  ctx.lineWidth = s * 0.16;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy - s * 0.15, s * 0.32, Math.PI, 0);
  ctx.lineTo(cx + s * 0.32, cy + s * 0.05);
  ctx.moveTo(cx - s * 0.32, cy - s * 0.15);
  ctx.lineTo(cx - s * 0.32, cy + s * 0.05);
  ctx.stroke();
  roundRect(ctx, cx - s * 0.5, cy, s, s * 0.7, s * 0.1);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Word-wrap into lines (no drawing). */
export function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxWidth && line) { out.push(line); line = word; } else line = test;
    }
    out.push(line);
  }
  return out;
}

/** Rounded "chip" button drawn on a board; returns a region. */
export function drawChip(ctx, { id, x, y, w, h, label, color = '#2b3446', text = '#ffffff', enabled = true, font = 40, data = null, hoverColor }) {
  roundRect(ctx, x, y, w, h, h * 0.28);
  ctx.fillStyle = enabled ? color : '#262b35';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = enabled ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.08)';
  ctx.stroke();
  ctx.fillStyle = enabled ? text : '#5d6576';
  let size = font;
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  while (ctx.measureText(label).width > w - 20 && size > 14) { size -= 2; ctx.font = `700 ${size}px system-ui, sans-serif`; }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, y + h / 2 + size * 0.04);
  ctx.textAlign = 'left';
  return { id, x, y, w, h, enabled, data, hoverColor };
}

export function formatTime(s) {
  if (s == null || !Number.isFinite(s)) return '–';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m ? `${m}:${String(sec).padStart(2, '0')}` : `${s.toFixed(1)} s`;
}
