// Synthetisierter Sound (WebAudio): Turbinen, Nachbrenner, Rotor, Wind, Rollgeräusch, Fahrwerk/Klappen-Motoren,
// Warnsignale (Stall, Overspeed, GPWS, AP-Disconnect, Master Caution) und Sprach-Callouts
import { clamp, lerp, smoothstep, KT } from './util.js';

export class Audio {
  constructor() {
    this.ctx = null; this.volume = 0.7; this.muted = false;
    this.warn = {}; this.timers = {};
    this.voice = null;
    this.lastSpeak = 0;
  }

  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    this.muffle = ctx.createBiquadFilter(); this.muffle.type = 'lowpass'; this.muffle.frequency.value = 16000;
    this.muffle.connect(this.master); this.master.connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.gain.value = 0.8; this.sfx.connect(this.master);
    // Rauschpuffer
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    // Brown noise für Grollen
    const bbuf = ctx.createBuffer(1, len, ctx.sampleRate), bd = bbuf.getChannelData(0);
    let last = 0; for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; bd[i] = last * 3.5; }
    this.brownBuf = bbuf;
    const noise = (brown) => { const s = ctx.createBufferSource(); s.buffer = brown ? this.brownBuf : this.noiseBuf; s.loop = true; s.start(0, Math.random() * 1.5); return s; };
    const filt = (type, f, q = 1) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };

    // Triebwerk: Fan-Rauschen, Heulen, Grollen
    this.fanF = filt('bandpass', 800, 0.7); this.fanG = gain();
    chain(noise(), this.fanF, this.fanG, this.muffle);
    this.whine1 = ctx.createOscillator(); this.whine1.type = 'sawtooth';
    this.whine2 = ctx.createOscillator(); this.whine2.type = 'triangle';
    this.whineF = filt('bandpass', 3000, 2); this.whineG = gain();
    this.whine1.connect(this.whineF); this.whine2.connect(this.whineF); chain(this.whineF, this.whineG, this.muffle);
    this.whine1.start(); this.whine2.start();
    this.roarF = filt('lowpass', 400, 0.7); this.roarG = gain();
    chain(noise(true), this.roarF, this.roarG, this.muffle);
    this.abF = filt('lowpass', 700, 0.5); this.abG = gain();
    chain(noise(true), this.abF, this.abG, this.muffle);
    this.abCrackF = filt('highpass', 1500, 0.5); this.abCrackG = gain();
    chain(noise(), this.abCrackF, this.abCrackG, this.muffle);
    // Rotor: tieffrequentes Rauschen, amplitudenmoduliert (Blattfolgefrequenz)
    this.rotF = filt('lowpass', 500, 0.8); this.rotChop = gain(0.5); this.rotG = gain();
    chain(noise(true), this.rotF, this.rotChop, this.rotG, this.muffle);
    this.rotLfo = ctx.createOscillator(); this.rotLfo.type = 'sawtooth'; this.rotLfo.frequency.value = 26;
    this.rotLfoG = gain(0.5); chain(this.rotLfo, this.rotLfoG, this.rotChop.gain); this.rotLfo.start();
    this.slapF = filt('bandpass', 180, 1.5); this.slapG = gain();
    chain(noise(), this.slapF, this.slapG);
    this.slapChop = gain(0.5); this.slapG.connect(this.slapChop); this.slapChop.connect(this.muffle);
    this.rotLfoG2 = gain(0.5); this.rotLfo.connect(this.rotLfoG2); this.rotLfoG2.connect(this.slapChop.gain);
    // Wind
    this.windF = filt('bandpass', 700, 0.4); this.windG = gain();
    chain(noise(), this.windF, this.windG, this.master);
    // Rollgeräusch
    this.rollF = filt('lowpass', 180, 0.8); this.rollG = gain();
    chain(noise(true), this.rollF, this.rollG, this.master);
    // Motoren (Fahrwerk / Klappen)
    this.motor = ctx.createOscillator(); this.motor.type = 'sawtooth'; this.motor.frequency.value = 95;
    this.motorF = filt('lowpass', 400); this.motorG = gain();
    chain(this.motor, this.motorF, this.motorG, this.master); this.motor.start();
    // Warnton-Oszillator
    this.warnOsc = ctx.createOscillator(); this.warnOsc.type = 'square'; this.warnOsc.frequency.value = 420;
    this.warnG = gain(); chain(this.warnOsc, filt('lowpass', 2500), this.warnG, this.sfx); this.warnOsc.start();
    this.pickVoice();
    if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = () => this.pickVoice();
  }

  pickVoice() {
    if (!window.speechSynthesis) return;
    const v = window.speechSynthesis.getVoices();
    this.voice = v.find((x) => /en[-_]US/i.test(x.lang) && /male|david|guy|mark/i.test(x.name)) || v.find((x) => /en[-_](US|GB)/i.test(x.lang)) || v[0] || null;
  }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05); }
  toggleMute() { this.muted = !this.muted; this.setVolume(this.volume); return this.muted; }
  pause(p) { if (!this.ctx) return; if (p) this.ctx.suspend(); else this.ctx.resume(); }

  speak(text, urgent = false) {
    if (!window.speechSynthesis || this.muted) return;
    const now = performance.now();
    if (!urgent && now - this.lastSpeak < 400) return;
    if (urgent) window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.lang = this.voice?.lang || 'en-US'; u.rate = 1.15; u.pitch = 0.85; u.volume = clamp(this.volume * 1.2, 0, 1);
    window.speechSynthesis.speak(u);
    this.lastSpeak = now;
  }

  tone(freq, dur, type = 'sine', vol = 0.3, when = 0, slide = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.linearRampToValueAtTime(freq + slide, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.setValueAtTime(vol, t + dur * 0.7); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + dur + 0.05);
  }

  noiseBurst(dur, freq, vol, type = 'lowpass', when = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + when;
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = 1.2;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.sfx); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }

  click() { this.tone(1800, 0.025, 'square', 0.08); this.tone(900, 0.02, 'square', 0.05, 0.03); }
  chime() { this.tone(1046, 0.35, 'sine', 0.25); this.tone(1318, 0.5, 'sine', 0.2, 0.05); }
  apDisconnect() { for (let i = 0; i < 3; i++) { this.tone(880, 0.12, 'triangle', 0.25, i * 0.35); this.tone(1175, 0.12, 'triangle', 0.25, i * 0.35 + 0.13); } }
  touchdown(strength) { this.noiseBurst(0.35, 120, 0.9 * strength); this.noiseBurst(0.5, 1400, 0.35 * strength, 'bandpass', 0.02); }
  crash() { this.noiseBurst(2.5, 200, 1.5); this.noiseBurst(1.2, 800, 0.8, 'lowpass', 0.05); this.noiseBurst(3.5, 90, 1.2, 'lowpass', 0.2); }

  setWarning(name, on) { this.warn[name] = on; }

  update(dt, ac, view, camDist) {
    if (!this.ctx || !ac) return;
    const now = this.ctx.currentTime, T = (p, v, tc = 0.08) => p.setTargetAtTime(v, now, tc);
    const inside = view === 'cockpit';
    const dist = inside ? 1 : clamp(1 / (1 + Math.max(0, camDist - 30) / 120), 0.05, 1);
    T(this.muffle.frequency, inside ? 1800 : 14000, 0.2);
    const s = ac.spec;
    const heli = ac.isHeli;
    const n1 = ac.engines.reduce((a, e) => a + e.n1, 0) / ac.engines.length;
    const fighter = s.id === 'fighter';
    if (!heli) {
      const thrustN = clamp((n1 - s.idleN1) / (1 - s.idleN1), 0, 1);
      const eng = inside ? 0.5 : 1;
      T(this.fanF.frequency, 300 + n1 * 2600);
      T(this.fanG.gain, n1 * n1 * 0.35 * eng * dist);
      T(this.whine1.frequency, 500 + n1 * (fighter ? 3500 : 5500));
      T(this.whine2.frequency, (500 + n1 * (fighter ? 3500 : 5500)) * 1.51);
      T(this.whineF.frequency, 800 + n1 * 4500);
      T(this.whineG.gain, n1 * (inside ? 0.025 : 0.05) * dist);
      T(this.roarF.frequency, 200 + thrustN * 700);
      T(this.roarG.gain, (0.05 + thrustN * 0.9) * n1 * (fighter ? 1.3 : 1) * eng * dist);
      T(this.abG.gain, ac.abLevel * 1.4 * eng * dist);
      T(this.abCrackG.gain, ac.abLevel * (0.1 + Math.random() * 0.15) * dist, 0.02);
      T(this.rotG.gain, 0); T(this.slapG.gain, 0);
    } else {
      const nr = ac.nr;
      const f = 4 * 395 / 60 * nr;
      T(this.rotLfo.frequency, Math.max(1, f));
      T(this.rotG.gain, nr * nr * (inside ? 0.55 : 0.9) * dist);
      T(this.rotF.frequency, 250 + nr * 350 + (ac.collEff || 0) * 300);
      T(this.slapG.gain, nr * nr * (0.15 + (ac.collEff || 0) * 0.35) * dist);
      T(this.fanF.frequency, 1500 + n1 * 3000); T(this.fanG.gain, n1 * 0.08 * dist);
      T(this.whine1.frequency, 2000 + n1 * 5000); T(this.whine2.frequency, (2000 + n1 * 5000) * 1.33);
      T(this.whineF.frequency, 3000 + n1 * 3000); T(this.whineG.gain, n1 * 0.035 * dist);
      T(this.roarG.gain, n1 * 0.08 * dist); T(this.abG.gain, 0); T(this.abCrackG.gain, 0);
    }
    const V = ac.tas;
    T(this.windF.frequency, 300 + V * 6);
    T(this.windG.gain, clamp(V / 220, 0, 1.3) ** 2 * (inside ? 0.35 : 0.25) * (0.6 + ac.gearPos * 0.3 + ac.spoiler * 0.4));
    const rolling = ac.wow ? clamp(ac.gs / 60, 0, 1) : 0;
    T(this.rollG.gain, rolling * 0.6);
    T(this.rollF.frequency, 90 + ac.gs * 3);
    const gearMoving = s.gearRetract && ac.gearPos > 0.001 && ac.gearPos < 0.999;
    const flapMoving = !heli && Math.abs(ac.flap - ac.flapIdx) > 0.01;
    T(this.motorG.gain, (gearMoving ? 0.07 : 0) + (flapMoving ? 0.04 : 0));
    T(this.motor.frequency, gearMoving ? 95 : 140);

    // Warnungen
    const w = this.warn;
    this.timers.t = (this.timers.t || 0) + dt;
    const t = this.timers.t;
    let warnVol = 0, warnFreq = 420;
    if (w.stall) { warnVol = (t * 12 % 1) < 0.5 ? 0.18 : 0; warnFreq = 2600; this.every('stall', 1.6, () => this.speak('Stall, stall', true)); }
    else if (w.lowrpm) { warnVol = 0.12; warnFreq = 600 + Math.sin(t * 12) * 150; }
    else if (w.overspeed) { warnVol = (t * 9 % 1) < 0.25 ? 0.16 : 0; warnFreq = 700; }
    else if (w.gearhorn) { warnVol = 0.09; warnFreq = 470; }
    T(this.warnG.gain, this.muted ? 0 : warnVol, 0.005);
    T(this.warnOsc.frequency, warnFreq, 0.01);
    if (w.pullup) this.every('pullup', 1.5, () => this.speak('Whoop whoop, pull up', true));
    else if (w.terrain) this.every('terrain', 1.6, () => this.speak('Terrain, terrain'));
    else if (w.sinkrate) this.every('sink', 1.8, () => this.speak('Sink rate'));
    else if (w.gear) this.every('gear', 2.2, () => this.speak('Too low, gear'));
    else if (w.bank) this.every('bank', 2.0, () => this.speak('Bank angle, bank angle'));
    for (const k of ['stall', 'pullup', 'terrain', 'sink', 'gear', 'bank']) {
      const key = { sink: 'sinkrate' }[k] || k;
      if (!w[key]) this.timers[k] = 0;
    }
  }

  every(key, period, fn) {
    const now = performance.now() / 1000;
    const last = this.timers['_' + key] || 0;
    if (!this.timers[key] || now - last > period) { fn(); this.timers['_' + key] = now; this.timers[key] = 1; }
  }
}
