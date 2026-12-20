import * as THREE from 'three';
import { UI, font } from './toy.js';

// ============================================================================
//  Canvas drawing helpers shared by every text surface (labels, boards).
//  Style: cream paper, navy ink, rounded display type, chunky "sticker" pills.
// ============================================================================

export function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Parses '#rgb', '#rrggbb', 'rgb()/rgba()' into [r,g,b] 0..255 (null if unknown). */
export function parseColor(str) {
  if (typeof str !== 'string') return null;
  let m = /^#([0-9a-f]{6})$/i.exec(str);
  if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  m = /^#([0-9a-f]{3})$/i.exec(str);
  if (m) return m[1].split('').map(c => parseInt(c + c, 16));
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(str);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}
const lum = (c) => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
const toCss = (c) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
/** Darker / lighter shade of a CSS colour (k < 1 darkens, k > 1 mixes towards white). */
export function shade(color, k) {
  const c = parseColor(color);
  if (!c) return color;
  if (k <= 1) return toCss(c.map(v => v * k));
  const t = k - 1;
  return toCss(c.map(v => v + (255 - v) * t));
}
/** Pastel version of a colour: mixed `t` (0..1) of the way towards white. */
export const tint = (color, t) => shade(color, 1 + t);
/** Navy ink on light fills, white on dark ones. */
export function inkOn(color) {
  const c = parseColor(color);
  return !c || lum(c) > 0.6 ? UI.ink : '#ffffff';
}

// ---------- Inline icons: drawn as vectors so they never depend on a fallback font ----------
const ICONS = { '▶': 'play', '◀': 'back', '↺': 'reset', '✓': 'check', '↓': 'down', '↑': 'up', '→': 'right', '←': 'left' };
const ICON_RE = /([▶◀↺✓↓↑→←])/;

function iconWidth(size) { return size * 0.86; }

function drawIcon(ctx, kind, cx, cy, s) {
  const color = ctx.fillStyle;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.translate(cx, cy);
  if (kind === 'back' || kind === 'left') ctx.scale(-1, 1);
  if (kind === 'up') ctx.rotate(-Math.PI / 2);
  if (kind === 'down') ctx.rotate(Math.PI / 2);
  if (kind === 'play' || kind === 'back') {
    ctx.lineWidth = s * 0.16;
    ctx.beginPath();
    ctx.moveTo(-s * 0.2, -s * 0.27); ctx.lineTo(s * 0.27, 0); ctx.lineTo(-s * 0.2, s * 0.27); ctx.closePath();
    ctx.fill(); ctx.stroke();
  } else if (kind === 'check') {
    ctx.lineWidth = s * 0.17;
    ctx.beginPath();
    ctx.moveTo(-s * 0.3, s * 0.02); ctx.lineTo(-s * 0.08, s * 0.24); ctx.lineTo(s * 0.32, -s * 0.24);
    ctx.stroke();
  } else if (kind === 'reset') {
    // Anticlockwise circular arrow: an open ring with a solid head at the top right.
    ctx.scale(-1, 1);
    const r = s * 0.27, a1 = Math.PI * 1.22;
    ctx.lineWidth = s * 0.15;
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI * 0.2, a1);
    ctx.stroke();
    const px = Math.cos(a1) * r, py = Math.sin(a1) * r;
    const tx = -Math.sin(a1), ty = Math.cos(a1); // travel direction at the end of the arc
    const h = s * 0.26, w = s * 0.2;
    ctx.lineWidth = s * 0.06;
    ctx.beginPath();
    ctx.moveTo(px + tx * h, py + ty * h);
    ctx.lineTo(px - ty * w, py + tx * w);
    ctx.lineTo(px + ty * w, py - tx * w);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  } else { // arrows (drawn pointing right, rotated above)
    ctx.lineWidth = s * 0.15;
    ctx.beginPath();
    ctx.moveTo(-s * 0.3, 0); ctx.lineTo(s * 0.28, 0);
    ctx.moveTo(s * 0.04, -s * 0.24); ctx.lineTo(s * 0.3, 0); ctx.lineTo(s * 0.04, s * 0.24);
    ctx.stroke();
  }
  ctx.restore();
}

/** Width of a string that may contain inline icons, at the current ctx.font of pixel size `size`. */
export function measureRich(ctx, text, size) {
  let w = 0;
  for (const part of String(text).split(ICON_RE)) {
    if (!part) continue;
    w += ICONS[part] ? iconWidth(size) : ctx.measureText(part).width;
  }
  return w;
}

