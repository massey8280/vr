/**
 * Tiny synthesized sound effects (no audio files needed).
 */
export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.lastImpact = 0;
    this.muted = false;
  }

  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
  }

  tone({ freq = 440, to = null, type = 'sine', dur = 0.12, vol = 0.3, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise({ dur = 0.06, vol = 0.2, freq = 1200 }) {
    if (!this.ctx || this.muted) return;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    src.connect(filter).connect(g).connect(this.master);
    src.start();
  }

  grab() { this.tone({ freq: 520, to: 700, dur: 0.07, vol: 0.12, type: 'triangle' }); }
  release() { this.tone({ freq: 600, to: 420, dur: 0.07, vol: 0.08, type: 'triangle' }); }
  click() { this.tone({ freq: 900, dur: 0.05, vol: 0.15, type: 'square' }); }
  plateOn() { this.tone({ freq: 440, to: 660, dur: 0.18, vol: 0.18, type: 'sine' }); }
  plateOff() { this.tone({ freq: 500, to: 300, dur: 0.18, vol: 0.12, type: 'sine' }); }
  goal() { this.tone({ freq: 784, dur: 0.2, vol: 0.2, type: 'triangle' }); }
  impact(speed) {
    const now = performance.now();
    if (now - this.lastImpact < 45 || speed < 0.6) return;
    this.lastImpact = now;
    this.noise({ dur: 0.05 + Math.min(speed, 6) * 0.01, vol: Math.min(0.35, speed * 0.06), freq: 500 + Math.random() * 900 });
  }
  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => this.tone({ freq: f, dur: 0.35, vol: 0.18, type: 'triangle', delay: i * 0.11 }));
  }
}
