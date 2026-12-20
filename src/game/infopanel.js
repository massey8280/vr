import { RayBoard, roundRect, wrapLines, drawChip, star } from './rayui.js';

/**
 * The level info panel: goal, live status, optional hint and a row of chips
 * (Suggerimento / Menu / Prossimo...) that can be pointed at and selected.
 * Large, high-contrast type sized for reading at ~1 m in the headset.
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
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 4, 4, W - 8, H - 8, 34);
    ctx.fillStyle = 'rgba(10, 13, 20, 0.95)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = content.accent || '#ffb347';
    ctx.stroke();

    const pad = 44;
    const maxW = W - pad * 2;
    const chipsH = content.chips && content.chips.length ? 92 : 0;
    const bottom = H - pad + 8 - chipsH;
    let y = pad - 4;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    if (content.subtitle) {
      ctx.fillStyle = content.accent || '#ffb347';
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.fillText(content.subtitle, pad, y);
      y += 46;
    }
    if (content.title) {
      ctx.fillStyle = '#ffffff';
      let size = 66;
      ctx.font = `800 ${size}px system-ui, sans-serif`;
      while (ctx.measureText(content.title).width > maxW && size > 40) { size -= 4; ctx.font = `800 ${size}px system-ui, sans-serif`; }
      ctx.fillText(content.title, pad, y);
      y += size + 16;
    }
    if (content.stars != null) {
      for (let i = 0; i < 3; i++) star(ctx, pad + 38 + i * 86, y + 36, 36, i < content.stars);
      if (content.starsNote) {
        ctx.fillStyle = '#c9d2e3';
        ctx.font = '600 32px system-ui, sans-serif';
        ctx.fillText(content.starsNote, pad + 280, y + 18);
      }
      y += 90;
    }

    // Reserve room for status + hint, then fit the body into what's left.
    const hintLines = [];
    let hintSize = 34;
    if (content.hint) {
      ctx.font = `500 ${hintSize}px system-ui, sans-serif`;
      hintLines.push(...wrapLines(ctx, content.hint, maxW - 40));
      if (hintLines.length > 3) {
        hintSize = 30;
        ctx.font = `500 ${hintSize}px system-ui, sans-serif`;
        hintLines.length = 0;
        hintLines.push(...wrapLines(ctx, content.hint, maxW - 40));
      }
    }
    const hintH = content.hint ? 44 + hintLines.length * (hintSize + 8) + 16 : 0;
    const statusH = content.status ? 54 : 0;

    if (content.body) {
      const avail = bottom - y - hintH - statusH - 6;
      let size = 42, lines;
      for (;;) {
        ctx.font = `500 ${size}px system-ui, sans-serif`;
        lines = wrapLines(ctx, content.body, maxW);
        if (lines.length * (size + 10) <= avail || size <= 28) break;
        size -= 2;
      }
      ctx.fillStyle = '#eef2f9';
      for (const line of lines) { ctx.fillText(line, pad, y); y += size + 10; }
      y += 4;
    }
    if (content.status) {
      ctx.fillStyle = content.statusColor || '#7fe3a8';
      let size = 40;
      ctx.font = `700 ${size}px system-ui, sans-serif`;
      while (ctx.measureText(content.status).width > maxW && size > 26) { size -= 2; ctx.font = `700 ${size}px system-ui, sans-serif`; }
      ctx.fillText(content.status, pad, y);
      y += statusH;
    }
    if (content.hint) {
      const boxY = Math.min(y, bottom - hintH);
      roundRect(ctx, pad - 10, boxY, maxW + 20, hintH - 8, 18);
      ctx.fillStyle = 'rgba(255, 200, 80, 0.14)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 210, 120, 0.6)';
      ctx.stroke();
      ctx.fillStyle = '#ffd28a';
      ctx.font = '800 30px system-ui, sans-serif';
      ctx.fillText(content.hintTitle || 'Suggerimento', pad + 10, boxY + 10);
      ctx.fillStyle = '#fff3d6';
      ctx.font = `500 ${hintSize}px system-ui, sans-serif`;
      let hy = boxY + 48;
      for (const line of hintLines) { ctx.fillText(line, pad + 10, hy); hy += hintSize + 8; }
    }

    const regions = [];
    if (chipsH) {
      const n = content.chips.length, gap = 18;
      const cw = (maxW - gap * (n - 1)) / n;
      const cy = H - pad + 8 - 78;
      content.chips.forEach((c, i) => {
        regions.push(drawChip(ctx, { id: c.id, x: pad + i * (cw + gap), y: cy, w: cw, h: 78, label: c.label, color: c.color, text: c.text, enabled: c.enabled !== false, font: 38 }));
      });
    }
    this.setRegions(regions);
    this.commit();
  }
}
