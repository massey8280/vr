import { RayBoard, roundRect, drawChip } from './rayui.js';
import { COLORS } from './props.js';
import { TABLE } from './world.js';

/** Most objects the sandbox allows at once (draw calls / physics budget). */
export const MAX_OBJECTS = 40;

export const GRAVITY_PRESETS = [
  { id: 'terra', label: 'Terra', g: -9.82, note: '9,8 m/s²' },
  { id: 'luna', label: 'Luna', g: -1.62, note: '1,6 m/s²' },
  { id: 'zero', label: 'Zero-g', g: 0, note: 'assente' },
];

const hex = (c) => '#' + c.toString(16).padStart(6, '0');

/**
 * What the dispenser can create. Each entry: { id, label, color, icon, spawn(props, pos) }
 * where spawn() returns a Props dynamic entry. Extend with registerSandboxItem()
 * (e.g. mechanisms from another module) before the sandbox is opened.
 */
export const SANDBOX_ITEMS = [
  { id: 'cubo-1', label: 'Cubo 1 kg', color: COLORS.yellow, icon: 'cube', spawn: (p, pos) => p.weight({ pos, mass: 1 }) },
  { id: 'cubo-2', label: 'Cubo 2 kg', color: COLORS.orange, icon: 'cube', spawn: (p, pos) => p.weight({ pos, mass: 2 }) },
  { id: 'cubo-3', label: 'Cubo 3 kg', color: COLORS.red, icon: 'cube', spawn: (p, pos) => p.weight({ pos, mass: 3 }) },
  { id: 'cubo-5', label: 'Cubo 5 kg', color: COLORS.purple, icon: 'cube', spawn: (p, pos) => p.weight({ pos, mass: 5 }) },
  { id: 'blocco', label: 'Blocco leggero', color: COLORS.blue, icon: 'cube', spawn: (p, pos) => p.box({ pos, size: [0.1, 0.1, 0.1], mass: 0.3, color: COLORS.blue }) },
  { id: 'tessera', label: 'Tessera domino', color: COLORS.white, icon: 'domino', spawn: (p, pos) => p.box({ pos, size: [0.025, 0.14, 0.07], mass: 0.08, color: COLORS.white, kind: 'domino' }) },
  { id: 'palla', label: 'Palla', color: COLORS.blue, icon: 'ball', spawn: (p, pos) => p.ball({ pos, radius: 0.045, mass: 0.3, color: COLORS.blue }) },
  { id: 'rimbalzina', label: 'Palla rimbalzina', color: COLORS.green, icon: 'ball', spawn: (p, pos) => p.ball({ pos, radius: 0.04, mass: 0.15, color: COLORS.green, bouncy: true }) },
  { id: 'pallone', label: 'Palla pesante', color: COLORS.grey, icon: 'ball', spawn: (p, pos) => p.ball({ pos, radius: 0.06, mass: 2, color: COLORS.grey }) },
  { id: 'asse-corta', label: 'Asse corta', color: COLORS.wood, icon: 'plank', spawn: (p, pos) => p.plank({ pos, size: [0.3, 0.02, 0.1], mass: 0.3, slippery: false }) },
  { id: 'asse-lunga', label: 'Asse lunga', color: 0xb0835a, icon: 'plank', spawn: (p, pos) => p.plank({ pos, size: [0.6, 0.02, 0.1], mass: 0.5, color: 0xb0835a, slippery: false }) },
  { id: 'cilindro', label: 'Cilindro', color: COLORS.teal, icon: 'cylinder', spawn: (p, pos) => p.cylinder({ pos, radius: 0.04, height: 0.14, mass: 0.5 }) },
];

export function registerSandboxItem(item) {
  if (!item || !item.id || typeof item.spawn !== 'function') return;
  if (SANDBOX_ITEMS.some(i => i.id === item.id)) return;
  SANDBOX_ITEMS.push(item);
}

// Drop points above the bench, cycled so consecutive spawns don't pile up.
const DROP_X = [-0.45, -0.15, 0.15, 0.45, -0.3, 0, 0.3];

/**
 * "Laboratorio libero": a dispenser board that creates objects on the bench,
 * a clear button, a gravity selector and an object limit.
 */
export class Sandbox {
  constructor(game) {
    this.game = game;
    this.active = false;
    this.gravity = 'terra';
    this.dropIndex = 0;
    this.message = '';
    this.messageTime = 0;
    this.board = new RayBoard({ width: 1.3, height: 0.7, ppm: 900, name: 'sandbox-board' });
    this.board.mesh.position.set(0, 1.4, -1.22);
    this.board.mesh.lookAt(0, 1.45, 0.1);
    this.board.visible = false;
    game.scene.add(this.board.mesh);
    game.rayui.add(this.board);
    this.board.onSelect = (r) => this.onSelect(r);
  }

  get count() { return this.game.props.dynamics.length; }

