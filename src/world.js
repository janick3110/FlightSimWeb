// Prozedurale Welt: Höhenfeld, Flughäfen, Städte, Dörfer, Straßennetz, Landnutzung (reine Daten)
import { mulberry32, Simplex, clamp, lerp, smoothstep, hash2, wrap360 } from './util.js';

export const N = 1024;            // Zellen pro Seite
export const CELL = 40;           // Meter pro Zelle
export const SIZE = N * CELL;     // 40.96 km
export const HALF = SIZE / 2;
export const NV = N + 1;

export const LU = { MEADOW: 0, FARM: 1, FOREST: 2, URBAN: 3, ROCK: 4, WATER: 5, BEACH: 6, SNOW: 7 };

const PRE = ['Alt', 'Neu', 'Ober', 'Unter', 'Groß', 'Klein', 'Hohen', 'Wald', 'Berg', 'Linden', 'Rosen', 'Wester', 'Oster',
  'Kirch', 'Mühl', 'Rot', 'Schön', 'Frei', 'Eichen', 'Buchen', 'Stein', 'Hassel', 'Tann', 'Birken', 'Sonnen', 'Falken',
  'Hirsch', 'Wolfs', 'Adler', 'Hagen', 'Kalten', 'Weiden', 'Erlen', 'Brunn', 'Marien', 'Hell'];
const SUF = ['berg', 'burg', 'dorf', 'hausen', 'heim', 'feld', 'bach', 'stadt', 'au', 'kirchen', 'ingen', 'hofen', 'furt',
  'born', 'brück', 'walde', 'wang', 'see', 'tal', 'stein', 'hain', 'rode'];

