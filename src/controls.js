// Eingabe: Tastatur (mit weicher Ruderansteuerung) und Gamepad
import { clamp, approach } from './util.js';

const ACTIONS = {
  g: 'gear', v: 'flapsDown', c: 'flapsUp', x: 'spoiler', p: 'parkBrake', n: 'ab', h: 'ap', j: 'athr', i: 'engines',
  l: 'lights', k: 'camera', u: 'hud', o: 'instr', y: 'panel', m: 'map', 0: 'mute', escape: 'menu', enter: 'restart',
  1: 'ac1', 2: 'ac2', 3: 'ac3', 4: 'ac4',
};
const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown', 'Home', 'End', 'Tab']);

export class Controls {
  constructor() {
    this.keys = new Set();
    this.handlers = [];
    this.enabled = true;
    this.gpPrev = [];
    this.gpActive = false;
    this.inp = { pitch: 0, roll: 0, yaw: 0 };
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (PREVENT.has(e.code)) e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
      if (!e.repeat) {
        let act = ACTIONS[k];
        if (k === 'x' && e.shiftKey) act = 'spoilerArm';
        if (act) this.handlers.forEach((h) => h(act, e));
      }
      this.keys.add(k); this.keys.add(e.code);
      this.shift = e.shiftKey;
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
      this.keys.delete(k); this.keys.delete(e.code);
      // Shift-Varianten (z. B. "R" statt "r") ebenfalls lösen
      this.keys.delete(e.key); this.keys.delete(e.key.toUpperCase());
      this.shift = e.shiftKey;
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  on(fn) { this.handlers.push(fn); }
  down(...ks) { return ks.some((k) => this.keys.has(k)); }

  update(dt, ac) {
    if (!ac) return;
    const c = ac.ctl;
    const fine = this.shift ? 0.4 : 1;
    let tp = 0, tr = 0, ty = 0;
    if (this.enabled) {
      if (this.down('w', 'ArrowUp')) tp -= 1;
      if (this.down('s', 'ArrowDown')) tp += 1;
      if (this.down('a', 'ArrowLeft')) tr -= 1;
      if (this.down('d', 'ArrowRight')) tr += 1;
      if (this.down('q')) ty -= 1;
      if (this.down('e')) ty += 1;
    }
    const I = this.inp;
    const rate = (cur, tgt, up, back) => approach(cur, tgt * fine, (Math.abs(tgt) > 0 && Math.sign(tgt) === Math.sign(cur || tgt)) ? up : back, dt);
    I.pitch = rate(I.pitch, tp, 1.5, 3.5);
    I.roll = rate(I.roll, tr, 2.4, 4.0);
    I.yaw = rate(I.yaw, ty, 2.0, 3.5);
    let pitch = I.pitch, roll = I.roll, yaw = I.yaw;
    // Gamepad
    const gp = this.readGamepad();
    if (gp) {
      const dz = (v) => (Math.abs(v) < 0.08 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.08) / 0.92) ** 1.6);
      const gpP = dz(gp.axes[1] || 0), gpR = dz(gp.axes[0] || 0), gpY = dz(gp.axes[2] || 0);
      if (gpP || gpR || gpY) this.gpActive = true;
      if (this.gpActive && !tp && !tr && !ty) { pitch = gpP; roll = gpR; yaw = gpY; }
    }
    c.pitch = clamp(pitch, -1, 1); c.roll = clamp(roll, -1, 1); c.yaw = clamp(yaw, -1, 1);
    // Schub / Kollektiv
    let thr = 0;
    if (this.enabled) {
      if (this.down('r', 'PageUp', '+')) thr += 1;
      if (this.down('f', 'PageDown', '-')) thr -= 1;
    }
    if (gp) thr += ((gp.buttons[7]?.value || 0) - (gp.buttons[6]?.value || 0));
    if (ac.isHeli) {
      ac.collective = clamp(ac.collective + thr * 0.32 * dt * fine, 0, 1);
    } else if (thr) {
      if (ac.ap.athr && Math.abs(thr) > 0.3) ac.athrToggle();
      const lo = ac.wow && ac.spec.reverse ? -1 : 0;
      let v = ac.ctl.thr + thr * 0.5 * dt * fine;
      // Leerlauf-Raste vor dem Umkehrschub
      if (ac.ctl.thr > 0 && v < 0) v = 0;
      ac.ctl.thr = clamp(v, lo, 1);
    }
    // Bremsen
    const brake = this.down('b', ' ', 'Space') || (gp && gp.buttons[0]?.pressed);
    c.brake = approach(c.brake, brake ? 1 : 0, brake ? 2.5 : 4, dt);
    // Trimmung
    let trim = 0;
    if (this.down('t', 'Home')) trim -= 1;
    if (this.down('z', 'End')) trim += 1;
    if (gp) { if (gp.buttons[12]?.pressed) trim -= 1; if (gp.buttons[13]?.pressed) trim += 1; }
    if (trim && !ac.isHeli) ac.trim = clamp(ac.trim + trim * 0.1 * dt, -1, 1);
  }

  readGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && [...pads].find((p) => p && p.connected);
    if (!gp) return null;
    const map = { 1: 'gear', 2: 'flapsDown', 3: 'flapsUp', 4: 'spoiler', 5: 'ab', 8: 'camera', 9: 'menu', 14: 'ap', 15: 'athr', 10: 'parkBrake' };
    gp.buttons.forEach((b, i) => {
      const was = this.gpPrev[i];
      if (b.pressed && !was && map[i]) this.handlers.forEach((h) => h(map[i], {}));
      this.gpPrev[i] = b.pressed;
    });
    return gp;
  }
}
