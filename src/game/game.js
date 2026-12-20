import * as THREE from 'three';
import { Props, COLORS } from './props.js';
import { TABLE } from './world.js';
import { LEVELS } from './levels/index.js';
import { RayUI, formatTime } from './rayui.js';
import { InfoPanel } from './infopanel.js';
import { LevelMenu } from './menu.js';
import { Sandbox, GRAVITY_PRESETS } from './sandbox.js';
import { CONSOLE, deckPoint, makeConsoleDeck } from './console.js';
import { PAL, UI } from '../engine/toy.js';

/** Cap colour of a console button that does nothing right now. */
const BTN_OFF = 0xd9dbe6;

const SAVE_KEY = 'laboratorio-gravita-progress-v1';
const WIN_HOLD = 1.0; // seconds the goal must stay satisfied
const AUTO_ADVANCE = 8.0; // seconds on the results screen before the next level
const HINT_AUTO = 60; // seconds before the first hint shows up by itself
const DEFAULT_STARS = [60, 180]; // [3 stars if <=, 2 stars if <=] seconds

// Stronger hints for levels that don't define def.hint2 themselves.
const FALLBACK_HINT2 = {
  'primo-contatto': 'Avvicina la mano al cubo finché si illumina, stringi e portalo sopra la piastra verde. Lascialo andare quando è appoggiato.',
  'canestro': 'Fai un movimento ampio dal basso verso l\'alto e lascia la presa a metà gesto: la palla deve fare un arco alto sopra il vetro.',
  'combinazione': 'La tentazione è 6 = 5 + 1, ma poi il 3 non si fa più. Prova 3 = 1 + 2, 5 = 5 e 6 = 4 + 2.',
  'torre': 'Pezzi grandi e stabili alla base, quelli alti in cima. Appoggiali piano e ben centrati: una torre storta crolla.',
  'bilancia': 'A sinistra: 5 kg × tacca 2 = 10. A destra la somma di (kg × numero della tacca) deve fare esattamente 10.',
  'ponte': 'Usa il blocco arancione come pilone in mezzo al vuoto e appoggia le assi dalla partenza al blocco e dal blocco all\'arrivo. Poi premi «Via!».',
  'rampa': 'Un\'asse dallo scivolo al pilastro a gradini, un\'altra dal pilastro al bordo del cesto. Poi premi «Apri cancello».',
  'catapulta': 'Solleva il peso da 3 kg mezzo metro sopra il vassoio giallo e lascialo cadere: il colpo lancia la palla.',
};

/**
 * Game flow: lobby menu, levels (goal checks, hints, results with stars) and
 * the sandbox. Also owns the info panel and the console buttons.
 */
export class Game {
  constructor({ scene, physics, grab, sfx }) {
    this.scene = scene;
    this.physics = physics;
    this.grab = grab;
    this.sfx = sfx;
    this.levels = LEVELS;
    this.index = 0;
    this.mode = 'level'; // 'level' | 'menu' | 'sandbox'
    this.props = new Props({ scene, physics, grab, sfx });
    this.ui = new Props({ scene, physics, grab, sfx }); // persistent console, never cleared
    this.levelLogic = null;
    this.def = null;
    this.doneTime = 0;
    this.completed = false;
    this.completedAt = 0;
    this.elapsed = 0;
    this.time = 0;
    this.hintLevel = 0;
    this.notice = '';
    this.noticeTime = 0;
    this.progress = this.loadProgress();
    this.autoAdvance = true;
    this.defaultGravity = physics.world.gravity.clone();
    this.lastCheck = { done: false, status: '' };
    this.panelKey = '';

    this.rayui = new RayUI(scene, grab);

    // Info panel: ~1 m away, front-left, a little above the bench, facing the player.
    this.panel = new InfoPanel();
    this.panel.mesh.position.set(-0.86, 1.3, -0.68);
    this.panel.mesh.lookAt(0, 1.5, 0.05);
    this.panel.onSelect = (r) => this.onPanelChip(r.id);
    scene.add(this.panel.mesh);
    this.rayui.add(this.panel);

    // Lobby board behind the bench.
    this.menu = new LevelMenu();
    this.menu.mesh.position.set(0, 1.4, -1.2);
    this.menu.mesh.lookAt(0, 1.5, 0.1);
    this.menu.visible = false;
    this.menu.onSelect = (r) => this.onMenuSelect(r);
    scene.add(this.menu.mesh);
    this.rayui.add(this.menu);

    this.sandbox = new Sandbox(this);

    this.buildConsole();
    this.confetti = new Confetti(scene);
    this._tmp = new THREE.Vector3();
    this._ray = new THREE.Raycaster();
    this._hits = [];
  }