  enter() {
    this.active = true;
    this.gravity = 'terra';
    this.applyGravity();
    this.buildStatic();
    this.board.visible = true;
    this.draw();
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.board.visible = false;
    const g = this.game.defaultGravity;
    this.game.physics.world.gravity.set(g.x, g.y, g.z);
  }

  /** Static extras that come with the sandbox (rebuilt after "Svuota"). */
  buildStatic() {
    const props = this.game.props;
    // Piles of spawned objects micro-rock forever in cannon: put quiet, resting
    // bodies to sleep so physics and the on-demand shadow map can settle.
    props.preStep(() => {
      for (const e of props.dynamics) {
        const b = e.body;
        if (b.sleepState === 2 || props.grab.isHeld(b)) { e.quiet = 0; continue; }
        if (b.velocity.lengthSquared() < 0.0025 && b.angularVelocity.lengthSquared() < 1) {
          e.quiet = (e.quiet || 0) + 1;
          if (e.quiet > 27) { b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0); b.sleep(); e.quiet = 0; } // ~0.3 s
        } else e.quiet = 0;
      }
    });
    const z = TABLE.center.z, d = TABLE.depth;
    // A second bench to the left doubles the work surface.
    props.solid({ pos: [-1.27, (TABLE.top - 0.04) / 2, z], size: [0.96, TABLE.top - 0.04, d - 0.04], color: 0x2a303c, occluder: true });
    props.solid({ pos: [-1.27, TABLE.top - 0.02, z], size: [1.0, 0.04, d], color: COLORS.wood });
    props.label('Laboratorio libero', { pos: [0, TABLE.top + 0.002, z + d / 2 - 0.05], rot: [-Math.PI / 2, 0, 0], width: 0.3, height: 0.05, bg: 'rgba(14,18,28,0.8)' });
  }

  spawn(item) {
    if (this.count >= MAX_OBJECTS) {
      this.flash(`Limite di ${MAX_OBJECTS} oggetti: premi Svuota`);
      this.game.sfx.plateOff();
      return null;
    }
    const x = DROP_X[this.dropIndex++ % DROP_X.length];
    const pos = [x, TABLE.top + 0.3, TABLE.center.z - 0.08];
    const entry = item.spawn(this.game.props, pos);
    if (!entry) return null;
    entry.respawnFromFloor = false; // things left on the floor stay there
    this.game.props.respawn(entry); // lifts it above anything already at the drop point
    if (this.gravity === 'zero') entry.body.velocity.set(0, 0.05, 0);
    this.game.sfx.grab();
    this.draw();
    return entry;
  }

  clear() {
    this.game.grab.clear();
    this.game.props.clear();
    this.buildStatic();
    this.dropIndex = 0;
    this.flash('Banco svuotato');
    this.draw();
  }

  setGravity(id) {
    if (!GRAVITY_PRESETS.some(p => p.id === id)) return;
    this.gravity = id;
    this.applyGravity();
    this.draw();
  }

  applyGravity() {
    const preset = GRAVITY_PRESETS.find(p => p.id === this.gravity);
    this.game.physics.world.gravity.set(0, preset.g, 0);
    for (const e of this.game.props.dynamics) {
      e.body.wakeUp();
      // Give resting things a nudge so weightlessness is visible right away.
      if (preset.g === 0) e.body.velocity.y += 0.04 + 0.02 * Math.random();
    }
  }

  flash(text) {
    this.message = text;
    this.messageTime = 2.5;
    this.draw();
  }

  update(dt) {
    if (this.messageTime > 0) {
      this.messageTime -= dt;
      if (this.messageTime <= 0) { this.message = ''; this.draw(); }
    }
  }

  onSelect(r) {
    if (r.id === 'item') this.spawn(SANDBOX_ITEMS[r.data]);
    else if (r.id === 'gravity') { this.setGravity(r.data); this.game.sfx.click(); }
    else if (r.id === 'clear') { this.clear(); this.game.sfx.click(); }
    else if (r.id === 'menu') { this.game.sfx.click(); this.game.showMenu(); }
  }

  draw() {
    const b = this.board;
    const { ctx, W, H } = b;
    ctx.clearRect(0, 0, W, H);
    roundRect(ctx, 4, 4, W - 8, H - 8, 36);
    ctx.fillStyle = 'rgba(10, 13, 20, 0.95)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#38d6c9';
    ctx.stroke();

    const pad = 34;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 50px system-ui, sans-serif';
    ctx.fillText('Distributore', pad, pad - 6);
    const n = this.count;
    ctx.textAlign = 'right';
    ctx.fillStyle = n >= MAX_OBJECTS ? '#ff8a8a' : '#c9d2e3';
    ctx.font = '700 38px system-ui, sans-serif';
    ctx.fillText(`Oggetti: ${n} / ${MAX_OBJECTS}`, W - pad, pad);
    ctx.textAlign = 'left';
    if (this.message) {
      ctx.fillStyle = '#ffd28a';
      ctx.font = '700 32px system-ui, sans-serif';
      ctx.fillText(this.message, pad + 330, pad + 6);
    }

    const regions = [];
    const items = SANDBOX_ITEMS;
    const cols = 6;
    const rows = Math.max(1, Math.ceil(items.length / cols));
    const gap = 14;
    const top = pad + 66;
    const ctrlH = 86;
    const gridBottom = H - pad - ctrlH - 20;
    const cw = (W - pad * 2 - gap * (cols - 1)) / cols;
    const ch = (gridBottom - top - gap * (rows - 1)) / rows;
    const full = n >= MAX_OBJECTS;
    items.forEach((item, i) => {
      const x = pad + (i % cols) * (cw + gap);
      const y = top + Math.floor(i / cols) * (ch + gap);
      roundRect(ctx, x, y, cw, ch, 18);
      ctx.fillStyle = full ? '#1b1f28' : '#232c3e';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.stroke();
      const iconS = Math.min(ch * 0.42, cw * 0.4);
      drawIcon(ctx, item.icon, x + cw / 2, y + 12 + iconS / 2 + 4, iconS, hex(item.color ?? COLORS.grey));
      ctx.fillStyle = full ? '#6b7383' : '#ffffff';
      let fs = 27;
      ctx.font = `700 ${fs}px system-ui, sans-serif`;
      while (ctx.measureText(item.label).width > cw - 14 && fs > 16) { fs -= 1; ctx.font = `700 ${fs}px system-ui, sans-serif`; }
      ctx.textAlign = 'center';
      ctx.fillText(item.label, x + cw / 2, y + ch - fs - 14);
      ctx.textAlign = 'left';
      regions.push({ id: 'item', x, y, w: cw, h: ch, data: i, enabled: true, hoverColor: full ? 0x777777 : 0x38d6c9 });
    });

    // Controls row: gravity selector, clear, menu.
    const cy = H - pad - ctrlH;
    ctx.fillStyle = '#c9d2e3';
    ctx.font = '700 32px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('Gravità', pad, cy + ctrlH / 2);
    ctx.textBaseline = 'top';
    let x = pad + 150;
    const gw = 172;
    for (const p of GRAVITY_PRESETS) {
      const on = p.id === this.gravity;
      regions.push(drawChip(ctx, { id: 'gravity', data: p.id, x, y: cy, w: gw, h: ctrlH, label: p.label, color: on ? '#2f9a8f' : '#2b3446', font: 36, hoverColor: 0x38d6c9 }));
      if (on) { ctx.lineWidth = 5; ctx.strokeStyle = '#7ff0e4'; roundRect(ctx, x, cy, gw, ctrlH, ctrlH * 0.28); ctx.stroke(); }
      x += gw + 12;
    }
    const rest = W - pad - x - 12;
    regions.push(drawChip(ctx, { id: 'clear', x: x + 12, y: cy, w: rest * 0.52, h: ctrlH, label: 'Svuota', color: '#a8452f', font: 36, hoverColor: 0xff9f43 }));
    regions.push(drawChip(ctx, { id: 'menu', x: x + 24 + rest * 0.52, y: cy, w: rest * 0.48 - 12, h: ctrlH, label: 'Menu', color: '#3b4a6b', font: 36 }));

    b.setRegions(regions);
    b.commit();
  }
}

