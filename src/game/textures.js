import * as THREE from 'three';
import { rng } from '../engine/geo-builder.js';

// Procedural canvas textures for the laboratory. Everything is drawn once at
// startup: no image files to download, and the whole set is a few MB of VRAM.

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function toTexture(c, { repeat = false, anisotropy = 4, srgb = true } = {}) {
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function hsl(h, s, l, a = 1) { return `hsla(${h},${s}%,${l}%,${a})`; }

/** Sprinkles soft speckles over a region (cheap "material" noise). */
function speckle(ctx, r, x, y, w, h, count, light, dark, size = 1.6) {
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = r() < 0.5 ? light : dark;
    const s = size * (0.5 + r());
    ctx.fillRect(x + r() * w, y + r() * h, s, s);
  }
}

/** Butcher-block wood: planks running along u, with grain lines and knots. */
export function woodTexture({ w = 1024, h = 512, planks = 6, hue = 33, seed = 7 } = {}) {
  const [c, ctx] = canvas(w, h);
  const r = rng(seed);
  const ph = h / planks;
  for (let p = 0; p < planks; p++) {
    const y0 = p * ph;
    const l = 50 + r() * 12, s = 34 + r() * 12, hh = hue + (r() - 0.5) * 8;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + ph);
    g.addColorStop(0, hsl(hh, s, l - 4));
    g.addColorStop(0.5, hsl(hh, s, l + 3));
    g.addColorStop(1, hsl(hh, s, l - 5));
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, w, ph);
    // grain
    const lines = 26 + Math.floor(r() * 14);
    for (let i = 0; i < lines; i++) {
      const yy = y0 + r() * ph;
      const amp = 1 + r() * 5, freq = 0.004 + r() * 0.01, phase = r() * 10;
      ctx.strokeStyle = hsl(hh - 4, s + 10, l - 14 - r() * 12, 0.18 + r() * 0.3);
      ctx.lineWidth = 0.6 + r() * 1.6;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 16) {
        const yv = yy + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 3.1 + phase) * amp * 0.3;
        if (x === 0) ctx.moveTo(x, yv); else ctx.lineTo(x, yv);
      }
      ctx.stroke();
    }
    // a knot now and then
    if (r() < 0.6) {
      const kx = r() * w, ky = y0 + ph * (0.3 + r() * 0.4);
      for (let k = 5; k > 0; k--) {
        ctx.strokeStyle = hsl(hh - 6, s + 10, l - 18 - k * 2, 0.35);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(kx, ky, k * 5 + 4, k * 1.6 + 1.5, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // plank seam
    ctx.fillStyle = 'rgba(30,18,8,0.55)';
    ctx.fillRect(0, y0, w, 2);
  }
  return toTexture(c, { repeat: true, anisotropy: 8 });
}

/** Floor: 50 cm terrazzo tiles in a warm two-tone checker (texture = 1 m). */
export function floorTexture() {
  const S = 512, T = S / 2;
  const [c, ctx] = canvas(S, S);
  const r = rng(11);
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    const dark = (i + j) % 2 === 1;
    ctx.fillStyle = dark ? '#86584a' : '#cfc0a2';
    ctx.fillRect(i * T, j * T, T, T);
    speckle(ctx, r, i * T, j * T, T, T, 900,
      dark ? 'rgba(200,150,120,0.35)' : 'rgba(255,250,235,0.55)',
      dark ? 'rgba(40,20,12,0.35)' : 'rgba(120,100,80,0.35)', 2.2);
    // subtle worn gradient
    const g = ctx.createRadialGradient(i * T + T * 0.5, j * T + T * 0.5, 10, i * T + T * 0.5, j * T + T * 0.5, T * 0.75);
    g.addColorStop(0, 'rgba(255,255,255,0.05)');
    g.addColorStop(1, 'rgba(0,0,0,0.08)');
    ctx.fillStyle = g;
    ctx.fillRect(i * T, j * T, T, T);
  }
  // grout
  ctx.strokeStyle = 'rgba(60,48,40,0.9)';
  ctx.lineWidth = 3;
  for (let k = 0; k <= 2; k++) {
    ctx.beginPath(); ctx.moveTo(k * T, 0); ctx.lineTo(k * T, S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, k * T); ctx.lineTo(S, k * T); ctx.stroke();
  }
  return toTexture(c, { repeat: true, anisotropy: 8 });
}

