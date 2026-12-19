import * as THREE from 'three';
import { Props, COLORS } from './props.js';
import { TABLE } from './world.js';
import { TextPanel } from '../engine/ui.js';
import { LEVELS } from './levels/index.js';

const SAVE_KEY = 'laboratorio-gravita-progress-v1';
const WIN_HOLD = 1.0; // seconds the goal must stay satisfied
const AUTO_ADVANCE = 4.0;

/**
 * Loads levels, runs their goal checks, drives the info panel and the
 * console buttons (reset / previous / next).
 */
export class Game {
  constructor({ scene, physics, grab, sfx }) {
    this.scene = scene;
    this.physics = physics;
    this.grab = grab;
    this.sfx = sfx;
    this.levels = LEVELS;
    this.index = 0;
    this.props = new Props({ scene, physics, grab, sfx });
    this.ui = new Props({ scene, physics, grab, sfx }); // persistent console, never cleared
    this.levelLogic = null;
    this.doneTime = 0;
    this.completed = false;
    this.completedAt = 0;
    this.elapsed = 0;
    this.time = 0;
    this.progress = this.loadProgress();
    this.autoAdvance = true;

    this.panel = new TextPanel({ width: 1.1, height: 0.5 });
    this.panel.mesh.position.set(0, 1.62, -1.32);
    this.panel.mesh.rotation.x = -0.12;
    scene.add(this.panel.mesh);

    this.buildConsole();
    this.confetti = new Confetti(scene);
  }

  buildConsole() {
    // A small angled console to the right of the workbench.
    const ui = this.ui;
    const cx = TABLE.width / 2 + 0.28, cz = TABLE.center.z + 0.25, topY = 0.95;
    ui.solid({ pos: [cx, topY / 2, cz], size: [0.34, topY, 0.26], color: 0x2a303c, occluder: true });
    const tilt = [0.35, -0.5, 0];
    const panel = ui.solid({ pos: [cx, topY + 0.012, cz], rot: tilt, size: [0.36, 0.024, 0.28], color: 0x1d222c });
    const mkPos = (dx, dz) => {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...tilt));
      return new THREE.Vector3(dx, 0.024, dz).applyQuaternion(q).add(new THREE.Vector3(cx, topY + 0.012 - 0.012, cz));
    };
    this.btnPrev = ui.button({ pos: mkPos(-0.11, -0.04), rot: tilt, label: '◀ Prec.', color: COLORS.blue, radius: 0.03, labelWidth: 0.1, onPress: () => this.prev() });
    this.btnReset = ui.button({ pos: mkPos(0, -0.04), rot: tilt, label: '↺ Reset', color: COLORS.orange, radius: 0.03, labelWidth: 0.1, onPress: () => this.reset() });
    this.btnNext = ui.button({ pos: mkPos(0.11, -0.04), rot: tilt, label: 'Succ. ▶', color: COLORS.green, radius: 0.03, labelWidth: 0.1, onPress: () => this.next() });
    void panel;
  }

  loadProgress() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) return Object.assign({ unlocked: 0, best: {} }, JSON.parse(raw));
    } catch (e) { /* ignore */ }
    return { unlocked: 0, best: {} };
  }

  saveProgress() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.progress)); } catch (e) { /* ignore */ }
  }

  load(index) {
    index = THREE.MathUtils.clamp(index, 0, this.levels.length - 1);
    this.grab.clear();
    this.props.clear();
    this.index = index;
    this.doneTime = 0;
    this.completed = false;
    this.elapsed = 0;
    const def = this.levels[index];
    this.def = def;
    this.levelLogic = def.setup({ props: this.props, TABLE, COLORS, THREE, game: this }) || {};
    this.lastCheck = { done: false, status: '' };
    this.updatePanel(true);
    return this.levelLogic;
  }

  reset() { this.load(this.index); }
  next() {
    if (this.index + 1 >= this.levels.length) return;
    if (this.index + 1 > this.progress.unlocked) { this.sfx.plateOff(); return; }
    this.load(this.index + 1);
  }
  prev() { if (this.index > 0) this.load(this.index - 1); }

  updatePanel() {
    const def = this.def;
    const n = this.index + 1, total = this.levels.length;
    if (this.completed) {
      const last = this.index + 1 >= this.levels.length;
      const best = this.progress.best[def.id];
      this.panel.draw({
        subtitle: `Esperimento ${n} di ${total}`,
        title: last ? 'Laboratorio completato!' : 'Esperimento riuscito!',
        body: last
          ? 'Hai risolto tutti gli esperimenti. Premi ◀ per rigiocare quelli che preferisci.'
          : `Tempo: ${formatTime(this.completedTime)}${best ? `  ·  record: ${formatTime(best)}` : ''}\nIl prossimo esperimento inizia tra poco…`,
        status: last ? '★ ★ ★' : 'Premi ▶ per continuare subito',
        accent: '#7fe3a8',
      });
      return;
    }
    const st = this.lastCheck || {};
    this.panel.draw({
      subtitle: `Esperimento ${n} di ${total}`,
      title: def.title,
      body: def.hint,
      status: st.status || '',
      statusColor: st.done ? '#7fe3a8' : '#ffd28a',
    });
  }

  /** Called every frame. */
  update(dt, manips, clickRay) {
    this.time += dt;
    this.updateButtons(manips, clickRay);
    this.props.update(dt);
    this.ui.update(dt);
    this.props.respawnLost(dt);
    if (this.levelLogic && this.levelLogic.update) this.levelLogic.update(dt);
    this.confetti.update(dt);
    this.btnNext.setColor(this.index + 1 < this.levels.length && this.index + 1 <= this.progress.unlocked ? COLORS.green : 0x555b66);
    this.btnPrev.setColor(this.index > 0 ? COLORS.blue : 0x555b66);

    if (!this.completed) {
      this.elapsed += dt;
      const res = (this.levelLogic.check && this.levelLogic.check()) || { done: false, status: '' };
      this.lastCheck = res;
      if (res.done) {
        this.doneTime += dt;
        if (this.doneTime >= (this.def.holdTime ?? WIN_HOLD)) this.complete();
      } else this.doneTime = 0;
    } else if (this.autoAdvance && this.time - this.completedAt > AUTO_ADVANCE && this.index + 1 < this.levels.length && !this.autoAdvanced) {
      this.autoAdvanced = true;
      this.next();
    }
    this.updatePanel();
  }

  complete() {
    this.completed = true;
    this.autoAdvanced = false;
    this.completedAt = this.time;
    this.completedTime = this.elapsed;
    const id = this.def.id;
    const prevBest = this.progress.best[id];
    if (!prevBest || this.elapsed < prevBest) this.progress.best[id] = Math.round(this.elapsed * 10) / 10;
    this.progress.unlocked = Math.max(this.progress.unlocked, Math.min(this.index + 1, this.levels.length - 1));
    this.saveProgress();
    this.sfx.win();
    this.confetti.burst(new THREE.Vector3(0, 1.2, -0.7));
  }

  /** Physical buttons: pressed by fingertip/controller tip, or by a desktop click ray. */
  updateButtons(manips, clickRay) {
    const all = [...this.ui.buttons, ...this.props.buttons];
    const tmp = new THREE.Vector3();
    for (const btn of all) {
      let touching = false;
      btn.group.updateMatrixWorld();
      for (const m of manips) {
        if (!m.active || m.tracked === false || m.mode === 'mouse' || m.held) continue;
        tmp.copy(m.tip);
        btn.group.worldToLocal(tmp);
        const r = Math.hypot(tmp.x, tmp.z);
        const inside = r < btn.radius + m.tipRadius && tmp.y < 0.05 + m.tipRadius;
        // Start a press only near the cap; once pressed, stay latched however deep
        // the finger goes (fingers pass through geometry) until it leaves the column.
        if (inside && (btn.pressed ? tmp.y > -0.3 : tmp.y > -0.01)) touching = true;
      }
      if (touching && !btn.pressed) btn.press();
      btn.pressed = touching;
      btn.cap.position.y = touching ? 0.022 : 0.032;
    }
    if (clickRay) {
      const ray = new THREE.Raycaster(clickRay.origin, clickRay.direction, 0, 5);
      const caps = all.map(b => b.cap);
      const hit = ray.intersectObjects(caps, false)[0];
      if (hit) {
        const btn = all.find(b => b.cap === hit.object);
        if (btn) { btn.press(); btn.cap.position.y = 0.022; clickRay.consumed = true; }
      }
    }
  }
}

