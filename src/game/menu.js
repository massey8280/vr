import { RayBoard, roundRect, star, checkMark, padlock, wrapLines, formatTime } from './rayui.js';

/**
 * The lobby board: one card per level (number, title, completed check, best
 * time, stars, locked state) plus a wide card for the sandbox. A single
 * canvas texture; cards are hit regions selected by ray, poke or click.
 */
export class LevelMenu extends RayBoard {
  constructor() {
    super({ width: 1.5, height: 0.96, ppm: 900, name: 'level-menu' });
  }

  /**
   * levels: level defs; progress: save data; info(i) -> { stars, best, done, locked }
   */
  draw(levels, info, totalStars) {
    const { ctx, W, H } = this;
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 4, 4, W - 8, H - 8, 40);
    ctx.fillStyle = 'rgba(10, 13, 20, 0.95)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#ffb347';
    ctx.stroke();

    const pad = 40;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 62px system-ui, sans-serif';
    ctx.fillText('Laboratorio ', pad, pad - 4);
    const lw = ctx.measureText('Laboratorio ').width;
    ctx.fillStyle = '#ffb347';
    ctx.fillText('Gravità', pad + lw, pad - 4);
    ctx.fillStyle = '#c9d2e3';
    ctx.font = '500 32px system-ui, sans-serif';
    ctx.fillText('Scegli un esperimento: punta e premi il grilletto, pizzica o toccalo col dito', pad, pad + 68);
    // Star total, top right.
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffe08a';
    ctx.font = '800 50px system-ui, sans-serif';
    const total = `${totalStars} / ${levels.length * 3}`;
    ctx.fillText(total, W - pad, pad + 2);
    const tw = ctx.measureText(total).width;
    ctx.textAlign = 'left';
    star(ctx, W - pad - tw - 38, pad + 28, 26, true);

    const regions = [];
    const n = levels.length;
    const cols = n <= 8 ? 4 : n <= 15 ? 5 : 6;
    const rows = Math.max(1, Math.ceil(n / cols));
    const gap = 18;
    const top = pad + 124;
    const sandboxH = 118;
    const gridBottom = H - pad - sandboxH - gap;
    const cw = (W - pad * 2 - gap * (cols - 1)) / cols;
    const ch = Math.min(250, (gridBottom - top - gap * (rows - 1)) / rows);
    const scale = ch / 230;

    for (let i = 0; i < n; i++) {
      const def = levels[i];
      const st = info(i);
      const x = pad + (i % cols) * (cw + gap);
      const y = top + Math.floor(i / cols) * (ch + gap);
      roundRect(ctx, x, y, cw, ch, 22);
      ctx.fillStyle = st.locked ? '#1b1f28' : st.done ? '#1d3a2c' : '#24304a';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = st.locked ? 'rgba(255,255,255,0.08)' : st.done ? 'rgba(127,227,168,0.75)' : 'rgba(127,180,255,0.6)';
      ctx.stroke();

      // Number badge
      const fs = Math.round(56 * scale);
      ctx.fillStyle = st.locked ? '#4b5262' : '#ffb347';
      ctx.font = `800 ${fs}px system-ui, sans-serif`;
      ctx.fillText(String(i + 1), x + 20, y + 14);
      if (st.done) checkMark(ctx, x + cw - 36, y + 36, 22 * Math.max(0.8, scale));
      else if (st.locked) padlock(ctx, x + cw - 38, y + 26, 34 * Math.max(0.8, scale));

      // Title (up to two lines)
      let ts = Math.round(36 * scale);
      ctx.font = `700 ${ts}px system-ui, sans-serif`;
      let lines = wrapLines(ctx, def.title, cw - 36);
      while (lines.length > 2 && ts > 20) { ts -= 2; ctx.font = `700 ${ts}px system-ui, sans-serif`; lines = wrapLines(ctx, def.title, cw - 36); }
      ctx.fillStyle = st.locked ? '#6b7383' : '#ffffff';
      let ty = y + 18 + fs + 6 * scale;
      for (const line of lines.slice(0, 2)) { ctx.fillText(line, x + 20, ty); ty += ts + 6; }

      // Footer: stars + best time, or "Bloccato"
      const fy = y + ch - 44 * scale;
      if (st.locked) {
        ctx.fillStyle = '#6b7383';
        ctx.font = `600 ${Math.round(28 * scale)}px system-ui, sans-serif`;
        ctx.fillText('Bloccato', x + 20, fy - 10 * scale);
      } else {
        const sr = 17 * scale;
        for (let k = 0; k < 3; k++) star(ctx, x + 20 + sr + k * sr * 2.4, fy + 4 * scale, sr, k < st.stars);
        if (st.best != null) {
          ctx.fillStyle = '#c9d2e3';
          ctx.font = `600 ${Math.round(26 * scale)}px system-ui, sans-serif`;
          ctx.textAlign = 'right';
          ctx.fillText(formatTime(st.best), x + cw - 18, fy - 10 * scale);
          ctx.textAlign = 'left';
        }
      }
      regions.push({ id: 'level', x, y, w: cw, h: ch, enabled: true, data: i, hoverColor: st.locked ? 0x777777 : 0xffd28a });
    }

    // Sandbox card
    const sy = H - pad - sandboxH;
    const sw = W - pad * 2;
    roundRect(ctx, pad, sy, sw, sandboxH, 24);
    const grad = ctx.createLinearGradient(pad, 0, pad + sw, 0);
    grad.addColorStop(0, '#17504c');
    grad.addColorStop(1, '#2a3e66');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(56,214,201,0.8)';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 46px system-ui, sans-serif';
    ctx.fillText('Laboratorio libero', pad + 30, sy + 16);
    ctx.fillStyle = '#d4f5f1';
    ctx.font = '500 30px system-ui, sans-serif';
    ctx.fillText('Crea oggetti, cambia la gravità e sperimenta senza obiettivi', pad + 30, sy + 70);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38d6c9';
    ctx.font = '800 50px system-ui, sans-serif';
    ctx.fillText('▶', pad + sw - 30, sy + 32);
    ctx.textAlign = 'left';
    regions.push({ id: 'sandbox', x: pad, y: sy, w: sw, h: sandboxH, enabled: true, hoverColor: 0x38d6c9 });

    this.setRegions(regions);
    this.commit();
  }
}