/**
 * Wall: tiled teal wainscot with a wooden rail, warm plaster above.
 * The texture covers 2 m (u) × 3.2 m (v), so it repeats 5× along a 10 m wall.
 */
export function wallTexture() {
  const W = 512, H = 1024, ppm = H / 3.2;
  const [c, ctx] = canvas(W, H);
  const r = rng(23);
  const yOf = (m) => H - m * ppm;
  // plaster
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#cdbfa2');
  g.addColorStop(0.6, '#dccfb3');
  g.addColorStop(1, '#d4c6a9');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 260; i++) {
    const x = r() * W, y = r() * yOf(1.1), rad = 8 + r() * 40;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const a = 0.03 + r() * 0.04;
    rg.addColorStop(0, r() < 0.5 ? `rgba(255,248,230,${a})` : `rgba(120,100,70,${a})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // cornice near the ceiling
  ctx.fillStyle = '#efe6d2'; ctx.fillRect(0, yOf(3.2), W, 0.07 * ppm);
  ctx.fillStyle = 'rgba(90,70,50,0.35)'; ctx.fillRect(0, yOf(3.13), W, 3);
  // wainscot tiles 15 × 7.5 cm
  const top = 1.05, tw = 0.15 * ppm, th = 0.075 * ppm;
  ctx.fillStyle = '#c9c1ad';
  ctx.fillRect(0, yOf(top), W, top * ppm);
  const rows = Math.ceil(top * ppm / th);
  for (let row = 0; row < rows; row++) {
    const y = yOf(top) + row * th;
    const off = (row % 2) * tw / 2;
    for (let x = -tw; x < W + tw; x += tw) {
      const l = 40 + r() * 6;
      ctx.fillStyle = hsl(168, 26 + r() * 6, l);
      ctx.fillRect(x + off + 1.5, y + 1.5, tw - 3, th - 3);
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(x + off + 2, y + 2, tw - 4, 3);
    }
  }
  // wooden dado rail
  ctx.fillStyle = '#5a3c26'; ctx.fillRect(0, yOf(top + 0.05), W, 0.05 * ppm);
  ctx.fillStyle = 'rgba(255,220,180,0.18)'; ctx.fillRect(0, yOf(top + 0.05), W, 3);
  ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, yOf(top), W, 3);
  // baseboard
  ctx.fillStyle = '#3e2c20'; ctx.fillRect(0, yOf(0.1), W, 0.1 * ppm);
  ctx.fillStyle = 'rgba(255,220,180,0.15)'; ctx.fillRect(0, yOf(0.1), W, 2);
  return toTexture(c, { repeat: true, anisotropy: 8 });
}

/** Ceiling: 60 cm acoustic tiles (texture = one tile). */
export function ceilingTexture() {
  const S = 256;
  const [c, ctx] = canvas(S, S);
  const r = rng(5);
  ctx.fillStyle = '#ece6da';
  ctx.fillRect(0, 0, S, S);
  speckle(ctx, r, 0, 0, S, S, 1400, 'rgba(255,255,255,0.4)', 'rgba(110,100,85,0.35)', 1.4);
  ctx.strokeStyle = '#b9b1a3';
  ctx.lineWidth = 5;
  ctx.strokeRect(0, 0, S, S);
  return toTexture(c, { repeat: true });
}

/** A worn rug for under the workbench. */
export function rugTexture() {
  const W = 512, H = 384;
  const [c, ctx] = canvas(W, H);
  const r = rng(31);
  ctx.fillStyle = '#7a2e2a';
  ctx.fillRect(0, 0, W, H);
  const band = (inset, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.strokeRect(inset, inset, W - inset * 2, H - inset * 2);
  };
  band(10, '#1f2b45', 18);
  band(26, '#d8b46a', 5);
  band(40, '#2c3d5e', 14);
  band(54, '#d8b46a', 3);
  // central medallion
  ctx.save();
  ctx.translate(W / 2, H / 2);
  for (let k = 5; k >= 1; k--) {
    ctx.fillStyle = ['#d8b46a', '#2c3d5e', '#a8443a', '#e7d3a1', '#1f2b45'][k - 1];
    ctx.beginPath();
    ctx.moveTo(0, -k * 22); ctx.lineTo(k * 34, 0); ctx.lineTo(0, k * 22); ctx.lineTo(-k * 34, 0);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  // little diamonds around
  ctx.fillStyle = '#d8b46a';
  for (let x = 90; x < W - 70; x += 48) for (const y of [84, H - 84]) {
    ctx.beginPath(); ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y); ctx.fill();
  }
  // wear + fibres
  speckle(ctx, r, 0, 0, W, H, 3500, 'rgba(255,230,200,0.08)', 'rgba(0,0,0,0.12)', 1.6);
  const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, W * 0.6);
  g.addColorStop(0, 'rgba(255,240,220,0.10)');
  g.addColorStop(1, 'rgba(0,0,0,0.15)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  return toTexture(c);
}

/** Soft rounded-rectangle shadow (alpha in the red channel is not needed: black + alpha). */
export function blobTexture() {
  // Used as an alphaMap (green channel): white = opaque shadow.
  const S = 128;
  const [c, ctx] = canvas(S, S);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  // Draw the shape off-canvas and let its blurred shadow fall inside.
  ctx.shadowColor = '#fff';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetX = S * 2;
  ctx.fillStyle = '#fff';
  const m = 24;
  ctx.fillRect(m - S * 2, m, S - m * 2, S - m * 2);
  ctx.fillRect(m + 8 - S * 2, m + 8, S - m * 2 - 16, S - m * 2 - 16);
  return toTexture(c, { srgb: false, anisotropy: 1 });
}

/**
 * What you see out of the windows: a 1024×512 panorama (each window shows a
 * third of it). Rendered unlit, so it reads as bright daylight.
 */
export function windowViewTexture() {
  const W = 1024, H = 512;
  const [c, ctx] = canvas(W, H);
  const r = rng(77);
  const horizon = H * 0.62;
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#6fa6e0');
  sky.addColorStop(0.7, '#b9d6f0');
  sky.addColorStop(1, '#f3e6cf');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, horizon + 4);
  // clouds
  for (let i = 0; i < 14; i++) {
    const x = r() * W, y = 40 + r() * horizon * 0.55, w = 60 + r() * 120;
    for (let k = 0; k < 6; k++) {
      const cx = x + (r() - 0.5) * w, cy = y + (r() - 0.5) * 18, rad = 18 + r() * 26;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      g.addColorStop(0, 'rgba(255,255,255,0.75)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
  }
  // distant hills
  const hills = (base, amp, color, f1, f2) => {
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) ctx.lineTo(x, base - Math.sin(x * f1 + 1) * amp - Math.sin(x * f2) * amp * 0.5);
    ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
  };
  hills(horizon - 10, 22, '#9db5c4', 0.006, 0.017);
  hills(horizon + 8, 16, '#7f9f86', 0.009, 0.023);
  // rooftops of the campus
  for (let i = 0; i < 7; i++) {
    const x = r() * W, w = 50 + r() * 90, h = 20 + r() * 40, y = horizon + 20 - h;
    ctx.fillStyle = r() < 0.5 ? '#c98a6a' : '#d8cbb4'; ctx.fillRect(x, y, w, h + 40);
    ctx.fillStyle = '#9a5a44'; ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + w / 2, y - 16); ctx.lineTo(x + w + 6, y); ctx.fill();
    ctx.fillStyle = 'rgba(60,70,90,0.55)';
    for (let wx = x + 8; wx < x + w - 10; wx += 16) ctx.fillRect(wx, y + 8, 7, 9);
  }
  // lawn + trees
  const lawn = ctx.createLinearGradient(0, horizon + 20, 0, H);
  lawn.addColorStop(0, '#7fa35a'); lawn.addColorStop(1, '#5d8a43');
  ctx.fillStyle = lawn; ctx.fillRect(0, horizon + 20, W, H);
  for (let i = 0; i < 18; i++) {
    const x = r() * W, y = horizon + 30 + r() * 120, s = 0.6 + (y - horizon) / 160;
    ctx.fillStyle = '#5a4030'; ctx.fillRect(x - 3 * s, y, 6 * s, 30 * s);
    for (let k = 0; k < 5; k++) {
      ctx.fillStyle = ['#3f6f38', '#4c8040', '#36603a'][k % 3];
      ctx.beginPath(); ctx.arc(x + (r() - 0.5) * 30 * s, y - (r() * 25) * s, (16 + r() * 12) * s, 0, Math.PI * 2); ctx.fill();
    }
  }
  return toTexture(c, { anisotropy: 4 });
}

// ---------- Decal atlas (chalkboard, posters, clock, signs) ----------

export const ATLAS = {
  size: 1024,
  chalkboard: [0, 0, 1024, 512],
  periodic: [0, 512, 512, 384],
  safety: [512, 512, 256, 352],
  clock: [768, 512, 256, 256],
  exit: [768, 768, 256, 96],
  gauge: [768, 864, 128, 128],
  plaque: [0, 896, 768, 128],
  notes: [896, 864, 128, 128],
};

function chalkText(ctx, text, x, y, size, color = 'rgba(245,245,235,0.92)', align = 'left') {
  ctx.font = `${size}px "Segoe Print", "Comic Sans MS", "Chalkboard SE", cursive, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  // a faint second pass slightly offset gives a dusty chalk look
  ctx.globalAlpha = 0.25;
  ctx.fillText(text, x + 1.2, y + 0.8);
  ctx.globalAlpha = 1;
}

function drawChalkboard(ctx, [X, Y, W, H], r) {
  ctx.save();
  ctx.translate(X, Y);
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#24392f'); g.addColorStop(1, '#1d3028');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // smudges of old erased chalk
  for (let i = 0; i < 40; i++) {
    const x = r() * W, y = r() * H, rw = 40 + r() * 160;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rw);
    rg.addColorStop(0, `rgba(220,230,220,${0.03 + r() * 0.05})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg; ctx.fillRect(x - rw, y - rw, rw * 2, rw * 2);
  }
  chalkText(ctx, 'Lezione di oggi: la gravità', 40, 64, 44, 'rgba(255,236,170,0.95)');
  ctx.strokeStyle = 'rgba(255,236,170,0.7)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(40, 76); ctx.lineTo(560, 80); ctx.stroke();
  chalkText(ctx, 'F = m · a', 50, 150, 42);
  chalkText(ctx, 'g ≈ 9,81 m/s²', 50, 210, 38);
  chalkText(ctx, 'F = G · m₁·m₂ / r²', 50, 270, 38);
  chalkText(ctx, 'Eₚ = m · g · h', 50, 330, 36);
  chalkText(ctx, 'Eₖ = ½ · m · v²', 50, 390, 36);
  chalkText(ctx, 'm₁ · d₁ = m₂ · d₂', 50, 450, 36, 'rgba(170,220,255,0.9)');
  // parabola of a throw
  ctx.strokeStyle = 'rgba(245,245,235,0.85)'; ctx.lineWidth = 3;
  ctx.setLineDash([10, 9]);
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, x = 560 + t * 380, y = 330 - (t * 4 * (1 - t)) * 210;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(560, 330, 12, 0, Math.PI * 2); ctx.stroke();
  // velocity arrow
  ctx.beginPath(); ctx.moveTo(560, 330); ctx.lineTo(620, 250); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(620, 250); ctx.lineTo(600, 258); ctx.moveTo(620, 250); ctx.lineTo(616, 270); ctx.stroke();
  chalkText(ctx, 'v₀', 628, 262, 30);
  // basket at the end
  ctx.strokeRect(915, 322, 50, 34);
  chalkText(ctx, 'canestro!', 880, 400, 30, 'rgba(255,190,190,0.9)');
  // lever sketch
  ctx.strokeStyle = 'rgba(170,220,255,0.85)';
  ctx.beginPath(); ctx.moveTo(600, 455); ctx.lineTo(880, 440); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(740, 448); ctx.lineTo(725, 478); ctx.lineTo(755, 478); ctx.closePath(); ctx.stroke();
  ctx.strokeRect(612, 425, 26, 26); ctx.strokeRect(838, 408, 34, 34);
  chalkText(ctx, 'Compiti: non far cadere la torre!', 560, 132, 30, 'rgba(255,200,150,0.9)');
  chalkText(ctx, '☺', 960, 136, 34);
  ctx.restore();
}

function drawPeriodic(ctx, [X, Y, W, H]) {
  ctx.save();
  ctx.translate(X, Y);
  ctx.fillStyle = '#f2ead8'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#2b2b33';
  ctx.font = '700 26px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('TAVOLA PERIODICA DEGLI ELEMENTI', W / 2, 26);
  const sym = [
    ['H', 0, 0, 0], ['He', 17, 0, 6],
    ['Li', 0, 1, 1], ['Be', 1, 1, 2], ['B', 12, 1, 3], ['C', 13, 1, 4], ['N', 14, 1, 4], ['O', 15, 1, 4], ['F', 16, 1, 5], ['Ne', 17, 1, 6],
    ['Na', 0, 2, 1], ['Mg', 1, 2, 2], ['Al', 12, 2, 7], ['Si', 13, 2, 3], ['P', 14, 2, 4], ['S', 15, 2, 4], ['Cl', 16, 2, 5], ['Ar', 17, 2, 6],
  ];
  const cols = ['#9fd3a6', '#f28c7a', '#f5c26b', '#e6e08a', '#8fc8e8', '#c8a8e8', '#b6c2ff', '#d0d0d0'];
  const cw = (W - 24) / 18, ch = 44, oy = 50;
  const cell = (x, y, c, t) => {
    ctx.fillStyle = c; ctx.fillRect(12 + x * cw + 1, oy + y * ch + 1, cw - 2, ch - 2);
    if (t) { ctx.fillStyle = '#222'; ctx.font = '700 15px system-ui, sans-serif'; ctx.fillText(t, 12 + x * cw + cw / 2, oy + y * ch + ch / 2 + 1); }
  };
  for (const [t, x, y, k] of sym) cell(x, y, cols[k], t);
  const names = ['K', 'Ca', 'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn', 'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr'];
  const kinds = [1, 2, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 3, 3, 4, 5, 6];
  for (let x = 0; x < 18; x++) cell(x, 3, cols[kinds[x]], names[x]);
  for (let y = 4; y < 6; y++) for (let x = 0; x < 18; x++) cell(x, y, cols[x < 2 ? x + 1 : x > 16 ? 6 : x > 11 ? 3 + (x % 3) : 7], '');
  for (let x = 2; x < 16; x++) cell(x + 1, 6.4, cols[0], '');
  for (let x = 2; x < 16; x++) cell(x + 1, 7.4, '#e3b8d0', '');
  ctx.restore();
}

function drawSafety(ctx, [X, Y, W, H]) {
  ctx.save();
  ctx.translate(X, Y);
  ctx.fillStyle = '#fbf7ec'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1f7a4a'; ctx.fillRect(0, 0, W, 64);
  ctx.fillStyle = '#fff'; ctx.font = '700 24px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('NORME DI', W / 2, 28); ctx.fillText('SICUREZZA', W / 2, 54);
  ctx.textAlign = 'left'; ctx.fillStyle = '#2a2a2a'; ctx.font = '600 15px system-ui, sans-serif';
  const rules = ['1. Occhiali protettivi', '   sempre indossati', '2. Non correre', '3. Lancia oggetti solo', '   se l\'esperimento', '   lo richiede', '4. Rimetti a posto', '   i pesi', '5. Divertiti!'];
  rules.forEach((t, i) => ctx.fillText(t, 16, 98 + i * 26));
  // warning triangle
  ctx.fillStyle = '#f5c22b'; ctx.strokeStyle = '#222'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(W / 2, H - 88); ctx.lineTo(W / 2 + 40, H - 18); ctx.lineTo(W / 2 - 40, H - 18); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#222'; ctx.font = '800 40px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('!', W / 2, H - 26);
  ctx.restore();
}

function drawClock(ctx, [X, Y, W, H]) {
  ctx.save();
  ctx.translate(X + W / 2, Y + H / 2);
  const R = W / 2;
  ctx.fillStyle = '#f6f1e4'; ctx.fillRect(-R, -R, W, H);
  ctx.strokeStyle = '#222'; ctx.fillStyle = '#222';
  for (let i = 0; i < 60; i++) {
    const a = i / 60 * Math.PI * 2, big = i % 5 === 0;
    const r0 = R * (big ? 0.80 : 0.86), r1 = R * 0.93;
    ctx.lineWidth = big ? 5 : 2;
    ctx.beginPath(); ctx.moveTo(Math.sin(a) * r0, -Math.cos(a) * r0); ctx.lineTo(Math.sin(a) * r1, -Math.cos(a) * r1); ctx.stroke();
  }
  ctx.font = '600 26px Georgia, serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let h = 1; h <= 12; h++) {
    const a = h / 12 * Math.PI * 2;
    ctx.fillText(String(h), Math.sin(a) * R * 0.64, -Math.cos(a) * R * 0.64 + 1);
  }
  ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = '#8a2a20';
  ctx.fillText('LAB. GRAVITÀ', 0, R * 0.32);
  ctx.restore();
}

function drawExit(ctx, [X, Y, W, H]) {
  ctx.save(); ctx.translate(X, Y);
  ctx.fillStyle = '#1c9a4f'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff'; ctx.font = '800 28px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('USCITA', W / 2 + 22, H / 2);
  // running man pictogram (simplified)
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(34, 24, 7, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(32, 34); ctx.lineTo(28, 58); ctx.lineTo(42, 76); ctx.moveTo(28, 58); ctx.lineTo(16, 74);
  ctx.moveTo(31, 40); ctx.lineTo(46, 48); ctx.moveTo(31, 40); ctx.lineTo(18, 46); ctx.stroke();
  ctx.restore();
}

function drawGauge(ctx, [X, Y, W, H]) {
  ctx.save(); ctx.translate(X + W / 2, Y + H / 2);
  const R = W / 2;
  ctx.fillStyle = '#f4f0e6'; ctx.fillRect(-R, -R, W, H);
  ctx.strokeStyle = '#222'; ctx.lineWidth = 2;
  for (let i = 0; i <= 10; i++) {
    const a = -2.3 + i / 10 * 4.6;
    ctx.beginPath(); ctx.moveTo(Math.sin(a) * R * 0.7, -Math.cos(a) * R * 0.7); ctx.lineTo(Math.sin(a) * R * 0.88, -Math.cos(a) * R * 0.88); ctx.stroke();
  }
  ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.arc(0, 0, R * 0.8, -Math.PI / 2 + 1.5, -Math.PI / 2 + 2.3); ctx.stroke();
  ctx.strokeStyle = '#b02a1e'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.sin(0.7) * R * 0.75, -Math.cos(0.7) * R * 0.75); ctx.stroke();
  ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(0, 0, 6, 0, Math.PI * 2); ctx.fill();
  ctx.font = '600 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('bar', 0, R * 0.45);
  ctx.restore();
}

function drawPlaque(ctx, [X, Y, W, H]) {
  ctx.save(); ctx.translate(X, Y);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#c9a45a'); g.addColorStop(0.5, '#e8cf8c'); g.addColorStop(1, '#a8823e');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#6e5226'; ctx.lineWidth = 6; ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.fillStyle = '#3a2a12'; ctx.font = '700 52px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('LABORATORIO DI FISICA', W / 2, H / 2 + 3);
  ctx.restore();
}

function drawNotes(ctx, [X, Y, W, H], r) {
  ctx.save(); ctx.translate(X, Y);
  ctx.fillStyle = '#b48a5a'; ctx.fillRect(0, 0, W, H);
  speckle(ctx, r, 0, 0, W, H, 500, 'rgba(255,230,190,0.35)', 'rgba(80,50,20,0.35)', 1.5);
  const papers = [['#fff7b0', 10, 12, 44, 40], ['#ffd0e0', 62, 8, 52, 46], ['#d8f0ff', 16, 64, 58, 52], ['#ffffff', 80, 62, 38, 54]];
  for (const [c, x, y, w, h] of papers) {
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(x + 2, y + 2, w, h);
    ctx.fillStyle = c; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(40,40,60,0.6)';
    for (let k = 0; k < 4; k++) ctx.fillRect(x + 5, y + 10 + k * 8, w - 10 - r() * 12, 2);
    ctx.fillStyle = '#d33'; ctx.beginPath(); ctx.arc(x + w / 2, y + 4, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

/** One texture for every printed/drawn surface in the room → one draw call. */
export function decalAtlas() {
  const S = ATLAS.size;
  const [c, ctx] = canvas(S, S);
  const r = rng(99);
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, S, S);
  drawChalkboard(ctx, ATLAS.chalkboard, r);
  drawPeriodic(ctx, ATLAS.periodic);
  drawSafety(ctx, ATLAS.safety);
  drawClock(ctx, ATLAS.clock);
  drawExit(ctx, ATLAS.exit);
  drawGauge(ctx, ATLAS.gauge);
  drawPlaque(ctx, ATLAS.plaque);
  drawNotes(ctx, ATLAS.notes, r);
  return toTexture(c, { anisotropy: 8 });
}