function formatTime(s) {
  if (s == null) return '–';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return m ? `${m}:${String(sec).padStart(2, '0')}` : `${s.toFixed(1)} s`;
}

class Confetti {
  constructor(scene) {
    const N = 160;
    this.N = N;
    this.pos = new Float32Array(N * 3);
    this.vel = new Float32Array(N * 3);
    this.col = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.018, vertexColors: true }));
    this.points.visible = false;
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.life = 0;
  }

  burst(origin) {
    const palette = [0xff9f43, 0x4aa3ff, 0x4cd47a, 0xff5d5d, 0xa77bff, 0xffd84a].map(c => new THREE.Color(c));
    for (let i = 0; i < this.N; i++) {
      this.pos[i * 3] = origin.x; this.pos[i * 3 + 1] = origin.y; this.pos[i * 3 + 2] = origin.z;
      const a = (i / this.N) * Math.PI * 2 * 7.3, up = 1.5 + ((i * 37) % 17) / 8, out = 0.6 + ((i * 13) % 11) / 10;
      this.vel[i * 3] = Math.cos(a) * out; this.vel[i * 3 + 1] = up; this.vel[i * 3 + 2] = Math.sin(a) * out;
      const c = palette[i % palette.length];
      this.col[i * 3] = c.r; this.col[i * 3 + 1] = c.g; this.col[i * 3 + 2] = c.b;
    }
    this.points.geometry.attributes.color.needsUpdate = true;
    this.life = 2.2;
    this.points.visible = true;
  }

  update(dt) {
    if (this.life <= 0) return;
    this.life -= dt;
    for (let i = 0; i < this.N; i++) {
      this.vel[i * 3 + 1] -= 3.5 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    if (this.life <= 0) this.points.visible = false;
  }
}
