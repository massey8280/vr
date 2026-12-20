import * as THREE from 'three';

const STATUS_LINE_H = 52;
const STATUS_MAX_LINES = 3;
const PAD = 48;

/**
 * A floating text panel rendered to a canvas texture.
 *
 * The frequently-changing status line lives on its own small canvas/texture (a
 * child plane), so a status change re-uploads only that strip and the big panel
 * texture is redrawn only when the title, body or accent change. draw() compares
 * fields, so calling it every frame with the same content costs nothing.
 */
export class TextPanel {
  constructor({ width = 1.0, height = 0.5, pxPerMeter = 900 } = {}) {
    this.width = width;
    this.height = height;
    this.ppm = pxPerMeter;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * pxPerMeter);
    this.canvas.height = Math.round(height * pxPerMeter);
    this.ctx = this.canvas.getContext('2d');
    this.texture = makeCanvasTexture(this.canvas);
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    this.mesh.renderOrder = 10;

    // Status strip: full panel width, up to STATUS_MAX_LINES lines.
    this.statusCanvas = document.createElement('canvas');
    this.statusCanvas.width = this.canvas.width;
    this.statusCanvas.height = STATUS_LINE_H * STATUS_MAX_LINES + 8;
    this.statusCtx = this.statusCanvas.getContext('2d');
    this.statusTexture = makeCanvasTexture(this.statusCanvas);
    const sh = this.statusCanvas.height / pxPerMeter;
    this.statusMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, sh),
      new THREE.MeshBasicMaterial({ map: this.statusTexture, transparent: true, toneMapped: false, depthWrite: false }),
    );
    this.statusMesh.renderOrder = 11;
    this.statusMesh.position.z = 0.002;
    this.statusMesh.visible = false;
    this.mesh.add(this.statusMesh);

    // Last drawn content
    this.cur = { title: undefined, subtitle: undefined, body: undefined, accent: undefined, status: undefined, statusColor: undefined };
    this.textBottom = PAD; // canvas y below the body text
    this.statusLines = 0;
    this.last = '';
  }

  /** content: { title, subtitle, body, status, statusColor, accent } */
  draw(content) {
    const c = this.cur;
    const mainChanged = content.title !== c.title || content.subtitle !== c.subtitle || content.body !== c.body || content.accent !== c.accent;
    const statusChanged = content.status !== c.status || content.statusColor !== c.statusColor;
    if (!mainChanged && !statusChanged) return;
    if (mainChanged) {
      c.title = content.title; c.subtitle = content.subtitle; c.body = content.body; c.accent = content.accent;
      this.drawMain();
    }
    if (statusChanged) {
      c.status = content.status; c.statusColor = content.statusColor;
      this.drawStatus();
    }
    this.placeStatus();
  }

  drawMain() {
    const { ctx, canvas } = this;
    const c = this.cur;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 6, 6, W - 12, H - 12, 36);
    ctx.fillStyle = 'rgba(14, 18, 28, 0.86)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = c.accent || 'rgba(255, 179, 71, 0.8)';
    ctx.stroke();

    let y = PAD + 10;
    ctx.textBaseline = 'top';
    if (c.subtitle) {
      ctx.fillStyle = '#ffb347';
      ctx.font = '600 34px system-ui, sans-serif';
      ctx.fillText(c.subtitle, PAD, y);
      y += 50;
    }
    if (c.title) {
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 64px system-ui, sans-serif';
      y = wrapText(ctx, c.title, PAD, y, W - PAD * 2, 74);
      y += 14;
    }
    if (c.body) {
      ctx.fillStyle = '#c8d0de';
      ctx.font = '400 38px system-ui, sans-serif';
      y = wrapText(ctx, c.body, PAD, y, W - PAD * 2, 50);
      y += 10;
    }
    this.textBottom = y;
    this.texture.needsUpdate = true;
  }

  drawStatus() {
    const ctx = this.statusCtx, cv = this.statusCanvas;
    const status = this.cur.status;
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!status) { this.statusLines = 0; this.statusMesh.visible = false; return; }
    ctx.fillStyle = this.cur.statusColor || '#7fe3a8';
    ctx.font = '600 42px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    this.statusLines = Math.min(STATUS_MAX_LINES, countLines(ctx, status, cv.width - PAD * 2));
    wrapText(ctx, status, PAD, 4, cv.width - PAD * 2, STATUS_LINE_H, STATUS_MAX_LINES);
    this.statusTexture.needsUpdate = true;
    this.statusMesh.visible = true;
  }

  /** Anchor the status strip near the bottom, but never on top of the text above it. */
  placeStatus() {
    if (!this.statusLines) return;
    const H = this.canvas.height;
    const sy = Math.max(this.textBottom + 6, H - PAD - this.statusLines * STATUS_LINE_H) - 4;
    const stripH = this.statusCanvas.height;
    this.statusMesh.position.y = this.height / 2 - (sy + stripH / 2) / this.ppm;
  }
}

function makeCanvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  // Seen at near-constant distance: skip the mip chain so text updates are cheap.
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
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

function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = Infinity) {
  const paragraphs = String(text).split('\n');
  let n = 0;
  for (const para of paragraphs) {
    const words = para.split(' ');
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        if (n++ < maxLines) ctx.fillText(line, x, y);
        line = word;
        y += lineHeight;
      } else line = test;
    }
    if (n++ < maxLines) ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}