function drawIcon(ctx, icon, cx, cy, s, color) {
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = 3;
  if (icon === 'ball') {
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.45, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - s * 0.14, cy - s * 0.14, s * 0.11, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
  } else if (icon === 'plank') {
    roundRect(ctx, cx - s * 0.75, cy - s * 0.12, s * 1.5, s * 0.24, 4);
    ctx.fill(); ctx.stroke();
  } else if (icon === 'domino') {
    roundRect(ctx, cx - s * 0.16, cy - s * 0.48, s * 0.32, s * 0.96, 4);
    ctx.fill(); ctx.stroke();
  } else if (icon === 'cylinder') {
    ctx.fillRect(cx - s * 0.3, cy - s * 0.35, s * 0.6, s * 0.7);
    ctx.beginPath(); ctx.ellipse(cx, cy + s * 0.35, s * 0.3, s * 0.1, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx, cy - s * 0.35, s * 0.3, s * 0.1, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
  } else {
    // cube (default): simple isometric block
    const h = s * 0.42;
    ctx.beginPath();
    ctx.moveTo(cx, cy - h); ctx.lineTo(cx + h, cy - h / 2); ctx.lineTo(cx + h, cy + h / 2);
    ctx.lineTo(cx, cy + h); ctx.lineTo(cx - h, cy + h / 2); ctx.lineTo(cx - h, cy - h / 2); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - h); ctx.lineTo(cx + h, cy - h / 2); ctx.lineTo(cx, cy); ctx.lineTo(cx - h, cy - h / 2); ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy + h); ctx.stroke();
  }
}
