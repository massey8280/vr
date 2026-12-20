import { RayBoard, roundRect, star, checkMark, padlock, wrapLines, formatTime, card, pill, fillRich } from './rayui.js';
import { UI, font } from '../engine/toy.js';
import { shade, tint } from '../engine/ui.js';

// One accent per card, cycling through the toy primaries.
const ACCENTS = [UI.orange, UI.blue, UI.green, UI.red, UI.purple, UI.teal];
// Locked cards stay warm and friendly (never grey): pastel badge, soft ink.
const LOCKED = { face: '#f6ecd6', lip: '#e6d9bb', ink: '#9a8fa8' };

/**
 * The lobby board: one card per level (number, title, completed check, best
 * time, stars, locked state) plus a wide card for the sandbox. A single
 * canvas texture; cards are hit regions selected by ray, poke or click.
 * Style: cream paper, white "sticker" cards with a coloured number badge.
 */
export class LevelMenu extends RayBoard {
  constructor() {
    super({ width: 1.5, height: 1.04, ppm: 900, name: 'level-menu' });
  }

  /**
   * levels: level defs; progress: save data; info(i) -> { stars, best, done, locked }
   */
  draw(levels, info, totalStars) {
    const { ctx, W, H } = this;
    this.paper(UI.paper, 40);

    const pad = 44;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    // Title: sticker lettering, "Gravità" in orange.
    ctx.font = font(700, 74);
    ctx.fillStyle = UI.ink;
    ctx.fillText('Laboratorio', pad, pad + 56);
    const lw = ctx.measureText('Laboratorio ').width;
    ctx.fillStyle = UI.orange;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = UI.ink;
    ctx.strokeText('Gravità', pad + lw + 6, pad + 56);
    ctx.fillText('Gravità', pad + lw + 6, pad + 56);
    ctx.fillStyle = UI.inkSoft;
    ctx.font = font(500, 31);
    ctx.fillText('Scegli un esperimento: punta e premi il grilletto, pizzica o toccalo col dito', pad, pad + 104);

    // Star total, top right: a yellow pill.
    ctx.font = font(700, 46);
    const total = `${totalStars} / ${levels.length * 3}`;
    const tw = ctx.measureText(total).width;
    const pw = tw + 110, px = W - pad - pw, py = pad - 2;
    pill(ctx, px, py + 6, pw, 72, shade(UI.yellow, 0.8));
    pill(ctx, px, py, pw, 72, UI.yellow);
    star(ctx, px + 42, py + 36, 22, true, '#ffffff');
    ctx.fillStyle = UI.ink;
    ctx.textBaseline = 'middle';
    ctx.fillText(total, px + 78, py + 39);

    const regions = [];
    const n = levels.length;
    const cols = n <= 8 ? 4 : n <= 15 ? 5 : 6;
    const rows = Math.max(1, Math.ceil(n / cols));
    const gap = 18;
    const top = pad + 134;
    const sandboxH = 118;
    const lip = 8;
    const gridBottom = H - pad - sandboxH - gap - lip;
    const cw = (W - pad * 2 - gap * (cols - 1)) / cols;
    const ch = Math.min(250, (gridBottom - top - (gap + lip) * (rows - 1)) / rows);
    const scale = ch / 230;

    for (let i = 0; i < n; i++) {
      const def = levels[i];
      const st = info(i);
      const x = pad + (i % cols) * (cw + gap);
      const y = top + Math.floor(i / cols) * (ch + gap + lip);
      const accent = ACCENTS[i % ACCENTS.length];
      const face = st.locked ? LOCKED.face : UI.card;
      card(ctx, x, y, cw, ch, 24, face, lip, st.locked ? LOCKED.lip : st.done ? shade(UI.green, 0.85) : shade(accent, 0.9));
      if (st.done) { ctx.lineWidth = 5; ctx.strokeStyle = UI.green; roundRect(ctx, x + 2.5, y + 2.5, cw - 5, ch - 5, 22); ctx.stroke(); }

      // Number badge: a coloured disc.
      const br = Math.round(30 * Math.max(0.8, scale));
      const bx = x + 18 + br, by = y + 16 + br;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = st.locked ? tint(accent, 0.5) : accent;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = font(700, Math.round(br * 1.18));
      ctx.fillText(String(i + 1), bx, by + br * 0.07);
      ctx.textAlign = 'left';
      if (st.done) checkMark(ctx, x + cw - 20 - 19, by, 19 * Math.max(0.8, scale));
      else if (st.locked) padlock(ctx, x + cw - 40, by - 8, 32 * Math.max(0.8, scale), LOCKED.ink);

      // Title (up to two lines)
      ctx.textBaseline = 'top';
      let ts = Math.round(33 * scale);
      ctx.font = font(600, ts);
      let lines = wrapLines(ctx, def.title, cw - 34);
      while (lines.length > 2 && ts > 20) { ts -= 2; ctx.font = font(600, ts); lines = wrapLines(ctx, def.title, cw - 34); }
      ctx.fillStyle = st.locked ? LOCKED.ink : UI.ink;
      let ty = by + br + 10 * scale;
      for (const line of lines.slice(0, 2)) { ctx.fillText(line, x + 18, ty); ty += ts + 3; }

      // Footer: stars + best time (nothing for locked cards: the padlock says it)
      if (!st.locked) {
        const sr = 15 * scale;
        const fy = y + ch - 14 * scale - sr;
        for (let k = 0; k < 3; k++) star(ctx, x + 20 + sr + k * sr * 2.5, fy, sr, k < st.stars);
        if (st.best != null) {
          ctx.fillStyle = UI.inkSoft;
          ctx.font = font(600, Math.round(25 * scale));
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(formatTime(st.best), x + cw - 16, fy + 2);
          ctx.textAlign = 'left';
        }
      }
      regions.push({ id: 'level', x, y, w: cw, h: ch + lip, enabled: true, data: i, r: 24, hoverColor: st.locked ? 0xc9bfa6 : 0xff8c26 });
    }

    // Sandbox card: a wide teal button.
    const sy = H - pad - sandboxH - lip + 4;
    const sw = W - pad * 2;
    card(ctx, pad, sy, sw, sandboxH, 30, UI.teal, lip + 2, shade(UI.teal, 0.72));
    // Play disc
    const dr = 38, dx = pad + sw - 34 - dr, dy = sy + sandboxH / 2;
    ctx.beginPath();
    ctx.arc(dx, dy, dr, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = UI.teal;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    fillRich(ctx, '▶', dx + 3, dy, 58);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ffffff';
    ctx.font = font(700, 48);
    ctx.fillText('Laboratorio libero', pad + 34, sy + 16);
    ctx.fillStyle = tint(UI.teal, 0.85);
    ctx.font = font(500, 30);
    ctx.fillText('Crea oggetti, cambia la gravità e sperimenta senza obiettivi', pad + 34, sy + 72);
    regions.push({ id: 'sandbox', x: pad, y: sy, w: sw, h: sandboxH + lip, enabled: true, r: 30, hoverColor: 0xffc928 });

    this.setRegions(regions);
    this.commit();
  }
}