  buildConsole() {
    // The pedestal to the right of the workbench. Its body is baked into the bench
    // mesh (world.js / console.js); here: physics, the printed deck and the caps.
    const ui = this.ui, K = CONSOLE;
    ui.solid({ pos: [K.x, K.top / 2, K.z], size: [K.w, K.top, K.d], occluder: true, visible: false });
    ui.solid({ pos: [K.x, K.top + 0.012, K.z], rot: K.tilt, size: K.slab, visible: false });
    ui.decor(makeConsoleDeck());
    const handlers = { prev: () => this.prev(), reset: () => this.reset(), next: () => this.next(), menu: () => this.showMenu(), hint: () => this.showHint() };
    const colors = { prev: COLORS.blue, reset: COLORS.orange, next: COLORS.green, menu: COLORS.purple, hint: COLORS.yellow };
    const btn = {};
    for (const b of K.buttons) {
      btn[b.id] = ui.button({ pos: deckPoint(b.dx, 0, b.dz), rot: K.tilt, color: colors[b.id], radius: K.radius, base: false, onPress: handlers[b.id] });
    }
    this.btnPrev = btn.prev; this.btnReset = btn.reset; this.btnNext = btn.next; this.btnMenu = btn.menu; this.btnHint = btn.hint;
    this.btnColors = new Map();
  }

  // ---------- Save data ----------

