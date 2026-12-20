import * as THREE from 'three';
import { PAL, UI, font, roundedBox, roundedCylinder, starGeometry } from '../engine/toy.js';
import { roundRect, fillRich } from '../engine/ui.js';

// ============================================================================
//  The level console: a toy pedestal to the right of the bench with a slanted
//  control deck and five big candy buttons.
//
//  Draw calls: the whole body (foot, column, head, button collars) is baked
//  into the bench frame mesh (0 extra calls), the printed deck is one opaque
//  textured plane, and each button cap is one mesh (it moves and changes colour).
//  game.js owns the buttons and the (invisible) physics boxes.
// ============================================================================

/** Layout. x / z are next to TABLE in world.js (TABLE.width / 2 + 0.28, TABLE.center.z + 0.25). */
export const CONSOLE = {
  x: 1.03,
  z: -0.37,
  top: 0.95,           // height of the pedestal (physics box)
  w: 0.34, d: 0.26,    // footprint of the physics box
  tilt: [0.35, -0.5, 0], // the deck leans and turns towards the player
  slab: [0.36, 0.024, 0.32], // physics slab of the deck
  deck: [0.376, 0.34],  // printed surface (metres)
  radius: 0.03,        // button cap radius
  buttons: [
    // Rows are far enough apart that the front caps never hide the back captions.
    { id: 'prev', dx: -0.112, dz: -0.1, label: '◀ Prec.' },
    { id: 'reset', dx: 0, dz: -0.1, label: '↺ Reset' },
    { id: 'next', dx: 0.112, dz: -0.1, label: 'Succ. ▶' },
    { id: 'menu', dx: -0.062, dz: 0.066, label: 'Menu' },
    { id: 'hint', dx: 0.062, dz: 0.066, label: '? Aiuto' },
  ],
};

const _q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...CONSOLE.tilt));
const _origin = new THREE.Vector3(0, 0.024, 0).applyQuaternion(_q).add(new THREE.Vector3(CONSOLE.x, CONSOLE.top, CONSOLE.z));

/** Deck frame: local (x, y, z) on the slanted deck (y = out of the deck) → world position. */
export function deckPoint(x, y, z) {
  return new THREE.Vector3(x, y, z).applyQuaternion(_q).add(_origin);
}

/** Collar radius around a button cap. */
const collarR = (r) => r * 1.45;

/** Adds the console body to a baked GeoBuilder (see world.js). */
export function addConsoleBody(b) {
  const K = CONSOLE;
  // Foot and tapered column (round, so the turned head sits naturally on it).
  b.add(roundedCylinder(0.17, 0.05, 0.02, 20, 2), PAL.frameDark, [K.x, 0.025, K.z]);
  const prof = [[0.001, 0.04], [0.135, 0.04], [0.128, 0.12], [0.108, 0.5], [0.1, 0.84], [0.118, 0.9], [0.001, 0.9]].map(([r, y]) => new THREE.Vector2(r, y));
  b.add(new THREE.LatheGeometry(prof, 20), PAL.frame, [K.x, 0, K.z], null, null, { ao: (v) => (v.y > 0.8 ? 0.86 : v.y < 0.1 ? 0.9 : 1) });
  // Yellow band and a star badge facing the player.
  const band = new THREE.TorusGeometry(0.106, 0.014, 6, 20);
  band.rotateX(Math.PI / 2);
  b.add(band, PAL.bolt, [K.x, 0.62, K.z]);
  const star = starGeometry(0.05, 0.024);
  b.add(star, PAL.bolt, [K.x + Math.sin(K.tilt[1]) * 0.118, 0.4, K.z + Math.cos(K.tilt[1]) * 0.118], [0, K.tilt[1], 0], null, { flat: 0.5 });
  // Head: a chunky slab whose top face is the deck plane.
  const head = roundedBox(K.deck[0] + 0.044, 0.062, K.deck[1] + 0.044, 0.026, 3);
  const hp = deckPoint(0, -0.031, 0);
  b.add(head, PAL.frame, [hp.x, hp.y, hp.z], K.tilt);
  // White collars under the caps.
  for (const btn of K.buttons) {
    const p = deckPoint(btn.dx, 0.01, btn.dz);
    b.add(roundedCylinder(collarR(K.radius), 0.02, 0.008, 16, 2), PAL.white, [p.x, p.y, p.z], K.tilt);
  }
}

/**
 * The printed deck: cream paper with the button captions and a soft contact
 * shade around every collar. One opaque, alpha-tested plane.
 */
export function makeConsoleDeck() {
  const K = CONSOLE, [dw, dd] = K.deck;
  const ppm = 1500;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(dw * ppm);
  canvas.height = Math.round(dd * ppm);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const X = (x) => (x + dw / 2) * ppm, Y = (z) => (z + dd / 2) * ppm;
  roundRect(ctx, 0, 0, W, H, 0.022 * ppm);
  ctx.fillStyle = UI.paper;
  ctx.fill();
  roundRect(ctx, 7, 7, W - 14, H - 14, 0.022 * ppm - 7);
  ctx.lineWidth = 5;
  ctx.strokeStyle = UI.line;
  ctx.stroke();
  for (const btn of K.buttons) {
    const cx = X(btn.dx), cy = Y(btn.dz), r = collarR(K.radius) * ppm;
    // Contact shade around the collar.
    const g = ctx.createRadialGradient(cx, cy + r * 0.12, r * 0.9, cx, cy + r * 0.12, r * 1.4);
    g.addColorStop(0, 'rgba(150, 110, 60, 0.42)');
    g.addColorStop(1, 'rgba(150, 110, 60, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.12, r * 1.4, 0, Math.PI * 2);
    ctx.fill();
    // Caption
    const size = Math.round(0.0215 * ppm);
    ctx.font = font(600, size);
    ctx.fillStyle = UI.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    fillRich(ctx, btn.label, cx, cy + r + 0.026 * ppm, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(dw, dd), new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, toneMapped: false }));
  mesh.name = 'console-deck';
  mesh.quaternion.copy(_q).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)));
  mesh.position.copy(deckPoint(0, 0.0008, 0));
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}
