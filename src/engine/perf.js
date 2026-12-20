import * as THREE from 'three';

/**
 * Small in-world performance readout (enabled with ?stats in the URL).
 * Shows fps, frame time, CPU time of physics and render submission, draw calls
 * and triangles. The canvas is redrawn twice a second only.
 */
export class PerfOverlay {
  constructor(renderer, { width = 0.36, height = 0.16, ppm = 1400 } = {}) {
    this.renderer = renderer;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * ppm);
    this.canvas.height = Math.round(height * ppm);
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false, depthTest: false, depthWrite: false }),
    );
    this.mesh.renderOrder = 20;
    this.mesh.name = 'perf-overlay';
    this.reset();
    this.elapsed = 0;
    this.extra = '';
    this.draw('…');
  }

  reset() {
    this.frames = 0;
    this.frameSum = 0;
    this.frameMax = 0;
    this.physSum = 0;
    this.renderSum = 0;
    this.steps = 0;
  }

  /** Call once per frame with the frame delta (s) and measured CPU times (ms). */
  update(dt, physicsMs, renderMs, steps) {
    this.frames++;
    this.frameSum += dt;
    if (dt > this.frameMax) this.frameMax = dt;
    this.physSum += physicsMs;
    this.renderSum += renderMs;
    this.steps += steps;
    this.elapsed += dt;
    if (this.elapsed < 0.5) return;
    const n = this.frames || 1;
    const info = this.renderer.info.render;
    const fps = n / this.frameSum;
    const xr = this.renderer.xr;
    const session = xr.isPresenting ? xr.getSession() : null;
    const target = session && session.frameRate ? ` / ${Math.round(session.frameRate)} Hz` : '';
    this.draw(
      `${fps.toFixed(0)} fps${target} · max ${(this.frameMax * 1000).toFixed(0)} ms`,
      `fisica ${(this.physSum / n).toFixed(2)} ms · ${(this.steps / n).toFixed(2)} passi`,
      `render ${(this.renderSum / n).toFixed(2)} ms (CPU)`,
      `draw call ${info.calls} · triangoli ${info.triangles}${this.extra}`,
      fps / ((session && session.frameRate) || 60),
    );
    this.elapsed = 0;
    this.reset();
  }

  draw(l1, l2 = '', l3 = '', l4 = '', ratio = 1) {
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(8, 10, 16, 0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'top';
    ctx.fillStyle = ratio >= 0.95 ? '#7fe3a8' : ratio >= 0.8 ? '#ffd28a' : '#ff7b7b';
    ctx.font = '700 36px ui-monospace, monospace';
    ctx.fillText(l1, 16, 14, W - 32);
    ctx.fillStyle = '#dfe6f2';
    ctx.font = '500 28px ui-monospace, monospace';
    ctx.fillText(l2, 16, 72, W - 32);
    ctx.fillText(l3, 16, 120, W - 32);
    ctx.fillText(l4, 16, 168, W - 32);
    this.texture.needsUpdate = true;
  }
}