/**
 * fillText that understands inline icons (▶ ◀ ↺ ✓ arrows). Honours ctx.textAlign
 * (left / center / right) and ctx.textBaseline (top / middle / alphabetic).
 * With `outline` (px) the text gets a round ink outline first (sticker text).
 */
export function fillRich(ctx, text, x, y, size, outline = 0, outlineColor = UI.ink) {
  text = String(text);
  const align = ctx.textAlign;
  const total = measureRich(ctx, text, size);
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  const base = ctx.textBaseline;
  const iy = base === 'middle' ? y : base === 'top' ? y + size * 0.56 : y - size * 0.33;
  ctx.textAlign = 'left';
  const fill = ctx.fillStyle;
  for (const part of text.split(ICON_RE)) {
    if (!part) continue;
    if (ICONS[part]) {
      const w = iconWidth(size);
      if (outline) {
        ctx.fillStyle = outlineColor;
        ctx.save(); ctx.lineWidth = outline; drawIcon(ctx, ICONS[part], cx + w / 2, iy, size * 1.25); ctx.restore();
        ctx.fillStyle = fill;
      }
      drawIcon(ctx, ICONS[part], cx + w / 2, iy, size);
      cx += w;
    } else {
      if (outline) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = outline;
        ctx.strokeStyle = outlineColor;
        ctx.strokeText(part, cx, y);
      }
      ctx.fillText(part, cx, y);
      cx += ctx.measureText(part).width;
    }
  }
  ctx.textAlign = align;
  return total;
}

/** Word-wrap into lines (no drawing). Icon glyphs are measured as icons. */
export function wrapLines(ctx, text, maxWidth, size = 0) {
  const out = [];
  const measure = size ? (t) => measureRich(ctx, t, size) : (t) => ctx.measureText(t).width;
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (measure(test) > maxWidth && line) { out.push(line); line = word; } else line = test;
    }
    out.push(line);
  }
  return out;
}

const DEFAULT_DARK = /^rgba?\(\s*14\s*,\s*18\s*,\s*28/;

/**
 * Small text label on a plane (signs on the bench, button captions).
 *
 * The API predates the toy look (white text on a dark pill); it is mapped onto
 * the new "sticker" style:
 *   - bg given  → rounded pill. A white / default colour gives a white pill with
 *     navy text; any other `color` becomes the pill colour (pastel tag) and the
 *     text turns navy or white for contrast. A custom, non-default `bg` is used
 *     as the pill colour itself.
 *   - bg null   → sticker text: `color` fill with a thick navy outline.
 */
export function makeLabel(text, { width = 0.2, height = 0.06, color = '#ffffff', bg = null, font: weight = 600 } = {}) {
  const ppm = 1400;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * ppm);
  canvas.height = Math.round(height * ppm);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const colRgb = parseColor(color) || [255, 255, 255];
  const whiteish = lum(colRgb) > 0.93;
  let size;
  const fit = (maxW, start) => {
    size = Math.floor(start);
    ctx.font = font(weight, size);
    while (measureRich(ctx, text, size) > maxW && size > 10) { size -= 2; ctx.font = font(weight, size); }
  };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (bg) {
    const fill = !DEFAULT_DARK.test(bg) && parseColor(bg) ? toCss(parseColor(bg)) : (whiteish ? UI.card : color);
    const b = Math.max(3, H * 0.075);
    // Pill with a darker "lip" below: reads as a little moulded tag.
    roundRect(ctx, b / 2, b / 2, W - b, H - b, (H - b) * 0.42);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = b;
    ctx.strokeStyle = fill === UI.card ? UI.ink : shade(fill, 0.62);
    ctx.stroke();
    ctx.fillStyle = inkOn(fill);
    fit(W * 0.84 - b * 2, H * 0.6);
    fillRich(ctx, text, W / 2, H / 2 + size * 0.05, size);
  } else {
    fit(W * 0.9, H * 0.66);
    ctx.fillStyle = whiteish ? '#ffffff' : color;
    fillRich(ctx, text, W / 2, H / 2 + size * 0.05, size, Math.max(4, size * 0.26));
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, depthWrite: false }),
  );
  mesh.renderOrder = 5;
  return mesh;
}
