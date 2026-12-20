import { RayBoard, roundRect, wrapLines, drawChip, star, fillRich, measureRich, pill } from './rayui.js';
import { UI, font } from '../engine/toy.js';
import { shade, tint } from '../engine/ui.js';

/**
 * The level info panel: goal, live status, optional hint and a row of chips
 * (Suggerimento / Menu / Prossimo...) that can be pointed at and selected.
 * Cream paper, navy ink, large rounded type sized for reading at ~1 m in the
 * headset; the accent colour (header band) tells the state at a glance.
 */
export class InfoPanel extends RayBoard {
  constructor() {
    super({ width: 0.8, height: 0.6, ppm: 1280, name: 'info-panel' });
    this.last = '';
  }

  /**
   * content: { subtitle, title, body, status, statusColor, hint, hintTitle,
   *            stars, starsNote, accent, chips: [{ id, label, color }] }
   */
  draw(content) {
    const key = JSON.stringify(content);
    if (key === this.last) return;
    this.last = key;
    const { ctx, W, H } = this;
    const accent = content.accent || UI.orange;
    this.paper(UI.paper, 34);

    const pad = 46;
    const maxW = W - pad * 2;
    const chipsH = content.chips && content.chips.length ? 104 : 0;
    const bottom = H - pad + 6 - chipsH;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    // Header band in the accent colour: subtitle pill + title.
    const headH = (content.subtitle ? 62 : 0) + (content.title ? 96 : 0) + 34;
    ctx.save();
    roundRect(ctx, 0, 0, W, H, 34);
    ctx.clip();
    ctx.fillStyle = tint(accent, 0.8);
    ctx.fillRect(0, 0, W, headH);
    ctx.fillStyle = tint(accent, 0.62);
    ctx.fillRect(0, headH - 8, W, 8);
    ctx.restore();

    let y = pad - 14;
    if (content.subtitle) {
      ctx.font = font(600, 32);
      const w = ctx.measureText(content.subtitle).width + 44;
      pill(ctx, pad - 6, y, w, 50, accent);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(content.subtitle, pad + 16, y + 27);
      ctx.textBaseline = 'top';
      y += 62;
    }
    if (content.title) {
      ctx.fillStyle = UI.ink;
      let size = 72;
      ctx.font = font(700, size);
      while (ctx.measureText(content.title).width > maxW && size > 40) { size -= 4; ctx.font = font(700, size); }
      ctx.fillText(content.title, pad - 2, y + (72 - size) * 0.4);
      y += 96;
    }
    y = headH + 26;

    if (content.stars != null) {
      for (let i = 0; i < 3; i++) star(ctx, pad + 44 + i * 100, y + 46, 44, i < content.stars);
      if (content.starsNote) {
        ctx.fillStyle = UI.inkSoft;
        ctx.font = font(600, 34);
        ctx.textBaseline = 'middle';
        ctx.fillText(content.starsNote, pad + 330, y + 48);
        ctx.textBaseline = 'top';
      }
      y += 112;
    }

    // Reserve room for status + hint, then fit the body into what's left.
    const hintLines = [];
    let hintSize = 34;
    if (content.hint) {
      ctx.font = font(500, hintSize);
      hintLines.push(...wrapLines(ctx, content.hint, maxW - 44, hintSize));
      if (hintLines.length > 3) {
        hintSize = 30;
        ctx.font = font(500, hintSize);
        hintLines.length = 0;
        hintLines.push(...wrapLines(ctx, content.hint, maxW - 44, hintSize));
      }
    }
    const hintH = content.hint ? 56 + hintLines.length * (hintSize + 8) + 22 : 0;
    const statusH = content.status ? 76 : 0;

    if (content.body) {
      const avail = bottom - y - hintH - statusH - 6;
      let size = 44, lines;
      for (;;) {
        ctx.font = font(500, size);
        lines = wrapLines(ctx, content.body, maxW, size);
        if (lines.length * (size + 12) <= avail || size <= 28) break;
        size -= 2;
      }
      ctx.fillStyle = UI.ink;
      for (const line of lines) { fillRich(ctx, line, pad, y, size); y += size + 12; }
      y += 8;
    }
    if (content.status) {
      // Status strip: a soft tinted pill with a coloured dot.
      const col = content.statusColor || UI.green;
      let size = 38;
      ctx.font = font(600, size);
      while (measureRich(ctx, content.status, size) > maxW - 84 && size > 24) { size -= 2; ctx.font = font(600, size); }
      const w = Math.min(maxW + 12, measureRich(ctx, content.status, size) + 96);
      roundRect(ctx, pad - 6, y, w, 60, 30);
      ctx.fillStyle = tint(col, 0.8);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(pad + 26, y + 30, 13, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.fillStyle = UI.ink;
      ctx.textBaseline = 'middle';
      fillRich(ctx, content.status, pad + 54, y + 32, size);
      ctx.textBaseline = 'top';
      y += statusH;
    }
    if (content.hint) {
      const boxY = Math.min(y, bottom - hintH);
      roundRect(ctx, pad - 10, boxY, maxW + 20, hintH - 10, 24);
      ctx.fillStyle = '#fff1bd';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = UI.yellow;
      ctx.stroke();
      bulb(ctx, pad + 26, boxY + 34, 17);
      ctx.fillStyle = '#a86a00';
      ctx.font = font(700, 32);
      ctx.fillText(content.hintTitle || 'Suggerimento', pad + 54, boxY + 15);
      ctx.fillStyle = UI.ink;
      ctx.font = font(500, hintSize);
      let hy = boxY + 60;
      for (const line of hintLines) { fillRich(ctx, line, pad + 14, hy, hintSize); hy += hintSize + 8; }
    }

    const regions = [];
    if (chipsH) {
      const n = content.chips.length, gap = 20;
      const cw = (maxW - gap * (n - 1)) / n;
      const cy = H - pad + 8 - 92;
      content.chips.forEach((c, i) => {
        regions.push(drawChip(ctx, { id: c.id, x: pad + i * (cw + gap), y: cy, w: cw, h: 92, label: c.label, color: c.color, text: c.text, enabled: c.enabled !== false, font: 42 }));
      });
    }
    this.setRegions(regions);
    this.commit();
  }
}

/** Little light bulb icon for the hint box. */
function bulb(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.arc(cx, cy - r * 0.15, r, 0, Math.PI * 2);
  ctx.fillStyle = UI.yellow;
  ctx.fill();
  ctx.lineWidth = r * 0.22;
  ctx.strokeStyle = shade(UI.yellow, 0.72);
  ctx.stroke();
  roundRect(ctx, cx - r * 0.42, cy + r * 0.78, r * 0.84, r * 0.52, r * 0.2);
  ctx.fillStyle = '#a86a00';
  ctx.fill();
}
