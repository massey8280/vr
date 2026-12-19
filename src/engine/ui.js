import * as THREE from 'three';

/**
 * A floating text panel rendered to a canvas texture.
 */
export class TextPanel {
  constructor({ width = 1.0, height = 0.5, pxPerMeter = 900 } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * pxPerMeter);
    this.canvas.height = Math.round(height * pxPerMeter);
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    // Seen at near-constant distance: skip the mip chain so text updates are cheap.
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    this.mesh.renderOrder = 10;
    this.last = '';
  }

  /** content: { title, subtitle, body, status, accent } */
  draw(content) {
    const key = JSON.stringify(content);
    if (key === this.last) return;
    this.last = key;
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 6, 6, W - 12, H - 12, 36);
    ctx.fillStyle = 'rgba(14, 18, 28, 0.86)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = content.accent || 'rgba(255, 179, 71, 0.8)';
    ctx.stroke();

    const pad = 48;
    let y = pad + 10;
    ctx.textBaseline = 'top';
    if (content.subtitle) {
      ctx.fillStyle = '#ffb347';
      ctx.font = '600 34px system-ui, sans-serif';
      ctx.fillText(content.subtitle, pad, y);
      y += 50;
    }
    if (content.title) {
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 64px system-ui, sans-serif';
      y = wrapText(ctx, content.title, pad, y, W - pad * 2, 74);
      y += 14;
    }
    if (content.body) {
      ctx.fillStyle = '#c8d0de';
      ctx.font = '400 38px system-ui, sans-serif';
      y = wrapText(ctx, content.body, pad, y, W - pad * 2, 50);
      y += 10;
    }
    if (content.status) {
      ctx.fillStyle = content.statusColor || '#7fe3a8';
      ctx.font = '600 42px system-ui, sans-serif';
      ctx.textBaseline = 'top';
      // Anchor near the bottom, but never on top of the text above it.
      const lines = countLines(ctx, content.status, W - pad * 2);
      const sy = Math.max(y + 6, H - pad - lines * 52);
      wrapText(ctx, content.status, pad, sy, W - pad * 2, 52);
    }
    this.texture.needsUpdate = true;
  }
}

/** Make a small text label texture on a plane (for buttons, signs). */
export function makeLabel(text, { width = 0.2, height = 0.06, color = '#ffffff', bg = null, font = 600 } = {}) {
  const ppm = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * ppm);
  canvas.height = Math.round(height * ppm);
  const ctx = canvas.getContext('2d');
  if (bg) {
    roundRect(ctx, 0, 0, canvas.width, canvas.height, canvas.height * 0.3);
    ctx.fillStyle = bg;
    ctx.fill();
  }
  ctx.fillStyle = color;
  let size = Math.floor(canvas.height * 0.62);
  ctx.font = `${font} ${size}px system-ui, sans-serif`;
  while (ctx.measureText(text).width > canvas.width * 0.92 && size > 10) {
    size -= 2;
    ctx.font = `${font} ${size}px system-ui, sans-serif`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + size * 0.04);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, depthWrite: false }),
  );
  return mesh;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function countLines(ctx, text, maxWidth) {
  let n = 0;
  for (const para of String(text).split('\n')) {
    let line = '';
    n++;
    for (const word of para.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxWidth && line) { n++; line = word; } else line = test;
    }
  }
  return n;
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const paragraphs = String(text).split('\n');
  for (const para of paragraphs) {
    const words = para.split(' ');
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, y);
        line = word;
        y += lineHeight;
      } else line = test;
    }
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}