  loadProgress() {
    const fresh = { unlocked: 0, best: {}, stars: {} };
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const p = Object.assign(fresh, JSON.parse(raw));
        if (!p.best || typeof p.best !== 'object') p.best = {};
        if (!p.stars || typeof p.stars !== 'object') p.stars = {};
        // The unlock index depends on level order: rebuild it from completed level ids
        // so saves stay valid when levels are added or reordered.
        p.unlocked = 0;
        LEVELS.forEach((d, i) => { if (p.best[d.id] != null) p.unlocked = Math.max(p.unlocked, Math.min(i + 1, LEVELS.length - 1)); });
        return p;
      }
    } catch (e) { /* ignore */ }
    return fresh;
  }

  saveProgress() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.progress)); } catch (e) { /* ignore */ }
  }

  /** 1-3 stars for a completion time; def.stars = [t3, t2] seconds. */
  rating(def, t) {
    if (t == null) return 0;
    const [t3, t2] = Array.isArray(def.stars) ? def.stars : DEFAULT_STARS;
    return t <= t3 ? 3 : t <= t2 ? 2 : 1;
  }

  levelInfo(i) {
    const def = this.levels[i];
    const best = this.progress.best[def.id];
    const done = best != null;
    return {
      best,
      done,
      locked: !done && i > this.progress.unlocked,
      stars: done ? Math.max(this.progress.stars[def.id] || 0, this.rating(def, best)) : 0,
    };
  }

  totalStars() {
    let n = 0;
    for (let i = 0; i < this.levels.length; i++) n += this.levelInfo(i).stars;
    return n;
  }

  // ---------- Modes ----------

  teardown() {
    this.sandbox.exit();
    this.grab.clear();
    this.props.clear();
    const g = this.defaultGravity;
    this.physics.world.gravity.set(g.x, g.y, g.z);
    this.levelLogic = null;
    this.completed = false;
    this.doneTime = 0;
    this.elapsed = 0;
  }

  load(index) {
    index = THREE.MathUtils.clamp(index, 0, this.levels.length - 1);
    this.teardown();
    this.mode = 'level';
    this.menu.visible = false;
    this.panel.visible = true;
    this.index = index;
    this.hintLevel = 0;
    this.notice = '';
    const def = this.levels[index];
    this.def = def;
    this.levelLogic = def.setup({ props: this.props, TABLE, COLORS, THREE, game: this }) || {};
    this.lastCheck = { done: false, status: '' };
    this.updatePanel(true);
    return this.levelLogic;
  }

  /** Show the lobby board with a card per level and the sandbox. */
  showMenu() {
    this.teardown();
    this.mode = 'menu';
    this.panel.visible = false;
    this.menu.draw(this.levels, (i) => this.levelInfo(i), this.totalStars());
    this.menu.visible = true;
    this.lastCheck = { done: false, status: '' };
  }

  startSandbox() {
    this.teardown();
    this.mode = 'sandbox';
    this.menu.visible = false;
    this.panel.visible = true;
    this.sandbox.enter();
    this.lastCheck = { done: false, status: '' };
    this.updatePanel(true);
  }

  onMenuSelect(r) {
    if (r.id === 'sandbox') { this.sfx.click(); this.startSandbox(); return; }
    if (r.id === 'level') {
      if (this.levelInfo(r.data).locked) { this.sfx.plateOff(); return; }
      this.sfx.click();
      this.load(r.data);
    }
  }

  onPanelChip(id) {
    this.sfx.click();
    if (id === 'hint') this.showHint();
    else if (id === 'menu') this.showMenu();
    else if (id === 'next') this.next();
    else if (id === 'retry') this.reset();
    else if (id === 'clear') this.sandbox.clear();
    else if (id === 'sandbox') this.startSandbox();
  }

  reset() {
    if (this.mode === 'level') this.load(this.index);
    else if (this.mode === 'sandbox') this.sandbox.clear();
  }

  next() {
    if (this.mode !== 'level') return;
    if (this.index + 1 >= this.levels.length) return;
    if (this.index + 1 > this.progress.unlocked) { this.sfx.plateOff(); return; }
    this.load(this.index + 1);
  }

  prev() { if (this.mode === 'level' && this.index > 0) this.load(this.index - 1); }

  // ---------- Hints ----------

  /** Goal line and the list of progressively stronger hints for a level. */
  hintsFor(def) {
    const strong = def.hint2 || FALLBACK_HINT2[def.id];
    if (def.goal) return { goal: def.goal, hints: [def.hint, strong].filter(Boolean) };
    return { goal: def.hint || '', hints: strong ? [strong] : [] };
  }

  showHint() {
    if (this.mode !== 'level' || this.completed) return;
    const { hints } = this.hintsFor(this.def);
    if (this.hintLevel < hints.length) this.hintLevel++;
    else this.flashNotice('Nessun altro suggerimento per questo esperimento');
  }

  flashNotice(text) {
    this.notice = text;
    this.noticeTime = 3;
  }

  // ---------- Info panel ----------

  updatePanel(force = false) {
    if (this.mode === 'menu') return;
    const def = this.def;
    const st = this.lastCheck || {};
    const countdown = this.completed && this.autoAdvance && !this.autoAdvanced && this.index + 1 < this.levels.length
      ? Math.max(0, Math.ceil(AUTO_ADVANCE - (this.time - this.completedAt))) : -1;
    const key = this.mode === 'sandbox'
      ? `s|${this.sandbox.gravity}`
      : `l|${this.index}|${this.completed}|${st.status}|${st.done}|${this.hintLevel}|${countdown}|${this.notice}`;
    if (!force && key === this.panelKey) return;
    this.panelKey = key;

    if (this.mode === 'sandbox') {
      const g = GRAVITY_PRESETS.find(p => p.id === this.sandbox.gravity);
      this.panel.draw({
        subtitle: 'Modalità libera',
        title: 'Laboratorio libero',
        body: 'Crea oggetti dal distributore dietro al banco, poi afferrali, impilali e lanciali. Prova a cambiare la gravità!',
        status: `Gravità: ${g.label} (${g.note})`,
        statusColor: UI.teal,
        accent: UI.teal,
        chips: [
          { id: 'clear', label: 'Svuota', color: UI.red },
          { id: 'menu', label: 'Menu', color: UI.blue },
        ],
      });
      return;
    }

    const n = this.index + 1, total = this.levels.length;
    if (this.completed) {
      const last = this.index + 1 >= total;
      const best = this.progress.best[def.id];
      const stars = this.completedStars;
      const [t3, t2] = Array.isArray(def.stars) ? def.stars : DEFAULT_STARS;
      const starsNote = stars >= 3 ? 'Perfetto!' : `${stars + 1} stelle sotto ${formatTime(stars === 2 ? t3 : t2)}`;
      let body = `Tempo: ${formatTime(this.completedTime)}`;
      if (this.newRecord && this.prevBest != null) body += '  ·  Nuovo record!';
      else if (best != null && !this.newRecord) body += `  ·  Record: ${formatTime(best)}`;
      if (last) body += '\nHai risolto tutti gli esperimenti!';
      this.panel.draw({
        subtitle: `Esperimento ${n} di ${total}`,
        title: last ? 'Laboratorio completato!' : 'Esperimento riuscito!',
        stars,
        starsNote,
        body,
        status: countdown >= 0 ? `Prossimo esperimento tra ${countdown} s…` : '',
        statusColor: UI.blue,
        accent: UI.green,
        chips: last
          ? [{ id: 'retry', label: '↺ Rigioca', color: UI.orange }, { id: 'menu', label: 'Menu', color: UI.blue }, { id: 'sandbox', label: 'Lab. libero', color: UI.teal }]
          : [{ id: 'retry', label: '↺ Rigioca', color: UI.orange }, { id: 'menu', label: 'Menu', color: UI.blue }, { id: 'next', label: 'Avanti ▶', color: UI.green }],
      });
      return;
    }
    const { goal, hints } = this.hintsFor(def);
    const hint = this.hintLevel > 0 ? hints[this.hintLevel - 1] : null;
    const more = this.hintLevel < hints.length;
    this.panel.draw({
      subtitle: `Esperimento ${n} di ${total}`,
      title: def.title,
      body: goal,
      status: this.notice || st.status || '',
      statusColor: this.notice ? UI.blue : st.done ? UI.green : UI.orange,
      hint,
      hintTitle: this.hintLevel > 1 ? 'Suggerimento in più' : 'Suggerimento',
      chips: [
        { id: 'hint', label: this.hintLevel === 0 ? 'Suggerimento' : 'Altro aiuto', color: UI.yellow, enabled: more },
        { id: 'menu', label: 'Menu', color: UI.blue },
      ],
    });
  }

  // ---------- Frame update ----------

  /** Called every frame (before GrabSystem.update). */
  update(dt, manips, clickRay, paused = false) {
    this.time += dt;
    // Pointing UI first: it may consume trigger/pinch presses and the desktop click.
    this.rayui.update(manips, clickRay);
    this.updateButtons(manips, clickRay);
    this.props.update(dt);
    this.ui.update(dt);
    this.props.respawnLost(dt);
    if (this.levelLogic && this.levelLogic.update) this.levelLogic.update(dt);
    this.confetti.update(dt);
    if (this.noticeTime > 0) { this.noticeTime -= dt; if (this.noticeTime <= 0) this.notice = ''; }

    const inLevel = this.mode === 'level';
    this.setBtnColor(this.btnNext, inLevel && this.index + 1 < this.levels.length && this.index + 1 <= this.progress.unlocked ? COLORS.green : BTN_OFF);
    this.setBtnColor(this.btnPrev, inLevel && this.index > 0 ? COLORS.blue : BTN_OFF);
    this.setBtnColor(this.btnHint, inLevel && !this.completed ? COLORS.yellow : BTN_OFF);
    this.setBtnColor(this.btnReset, this.mode === 'menu' ? BTN_OFF : COLORS.orange);

    if (this.mode === 'sandbox') this.sandbox.update(dt);
    if (inLevel && this.def) {
      if (paused) {
        if (this.completed) this.completedAt += dt; // freeze the auto-advance countdown
      } else if (!this.completed) {
        this.elapsed += dt;
        const res = (this.levelLogic.check && this.levelLogic.check()) || { done: false, status: '' };
        this.lastCheck = res;
        if (res.done) {
          this.doneTime += dt;
          if (this.doneTime >= (this.def.holdTime ?? WIN_HOLD)) this.complete();
        } else this.doneTime = 0;
        if (this.hintLevel === 0 && this.elapsed > HINT_AUTO && this.hintsFor(this.def).hints.length) this.hintLevel = 1;
      } else if (this.autoAdvance && this.time - this.completedAt > AUTO_ADVANCE && this.index + 1 < this.levels.length && !this.autoAdvanced) {
        this.autoAdvanced = true;
        this.next();
      }
    }
    this.updatePanel();
  }

  setBtnColor(btn, c) {
    if (this.btnColors.get(btn) === c) return;
    this.btnColors.set(btn, c);
    btn.setColor(c, c !== BTN_OFF);
  }

  complete() {
    this.completed = true;
    this.autoAdvanced = false;
    this.completedAt = this.time;
    const t = Math.round(this.elapsed * 10) / 10;
    this.completedTime = t;
    const def = this.def, id = def.id;
    const prevBest = this.progress.best[id];
    this.prevBest = prevBest;
    this.newRecord = prevBest == null || t < prevBest;
    if (this.newRecord) this.progress.best[id] = t;
    this.completedStars = this.rating(def, t);
    this.progress.stars[id] = Math.max(this.progress.stars[id] || 0, this.completedStars);
    this.progress.unlocked = Math.max(this.progress.unlocked, Math.min(this.index + 1, this.levels.length - 1));
    this.saveProgress();
    this.sfx.win();
    this.confetti.burst(new THREE.Vector3(0, 1.2, -0.7));
  }

  /**
   * Physical console/level buttons: pressed by fingertip/controller tip, by a
   * desktop click ray, or (console only) by pointing a controller/hand ray at
   * them and pulling the trigger / pinching.
   */
  updateButtons(manips, clickRay) {
    const lists = [this.ui.buttons, this.props.buttons];
    const tmp = this._tmp;
    for (let li = 0; li < 2; li++) {
      const list = lists[li];
      for (let bi = 0; bi < list.length; bi++) {
        const btn = list[bi];
        let touching = false;
        btn.group.updateMatrixWorld();
        for (let mi = 0; mi < manips.length; mi++) {
          const m = manips[mi];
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
    }

    // Ray + trigger on console buttons (XR).
    for (let mi = 0; mi < manips.length; mi++) {
      const m = manips[mi];
      if (!m.grabStarted || m.mode === 'mouse' || !m.active || m.tracked === false || m.held || !m.rayValid) continue;
      if (m.mode === 'hand' && m.allowDistant === false) continue; // fist grab isn't a pointing press
      const hit = this.raycastCaps(this.ui.buttons, m.rayOrigin, m.rayDirection, 3);
      if (!hit) continue;
      const cand = this.grab.findCandidate(m);
      if (cand && (!cand.distant || cand.distance < hit.distance)) continue;
      m.grabStarted = false;
      hit.btn.press();
      hit.btn.cap.position.y = 0.022;
      m.pulse(0.4, 25);
    }

    if (clickRay && !clickRay.consumed) {
      let hit = this.raycastCaps(this.ui.buttons, clickRay.origin, clickRay.direction, 5);
      const hit2 = this.raycastCaps(this.props.buttons, clickRay.origin, clickRay.direction, 5);
      if (!hit || (hit2 && hit2.distance < hit.distance)) hit = hit2;
      if (hit) { hit.btn.press(); hit.btn.cap.position.y = 0.022; clickRay.consumed = true; }
    }
  }

  raycastCaps(list, origin, direction, far) {
    if (!list.length) return null;
    const ray = this._ray;
    ray.set(origin, direction);
    ray.far = far;
    let best = null;
    for (let i = 0; i < list.length; i++) {
      const btn = list[i];
      this._hits.length = 0;
      ray.intersectObject(btn.cap, false, this._hits);
      const h = this._hits[0];
      if (h && (!best || h.distance < best.distance)) best = { btn, distance: h.distance };
    }
    return best;
  }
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
    const palette = [PAL.orange, PAL.blue, PAL.green, PAL.red, PAL.purple, PAL.yellow, PAL.pink, PAL.teal].map(c => new THREE.Color(c));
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
