// Instrumentenbrett in "Flugzeugoptik": analoge Six-Pack-Instrumente ODER Glass-Cockpit (PFD/ND/EICAS),
// Triebwerksanzeigen, Hebel (Schub, Klappen, Fahrwerk, Spoiler, Trimmung), Warnleuchten, HUD und Karte
import { clamp, lerp, DEG, RAD, KT, FT, FPM, NM, wrap360, wrap180, atmosphere } from './util.js';
import { HALF, SIZE, LU } from './world.js';

const FONT = '"B612 Mono", "Consolas", monospace';
const FONT2 = '"B612", "Segoe UI", sans-serif';
const C = {
  white: '#f2f2ee', green: '#3fe07a', amber: '#ffb020', red: '#ff3b30', cyan: '#35d7ff', magenta: '#ff5cf0',
  sky: '#2f6fc9', ground: '#7a4a22', face: '#101113', bezel: '#2a2c30', yellow: '#ffe14d',
};

// ------------------------------------------------------------------ Übersichtskarte
export function makeOverview(world, res = 512) {
  const cv = document.createElement('canvas'); cv.width = cv.height = res;
  const g = cv.getContext('2d');
  const img = g.createImageData(res, res);
  for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    const wx = -HALF + (x + 0.5) / res * SIZE, wz = -HALF + (y + 0.5) / res * SIZE;
    const h = world.heightAt(wx, wz), lu = world.landuseAt(wx, wz);
    let r, gg, b;
    if (h < 0.3) { const d = clamp(-h / 60, 0, 1); r = lerp(40, 14, d); gg = lerp(90, 40, d); b = lerp(130, 80, d); }
    else if (lu === LU.URBAN) { r = 150; gg = 146; b = 140; }
    else if (lu === LU.SNOW) { r = 235; gg = 238; b = 242; }
    else if (lu === LU.ROCK) { r = 140; gg = 128; b = 112; }
    else if (lu === LU.FOREST) { r = 48; gg = 88; b = 44; }
    else if (lu === LU.BEACH) { r = 200; gg = 188; b = 140; }
    else {
      const t = clamp(h / 1400, 0, 1);
      r = lerp(98, 150, t); gg = lerp(136, 128, t); b = lerp(64, 80, t);
      if (lu === LU.FARM) { r += 20; gg += 10; }
    }
    const k = (y * res + x) * 4;
    img.data[k] = r; img.data[k + 1] = gg; img.data[k + 2] = b; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const s = res / SIZE, P = (x, z) => [(x + HALF) * s, (z + HALF) * s];
  g.strokeStyle = 'rgba(250,240,200,0.75)'; g.lineWidth = 1;
  for (const e of world.edges) {
    if (e.kind !== 'road') continue;
    g.beginPath();
    e.pts.forEach((p, i) => { const [x, y] = P(p.x, p.z); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
  g.strokeStyle = '#222'; g.lineWidth = 3;
  for (const ap of world.airports) {
    const [x0, y0] = P(ap.ends[0].x, ap.ends[0].z), [x1, y1] = P(ap.ends[1].x, ap.ends[1].z);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  }
  return cv;
}

// ------------------------------------------------------------------ Zeichenhilfen
function bezel(g, cx, cy, R, label) {
  const grd = g.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.2, cx, cy, R * 1.12);
  grd.addColorStop(0, '#50545a'); grd.addColorStop(1, '#16171a');
  g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R * 1.1, 0, Math.PI * 2); g.fill();
  g.fillStyle = C.face; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
  // Schrauben
  g.fillStyle = '#0c0c0d';
  for (const a of [45, 135, 225, 315]) { const x = cx + Math.cos(a * DEG) * R * 1.02, y = cy + Math.sin(a * DEG) * R * 1.02; g.beginPath(); g.arc(x, y, R * 0.045, 0, 7); g.fill(); }
  if (label) { g.fillStyle = '#8b8f96'; g.font = `${Math.round(R * 0.11)}px ${FONT2}`; g.textAlign = 'center'; g.fillText(label, cx, cy + R * 0.5); }
}
function glass(g, cx, cy, R) {
  const grd = g.createLinearGradient(cx - R, cy - R, cx + R * 0.2, cy + R * 0.3);
  grd.addColorStop(0, 'rgba(255,255,255,0.10)'); grd.addColorStop(0.5, 'rgba(255,255,255,0.02)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
}
// Winkel a in Grad von oben im Uhrzeigersinn
const PT = (cx, cy, r, a) => [cx + Math.sin(a * DEG) * r, cy - Math.cos(a * DEG) * r];
function tick(g, cx, cy, r0, r1, a, w, col) {
  const [x0, y0] = PT(cx, cy, r0, a), [x1, y1] = PT(cx, cy, r1, a);
  g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
}
function arc(g, cx, cy, r, a0, a1, w, col) {
  g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.arc(cx, cy, r, (a0 - 90) * DEG, (a1 - 90) * DEG); g.stroke();
}
function needle(g, cx, cy, len, a, w, col = C.white, tail = 0.18) {
  g.save(); g.translate(cx, cy); g.rotate(a * DEG);
  g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 3; g.shadowOffsetX = 2; g.shadowOffsetY = 2;
  g.fillStyle = col; g.beginPath();
  g.moveTo(-w / 2, len * tail); g.lineTo(-w / 2, -len * 0.8); g.lineTo(0, -len); g.lineTo(w / 2, -len * 0.8); g.lineTo(w / 2, len * tail); g.closePath(); g.fill();
  g.restore();
  g.fillStyle = '#222'; g.beginPath(); g.arc(cx, cy, w * 1.2, 0, 7); g.fill();
}
function txt(g, s, x, y, size, col = C.white, align = 'center', font = FONT, base = 'middle') {
  g.fillStyle = col; g.font = `${Math.round(size)}px ${font}`; g.textAlign = align; g.textBaseline = base; g.fillText(s, x, y);
}
function box(g, x, y, w, h, col = '#000', stroke = null, lw = 1) {
  g.fillStyle = col; g.fillRect(x, y, w, h);
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.strokeRect(x, y, w, h); }
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// ------------------------------------------------------------------ Panel
export class Panel {
  constructor(canvas, world) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.world = world;
    this.mode = 'analog';
    this.overview = makeOverview(world);
    this.ndRange = 10; // NM
    this.flash = 0;
  }

  resize(w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    this.cv.style.width = w + 'px'; this.cv.style.height = h + 'px';
    this.bg = null;
  }

  // statischer Hintergrund (gebürstetes Metall)
  background() {
    const c = document.createElement('canvas'); c.width = this.cv.width; c.height = this.cv.height;
    const g = c.getContext('2d'); g.scale(this.dpr, this.dpr);
    const grd = g.createLinearGradient(0, 0, 0, this.h);
    grd.addColorStop(0, '#3a3d42'); grd.addColorStop(0.08, '#2b2e32'); grd.addColorStop(1, '#1d1f22');
    g.fillStyle = grd; g.fillRect(0, 0, this.w, this.h);
    for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.025})`; g.fillRect(Math.random() * this.w, Math.random() * this.h, Math.random() * 40, 1); }
    g.fillStyle = '#121315'; g.fillRect(0, 0, this.w, 3);
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, 3, this.w, 1);
    this.bg = c;
  }

  draw(ac, env, t, extra) {
    if (!this.w) return;
    const g = this.g;
    if (!this.bg) this.background();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.bg, 0, 0);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.flash = (t * 2) % 1 < 0.5;
    const H = this.h, W = this.w, pad = 10;
    const fixed = !ac.isHeli;
    if (this.mode === 'analog') {
      const S = Math.floor(Math.min(H - 20, (W - pad * 2) / 10.4));
      const R = S / 2 - 6;
      let x = pad + S / 2;
      const cy = H / 2 + 2;
      const gauges = ['asi', 'att', 'alt', 'tc', 'hsi', 'vsi'];
      for (const k of gauges) { this[k](g, x, cy, R, ac, env); x += S; }
      x -= S / 2;
      this.engineAnalog(g, x + 6, 8, S * 0.95, H - 16, ac);
      x += S * 0.95 + 12;
      this.nd(g, x, 8, S * 1.05, H - 16, ac, 'gps');
      x += S * 1.05 + 12;
      this.levers(g, x, 8, S * 1.25, H - 16, ac);
      x += S * 1.25 + 10;
      this.annunciators(g, x, 8, Math.max(80, W - x - pad), H - 16, ac, extra);
    } else {
      const U = Math.floor(Math.min(H - 16, (W - pad * 2 - 50) / 5.05));
      let x = pad;
      this.pfd(g, x, 8, U * 1.2, H - 16, ac, env); x += U * 1.2 + 10;
      this.nd(g, x, 8, U * 1.05, H - 16, ac, 'nd'); x += U * 1.05 + 10;
      this.eicas(g, x, 8, U * 0.95, H - 16, ac); x += U * 0.95 + 10;
      this.levers(g, x, 8, U * 1.0, H - 16, ac); x += U * 1.0 + 10;
      this.annunciators(g, x, 8, Math.max(80, W - x - pad), H - 16, ac, extra);
    }
    void fixed;
  }

  // ---------------------------------------------------------------- analoge Instrumente
  asi(g, cx, cy, R, ac) {
    const v = ac.spec.v, max = v.asiMax;
    bezel(g, cx, cy, R, 'KNOTS');
    const ang = (s) => (s < 40 ? s / 40 * 20 : 20 + (Math.min(s, max) - 40) / (max - 40) * 320);
    if (!ac.isHeli) {
      arc(g, cx, cy, R * 0.9, ang(v.vs0), ang(ac.spec.flaps[ac.spec.flaps.length - 1].vfe), R * 0.05, C.white);
      arc(g, cx, cy, R * 0.84, ang(v.vs1), ang(v.vno), R * 0.06, C.green);
      arc(g, cx, cy, R * 0.84, ang(v.vno), ang(v.vmo), R * 0.06, C.amber);
    } else {
      arc(g, cx, cy, R * 0.84, ang(0), ang(v.vno), R * 0.06, C.green);
      arc(g, cx, cy, R * 0.84, ang(v.vno), ang(v.vmo), R * 0.06, C.amber);
    }
    tick(g, cx, cy, R * 0.78, R * 0.97, ang(v.vmo), 3, C.red);
    const step = max > 500 ? 50 : max > 250 ? 10 : 10, lab = max > 500 ? 100 : max > 250 ? 50 : 20;
    for (let s = 40; s <= max; s += step) {
      const major = s % lab === 0;
      tick(g, cx, cy, R * (major ? 0.8 : 0.87), R * 0.97, ang(s), major ? 2 : 1, C.white);
      if (major) { const [x, y] = PT(cx, cy, R * 0.64, ang(s)); txt(g, String(s), x, y, R * 0.14); }
    }
    const ias = ac.ias * KT;
    txt(g, String(Math.round(ias)).padStart(3, ' '), cx, cy + R * 0.28, R * 0.16, C.white);
    if (!ac.isHeli && ac.mach > 0.3) txt(g, 'M ' + ac.mach.toFixed(2), cx, cy - R * 0.3, R * 0.13, C.white);
    if (ac.ap.athr) { tick(g, cx, cy, R * 0.98, R * 1.08, ang(ac.ap.spd), 4, C.magenta); }
    needle(g, cx, cy, R * 0.88, ang(ias), R * 0.07);
    glass(g, cx, cy, R);
  }

  att(g, cx, cy, R, ac) {
    bezel(g, cx, cy, R);
    g.save(); g.beginPath(); g.arc(cx, cy, R * 0.97, 0, Math.PI * 2); g.clip();
    g.translate(cx, cy); g.rotate(-ac.bank);
    const ppd = R / 32;
    const p = ac.pitch * RAD;
    g.translate(0, p * ppd);
    g.fillStyle = '#2a78d6'; g.fillRect(-R * 2, -R * 4, R * 4, R * 4);
    g.fillStyle = '#7b4a1f'; g.fillRect(-R * 2, 0, R * 4, R * 4);
    g.strokeStyle = C.white; g.lineWidth = 2; g.beginPath(); g.moveTo(-R * 2, 0); g.lineTo(R * 2, 0); g.stroke();
    for (let d = -30; d <= 30; d += 5) {
      if (!d) continue;
      const y = -d * ppd, w = d % 10 === 0 ? R * 0.34 : R * 0.16;
      g.lineWidth = 1.5; g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke();
      if (d % 10 === 0) { txt(g, String(Math.abs(d)), -w - R * 0.1, y, R * 0.1); txt(g, String(Math.abs(d)), w + R * 0.1, y, R * 0.1); }
    }
    g.restore();
    // Querneigungsskala
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) tick(g, cx, cy, R * 0.82, R * (Math.abs(a) % 30 === 0 ? 0.97 : 0.92), a, 2, C.white);
    g.save(); g.translate(cx, cy); g.rotate(-ac.bank);
    g.fillStyle = C.amber; g.beginPath(); g.moveTo(0, -R * 0.8); g.lineTo(-R * 0.06, -R * 0.68); g.lineTo(R * 0.06, -R * 0.68); g.closePath(); g.fill();
    g.restore();
    // Flugzeugsymbol
    g.strokeStyle = C.amber; g.lineWidth = R * 0.05; g.lineCap = 'round';
    g.beginPath(); g.moveTo(cx - R * 0.5, cy); g.lineTo(cx - R * 0.18, cy); g.lineTo(cx - R * 0.1, cy + R * 0.08); g.moveTo(cx + R * 0.5, cy); g.lineTo(cx + R * 0.18, cy); g.lineTo(cx + R * 0.1, cy + R * 0.08); g.stroke();
    g.fillStyle = C.amber; g.beginPath(); g.arc(cx, cy, R * 0.035, 0, 7); g.fill();
    g.lineCap = 'butt';
    glass(g, cx, cy, R);
  }

  alt(g, cx, cy, R, ac) {
    bezel(g, cx, cy, R, 'ALT FT');
    const ft = ac.pos.y * FT;
    for (let i = 0; i < 50; i++) {
      const a = i * 7.2, major = i % 5 === 0;
      tick(g, cx, cy, R * (major ? 0.8 : 0.88), R * 0.97, a, major ? 2 : 1, C.white);
      if (major) { const [x, y] = PT(cx, cy, R * 0.65, a); txt(g, String(i / 5), x, y, R * 0.18); }
    }
    box(g, cx + R * 0.15, cy - R * 0.1, R * 0.5, R * 0.2, '#000', '#555');
    txt(g, '1013', cx + R * 0.4, cy, R * 0.12, C.white);
    box(g, cx - R * 0.62, cy + R * 0.12, R * 0.62, R * 0.22, '#000', '#555');
    txt(g, String(Math.round(ft / 10) * 10), cx - R * 0.31, cy + R * 0.23, R * 0.15, C.white);
    needle(g, cx, cy, R * 0.5, (ft % 100000) / 100000 * 360, R * 0.03, '#bbb', 0);
    needle(g, cx, cy, R * 0.6, (ft % 10000) / 10000 * 360, R * 0.1, C.white, 0.1);
    needle(g, cx, cy, R * 0.9, (ft % 1000) / 1000 * 360, R * 0.055, C.white);
    glass(g, cx, cy, R);
  }

  tc(g, cx, cy, R, ac) {
    bezel(g, cx, cy, R, ac.isHeli ? 'TURN' : 'TURN COORDINATOR');
    const rate = ac.turnRate || 0;
    for (const s of [-1, 1]) { tick(g, cx, cy, R * 0.72, R * 0.92, s * (90 + 20) - (s > 0 ? 0 : 0), 3, C.white); tick(g, cx, cy, R * 0.72, R * 0.92, s * 90, 3, C.white); }
    txt(g, 'L', cx - R * 0.7, cy + R * 0.38, R * 0.14); txt(g, 'R', cx + R * 0.7, cy + R * 0.38, R * 0.14);
    txt(g, '2 MIN', cx, cy - R * 0.55, R * 0.1, '#9aa');
    g.save(); g.translate(cx, cy); g.rotate(clamp(rate / 3, -2, 2) * 20 * DEG);
    g.fillStyle = C.white;
    g.fillRect(-R * 0.72, -R * 0.03, R * 1.44, R * 0.06);
    g.beginPath(); g.arc(0, 0, R * 0.1, 0, 7); g.fill();
    g.fillRect(-R * 0.02, -R * 0.22, R * 0.04, R * 0.14);
    g.fillRect(-R * 0.18, R * 0.06, R * 0.36, R * 0.04);
    g.restore();
    // Libelle
    const ty = cy + R * 0.55;
    roundRect(g, cx - R * 0.45, ty - R * 0.09, R * 0.9, R * 0.18, R * 0.09); g.fillStyle = '#e8e2c8'; g.fill();
    g.strokeStyle = '#111'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(cx - R * 0.1, ty - R * 0.09); g.lineTo(cx - R * 0.1, ty + R * 0.09); g.moveTo(cx + R * 0.1, ty - R * 0.09); g.lineTo(cx + R * 0.1, ty + R * 0.09); g.stroke();
    const ball = clamp(-(ac.ny || 0) * 3.5, -1, 1) * R * 0.36;
    g.fillStyle = '#111'; g.beginPath(); g.arc(cx + ball, ty, R * 0.075, 0, 7); g.fill();
    glass(g, cx, cy, R);
  }

  hsi(g, cx, cy, R, ac) {
    bezel(g, cx, cy, R);
    const hdg = ac.heading;
    g.save(); g.translate(cx, cy); g.rotate(-hdg * DEG);
    for (let a = 0; a < 360; a += 5) {
      const major = a % 30 === 0;
      tick(g, 0, 0, R * (a % 10 === 0 ? 0.8 : 0.87), R * 0.95, a, major ? 2 : 1, C.white);
      if (major) {
        const [x, y] = PT(0, 0, R * 0.66, a);
        g.save(); g.translate(x, y); g.rotate(a * DEG);
        txt(g, { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[a] ?? String(a / 10), 0, 0, R * 0.15, a % 90 === 0 ? C.amber : C.white);
        g.restore();
      }
    }
    // Kursbug
    if (ac.ap) { const [bx, by] = PT(0, 0, R * 0.95, ac.ap.hdg); g.save(); g.translate(bx, by); g.rotate(ac.ap.hdg * DEG); g.fillStyle = C.magenta; g.fillRect(-R * 0.07, -R * 0.02, R * 0.14, R * 0.07); g.restore(); }
    // Kursnadel ILS
    const ils = ac.ils;
    if (ils && ils.valid) {
      g.rotate(ils.hdg * DEG);
      g.strokeStyle = C.magenta; g.lineWidth = R * 0.04;
      g.beginPath(); g.moveTo(0, -R * 0.78); g.lineTo(0, -R * 0.4); g.moveTo(0, R * 0.4); g.lineTo(0, R * 0.78); g.stroke();
      g.fillStyle = C.magenta; g.beginPath(); g.moveTo(0, -R * 0.84); g.lineTo(-R * 0.06, -R * 0.72); g.lineTo(R * 0.06, -R * 0.72); g.fill();
      for (const d of [-2, -1, 1, 2]) { g.strokeStyle = C.white; g.lineWidth = 1.5; g.beginPath(); g.arc(d * R * 0.14, 0, R * 0.035, 0, 7); g.stroke(); }
      const dev = clamp(-ils.locDev / 1.25, -2.5, 2.5) * R * 0.14;
      g.strokeStyle = C.magenta; g.lineWidth = R * 0.04; g.beginPath(); g.moveTo(dev, -R * 0.36); g.lineTo(dev, R * 0.36); g.stroke();
    }
    g.restore();
    if (ils && ils.valid) {
      const gy = clamp(ils.gsDev / 0.35, -2.5, 2.5) * R * 0.14;
      for (const d of [-2, -1, 1, 2]) { g.strokeStyle = C.white; g.lineWidth = 1; g.beginPath(); g.arc(cx + R * 0.82, cy + d * R * 0.14, R * 0.03, 0, 7); g.stroke(); }
      g.fillStyle = C.magenta; g.beginPath(); g.moveTo(cx + R * 0.82, cy + gy - R * 0.06); g.lineTo(cx + R * 0.76, cy + gy); g.lineTo(cx + R * 0.82, cy + gy + R * 0.06); g.lineTo(cx + R * 0.88, cy + gy); g.fill();
      txt(g, ils.id, cx - R * 0.55, cy - R * 1.02, R * 0.11, C.magenta, 'left');
      txt(g, 'DME ' + ils.dme.toFixed(1), cx + R * 0.55, cy - R * 1.02, R * 0.11, C.white, 'right');
    }
    // Flugzeugsymbol & Steuerstrich
    g.fillStyle = C.amber;
    g.fillRect(cx - R * 0.02, cy - R * 0.2, R * 0.04, R * 0.4); g.fillRect(cx - R * 0.18, cy - R * 0.06, R * 0.36, R * 0.04); g.fillRect(cx - R * 0.08, cy + R * 0.14, R * 0.16, R * 0.03);
    g.beginPath(); g.moveTo(cx, cy - R * 0.97); g.lineTo(cx - R * 0.06, cy - R * 1.07); g.lineTo(cx + R * 0.06, cy - R * 1.07); g.fill();
    txt(g, String(Math.round(hdg) % 360 || 360).padStart(3, '0'), cx, cy + R * 0.5, R * 0.13, C.white);
    glass(g, cx, cy, R);
  }

  vsi(g, cx, cy, R, ac) {
    bezel(g, cx, cy, R, 'VERTICAL SPEED');
    const heli = ac.isHeli;
    const ang = (fpm) => {
      const a = Math.abs(fpm), s = Math.sign(fpm);
      let d;
      if (heli) d = Math.min(a, 2000) / 2000 * 165;
      else d = a <= 1000 ? a / 1000 * 60 : a <= 2000 ? 60 + (a - 1000) / 1000 * 40 : 100 + (Math.min(a, 6000) - 2000) / 4000 * 65;
      return -90 + s * d;
    };
    const marks = heli ? [0, 500, 1000, 1500, 2000] : [0, 500, 1000, 1500, 2000, 4000, 6000];
    for (const m of marks) for (const s of [-1, 1]) {
      if (!m && s < 0) continue;
      tick(g, cx, cy, R * 0.8, R * 0.97, ang(m * s), 2, C.white);
      const [x, y] = PT(cx, cy, R * 0.64, ang(m * s)); txt(g, String(m / 1000 >= 1 ? m / 1000 : m ? '.' + m / 100 : 0), x, y, R * 0.14);
    }
    txt(g, 'UP', cx - R * 0.3, cy - R * 0.25, R * 0.1, '#9aa'); txt(g, 'DN', cx - R * 0.3, cy + R * 0.25, R * 0.1, '#9aa');
    txt(g, 'x1000', cx + R * 0.2, cy, R * 0.1, '#9aa');
    const fpm = ac.vs * FPM;
    txt(g, (fpm >= 0 ? '+' : '') + Math.round(fpm / 10) * 10, cx + R * 0.1, cy + R * 0.55, R * 0.12, C.white);
    needle(g, cx, cy, R * 0.9, ang(fpm), R * 0.06);
    glass(g, cx, cy, R);
  }

  smallGauge(g, cx, cy, R, val, min, max, label, fmt, red, amberFrom) {
    g.fillStyle = '#0b0b0c'; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    g.strokeStyle = '#3a3c40'; g.lineWidth = 2; g.stroke();
    const a0 = -130, a1 = 130, ang = (v) => a0 + (clamp(v, min, max) - min) / (max - min) * (a1 - a0);
    arc(g, cx, cy, R * 0.86, ang(min), ang(amberFrom ?? red ?? max), R * 0.08, '#2c8a4a');
    if (amberFrom !== undefined) arc(g, cx, cy, R * 0.86, ang(amberFrom), ang(red ?? max), R * 0.08, C.amber);
    if (red !== undefined) tick(g, cx, cy, R * 0.7, R * 0.98, ang(red), 3, C.red);
    for (let i = 0; i <= 5; i++) tick(g, cx, cy, R * 0.72, R * 0.86, lerp(a0, a1, i / 5), 1.2, C.white);
    txt(g, label, cx, cy + R * 0.42, R * 0.24, '#9aa3ad', 'center', FONT2);
    txt(g, fmt(val), cx, cy + R * 0.72, R * 0.28, red !== undefined && val >= red ? C.red : C.white);
    needle(g, cx, cy, R * 0.85, ang(val), R * 0.09);
  }

  engineAnalog(g, x, y, w, h, ac) {
    roundRect(g, x, y, w, h, 6); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fill();
    const s = ac.spec;
    if (ac.isHeli) {
      const r = Math.min(w * 0.23, h * 0.2);
      this.smallGauge(g, x + w * 0.27, y + h * 0.26, r, ac.nr * 100, 0, 120, 'NR %', (v) => v.toFixed(0), 110, 106);
      this.smallGauge(g, x + w * 0.73, y + h * 0.26, r, ac.torque, 0, 120, 'TRQ %', (v) => v.toFixed(0), 100, 90);
      this.smallGauge(g, x + w * 0.27, y + h * 0.7, r, ac.engines[0].n1 * 100, 0, 110, 'N1 %', (v) => v.toFixed(0), 104);
      this.smallGauge(g, x + w * 0.73, y + h * 0.7, r, ac.engines[0].egt, 0, 1000, 'TOT', (v) => v.toFixed(0), 900, 800);
    } else {
      const n = ac.engines.length, r = Math.min(w / (n * 2) * 0.82, h * 0.2);
      ac.engines.forEach((e, i) => {
        const gx = x + w * (i + 0.5) / n;
        this.smallGauge(g, gx, y + h * 0.24, r, e.n1 * 100, 0, 110, 'N1', (v) => v.toFixed(1), 104);
        this.smallGauge(g, gx, y + h * 0.62, r * 0.85, e.egt, 0, 1100, 'EGT', (v) => v.toFixed(0), 1000, 900);
      });
    }
    const ff = ac.fuelFlow * 3600;
    box(g, x + 6, y + h - 30, w - 12, 24, '#000', '#333');
    txt(g, `FF ${Math.round(ff)}`, x + 10, y + h - 18, Math.min(13, w * 0.11), C.green, 'left');
    txt(g, `${Math.round(ac.fuel)} KG`, x + w - 10, y + h - 18, Math.min(13, w * 0.11), ac.fuel < s.fuelMax * 0.1 ? C.amber : C.green, 'right');
  }

  // ---------------------------------------------------------------- Karte / ND
  nd(g, x, y, w, h, ac, style) {
    g.save();
    roundRect(g, x, y, w, h, 6); g.fillStyle = style === 'gps' ? '#050807' : '#000'; g.fill();
    g.strokeStyle = '#444'; g.lineWidth = 2; g.stroke();
    g.beginPath(); g.rect(x + 3, y + 3, w - 6, h - 6); g.clip();
    const ax = x + w / 2, ay = y + h * (style === 'gps' ? 0.62 : 0.78);
    const rangeNM = this.ndRange * (ac.isHeli ? 0.5 : 1);
    const pxPerM = (h * (style === 'gps' ? 0.55 : 0.68)) / (rangeNM * NM);
    const hdg = (ac.gs > 15 ? ac.track : ac.heading) * DEG;
    const toS = (wx, wz) => {
      const dx = (wx - ac.pos.x) * pxPerM, dz = (wz - ac.pos.z) * pxPerM;
      const c = Math.cos(-hdg), s = Math.sin(-hdg);
      return [ax + dx * c - dz * s, ay + dx * s + dz * c];
    };
    // Kartenhintergrund
    g.save();
    g.translate(ax, ay); g.rotate(-hdg); g.scale(pxPerM, pxPerM); g.translate(-ac.pos.x, -ac.pos.z);
    g.globalAlpha = style === 'gps' ? 0.95 : 0.45;
    g.imageSmoothingEnabled = true;
    g.drawImage(this.overview, -HALF, -HALF, SIZE, SIZE);
    g.globalAlpha = 1;
    g.restore();
    if (style === 'nd') { g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x, y, w, h); }
    // Reichweitenringe
    g.strokeStyle = style === 'gps' ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.55)'; g.lineWidth = 1;
    for (const f of [0.5, 1]) { g.beginPath(); g.arc(ax, ay, rangeNM * NM * pxPerM * f, Math.PI, 2 * Math.PI); g.stroke(); }
    // Kompassbogen
    const Rr = rangeNM * NM * pxPerM;
    for (let a = 0; a < 360; a += 10) {
      const rel = wrap180(a - hdg / DEG);
      if (Math.abs(rel) > 65) continue;
      tick(g, ax, ay, Rr, Rr - (a % 30 === 0 ? 10 : 5), rel, 1.5, C.white);
      if (a % 30 === 0) { const [tx, ty] = PT(ax, ay, Rr - 20, rel); txt(g, String(a / 10), tx, ty, 11); }
    }
    // Städte
    for (const c of this.world.cities) {
      const [sx, sy] = toS(c.x, c.z);
      g.strokeStyle = 'rgba(255,220,120,0.8)'; g.beginPath(); g.arc(sx, sy, Math.max(3, c.R * pxPerM), 0, 7); g.stroke();
      txt(g, c.name.toUpperCase(), sx, sy - Math.max(3, c.R * pxPerM) - 7, 9, 'rgba(255,230,160,0.95)');
    }
    for (const v of this.world.villages) {
      const [sx, sy] = toS(v.x, v.z);
      if (Math.abs(sx - ax) > w || Math.abs(sy - ay) > h) continue;
      g.fillStyle = 'rgba(255,220,150,0.8)'; g.fillRect(sx - 2, sy - 2, 4, 4);
      if (rangeNM <= 20) txt(g, v.name, sx + 5, sy, 8, 'rgba(255,230,180,0.85)', 'left');
    }
    // Flughäfen
    for (const ap of this.world.airports) {
      const [x0, y0] = toS(ap.ends[0].x, ap.ends[0].z), [x1, y1] = toS(ap.ends[1].x, ap.ends[1].z);
      g.strokeStyle = C.white; g.lineWidth = 3; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      const [cx2, cy2] = toS(ap.x, ap.z);
      g.strokeStyle = C.cyan; g.lineWidth = 1.5; g.beginPath(); g.arc(cx2, cy2, 7, 0, 7); g.stroke();
      txt(g, ap.icao, cx2 + 10, cy2 - 8, 10, C.cyan, 'left');
    }
    // ILS-Anflugkurs
    if (ac.ils && ac.ils.valid) {
      const e = this.world.runwayEnds.find((r) => r.id === ac.ils.id);
      if (e) {
        const [tx0, ty0] = toS(e.x, e.z), dir = e.hdg * DEG;
        const [tx1, ty1] = toS(e.x - Math.sin(dir) * 18 * NM, e.z + Math.cos(dir) * 18 * NM);
        g.setLineDash([6, 5]); g.strokeStyle = C.magenta; g.lineWidth = 1.5; g.beginPath(); g.moveTo(tx0, ty0); g.lineTo(tx1, ty1); g.stroke(); g.setLineDash([]);
      }
    }
    // Kursbug
    if (ac.ap) {
      const rel = wrap180(ac.ap.hdg - hdg / DEG);
      if (Math.abs(rel) < 65) { const [bx, by] = PT(ax, ay, Rr + 2, rel); g.fillStyle = C.magenta; g.fillRect(bx - 5, by - 5, 10, 6); }
    }
    // Flugzeug
    g.strokeStyle = C.yellow; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(ax, ay - 12); g.lineTo(ax, ay + 10); g.moveTo(ax - 10, ay - 2); g.lineTo(ax + 10, ay - 2); g.moveTo(ax - 5, ay + 8); g.lineTo(ax + 5, ay + 8); g.stroke();
    g.restore();
    // Kopfzeilen
    const fs = Math.max(9, Math.min(12, w * 0.055));
    txt(g, `GS ${Math.round(ac.gs * KT)}  TAS ${Math.round(ac.tas * KT)}`, x + 8, y + 12, fs, C.white, 'left');
    const wv = ac.env.windAt(ac.pos, ac.time, { set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; } });
    const wspd = Math.hypot(wv.x, wv.z) * KT, wdir = wrap360(Math.atan2(-wv.x, wv.z) * RAD);
    txt(g, `${String(Math.round(wdir)).padStart(3, '0')}°/${Math.round(wspd)}`, x + 8, y + 12 + fs * 1.3, fs, C.white, 'left');
    // Windpfeil
    const wa = (wdir + 180) * DEG - hdg;
    g.save(); g.translate(x + 20, y + 12 + fs * 3.4); g.rotate(wa);
    g.strokeStyle = C.white; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 9); g.lineTo(0, -9); g.moveTo(-4, -4); g.lineTo(0, -9); g.lineTo(4, -4); g.stroke(); g.restore();
    box(g, x + w / 2 - 24, y + 3, 48, 18, '#000', C.white);
    txt(g, String(Math.round(hdg / DEG) % 360 || 360).padStart(3, '0'), x + w / 2, y + 12, 12, C.white);
    txt(g, `${rangeNM} NM`, x + w - 8, y + h - 12, fs, C.cyan, 'right');
    txt(g, style === 'gps' ? 'GPS' : (ac.gs > 15 ? 'TRK' : 'HDG'), x + w - 8, y + 12, fs, C.green, 'right');
    // nächster Flughafen
    let best = null, bd = 1e9;
    for (const ap of this.world.airports) { const d = Math.hypot(ap.x - ac.pos.x, ap.z - ac.pos.z); if (d < bd) { bd = d; best = ap; } }
    if (best) {
      const brg = wrap360(Math.atan2(best.x - ac.pos.x, -(best.z - ac.pos.z)) * RAD);
      txt(g, `${best.icao} ${(bd / NM).toFixed(1)}NM ${String(Math.round(brg)).padStart(3, '0')}°`, x + 8, y + h - 12, fs, C.cyan, 'left');
    }
  }

  // ---------------------------------------------------------------- Glass-PFD
  pfd(g, x, y, w, h, ac) {
    g.save();
    box(g, x, y, w, h, '#000', '#444', 2);
    g.beginPath(); g.rect(x + 2, y + 2, w - 4, h - 4); g.clip();
    const s = ac.spec, fs = Math.max(9, Math.min(13, h * 0.055));
    const fmaH = fs * 2.2;
    const tapeW = w * 0.16, vsiW = w * 0.07;
    const ax = x + tapeW + 6, aw = w - tapeW * 2 - vsiW - 12, ay = y + fmaH + 4, ah = h - fmaH - fs * 2.4;
    const acx = ax + aw / 2, acy = ay + ah * 0.48;
    // --- Fluglage
    g.save(); g.beginPath(); g.rect(ax, ay, aw, ah); g.clip();
    const ppd = ah / 44;
    g.translate(acx, acy); g.rotate(-ac.bank); g.translate(0, ac.pitch * RAD * ppd);
    g.fillStyle = '#2e74d0'; g.fillRect(-aw * 2, -ah * 6, aw * 4, ah * 6);
    g.fillStyle = '#865222'; g.fillRect(-aw * 2, 0, aw * 4, ah * 6);
    g.strokeStyle = C.white; g.lineWidth = 2; g.beginPath(); g.moveTo(-aw * 2, 0); g.lineTo(aw * 2, 0); g.stroke();
    for (let d = -90; d <= 90; d += 2.5) {
      if (!d) continue;
      const yy = -d * ppd; if (Math.abs(yy + ac.pitch * RAD * ppd) > ah * 0.45) continue;
      const wd = d % 10 === 0 ? aw * 0.2 : d % 5 === 0 ? aw * 0.1 : aw * 0.05;
      g.lineWidth = 1.5; g.beginPath(); g.moveTo(-wd, yy); g.lineTo(wd, yy); g.stroke();
      if (d % 10 === 0) { txt(g, String(Math.abs(d)), -wd - 12, yy, fs * 0.85); txt(g, String(Math.abs(d)), wd + 12, yy, fs * 0.85); }
    }
    g.restore();
    // Querneigungsskala
    g.save(); g.beginPath(); g.rect(ax, ay, aw, ah); g.clip();
    const br = Math.min(aw, ah) * 0.42;
    for (const a of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) tick(g, acx, acy, br, br + (a % 30 === 0 ? 10 : 6), a, 2, C.white);
    g.save(); g.translate(acx, acy); g.rotate(-ac.bank);
    g.fillStyle = C.yellow; g.beginPath(); g.moveTo(0, -br + 1); g.lineTo(-7, -br + 12); g.lineTo(7, -br + 12); g.fill();
    const slip = clamp(-(ac.ny || 0) * 3.5, -1, 1) * 10;
    g.fillRect(-7 + slip, -br + 14, 14, 3);
    g.restore();
    // Flugbahnvektor
    if (ac.tas > 20) {
      const fx = acx + clamp(wrap180(ac.track - ac.heading) * ppd, -aw * 0.4, aw * 0.4), fy = acy + clamp((ac.pitch - ac.fpa) * RAD * ppd, -ah * 0.4, ah * 0.4);
      g.strokeStyle = C.green; g.lineWidth = 2; g.beginPath(); g.arc(fx, fy, 6, 0, 7); g.moveTo(fx - 14, fy); g.lineTo(fx - 6, fy); g.moveTo(fx + 6, fy); g.lineTo(fx + 14, fy); g.moveTo(fx, fy - 6); g.lineTo(fx, fy - 11); g.stroke();
    }
    // Flugzeugsymbol
    g.fillStyle = '#000'; g.strokeStyle = C.yellow; g.lineWidth = 2.5;
    for (const sgn of [-1, 1]) { g.beginPath(); g.moveTo(acx + sgn * aw * 0.32, acy); g.lineTo(acx + sgn * aw * 0.12, acy); g.lineTo(acx + sgn * aw * 0.12, acy + 8); g.stroke(); }
    g.fillStyle = C.yellow; g.fillRect(acx - 3, acy - 3, 6, 6);
    // Radarhöhe
    const ra = ac.agl * FT;
    if (ra < 2500) txt(g, String(Math.max(0, Math.round(ra / (ra > 50 ? 10 : 1)) * (ra > 50 ? 10 : 1))), acx, ay + ah - fs, fs * 1.3, ra < 400 ? C.amber : C.green);
    // ILS-Ablage
    const ils = ac.ils;
    if (ils && ils.valid && ils.dme < 30) {
      const dx = clamp(-ils.locDev / 1.25, -2.4, 2.4) * aw * 0.08, dy = clamp(ils.gsDev / 0.35, -2.4, 2.4) * ah * 0.08;
      for (const d of [-2, -1, 1, 2]) { g.strokeStyle = C.white; g.lineWidth = 1.2; g.beginPath(); g.arc(acx + d * aw * 0.08, ay + ah - 6, 3, 0, 7); g.stroke(); g.beginPath(); g.arc(ax + aw - 8, acy + d * ah * 0.08, 3, 0, 7); g.stroke(); }
      g.fillStyle = C.magenta;
      g.beginPath(); g.moveTo(acx + dx, ay + ah - 12); g.lineTo(acx + dx - 7, ay + ah - 6); g.lineTo(acx + dx, ay + ah); g.lineTo(acx + dx + 7, ay + ah - 6); g.fill();
      g.beginPath(); g.moveTo(ax + aw - 14, acy + dy); g.lineTo(ax + aw - 8, acy + dy - 7); g.lineTo(ax + aw - 2, acy + dy); g.lineTo(ax + aw - 8, acy + dy + 7); g.fill();
      txt(g, `${ils.id}  ${ils.dme.toFixed(1)}NM`, ax + 4, ay + fs, fs * 0.9, C.magenta, 'left');
    }
    g.restore();
    // --- Fahrtmesserband
    const ias = ac.ias * KT;
    const tx = x + 4, ty = ay, th = ah;
    box(g, tx, ty, tapeW, th, '#2b2f36');
    g.save(); g.beginPath(); g.rect(tx, ty, tapeW, th); g.clip();
    const pps = th / 80;
    const vy = (v) => ty + th / 2 - (v - ias) * pps;
    for (let v = Math.floor((ias - 45) / 10) * 10; v < ias + 45; v += 10) {
      if (v < 0) continue;
      g.fillStyle = C.white; g.fillRect(tx + tapeW - 10, vy(v) - 1, 10, 2);
      if (v % 20 === 0) txt(g, String(v), tx + tapeW - 14, vy(v), fs, C.white, 'right');
    }
    // Stall- und Überdrehzahlbereich (Rot-Schwarz)
    if (!ac.isHeli) {
      const rho0 = 1.225, W = ac.mass * 9.81;
      const fl = ac.flapStall();
      const clmax = s.CL0 + fl.cl + s.CLa * (s.alphaStall + fl.stall);
      const vs = Math.sqrt(2 * W / (rho0 * s.S * clmax)) * KT;
      const vmoNow = Math.min(s.v.vmo, s.v.mmo * atmosphere(ac.pos.y).a * Math.sqrt(atmosphere(ac.pos.y).rho / 1.225) * KT);
      const barber = (from, to) => { const y0 = vy(to), y1 = vy(from); for (let yy = y0; yy < y1; yy += 10) { g.fillStyle = C.red; g.fillRect(tx + tapeW - 7, yy, 7, 5); g.fillStyle = '#000'; g.fillRect(tx + tapeW - 7, yy + 5, 7, 5); } };
      barber(0, vs);
      g.fillStyle = C.amber; g.fillRect(tx + tapeW - 4, vy(vs * 1.23), 4, vy(vs) - vy(vs * 1.23));
      barber(vmoNow, vmoNow + 200);
      const vfe = s.flaps[Math.round(ac.flapIdx)]?.vfe;
      if (vfe && vfe < 900) { g.fillStyle = C.amber; g.fillRect(tx + tapeW - 14, vy(vfe) - 1, 14, 3); }
      for (const [lbl, v] of [['R', s.v.vr], ['2', s.v.v2], ['F', s.v.vref]]) if (v && Math.abs(v - ias) < 40) txt(g, lbl, tx + 3, vy(v), fs * 0.8, C.cyan, 'left');
    }
    if (ac.ap.athr || ac.ap.on) { const by = vy(ac.ap.spd); g.fillStyle = C.magenta; g.beginPath(); g.moveTo(tx + tapeW, by); g.lineTo(tx + tapeW - 9, by - 6); g.lineTo(tx + tapeW - 9, by + 6); g.fill(); }
    // Trendpfeil (10 s)
    const trend = (ac.accelKts || 0) * 10;
    if (Math.abs(trend) > 2) { g.strokeStyle = C.green; g.lineWidth = 2; g.beginPath(); g.moveTo(tx + tapeW - 16, vy(ias)); g.lineTo(tx + tapeW - 16, vy(ias + trend)); g.stroke(); }
    g.restore();
    box(g, tx - 2, ty + th / 2 - fs * 0.9, tapeW - 6, fs * 1.8, '#000', C.yellow, 1.5);
    txt(g, String(Math.round(ias)), tx + tapeW - 12, ty + th / 2, fs * 1.25, C.white, 'right');
    if (ac.mach > 0.45) txt(g, '.' + String(Math.round(ac.mach * 1000)).padStart(3, '0').slice(-3, -1) + (ac.mach >= 1 ? ' M' + ac.mach.toFixed(2) : ''), tx + tapeW / 2, ty + th + fs, fs, C.green);
    if (ac.ap.athr || ac.ap.on) txt(g, String(Math.round(ac.ap.spd)), tx + tapeW / 2, ty - fs * 0.7, fs, C.magenta);
    // --- Höhenband
    const alt = ac.pos.y * FT;
    const hx = ax + aw + 6, hw2 = tapeW;
    box(g, hx, ty, hw2, th, '#2b2f36');
    g.save(); g.beginPath(); g.rect(hx, ty, hw2, th); g.clip();
    const ppa = th / 1000;
    const ay2 = (a) => ty + th / 2 - (a - alt) * ppa;
    for (let a = Math.floor((alt - 550) / 100) * 100; a < alt + 550; a += 100) {
      g.fillStyle = C.white; g.fillRect(hx, ay2(a) - 1, 8, 2);
      if (a % 500 === 0) txt(g, String(a), hx + 12, ay2(a), fs * 0.95, C.white, 'left');
    }
    const gnd = ac.groundH * FT;
    if (gnd > alt - 600) { g.fillStyle = '#9a5b2a'; g.fillRect(hx, ay2(gnd), hw2, th); }
    if (ac.ap.on) { const by = ay2(ac.ap.alt * FT); g.fillStyle = C.magenta; g.fillRect(hx, by - 5, 5, 10); }
    g.restore();
    box(g, hx + 2, ty + th / 2 - fs * 0.9, hw2 - 2, fs * 1.8, '#000', C.yellow, 1.5);
    txt(g, String(Math.round(alt / 10) * 10), hx + hw2 - 4, ty + th / 2, fs * 1.2, C.white, 'right');
    txt(g, ac.ap.on ? String(Math.round(ac.ap.alt * FT / 100) * 100) : '', hx + hw2 / 2, ty - fs * 0.7, fs, C.magenta);
    txt(g, 'STD', hx + hw2 / 2, ty + th + fs, fs, C.cyan);
    // --- Variometer
    const vx = hx + hw2 + 4;
    box(g, vx, ty + th * 0.1, vsiW, th * 0.8, '#2b2f36');
    const fpm = ac.vs * FPM;
    const vmap = (f) => { const a = Math.abs(f), sgn = Math.sign(f); const r = a <= 1000 ? a / 1000 * 0.5 : a <= 2000 ? 0.5 + (a - 1000) / 1000 * 0.25 : 0.75 + (Math.min(a, 6000) - 2000) / 4000 * 0.25; return ty + th / 2 - sgn * r * th * 0.4; };
    for (const f of [-6000, -2000, -1000, -500, 0, 500, 1000, 2000, 6000]) { g.fillStyle = C.white; g.fillRect(vx, vmap(f) - 0.5, 5, 1.5); if (Math.abs(f) >= 1000) txt(g, String(Math.abs(f) / 1000), vx + vsiW - 3, vmap(f), fs * 0.75, C.white, 'right'); }
    g.strokeStyle = Math.abs(fpm) > 6000 ? C.amber : C.green; g.lineWidth = 2.5; g.beginPath(); g.moveTo(vx + vsiW + 4, ty + th / 2); g.lineTo(vx + 2, vmap(fpm)); g.stroke();
    if (Math.abs(fpm) > 200) txt(g, String(Math.round(Math.abs(fpm) / 100)), vx + vsiW / 2, fpm > 0 ? ty + th * 0.06 : ty + th * 0.94, fs * 0.85, C.green);
    // --- Kursband
    const hy = y + h - fs * 2.0, hdg = ac.heading;
    g.save(); g.beginPath(); g.rect(ax, hy, aw, fs * 2); g.clip();
    box(g, ax, hy, aw, fs * 2, '#2b2f36');
    const pph = aw / 60;
    for (let a = Math.floor((hdg - 32) / 5) * 5; a < hdg + 32; a += 5) {
      const hx2 = acx + (a - hdg) * pph;
      g.fillStyle = C.white; g.fillRect(hx2 - 0.75, hy, 1.5, a % 10 === 0 ? 8 : 4);
      if (a % 10 === 0) txt(g, String(wrap360(a) / 10 | 0).padStart(2, '0'), hx2, hy + fs * 1.3, fs * 0.9);
    }
    if (ac.ap.on) { const bx = acx + wrap180(ac.ap.hdg - hdg) * pph; g.fillStyle = C.magenta; g.fillRect(bx - 5, hy, 10, 5); }
    g.restore();
    g.fillStyle = C.yellow; g.fillRect(acx - 1, hy - 4, 2, 12);
    // --- FMA
    const fw = w / 5;
    const fma = this.fmaText(ac);
    fma.forEach((col, i) => { col.forEach((line, j) => { if (line) txt(g, line[0], x + fw * (i + 0.5), y + fs * (0.9 + j * 1.1), fs * 0.95, line[1] || C.green); }); if (i) { g.fillStyle = '#555'; g.fillRect(x + fw * i, y + 2, 1, fmaH - 2); } });
    g.fillStyle = '#555'; g.fillRect(x, y + fmaH, w, 1);
    g.restore();
  }

  fmaText(ac) {
    const ap = ac.ap;
    const thr = ac.isHeli ? '' : ap.athr ? (ap.flare && ac.agl < 8 ? 'IDLE' : 'SPEED') : ac.ctl.thr < -0.02 ? 'REV' : ac.ctl.thr > 0.97 ? (ac.abLevel > 0.1 ? 'AB' : 'TOGA') : 'MAN';
    let vert = '', lat = '';
    if (ap.on) {
      vert = ap.flare ? 'FLARE' : ap.gsCap ? 'G/S' : ap.vsMode && Math.abs(ap.alt - ac.pos.y) > 60 ? 'V/S' : Math.abs(ap.alt - ac.pos.y) > 60 ? 'ALT*' : 'ALT';
      lat = ap.locCap ? 'LOC' : 'HDG';
    }
    const arm = ap.on && ap.app && !ap.gsCap ? ['G/S', C.cyan] : null;
    const larm = ap.on && ap.app && !ap.locCap ? ['LOC', C.cyan] : null;
    const law = ac.isHeli ? (ac.sasOn ? 'SAS' : 'SAS OFF') : (ac.spec.fbw ? (ac.fbwOn ? 'NORM' : 'DIRECT') : 'CONV');
    return [
      [[thr, thr === 'REV' ? C.amber : C.green]],
      [[vert], arm],
      [[lat], larm],
      [[law, law === 'DIRECT' || law === 'SAS OFF' ? C.amber : C.white]],
      [[ap.on ? 'AP1' : '', C.white], [ap.athr ? 'A/THR' : '', C.white]],
    ];
  }

  // ---------------------------------------------------------------- EICAS
  eicas(g, x, y, w, h, ac) {
    box(g, x, y, w, h, '#000', '#444', 2);
    const s = ac.spec, fs = Math.max(9, Math.min(13, h * 0.055));
    const arcG = (cx, cy, r, v, max, red, label, unit) => {
      const a0 = -140, a1 = 60, ang = (q) => a0 + clamp(q / max, 0, 1.05) * (a1 - a0);
      arc(g, cx, cy, r, a0, a1, 2, C.white);
      arc(g, cx, cy, r, ang(red), a1 + 5, 3, C.red);
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, (a0 - 90) * DEG, (ang(v) - 90) * DEG); g.closePath(); g.fill();
      tick(g, cx, cy, 0, r, ang(v), 2.5, v >= red ? C.red : C.white);
      box(g, cx + 2, cy - fs * 1.2, r * 1.05, fs * 1.3, '#000', '#888');
      txt(g, unit(v), cx + r * 1.02, cy - fs * 0.55, fs, v >= red ? C.red : C.green, 'right');
      txt(g, label, cx, cy + r * 0.55, fs * 0.8, C.cyan);
    };
    const r = Math.min(w / 5.2, h * 0.16);
    if (ac.isHeli) {
      arcG(x + w * 0.27, y + r + 10, r, ac.nr * 100, 110, 106, 'NR', (v) => v.toFixed(0));
      arcG(x + w * 0.72, y + r + 10, r, ac.torque, 110, 100, 'TRQ', (v) => v.toFixed(0));
      arcG(x + w * 0.27, y + r * 3 + 16, r, ac.engines[0].n1 * 100, 110, 104, 'N1', (v) => v.toFixed(1));
      arcG(x + w * 0.72, y + r * 3 + 16, r, ac.engines[0].egt, 1000, 900, 'TOT', (v) => v.toFixed(0));
    } else {
      const n = ac.engines.length;
      ac.engines.forEach((e, i) => {
        const cx = x + w * (n === 1 ? 0.5 : i ? 0.72 : 0.27);
        arcG(cx, y + r + 10, r, e.n1 * 100, 110, 104, 'N1', (v) => v.toFixed(1));
        arcG(cx, y + r * 3 + 12, r * 0.8, e.egt, 1100, 1000, 'EGT', (v) => v.toFixed(0));
      });
      if (ac.rev > 0.1) txt(g, 'REV', x + w / 2, y + r + 10, fs * 1.2, ac.rev > 0.9 ? C.green : C.amber);
      if (ac.abLevel > 0.05) txt(g, 'AB', x + w / 2, y + r + 10, fs * 1.2, C.amber);
    }
    let ly = y + r * 4 + 22;
    const line = (a, b, col = C.green) => { txt(g, a, x + 8, ly, fs, C.white, 'left'); txt(g, b, x + w - 8, ly, fs, col, 'right'); ly += fs * 1.35; };
    line('FF KG/H', String(Math.round(ac.fuelFlow * 3600)));
    line('FUEL KG', String(Math.round(ac.fuel)), ac.fuel < s.fuelMax * 0.1 ? C.amber : C.green);
    if (!ac.isHeli) {
      line('FLAPS', s.flaps[Math.round(ac.flap)]?.name ?? '-', Math.abs(ac.flap - ac.flapIdx) > 0.02 ? C.amber : C.green);
      line('SPLR', ac.spoiler > 0.02 ? Math.round(ac.spoiler * 100) + '%' : ac.spoilerArm ? 'ARM' : 'RET', ac.spoiler > 0.02 ? C.amber : C.green);
      line('TRIM', ((ac.trimDisp ?? ac.trim) * -10).toFixed(1), C.green);
    } else {
      line('COLL', Math.round((ac.collEff ?? ac.collective) * 100) + '%');
      line('ROTOR', ac.nr > 0.95 ? 'GOV' : ac.nr > 0.1 ? 'SPOOL' : 'STOP', ac.nr < 0.9 && ac.nr > 0.1 ? C.amber : C.green);
    }
  }

  // ---------------------------------------------------------------- Hebel & Anzeigen
  levers(g, x, y, w, h, ac) {
    roundRect(g, x, y, w, h, 6); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fill();
    const fs = Math.max(8, Math.min(11, h * 0.05));
    const s = ac.spec;
    // Schubhebel / Kollektiv
    const qx = x + 6, qw = w * 0.4, qy = y + 16, qh = h - 34;
    txt(g, ac.isHeli ? 'COLLECTIVE' : 'THRUST', qx + qw / 2, y + 8, fs, '#b8bec6', 'center', FONT2);
    const n = ac.isHeli ? 1 : Math.max(1, ac.engines.length);
    const posY = (v) => qy + qh * (ac.isHeli ? 1 - v : (1 - (v + (s.reverse ? 0.35 : 0)) / (1 + (s.reverse ? 0.35 : 0))));
    for (let i = 0; i < n; i++) {
      const lx = qx + qw * (i + 0.5) / n;
      box(g, lx - 3, qy, 6, qh, '#0a0a0a', '#333');
    }
    if (!ac.isHeli) {
      for (const [lbl, v] of [['TOGA', 1], ['CL', 0.85], ['IDLE', 0]]) { const yy = posY(v); g.fillStyle = '#666'; g.fillRect(qx, yy - 0.5, qw, 1); txt(g, lbl, qx + qw + 2, yy, fs * 0.8, '#9aa', 'left'); }
      if (s.reverse) txt(g, 'REV', qx + qw + 2, posY(-0.3), fs * 0.8, C.amber, 'left');
      if (s.abRatio > 1) txt(g, ac.ab ? 'AB ON' : 'AB', qx + qw + 2, qy + 4, fs * 0.8, ac.ab ? C.amber : '#9aa', 'left');
    }
    const tv = ac.isHeli ? (ac.collEff ?? ac.collective) : ac.ctl.thr;
    for (let i = 0; i < n; i++) {
      const lx = qx + qw * (i + 0.5) / n, ly = posY(tv);
      const kg = g.createLinearGradient(lx - 12, 0, lx + 12, 0); kg.addColorStop(0, '#2b2b2b'); kg.addColorStop(0.5, '#6a6a6a'); kg.addColorStop(1, '#2b2b2b');
      g.fillStyle = kg; roundRect(g, lx - 12, ly - 7, 24, 14, 3); g.fill();
      g.fillStyle = tv < 0 ? C.amber : '#ddd'; g.fillRect(lx - 9, ly - 1, 18, 2);
    }
    txt(g, ac.isHeli ? Math.round(tv * 100) + '%' : (tv < 0 ? 'REV ' : '') + Math.round(Math.abs(tv) * 100) + '%', qx + qw / 2, y + h - 8, fs, C.white);
    // rechte Spalte: Klappen, Fahrwerk, Spoiler, Trimmung, Parkbremse
    const cx0 = x + w * 0.52, cw = w * 0.46;
    let cy = y + 8;
    if (!ac.isHeli) {
      txt(g, 'FLAPS', cx0 + cw / 2, cy, fs, '#b8bec6', 'center', FONT2); cy += 6;
      const fl = s.flaps, fh = h * 0.3;
      box(g, cx0 + 6, cy, 5, fh, '#0a0a0a', '#333');
      fl.forEach((f, i) => { const yy = cy + fh * i / Math.max(1, fl.length - 1); g.fillStyle = '#777'; g.fillRect(cx0 + 2, yy - 0.5, 13, 1); txt(g, f.name, cx0 + 18, yy, fs * 0.85, i === ac.flapIdx ? C.white : '#8a9099', 'left'); });
      const ky = cy + fh * ac.flapIdx / Math.max(1, fl.length - 1);
      g.fillStyle = '#d8d8d8'; roundRect(g, cx0, ky - 5, 18, 10, 2); g.fill();
      const ay = cy + fh * ac.flap / Math.max(1, fl.length - 1);
      g.fillStyle = C.green; g.beginPath(); g.moveTo(cx0 + cw - 4, ay); g.lineTo(cx0 + cw - 12, ay - 5); g.lineTo(cx0 + cw - 12, ay + 5); g.fill();
      cy += fh + 14;
      // Fahrwerk
      txt(g, 'GEAR', cx0 + cw / 2, cy, fs, '#b8bec6', 'center', FONT2); cy += 10;
      const gp = ac.gearPos, lamp = gp > 0.999 ? C.green : gp > 0.001 ? C.red : '#222';
      const lr = Math.min(7, cw / 10);
      [[cx0 + cw / 2, cy + lr], [cx0 + cw / 2 - lr * 2.6, cy + lr * 3], [cx0 + cw / 2 + lr * 2.6, cy + lr * 3]].forEach(([lx, ly]) => {
        g.fillStyle = lamp; g.beginPath(); g.arc(lx, ly, lr, 0, 7); g.fill(); g.strokeStyle = '#555'; g.lineWidth = 1; g.stroke();
        if (lamp !== '#222') { g.shadowColor = lamp; g.shadowBlur = 8; g.fill(); g.shadowBlur = 0; }
      });
      // Hebel
      const lx = cx0 + cw - 10, lyTop = cy, lyBot = cy + lr * 4;
      g.fillStyle = '#0a0a0a'; g.fillRect(lx - 2, lyTop, 4, lyBot - lyTop);
      const knob = ac.gearDown ? lyBot : lyTop;
      g.fillStyle = '#e8e8e8'; g.beginPath(); g.arc(lx, knob, 6, 0, 7); g.fill(); g.strokeStyle = '#222'; g.stroke();
      cy += lr * 4 + 14;
      txt(g, 'SPLR ' + (ac.spoiler > 0.02 ? Math.round(ac.spoiler * 100) + '%' : ac.spoilerArm ? 'ARM' : 'RET'), cx0 + cw / 2, cy, fs, ac.spoiler > 0.02 ? C.amber : ac.spoilerArm ? C.green : '#b8bec6', 'center'); cy += fs * 1.5;
      // Trimmung
      const tr = ac.trimDisp ?? ac.trim;
      txt(g, 'TRIM', cx0 + 4, cy, fs * 0.9, '#b8bec6', 'left', FONT2);
      box(g, cx0 + cw * 0.42, cy - 4, cw * 0.54, 8, '#0a0a0a', '#333');
      g.fillStyle = C.green; g.fillRect(cx0 + cw * 0.42 + cw * 0.27 + clamp(tr, -1, 1) * cw * 0.25 - 2, cy - 6, 4, 12);
      cy += fs * 1.4;
    } else {
      txt(g, 'SKIDS', cx0 + cw / 2, cy + 4, fs, '#b8bec6', 'center', FONT2); cy += fs * 2;
      txt(g, ac.sasOn ? 'SAS ON' : 'SAS OFF', cx0 + cw / 2, cy, fs, ac.sasOn ? C.green : C.amber); cy += fs * 1.6;
      txt(g, 'PEDAL', cx0 + cw / 2, cy, fs * 0.9, '#b8bec6', 'center', FONT2); cy += fs;
      box(g, cx0 + 6, cy, cw - 12, 8, '#0a0a0a', '#333');
      g.fillStyle = C.green; g.fillRect(cx0 + cw / 2 + clamp(ac.surf?.pedal ?? 0, -1, 1) * (cw / 2 - 8) - 2, cy - 2, 4, 12); cy += fs * 2;
      txt(g, 'CYCLIC', cx0 + cw / 2, cy, fs * 0.9, '#b8bec6', 'center', FONT2); cy += fs * 0.6;
      const cs = Math.min(cw * 0.6, h * 0.25);
      box(g, cx0 + cw / 2 - cs / 2, cy, cs, cs, '#0a0a0a', '#333');
      g.fillStyle = C.green; g.beginPath(); g.arc(cx0 + cw / 2 + clamp(ac.surf?.cr ?? 0, -1, 1) * cs / 2.2, cy + cs / 2 - clamp(ac.surf?.cp ?? 0, -1, 1) * cs / 2.2, 4, 0, 7); g.fill();
      cy += cs + 8;
    }
    const pb = ac.parkBrake, br = ac.ctl.brake > 0.1;
    box(g, cx0 + 4, y + h - 22, cw - 8, 16, pb ? '#5a0000' : br ? '#4a3a00' : '#111', '#444');
    txt(g, pb ? 'PARK BRK' : br ? 'BRAKES' : 'BRK OFF', cx0 + cw / 2, y + h - 14, fs * 0.9, pb ? C.red : br ? C.amber : '#777');
  }

  annunciators(g, x, y, w, h, ac, extra = {}) {
    const W = extra.warn || {};
    const lamps = [
      ['MASTER WARN', W.master && this.flash, C.red], ['MASTER CAUT', W.caution, C.amber],
      ['STALL', W.stall, C.red], ['OVERSPEED', W.overspeed, C.red],
      ['TERRAIN', W.pullup || W.terrain, C.red], ['GEAR', W.gear, C.red],
      ['AP', ac.ap.on, C.green], [ac.isHeli ? 'ALT HOLD' : 'A/THR', ac.isHeli ? ac.ap.on : ac.ap.athr, C.green],
      ['LOC', ac.ap.locCap, C.green], ['G/S', ac.ap.gsCap, C.green],
      [ac.isHeli ? 'LOW NR' : 'REV', ac.isHeli ? W.lowrpm : ac.rev > 0.1, C.amber], [ac.spec.abRatio > 1 ? 'AB' : 'SPLR', ac.spec.abRatio > 1 ? ac.abLevel > 0.05 : ac.spoiler > 0.02, C.amber],
      ['PARK BRK', ac.parkBrake, C.amber], ['FUEL LOW', ac.fuel < ac.spec.fuelMax * 0.08, C.amber],
      ['ENG OFF', ac.engines.some((e) => !e.running), C.amber], [ac.isHeli ? 'SAS OFF' : 'DIRECT LAW', ac.isHeli ? !ac.sasOn : (ac.spec.fbw && !ac.fbwOn), C.amber],
    ];
    const cols = w > 190 ? 2 : 1, rows = Math.ceil(lamps.length / cols);
    const lw = (w - 6 * (cols + 1)) / cols, lh = Math.min(24, (h - 4 * (rows + 1)) / rows);
    const fs = Math.max(7, Math.min(11, lh * 0.5));
    lamps.forEach(([label, on, col], i) => {
      const cx = x + 6 + (i % cols) * (lw + 6), cy = y + 4 + Math.floor(i / cols) * (lh + 4);
      g.fillStyle = on ? col : '#16181b'; roundRect(g, cx, cy, lw, lh, 3); g.fill();
      g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
      if (on) { g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(cx + 2, cy + 2, lw - 4, lh * 0.3); }
      txt(g, label, cx + lw / 2, cy + lh / 2 + 1, fs, on ? '#101010' : '#4a4f56', 'center', FONT2);
    });
  }
}

// ------------------------------------------------------------------ HUD
export class HUD {
  constructor(canvas) { this.cv = canvas; this.g = canvas.getContext('2d'); }
  resize(w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    this.cv.style.width = w + 'px'; this.cv.style.height = h + 'px';
  }
  clear() { this.g.setTransform(1, 0, 0, 1, 0, 0); this.g.clearRect(0, 0, this.cv.width, this.cv.height); }
  draw(ac, fovDeg, show) {
    this.clear();
    if (!show) return;
    const g = this.g; g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const W = this.w, H = this.h, cx = W / 2, cy = H / 2;
    const ppr = (H / 2) / Math.tan(fovDeg * DEG / 2);
    const col = '#6dff9c';
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.6;
    g.shadowColor = 'rgba(80,255,140,0.6)'; g.shadowBlur = 4;
    const fs = Math.max(12, H * 0.022);
    g.font = `${fs}px ${FONT}`;
    const box2 = Math.min(W, H) * 0.34;
    g.save(); g.beginPath(); g.rect(cx - box2, cy - box2 * 0.85, box2 * 2, box2 * 1.7); g.clip();
    // Nickleiter
    g.save(); g.translate(cx, cy); g.rotate(-ac.bank);
    const p = ac.pitch;
    for (let d = -90; d <= 90; d += 5) {
      const yy = Math.tan((p - d * DEG)) * ppr;
      if (Math.abs(p - d * DEG) > 0.6) continue;
      const wd = d === 0 ? box2 * 0.9 : box2 * 0.28, gap = box2 * 0.08;
      if (d < 0) g.setLineDash([8, 6]);
      g.beginPath(); g.moveTo(-wd, yy); g.lineTo(-gap, yy); g.moveTo(gap, yy); g.lineTo(wd, yy);
      if (d) { const t = d > 0 ? 8 : -8; g.moveTo(-wd, yy); g.lineTo(-wd, yy + t); g.moveTo(wd, yy); g.lineTo(wd, yy + t); }
      g.stroke(); g.setLineDash([]);
      if (d) { g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(String(d), -wd - 6, yy); g.textAlign = 'left'; g.fillText(String(d), wd + 6, yy); }
    }
    g.restore();
    // Flugbahnmarker
    const fx = cx + Math.tan(-(ac.beta || 0)) * ppr * 0 + Math.tan(wrap180(ac.track - ac.heading) * DEG) * ppr * (ac.gs > 20 ? 1 : 0);
    const fy = cy + Math.tan(ac.pitch - ac.fpa) * ppr;
    g.beginPath(); g.arc(fx, fy, 8, 0, 7); g.moveTo(fx - 22, fy); g.lineTo(fx - 8, fy); g.moveTo(fx + 8, fy); g.lineTo(fx + 22, fy); g.moveTo(fx, fy - 8); g.lineTo(fx, fy - 16); g.stroke();
    g.restore();
    // Boresight "W"
    g.beginPath(); g.moveTo(cx - 20, cy); g.lineTo(cx - 10, cy); g.lineTo(cx - 5, cy + 8); g.lineTo(cx, cy); g.lineTo(cx + 5, cy + 8); g.lineTo(cx + 10, cy); g.lineTo(cx + 20, cy); g.stroke();
    // Geschwindigkeit & Höhe
    const bx = box2 * 1.05;
    g.textBaseline = 'middle';
    g.strokeRect(cx - bx - 80, cy - 14, 76, 28); g.textAlign = 'right'; g.fillText(String(Math.round(ac.ias * KT)), cx - bx - 10, cy);
    g.strokeRect(cx + bx + 4, cy - 14, 90, 28); g.textAlign = 'right'; g.fillText(String(Math.round(ac.pos.y * FT / 10) * 10), cx + bx + 88, cy);
    g.textAlign = 'left';
    g.fillText('M ' + ac.mach.toFixed(2), cx - bx - 80, cy + 34);
    g.fillText('G ' + (ac.nz ?? 1).toFixed(1), cx - bx - 80, cy + 34 + fs * 1.3);
    g.fillText('α ' + ((ac.alpha || 0) * RAD).toFixed(1), cx - bx - 80, cy + 34 + fs * 2.6);
    g.fillText('VS ' + Math.round(ac.vs * FPM), cx + bx + 4, cy + 34);
    if (ac.agl * FT < 3000) g.fillText('R ' + Math.round(ac.agl * FT), cx + bx + 4, cy + 34 + fs * 1.3);
    // Kursband
    const hy = cy - box2 * 0.95, pph = box2 * 1.6 / 40;
    g.textAlign = 'center';
    for (let a = Math.floor((ac.heading - 20) / 5) * 5; a <= ac.heading + 20; a += 5) {
      const hx = cx + (a - ac.heading) * pph;
      g.beginPath(); g.moveTo(hx, hy); g.lineTo(hx, hy - (a % 10 === 0 ? 10 : 5)); g.stroke();
      if (a % 10 === 0) g.fillText(String(wrap360(a) / 10 | 0).padStart(2, '0'), hx, hy - 20);
    }
    g.beginPath(); g.moveTo(cx, hy + 2); g.lineTo(cx - 6, hy + 10); g.lineTo(cx + 6, hy + 10); g.closePath(); g.stroke();
    if (ac.ap.on) g.fillText('AP ' + (ac.ap.locCap ? 'LOC' : 'HDG') + ' ' + (ac.ap.gsCap ? 'G/S' : 'ALT'), cx, cy + box2 * 0.95);
    g.shadowBlur = 0;
  }
}

// ------------------------------------------------------------------ Vollbild-Karte
export class MapView {
  constructor(canvas, world, overview) { this.cv = canvas; this.g = canvas.getContext('2d'); this.world = world; this.overview = overview; this.hot = []; }
  draw(ac) {
    const cv = this.cv, g = this.g;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d1a22'; g.fillRect(0, 0, W, H);
    const S = Math.min(W, H) - 40, ox = (W - S) / 2, oy = (H - S) / 2;
    const P = (x, z) => [ox + (x + HALF) / SIZE * S, oy + (z + HALF) / SIZE * S];
    g.drawImage(this.overview, ox, oy, S, S);
    g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 1;
    for (let k = -20000; k <= 20000; k += 5000) { let [a, b] = P(k, -HALF); let [c, d] = P(k, HALF); g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); [a, b] = P(-HALF, k); [c, d] = P(HALF, k); g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); }
    this.hot = [];
    for (const c of this.world.cities) { const [x, y] = P(c.x, c.z); txt(g, c.name, x, y, 14, '#fff3c4', 'center', FONT2); }
    for (const v of this.world.villages) { const [x, y] = P(v.x, v.z); g.fillStyle = '#ffe9b0'; g.fillRect(x - 2, y - 2, 4, 4); txt(g, v.name, x + 6, y, 10, 'rgba(255,240,200,0.85)', 'left', FONT2); }
    for (const ap of this.world.airports) {
      const [x, y] = P(ap.x, ap.z);
      g.fillStyle = 'rgba(0,0,0,0.55)'; roundRect(g, x + 10, y - 26, 150, 38, 5); g.fill();
      txt(g, `${ap.icao}  ${ap.ends[0].name}/${ap.ends[1].name}`, x + 16, y - 16, 12, C.cyan, 'left');
      txt(g, `Flughafen ${ap.name}`, x + 16, y + 0, 11, '#e6e6e6', 'left', FONT2);
      g.strokeStyle = C.cyan; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 9, 0, 7); g.stroke();
      this.hot.push({ x, y, ap });
    }
    if (ac) {
      const [x, y] = P(ac.pos.x, ac.pos.z);
      g.save(); g.translate(x, y); g.rotate(ac.heading * DEG);
      g.fillStyle = C.yellow; g.beginPath(); g.moveTo(0, -12); g.lineTo(8, 8); g.lineTo(0, 4); g.lineTo(-8, 8); g.closePath(); g.fill();
      g.restore();
    }
    txt(g, 'N ↑   Raster 5 km   ·   Klick auf einen Flughafen = dort auf der Startbahn beginnen   ·   [M] schließen', W / 2, H - 14, 12, '#9fb3c2', 'center', FONT2);
  }
  pick(mx, my) {
    for (const h of this.hot) if (Math.hypot(mx - h.x, my - h.y) < 22) return h.ap;
    return null;
  }
}