export class World {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.rand = mulberry32(this.seed);
    const r = this.rand;
    this.nA = new Simplex(r); this.nB = new Simplex(r); this.nC = new Simplex(r);
    this.nD = new Simplex(r); this.nE = new Simplex(r); this.nF = new Simplex(r);
    this.H = new Float32Array(NV * NV);
    this.clear = new Uint8Array(NV * NV);
    this.urban = new Uint8Array(NV * NV);
    this.protect = new Uint8Array(NV * NV);
    this.landuse = new Uint8Array(NV * NV);
    this.airports = []; this.cities = []; this.villages = [];
    this.nodes = []; this.edges = [];
    this.buildings = []; this.houses = []; this.parkTrees = []; this.streetLights = [];
    this.runwayEnds = [];
    this.usedNames = new Set();
  }

  async generate(progress = () => {}) {
    const tick = () => new Promise((res) => setTimeout(res, 0));
    progress('Gelände wird geformt …', 0.05); await tick();
    this.genHeights();
    progress('Flughäfen werden gebaut …', 0.25); await tick();
    this.placeAirports();
    progress('Städte und Dörfer werden gegründet …', 0.32); await tick();
    this.placeCities();
    this.placeVillages();
    this.flattenAll();
    progress('Straßennetz wird geplant …', 0.4); await tick();
    this.buildRoads();
    this.buildCityStreets();
    progress('Gebäude werden errichtet …', 0.5); await tick();
    this.layoutCityBuildings();
    this.layoutVillages();
    this.computeLanduse();
  }

  // ---------- Namen ----------
  makeName() {
    for (let t = 0; t < 200; t++) {
      const n = PRE[Math.floor(this.rand() * PRE.length)] + SUF[Math.floor(this.rand() * SUF.length)];
      if (!this.usedNames.has(n)) { this.usedNames.add(n); return n; }
    }
    return 'Ort' + this.usedNames.size;
  }

  // ---------- Höhen ----------
  genHeights() {
    const { nA, nB, nC, nD, nE, nF } = this;
    const H = this.H;
    for (let j = 0; j < NV; j++) {
      const z = -HALF + j * CELL;
      for (let i = 0; i < NV; i++) {
        const x = -HALF + i * CELL;
        const wx = x + 1600 * nA.noise(x / 9000, z / 9000);
        const wz = z + 1600 * nB.noise(x / 9000 + 31.7, z / 9000 - 12.3);
        const r = Math.hypot(wx, wz) / 17200 + 0.2 * nC.fbm(x / 7000, z / 7000, 3);
        const land = smoothstep(1.0, 0.7, r);
        const cont = nD.fbm(wx / 12000, wz / 12000, 3);
        const hills = nE.fbm(wx / 2600, wz / 2600, 4);
        const mMask = smoothstep(0.02, 0.42, nA.fbm(wx / 15000 + 5.2, wz / 15000 - 3.1, 3));
        const rid = nF.ridged(wx / 6200, wz / 6200, 5);
        let h = 22 + 120 * (cont * 0.5 + 0.5) + 55 * hills + mMask * (rid * rid * 2500 + 260 * Math.max(0, hills));
        h = h * land + (land - 1) * 160;
        H[j * NV + i] = h;
      }
    }
  }

  idx(i, j) { return j * NV + i; }

  heightAt(x, z) {
    const fx = (x + HALF) / CELL, fz = (z + HALF) / CELL;
    if (fx < 0 || fz < 0 || fx >= N || fz >= N) return -160;
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j;
    const k = j * NV + i, H = this.H;
    const ha = H[k], hb = H[k + 1], hc = H[k + NV], hd = H[k + NV + 1];
    if (u + v <= 1) return ha + (hb - ha) * u + (hc - ha) * v;
    return hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  }

  normalAt(x, z, out) {
    const e = 2;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -hx / (2 * e), nz = -hz / (2 * e);
    const l = Math.hypot(nx, 1, nz);
    out.x = nx / l; out.y = 1 / l; out.z = nz / l;
    return out;
  }

  vertexSlope(i, j) {
    const H = this.H;
    const i0 = Math.max(0, i - 1), i1 = Math.min(N, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(N, j + 1);
    const dx = (H[j * NV + i1] - H[j * NV + i0]) / ((i1 - i0) * CELL);
    const dz = (H[j1 * NV + i] - H[j0 * NV + i]) / ((j1 - j0) * CELL);
    return Math.hypot(dx, dz);
  }

  // ---------- Flughäfen ----------
  apToWorld(ap, u, v) { return { x: ap.x + ap.dir.x * u + ap.perp.x * v, z: ap.z + ap.dir.z * u + ap.perp.z * v }; }
  apToLocal(ap, x, z) {
    const dx = x - ap.x, dz = z - ap.z;
    return { u: dx * ap.dir.x + dz * ap.dir.z, v: dx * ap.perp.x + dz * ap.perp.z };
  }

  placeAirports() {
    const specs = [
      { type: 'intl', len: 3400, width: 60, taxiV: 200, taxiW: 25, apronLen: 1300, apronD: 210 },
      { type: 'regional', len: 2500, width: 45, taxiV: 160, taxiW: 20, apronLen: 750, apronD: 160 },
      { type: 'regional', len: 2200, width: 45, taxiV: 150, taxiW: 20, apronLen: 600, apronD: 150 },
      { type: 'small', len: 1300, width: 30, taxiV: 95, taxiW: 14, apronLen: 320, apronD: 100 },
    ];
    for (const s of specs) {
      let best = null;
      for (let t = 0; t < 700; t++) {
        const rr = Math.sqrt(this.rand()) * 14500, a = this.rand() * Math.PI * 2;
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        const hdg = Math.floor(this.rand() * 180);
        if (this.airports.some((o) => Math.hypot(o.x - x, o.z - z) < 8500)) continue;
        const h0 = hdg * Math.PI / 180;
        const dir = { x: Math.sin(h0), z: -Math.cos(h0) }, perp = { x: Math.cos(h0), z: Math.sin(h0) };
        const vEnd = s.taxiV + 15 + s.apronD + 300;
        let mn = 1e9, mx = -1e9, sum = 0, n = 0, ok = true;
        for (let u = -s.len / 2 - 400; u <= s.len / 2 + 400 && ok; u += 110) {
          for (let v = -250; v <= vEnd; v += 110) {
            const h = this.heightAt(x + dir.x * u + perp.x * v, z + dir.z * u + perp.z * v);
            if (h < 5 || h > 650) { ok = false; break; }
            mn = Math.min(mn, h); mx = Math.max(mx, h); sum += h; n++;
          }
        }
        if (!ok) continue;
        // Anflugkorridore beider Richtungen müssen unter dem 3°-Gleitpfad frei sein
        const elevEst = sum / n;
        let blocked = 0;
        for (const sg of [-1, 1]) {
          const tx = x + dir.x * sg * s.len / 2, tz = z + dir.z * sg * s.len / 2;
          for (let d = 400; d <= 16000; d += 400) for (const lat of [-350, 0, 350]) {
            const px = tx + dir.x * sg * d + perp.x * lat, pz = tz + dir.z * sg * d + perp.z * lat;
            const gp = elevEst + Math.tan(3 * Math.PI / 180) * (d + 300) - (d < 3000 ? 25 : 90);
            if (this.heightAt(px, pz) > gp) blocked++;
          }
        }
        if (blocked > 0 && t < 600) continue;
        const score = (mx - mn) + (sum / n) * 0.03 + blocked * 50;
        if (!best || score < best.score) best = { x, z, hdg, dir, perp, score, elev: Math.max(6, sum / n) };
      }
      if (!best) continue;
      const name = this.makeName();
      const ap = {
        ...s, name, x: best.x, z: best.z, hdg: best.hdg, dir: best.dir, perp: best.perp,
        elev: Math.round(best.elev * 10) / 10,
        icao: ('ED' + name.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) + name.replace(/[^A-Za-z]/g, '').toUpperCase().slice(-1)),
      };
      // doppelte ICAO vermeiden
      while (this.airports.some((o) => o.icao === ap.icao)) ap.icao = 'ED' + String.fromCharCode(65 + Math.floor(this.rand() * 26)) + String.fromCharCode(65 + Math.floor(this.rand() * 26));
      const apronV0 = s.taxiV + 15, apronV1 = apronV0 + s.apronD;
      ap.apron = { u0: -s.apronLen / 2, u1: s.apronLen / 2, v0: apronV0, v1: apronV1 };
      ap.paved = [
        { u0: -s.len / 2 - 5, u1: s.len / 2 + 5, v0: -s.width / 2 - 4, v1: s.width / 2 + 4 },
        { u0: -s.len / 2, u1: s.len / 2, v0: s.taxiV - s.taxiW / 2 - 3, v1: s.taxiV + s.taxiW / 2 + 3 },
        { ...ap.apron },
      ];
      const conns = s.type === 'intl' ? [-0.47, -0.2, 0, 0.2, 0.47] : s.type === 'regional' ? [-0.47, 0, 0.47] : [-0.46, 0.46];
      ap.connectors = conns.map((f) => f * s.len);
      for (const cu of ap.connectors) ap.paved.push({ u0: cu - s.taxiW / 2 - 3, u1: cu + s.taxiW / 2 + 3, v0: 0, v1: s.taxiV });
      ap.flat = { u0: -s.len / 2 - 450, u1: s.len / 2 + 450, v0: -260, v1: apronV1 + 260 };
      const acc = this.apToWorld(ap, 0, apronV1 + 230);
      ap.access = { x: acc.x, z: acc.z };
      const n1 = ((best.hdg / 10) | 0) || 36; const d1 = Math.round(best.hdg / 10) || 36;
      const dA = d1, dB = ((d1 + 18 - 1) % 36) + 1;
      const tA = this.apToWorld(ap, -s.len / 2, 0), tB = this.apToWorld(ap, s.len / 2, 0);
      ap.ends = [
        { name: String(dA).padStart(2, '0'), x: tA.x, z: tA.z, hdg: best.hdg, ap, u: -s.len / 2, sign: 1 },
        { name: String(dB).padStart(2, '0'), x: tB.x, z: tB.z, hdg: wrap360(best.hdg + 180), ap, u: s.len / 2, sign: -1 },
      ];
      void n1;
      for (const e of ap.ends) { e.elev = ap.elev; e.len = s.len; e.id = ap.icao + ' ' + e.name; this.runwayEnds.push(e); }
      // Parkpositionen
      ap.stands = [];
      const nStands = s.type === 'intl' ? 10 : s.type === 'regional' ? 5 : 3;
      const spacing = s.apronLen / (nStands + 1);
      for (let k = 0; k < nStands; k++) {
        const u = -s.apronLen / 2 + spacing * (k + 1);
        const p = this.apToWorld(ap, u, apronV1 - (s.type === 'small' ? 30 : 55));
        ap.stands.push({ x: p.x, z: p.z, hdg: wrap360(best.hdg - 90), occupied: this.rand() < 0.6 && k !== 1 });
      }
      const hp = this.apToWorld(ap, s.apronLen / 2 - 40, apronV0 + 45);
      ap.helipad = { x: hp.x, z: hp.z, hdg: wrap360(best.hdg - 90) };
      this.airports.push(ap);
    }
  }

  isPaved(x, z) {
    for (const ap of this.airports) {
      const dx = x - ap.x, dz = z - ap.z;
      if (dx * dx + dz * dz > (ap.len * 0.7 + 600) ** 2) continue;
      const { u, v } = this.apToLocal(ap, x, z);
      for (const r of ap.paved) if (u >= r.u0 && u <= r.u1 && v >= r.v0 && v <= r.v1) return true;
    }
    return false;
  }

  nearApproach(x, z, margin) {
    for (const ap of this.airports) {
      const { u, v } = this.apToLocal(ap, x, z);
      if (Math.abs(u) < ap.len / 2 + 15000 && Math.abs(v) < margin) return true;
    }
    return false;
  }

  distToAirport(x, z) {
    let best = 1e9;
    for (const ap of this.airports) {
      const { u, v } = this.apToLocal(ap, x, z);
      const du = Math.max(0, Math.abs(u) - ap.len / 2), dv = v < -260 ? -260 - v : v > ap.flat.v1 ? v - ap.flat.v1 : 0;
      best = Math.min(best, Math.hypot(du, dv));
    }
    return best;
  }

  // ---------- Städte & Dörfer ----------
  placeCities() {
    const radii = [1750, 1250, 900];
    for (const R of radii) {
      let best = null;
      for (let t = 0; t < 600; t++) {
        const rr = Math.sqrt(this.rand()) * 15000, a = this.rand() * Math.PI * 2;
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        if (this.distToAirport(x, z) < R + 1200) continue;
        if (this.nearApproach(x, z, R + 900)) continue;
        if (this.cities.some((c) => Math.hypot(c.x - x, c.z - z) < c.R + R + 3000)) continue;
        let mn = 1e9, mx = -1e9, sum = 0, n = 0, ok = true;
        for (let ring = 0; ring <= 3 && ok; ring++) {
          const rad = (R + 200) * ring / 3, cnt = ring === 0 ? 1 : 14;
          for (let k = 0; k < cnt; k++) {
            const aa = k / cnt * Math.PI * 2;
            const h = this.heightAt(x + Math.cos(aa) * rad, z + Math.sin(aa) * rad);
            if (h < 4 || h > 500) { ok = false; break; }
            mn = Math.min(mn, h); mx = Math.max(mx, h); sum += h; n++;
          }
        }
        if (!ok) continue;
        const score = mx - mn;
        if (!best || score < best.score) best = { x, z, score, elev: Math.max(5, sum / n) };
      }
      if (!best) continue;
      this.cities.push({ name: this.makeName(), x: best.x, z: best.z, R, elev: best.elev, rot: this.rand() * Math.PI / 2, block: 115 });
    }
  }

  placeVillages() {
    for (let v = 0; v < 13; v++) {
      for (let t = 0; t < 300; t++) {
        const rr = Math.sqrt(this.rand()) * 16000, a = this.rand() * Math.PI * 2;
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        const h = this.heightAt(x, z);
        if (h < 6 || h > 1100) continue;
        if (this.distToAirport(x, z) < 1500) continue;
        if (this.cities.some((c) => Math.hypot(c.x - x, c.z - z) < c.R + 1800)) continue;
        if (this.villages.some((c) => Math.hypot(c.x - x, c.z - z) < 2600)) continue;
        let mn = 1e9, mx = -1e9, ok = true, sum = 0;
        for (let k = 0; k < 8; k++) {
          const hh = this.heightAt(x + Math.cos(k * 0.785) * 350, z + Math.sin(k * 0.785) * 350);
          if (hh < 3) { ok = false; break; }
          mn = Math.min(mn, hh); mx = Math.max(mx, hh); sum += hh;
        }
        if (!ok || mx - mn > 90) continue;
        this.villages.push({ name: this.makeName(), x, z, R: 380, elev: (sum / 8 + h) / 2 });
        break;
      }
    }
  }

  flattenCircle(cx, cz, r, margin, elev, urban) {
    const H = this.H;
    const i0 = Math.max(0, Math.floor((cx - r - margin + HALF) / CELL)), i1 = Math.min(N, Math.ceil((cx + r + margin + HALF) / CELL));
    const j0 = Math.max(0, Math.floor((cz - r - margin + HALF) / CELL)), j1 = Math.min(N, Math.ceil((cz + r + margin + HALF) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = -HALF + i * CELL, z = -HALF + j * CELL;
      const d = Math.hypot(x - cx, z - cz);
      const w = 1 - smoothstep(r, r + margin, d);
      if (w <= 0) continue;
      const k = j * NV + i;
      H[k] = lerp(H[k], elev, w);
      if (d < r) { this.clear[k] = 1; if (urban) this.urban[k] = urban; this.protect[k] = 1; }
    }
  }

  flattenAirport(ap) {
    const H = this.H, f = ap.flat, margin = 500;
    const reach = Math.hypot(f.u1, f.v1) + margin + 100;
    const i0 = Math.max(0, Math.floor((ap.x - reach + HALF) / CELL)), i1 = Math.min(N, Math.ceil((ap.x + reach + HALF) / CELL));
    const j0 = Math.max(0, Math.floor((ap.z - reach + HALF) / CELL)), j1 = Math.min(N, Math.ceil((ap.z + reach + HALF) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = -HALF + i * CELL, z = -HALF + j * CELL;
      const { u, v } = this.apToLocal(ap, x, z);
      const du = Math.max(0, f.u0 - u, u - f.u1), dv = Math.max(0, f.v0 - v, v - f.v1);
      const d = Math.hypot(du, dv);
      const w = 1 - smoothstep(0, margin, d);
      if (w <= 0) continue;
      const k = j * NV + i;
      H[k] = lerp(H[k], ap.elev, w);
      if (d <= 0) { this.clear[k] = 1; this.protect[k] = 2; }
    }
  }

  flattenAll() {
    for (const v of this.villages) this.flattenCircle(v.x, v.z, 260, 320, v.elev, 0);
    for (const c of this.cities) this.flattenCircle(c.x, c.z, c.R + 80, 700, c.elev, 1);
    for (const ap of this.airports) this.flattenAirport(ap);
  }

  // ---------- Straßen ----------
  addNode(x, y, z) { const n = { id: this.nodes.length, x, y, z, edges: [] }; this.nodes.push(n); return n; }
  addEdge(a, b, pts, kind, width) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const e = { id: this.edges.length, a, b, pts, cum, len: cum[cum.length - 1], kind, width };
    this.edges.push(e); a.edges.push(e); b.edges.push(e);
    return e;
  }

  cityGridPos(c, gi, gj) {
    const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
    const lx = gi * c.block, lz = gj * c.block;
    return { x: c.x + lx * cs - lz * sn, z: c.z + lx * sn + lz * cs };
  }

  cityInside(c, gi, gj) {
    const p = this.cityGridPos(c, gi, gj);
    const a = Math.atan2(p.z - c.z, p.x - c.x);
    const rr = c.R * (0.86 + 0.14 * this.nC.noise(Math.cos(a) * 1.3 + c.x * 0.001, Math.sin(a) * 1.3));
    return Math.hypot(p.x - c.x, p.z - c.z) <= rr;
  }

  buildRoads() {
    // Hubs
    const hubs = [];
    for (const c of this.cities) { c.grid = new Map(); hubs.push({ kind: 'city', ref: c, x: c.x, z: c.z }); }
    for (const v of this.villages) { v.node = this.addNode(v.x, v.elev, v.z); hubs.push({ kind: 'village', ref: v, x: v.x, z: v.z }); }
    for (const ap of this.airports) {
      ap.accessNode = this.addNode(ap.access.x, ap.elev, ap.access.z);
      hubs.push({ kind: 'airport', ref: ap, x: ap.access.x, z: ap.access.z });
    }
    // Stadt-Rasterknoten anlegen
    for (const c of this.cities) {
      const n = Math.ceil(c.R / c.block) + 1;
      for (let gj = -n; gj <= n; gj++) for (let gi = -n; gi <= n; gi++) {
        if (!this.cityInside(c, gi, gj)) continue;
        const p = this.cityGridPos(c, gi, gj);
        c.grid.set(gi + ',' + gj, this.addNode(p.x, c.elev, p.z));
      }
    }
    // MST + Zusatzkanten
    const n = hubs.length, inTree = new Array(n).fill(false), links = [];
    const dist = (a, b) => Math.hypot(hubs[a].x - hubs[b].x, hubs[a].z - hubs[b].z);
    inTree[0] = true;
    for (let k = 1; k < n; k++) {
      let best = null;
      for (let a = 0; a < n; a++) if (inTree[a]) for (let b = 0; b < n; b++) if (!inTree[b]) {
        const d = dist(a, b);
        if (!best || d < best.d) best = { a, b, d };
      }
      if (!best) break;
      inTree[best.b] = true; links.push([best.a, best.b]);
    }
    const has = (a, b) => links.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
      if (has(a, b)) continue;
      const d = dist(a, b);
      if (d < 7500 && this.rand() < 0.45) links.push([a, b]);
    }
    this.prepareCostGrid();
    const carveT = new Float32Array(NV * NV), carveW = new Float32Array(NV * NV);
    this.roadPaths = [];
    for (const [a, b] of links) {
      const A = hubs[a], B = hubs[b];
      const na = this.hubNode(A, B), nb = this.hubNode(B, A);
      const pts = this.findPath(na, nb);
      if (!pts) continue;
      this.addEdge(na, nb, pts, 'road', 9);
      this.roadPaths.push(pts);
      this.carveRoad(pts, carveT, carveW);
    }
    const H = this.H;
    for (let k = 0; k < H.length; k++) {
      const w = carveW[k];
      if (w <= 0 || this.protect[k]) continue;
      H[k] = lerp(H[k], carveT[k], w);
      if (w > 0.75) this.clear[k] = 1;
    }
    // Straßen-Höhen nach dem Einebnen an das Gelände angleichen (Brücken bleiben)
    for (const pts of this.roadPaths) for (const p of pts) if (!p.bridge) p.y = Math.max(p.y, this.heightAt(p.x, p.z));
  }

  hubNode(hub, toward) {
    if (hub.kind === 'village') return hub.ref.node;
    if (hub.kind === 'airport') return hub.ref.accessNode;
    const c = hub.ref;
    const ang = Math.atan2(toward.z - c.z, toward.x - c.x);
    let best = null, bs = -1e9;
    for (const [, node] of c.grid) {
      const dx = node.x - c.x, dz = node.z - c.z, r = Math.hypot(dx, dz);
      const s = r * Math.cos(Math.atan2(dz, dx) - ang) - Math.abs(r * Math.sin(Math.atan2(dz, dx) - ang)) * 0.6;
      if (s > bs) { bs = s; best = node; }
    }
    return best;
  }

  prepareCostGrid() {
    const G = 256, gc = SIZE / G;
    this.G = G; this.gc = gc;
    const cost = new Float32Array(G * G);
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const x = -HALF + (i + 0.5) * gc, z = -HALF + (j + 0.5) * gc;
      const h = this.heightAt(x, z);
      const s = Math.hypot(this.heightAt(x + gc / 2, z) - this.heightAt(x - gc / 2, z), this.heightAt(x, z + gc / 2) - this.heightAt(x, z - gc / 2)) / gc;
      let c = 1 + s * s * 500 + (h < 1.5 ? 45 : 0) + (h > 1300 ? 4 : 0);
      for (const ap of this.airports) {
        const { u, v } = this.apToLocal(ap, x, z);
        if (u > ap.flat.u0 - 60 && u < ap.flat.u1 + 60 && v > ap.flat.v0 - 60 && v < ap.flat.v1 - 200) c += 400;
      }
      for (const ct of this.cities) if (Math.hypot(x - ct.x, z - ct.z) < ct.R * 0.8) c += 6;
      cost[j * G + i] = c;
    }
    this.cost = cost;
  }

  findPath(na, nb) {
    const G = this.G, gc = this.gc, cost = this.cost;
    const toCell = (x, z) => [clamp(Math.floor((x + HALF) / gc), 0, G - 1), clamp(Math.floor((z + HALF) / gc), 0, G - 1)];
    const [si, sj] = toCell(na.x, na.z), [ti, tj] = toCell(nb.x, nb.z);
    const start = sj * G + si, goal = tj * G + ti;
    const g = new Float32Array(G * G).fill(Infinity), from = new Int32Array(G * G).fill(-1), closed = new Uint8Array(G * G);
    const heap = []; // [f, idx]
    const push = (f, id) => {
      heap.push([f, id]); let c = heap.length - 1;
      while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last; let c = 0;
        for (;;) {
          const l = 2 * c + 1, r = l + 1; let m = c;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m;
        }
      }
      return top;
    };
    g[start] = 0; push(0, start);
    const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
    let found = false;
    while (heap.length) {
      const [, cur] = pop();
      if (closed[cur]) continue;
      if (cur === goal) { found = true; break; }
      closed[cur] = 1;
      const ci = cur % G, cj = (cur / G) | 0;
      for (const [di, dj, dl] of DIRS) {
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= G || nj >= G) continue;
        const nid = nj * G + ni;
        if (closed[nid]) continue;
        const ng = g[cur] + dl * (cost[cur] + cost[nid]) * 0.5;
        if (ng < g[nid]) {
          g[nid] = ng; from[nid] = cur;
          push(ng + Math.hypot(ti - ni, tj - nj), nid);
        }
      }
    }
    if (!found) return null;
    let cells = [];
    for (let c = goal; c !== -1; c = from[c]) cells.push(c);
    cells.reverse();
    let pts = cells.map((c) => ({ x: -HALF + ((c % G) + 0.5) * gc, z: -HALF + (((c / G) | 0) + 0.5) * gc }));
    pts[0] = { x: na.x, z: na.z }; pts[pts.length - 1] = { x: nb.x, z: nb.z };
    if (pts.length < 2) pts = [{ x: na.x, z: na.z }, { x: nb.x, z: nb.z }];
    // Glätten (Chaikin), Endpunkte fest
    for (let it = 0; it < 3; it++) {
      const out = [pts[0]];
      for (let k = 0; k < pts.length - 1; k++) {
        const p = pts[k], q = pts[k + 1];
        out.push({ x: p.x * 0.75 + q.x * 0.25, z: p.z * 0.75 + q.z * 0.25 });
        out.push({ x: p.x * 0.25 + q.x * 0.75, z: p.z * 0.25 + q.z * 0.75 });
      }
      out.push(pts[pts.length - 1]);
      pts = out;
    }
    // Neu abtasten alle 15 m
    const res = [pts[0]];
    let carry = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      const p = pts[k], q = pts[k + 1], L = Math.hypot(q.x - p.x, q.z - p.z);
      let s = 15 - carry;
      while (s < L) { res.push({ x: p.x + (q.x - p.x) * s / L, z: p.z + (q.z - p.z) * s / L }); s += 15; }
      carry = L - (s - 15);
    }
    res.push(pts[pts.length - 1]);
    // Höhenprofil
    const raw = res.map((p) => this.heightAt(p.x, p.z));
    for (let k = 0; k < res.length; k++) res[k].bridge = raw[k] < 1.2;
    let hs = raw.map((h, k) => (res[k].bridge ? Math.max(h, 6) : h));
    for (let pass = 0; pass < 3; pass++) {
      const nh = hs.slice();
      for (let k = 1; k < hs.length - 1; k++) {
        let s = 0, c = 0;
        for (let d = -6; d <= 6; d++) { const q = k + d; if (q >= 0 && q < hs.length) { s += hs[q]; c++; } }
        nh[k] = s / c;
      }
      hs = nh;
    }
    hs[0] = na.y; hs[hs.length - 1] = nb.y;
    for (let k = 0; k < res.length; k++) res[k].y = res[k].bridge ? Math.max(hs[k], 6) : hs[k];
    return res;
  }

  carveRoad(pts, T, W) {
    const R = 75;
    for (const p of pts) {
      if (p.bridge) continue;
      const i0 = Math.max(0, Math.floor((p.x - R + HALF) / CELL)), i1 = Math.min(N, Math.ceil((p.x + R + HALF) / CELL));
      const j0 = Math.max(0, Math.floor((p.z - R + HALF) / CELL)), j1 = Math.min(N, Math.ceil((p.z + R + HALF) / CELL));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(-HALF + i * CELL - p.x, -HALF + j * CELL - p.z);
        const w = 1 - smoothstep(16, R, d);
        const k = j * NV + i;
        if (w > W[k]) { W[k] = w; T[k] = p.y - 0.25; }
      }
    }
  }

  buildCityStreets() {
    for (const c of this.cities) {
      for (const [key, node] of c.grid) {
        const [gi, gj] = key.split(',').map(Number);
        for (const [di, dj] of [[1, 0], [0, 1]]) {
          const other = c.grid.get((gi + di) + ',' + (gj + dj));
          if (!other) continue;
          const pts = [];
          const steps = 4;
          for (let s = 0; s <= steps; s++) pts.push({ x: lerp(node.x, other.x, s / steps), y: c.elev, z: lerp(node.z, other.z, s / steps) });
          this.addEdge(node, other, pts, 'street', 12);
        }
        // Straßenlaternen
        if (hash2(gi, gj, 3) < 0.9) this.streetLights.push({ x: node.x + 8, y: c.elev + 7, z: node.z + 8 });
      }
    }
    // Flughafen-Zufahrt zum Terminal
    for (const ap of this.airports) {
      const v = ap.apron.v1 + 90;
      const curb = this.apToWorld(ap, 0, v);
      const cn = this.addNode(curb.x, ap.elev, curb.z);
      this.addEdge(ap.accessNode, cn, [{ x: ap.accessNode.x, y: ap.elev, z: ap.accessNode.z }, { x: curb.x, y: ap.elev, z: curb.z }], 'street', 12);
      for (const su of [-1, 1]) {
        const e = this.apToWorld(ap, su * Math.min(420, ap.apronLen * 0.4), v);
        const en = this.addNode(e.x, ap.elev, e.z);
        this.addEdge(cn, en, [{ x: curb.x, y: ap.elev, z: curb.z }, { x: e.x, y: ap.elev, z: e.z }], 'street', 12);
      }
      ap.curbV = v;
    }
  }

  // ---------- Gebäude-Layout ----------
  layoutCityBuildings() {
    const pal = {
      tower: [0x6f8fa8, 0x8aa3b5, 0x4f6e86, 0x9aa7ae, 0x5c7a8c, 0x7d8b93],
      office: [0xb9b2a4, 0x9d9a94, 0xc9c1ae, 0x8e9aa2, 0xa89f8f, 0xd2cbbb],
      res: [0xd8cdb4, 0xc9b79a, 0xe0d6c2, 0xbfa88a, 0xd6c6a8, 0xcbbfae, 0xb8a792],
    };
    for (const c of this.cities) {
      const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
      const B = c.block, street = 16;
      for (const [key] of c.grid) {
        const [gi, gj] = key.split(',').map(Number);
        if (!c.grid.has((gi + 1) + ',' + gj) || !c.grid.has(gi + ',' + (gj + 1)) || !c.grid.has((gi + 1) + ',' + (gj + 1))) continue;
        const lx0 = gi * B + street / 2, lz0 = gj * B + street / 2, span = B - street;
        const cx = (gi + 0.5) * B, cz = (gj + 0.5) * B;
        const rN = Math.hypot(cx, cz) / c.R;
        const hr = hash2(gi, gj, 77);
        if (hr < 0.07 && rN > 0.15) {
          // Park
          for (let t = 0; t < 14; t++) {
            const px = lx0 + hash2(gi * 31 + t, gj, 5) * span, pz = lz0 + hash2(gi, gj * 17 + t, 6) * span;
            this.parkTrees.push({ x: c.x + px * cs - pz * sn, y: c.elev, z: c.z + px * sn + pz * cs, s: 0.6 + hash2(t, gi + gj, 2) * 0.5 });
          }
          continue;
        }
        const n = rN < 0.3 ? (hr < 0.5 ? 1 : 2) : rN < 0.65 ? 2 : 3;
        const lot = span / n;
        for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
          const h1 = hash2(gi * 7 + a, gj * 13 + b, 11), h2 = hash2(gi * 5 + a, gj * 3 + b, 12), h3 = hash2(gi + a * 19, gj + b * 23, 13);
          let kind, h, color;
          const centerBoost = 1 - smoothstep(0, 0.45, rN);
          if (rN < 0.35 && h1 < 0.35 + centerBoost * 0.5) {
            kind = 'tower'; h = 45 + Math.pow(h2, 1.6) * (80 + 170 * centerBoost); color = pal.tower[(h3 * pal.tower.length) | 0];
          } else if (rN < 0.7) {
            kind = 'office'; h = 12 + h2 * 30 * (1.2 - rN); color = pal.office[(h3 * pal.office.length) | 0];
          } else {
            kind = 'res'; h = 7 + h2 * 9; color = pal.res[(h3 * pal.res.length) | 0];
          }
          const setback = kind === 'tower' ? 6 : 4;
          const w = lot - setback * 2 - h3 * lot * 0.15, d = lot - setback * 2 - h1 * lot * 0.15;
          const lx = lx0 + lot * (a + 0.5), lz = lz0 + lot * (b + 0.5);
          this.buildings.push({
            x: c.x + lx * cs - lz * sn, z: c.z + lx * sn + lz * cs, y: c.elev, w, d, h, rot: -c.rot, kind, color,
            roof: kind === 'res' && h < 12 && h1 > 0.4,
          });
        }
      }
    }
  }

  layoutVillages() {
    const roofCols = [0x9c3b2a, 0x7e2f22, 0xa8492f, 0x5d4a44, 0x8a3a2c, 0x6b6460];
    const wallCols = [0xefe6d4, 0xe6d9bf, 0xf2ede2, 0xd9c7a6, 0xe8dcc8, 0xcfbfa5];
    for (const v of this.villages) {
      let placed = 0;
      for (const e of v.node.edges) {
        const fromA = e.a === v.node;
        const pts = e.pts;
        for (let k = 0; k < pts.length; k++) {
          const p = fromA ? pts[k] : pts[pts.length - 1 - k];
          const dc = Math.hypot(p.x - v.x, p.z - v.z);
          if (dc > v.R) break;
          if (k % 2 !== 0 || k < 2) continue;
          const q = fromA ? pts[Math.min(pts.length - 1, k + 1)] : pts[Math.max(0, pts.length - 2 - k)];
          const dx = q.x - p.x, dz = q.z - p.z, L = Math.hypot(dx, dz) || 1;
          const rx = -dz / L, rz = dx / L;
          for (const side of [-1, 1]) {
            const hh = hash2(Math.round(p.x), Math.round(p.z), side + 5);
            if (hh < 0.25) continue;
            const off = 17 + hh * 8;
            const x = p.x + rx * side * off, z = p.z + rz * side * off;
            const w = 9 + hh * 5, d = 8 + hash2(k, side, v.x | 0) * 4, h = 5 + hh * 3;
            this.houses.push({ x, z, y: this.heightAt(x, z), w, d, h, rot: Math.atan2(dx, dz), wall: wallCols[(hh * 97 | 0) % wallCols.length], roof: roofCols[(hh * 131 | 0) % roofCols.length] });
            placed++;
          }
        }
      }
      // Kirche im Zentrum
      const a = this.rand() * Math.PI;
      const cx = v.x + Math.cos(a) * 28, cz = v.z + Math.sin(a) * 28;
      v.church = { x: cx, z: cz, y: this.heightAt(cx, cz), rot: a };
      // Streuhäuser, falls wenig an Straßen
      for (let t = 0; placed < 18 && t < 40; t++) {
        const aa = this.rand() * Math.PI * 2, rr = 60 + this.rand() * 220;
        const x = v.x + Math.cos(aa) * rr, z = v.z + Math.sin(aa) * rr;
        this.houses.push({ x, z, y: this.heightAt(x, z), w: 10, d: 8, h: 6, rot: this.rand() * 3, wall: wallCols[t % wallCols.length], roof: roofCols[t % roofCols.length] });
        placed++;
      }
      this.streetLights.push({ x: v.x + 6, y: v.elev + 6, z: v.z + 6 });
    }
  }

  // ---------- Landnutzung ----------
  computeLanduse() {
    const H = this.H, L = this.landuse, nC = this.nC, nD = this.nD, nE = this.nE;
    for (let j = 0; j < NV; j++) {
      const z = -HALF + j * CELL;
      for (let i = 0; i < NV; i++) {
        const x = -HALF + i * CELL, k = j * NV + i, h = H[k];
        let lu;
        if (h < 0.3) lu = LU.WATER;
        else if (this.urban[k]) lu = LU.URBAN;
        else if (h < 3.2) lu = LU.BEACH;
        else if (this.clear[k]) lu = LU.MEADOW;
        else {
          const s = this.vertexSlope(i, j);
          const n1 = nC.noise(x / 900, z / 900);
          if (h > 2050 + 160 * n1 && s < 0.9) lu = LU.SNOW;
          else if (s > 0.75 || h > 1750 + 120 * n1) lu = LU.ROCK;
          else {
            const f = nD.fbm(x / 1900, z / 1900, 3) + 0.3 * nE.noise(x / 450, z / 450);
            const th = h > 650 ? -0.12 : 0.2;
            if (f > th || (s > 0.35 && f > th - 0.3)) lu = LU.FOREST;
            else if (h < 520 && s < 0.2 && nE.fbm(x / 3200 + 7, z / 3200, 2) > -0.35) lu = LU.FARM;
            else lu = LU.MEADOW;
          }
        }
        L[k] = lu;
      }
    }
  }

  landuseAt(x, z) {
    const i = clamp(Math.round((x + HALF) / CELL), 0, N), j = clamp(Math.round((z + HALF) / CELL), 0, N);
    return this.landuse[j * NV + i];
  }
}
