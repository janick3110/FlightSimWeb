// Straßenverkehr (Autos folgen dem Straßengraphen mit Abstandshaltung und Rechtsverkehr), KI-Flugverkehr, Schiffe
import * as THREE from 'three';
import { mulberry32, mergeGeometries, glowTexture, clamp, DEG } from './util.js';
import { buildAircraftModel } from './models.js';

function carGeometry() {
  const body = new THREE.BoxGeometry(1.8, 0.75, 4.3); body.translate(0, 0.55, 0);
  const cabin = new THREE.BoxGeometry(1.55, 0.6, 2.2); cabin.translate(0, 1.2, -0.2);
  const w = [];
  for (const [x, z] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]]) {
    const g = new THREE.CylinderGeometry(0.33, 0.33, 0.25, 8); g.rotateZ(Math.PI / 2); g.translate(x, 0.33, z); w.push({ geo: g, color: 0x151515 });
  }
  return mergeGeometries([{ geo: body, color: 0xffffff }, { geo: cabin, color: 0x2a3440 }, ...w]);
}

function truckGeometry() {
  const cab = new THREE.BoxGeometry(2.3, 2.4, 2.2); cab.translate(0, 1.5, 3.6);
  const box = new THREE.BoxGeometry(2.4, 3.0, 7.5); box.translate(0, 1.9, -1.3);
  const win = new THREE.BoxGeometry(2.2, 0.8, 0.1); win.translate(0, 2.1, 4.71);
  return mergeGeometries([{ geo: cab, color: 0xffffff }, { geo: box, color: 0xdcdcdc }, { geo: win, color: 0x202830 }]);
}

export class Traffic {
  constructor(world, scene, count = 700) {
    this.world = world; this.scene = scene;
    this.edges = world.edges.filter((e) => e.len > 4);
    const rnd = mulberry32(world.seed + 5);
    this.rnd = rnd;
    const total = this.edges.reduce((a, e) => a + e.len, 0);
    const carPal = [0xe8e8e8, 0x1d1d1f, 0x8a8d91, 0xb8bcc2, 0x23457a, 0x8b1a1a, 0x2d5a3a, 0xd9c9a3, 0x4a4f57, 0xc2410c, 0x1e3a5f];
    this.cars = [];
    for (let i = 0; i < count; i++) {
      let r = rnd() * total, e = this.edges[0];
      for (const ed of this.edges) { r -= ed.len; if (r <= 0) { e = ed; break; } }
      const truck = e.kind === 'road' && rnd() < 0.12;
      const vmax = (e.kind === 'road' ? 22 + rnd() * 8 : 11 + rnd() * 4) * (truck ? 0.8 : 1);
      this.cars.push({ e, dir: rnd() < 0.5 ? 1 : -1, s: rnd() * e.len, v: vmax * 0.5, vmax, truck, col: carPal[Math.floor(rnd() * carPal.length)] });
    }
    const cars = this.cars.filter((c) => !c.truck), trucks = this.cars.filter((c) => c.truck);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.carMesh = new THREE.InstancedMesh(carGeometry(), mat, Math.max(1, cars.length));
    this.truckMesh = new THREE.InstancedMesh(truckGeometry(), mat, Math.max(1, trucks.length));
    const c = new THREE.Color();
    cars.forEach((car, i) => { car.mesh = this.carMesh; car.idx = i; c.set(car.col); this.carMesh.setColorAt(i, c); });
    trucks.forEach((car, i) => { car.mesh = this.truckMesh; car.idx = i; c.set([0xeeeeee, 0x2b4a7a, 0xb91c1c, 0xf59e0b][i % 4]); this.truckMesh.setColorAt(i, c); });
    for (const m of [this.carMesh, this.truckMesh]) { m.frustumCulled = false; m.castShadow = true; scene.add(m); }
    // Scheinwerfer / Rücklichter
    const lg = new THREE.BufferGeometry();
    this.lightPos = new Float32Array(this.cars.length * 2 * 3);
    const lc = new Float32Array(this.cars.length * 2 * 3);
    for (let i = 0; i < this.cars.length; i++) { lc.set([1, 0.95, 0.8], i * 6); lc.set([1, 0.08, 0.05], i * 6 + 3); }
    lg.setAttribute('position', new THREE.BufferAttribute(this.lightPos, 3));
    lg.setAttribute('color', new THREE.BufferAttribute(lc, 3));
    this.lights = new THREE.Points(lg, new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, map: glowTexture(32, 0.2), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.lights.frustumCulled = false;
    scene.add(this.lights);
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.p = new THREE.Vector3(); this.sc = new THREE.Vector3(1, 1, 1); this.up = new THREE.Vector3(0, 1, 0);
    this.buckets = new Map();
    this.update(0.01, 0);
  }

  sample(e, s, out) {
    const cum = e.cum;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const a = e.pts[lo], b = e.pts[hi];
    const segL = cum[hi] - cum[lo] || 1, t = clamp((s - cum[lo]) / segL, 0, 1);
    out.x = a.x + (b.x - a.x) * t; out.y = a.y + (b.y - a.y) * t; out.z = a.z + (b.z - a.z) * t;
    out.dx = (b.x - a.x) / segL; out.dz = (b.z - a.z) / segL;
    return out;
  }

  update(dt, night) {
    // Fahrzeuge nach Kante+Richtung gruppieren für Abstandshaltung
    const B = this.buckets; B.clear();
    for (const c of this.cars) {
      const k = c.e.id * 2 + (c.dir > 0 ? 1 : 0);
      let arr = B.get(k); if (!arr) { arr = []; B.set(k, arr); }
      arr.push(c);
    }
    for (const arr of B.values()) {
      if (arr.length > 1) arr.sort((a, b) => a.s - b.s);
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i], lead = arr[i + 1];
        let target = c.vmax;
        if (lead) target = Math.min(target, Math.max(0, (lead.s - c.s - 9) * 0.7));
        const toEnd = c.e.len - c.s;
        const node = c.dir > 0 ? c.e.b : c.e.a;
        if (toEnd < 25 && node.edges.length > 2) target = Math.min(target, 6 + toEnd * 0.3);
        c.v += clamp(target - c.v, -6 * dt, 2.5 * dt);
        c.v = Math.max(0, c.v);
      }
    }
    const o = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };
    const { m, q, p, sc, up } = this;
    const lp = this.lightPos;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.s += c.v * dt;
      let guard = 0;
      while (c.s > c.e.len && guard++ < 4) {
        const node = c.dir > 0 ? c.e.b : c.e.a;
        const opts = node.edges.filter((e) => e !== c.e && e.len > 4);
        const next = opts.length ? opts[Math.floor(this.rnd() * opts.length)] : c.e;
        c.s -= c.e.len;
        if (next === c.e) { c.dir = -c.dir; }
        else { c.dir = next.a === node ? 1 : -1; c.e = next; c.vmax = (next.kind === 'road' ? 22 + this.rnd() * 8 : 11 + this.rnd() * 4) * (c.truck ? 0.8 : 1); }
      }
      const e = c.e;
      const s = c.dir > 0 ? c.s : e.len - c.s;
      this.sample(e, s, o);
      let dx = o.dx * c.dir, dz = o.dz * c.dir;
      const lane = e.width * 0.25;
      const rx = -dz, rz = dx;
      const off = e.kind === 'street' ? 0.24 : 0.42;
      p.set(o.x + rx * lane, o.y + off, o.z + rz * lane);
      q.setFromAxisAngle(up, Math.atan2(dx, dz));
      m.compose(p, q, sc);
      c.mesh.setMatrixAt(c.idx, m);
      const L = c.truck ? 4.9 : 2.3;
      lp[i * 6] = p.x + dx * L; lp[i * 6 + 1] = p.y + 0.7; lp[i * 6 + 2] = p.z + dz * L;
      lp[i * 6 + 3] = p.x - dx * (c.truck ? 5.1 : 2.2); lp[i * 6 + 4] = p.y + 0.8; lp[i * 6 + 5] = p.z - dz * (c.truck ? 5.1 : 2.2);
    }
    this.carMesh.instanceMatrix.needsUpdate = true;
    this.truckMesh.instanceMatrix.needsUpdate = true;
    this.lights.geometry.attributes.position.needsUpdate = true;
    this.lights.material.opacity = clamp(night * 1.4 - 0.15, 0, 1);
    this.lights.visible = this.lights.material.opacity > 0.01;
  }
}

// ---------------------------------------------------------------- KI-Flugzeuge
export class AITraffic {
  constructor(world, scene) {
    this.world = world; this.scene = scene;
    const rnd = mulberry32(world.seed + 77);
    this.planes = [];
    const tpls = {};
    const ids = ['airliner', 'airliner', 'bizjet', 'airliner', 'bizjet', 'heli'];
    const glow = glowTexture(32, 0.2);
    ids.forEach((id, i) => {
      const liv = i % 4;
      const key = id + liv;
      if (!tpls[key]) tpls[key] = buildAircraftModel(id, { simple: true, livery: liv });
      const obj = tpls[key].root.clone();
      const ap = world.airports[i % world.airports.length];
      const heli = id === 'heli';
      const R = heli ? 1500 + rnd() * 1500 : 6000 + rnd() * 7000;
      const alt = heli ? 350 + rnd() * 300 : 1400 + rnd() * 4500;
      const V = heli ? 55 : id === 'bizjet' ? 150 : 170 + rnd() * 50;
      const lg = new THREE.BufferGeometry();
      const span = heli ? 1.3 : id === 'bizjet' ? 7.7 : 17.3;
      lg.setAttribute('position', new THREE.Float32BufferAttribute([-span, 0.3, 3, span, 0.3, 3, 0, heli ? 1.6 : 2.2, 0], 3));
      lg.setAttribute('color', new THREE.Float32BufferAttribute([1, 0.1, 0.1, 0.1, 1, 0.2, 1, 0.2, 0.1], 3));
      const lp = new THREE.Points(lg, new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, map: glow, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      lp.frustumCulled = false;
      obj.add(lp);
      if (heli) obj.traverse((o) => { if (o.isMesh && o.material?.opacity !== undefined && o.material.transparent) o.material = o.material.clone(); });
      scene.add(obj);
      this.planes.push({ obj, cx: ap.x + (rnd() - 0.5) * 8000, cz: ap.z + (rnd() - 0.5) * 8000, R, alt, V, ang: rnd() * Math.PI * 2, dir: rnd() < 0.5 ? 1 : -1, heli, bob: rnd() * 10 });
    });
  }

  update(dt, t) {
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    for (const p of this.planes) {
      p.ang += p.dir * p.V / p.R * dt;
      const x = p.cx + Math.cos(p.ang) * p.R, z = p.cz + Math.sin(p.ang) * p.R;
      const gh = Math.max(0, this.world.heightAt(x, z));
      const y = Math.max(p.alt, gh + (p.heli ? 200 : 600)) + Math.sin(t * 0.1 + p.bob) * 30;
      // Flugrichtung = Tangente
      const tx = -Math.sin(p.ang) * p.dir, tz = Math.cos(p.ang) * p.dir;
      const hdg = Math.atan2(tx, -tz);
      const bank = Math.atan(p.V * p.V / (p.R * 9.81)) * p.dir;
      p.obj.position.set(x, y, z);
      e.set(p.heli ? -0.08 : 0.03, -hdg, -bank);
      p.obj.quaternion.setFromEuler(e);
      if (p.heli) {
        const rotor = p.obj.children.find((c) => c.children?.length > 8);
        if (rotor) rotor.rotation.y += dt * 40;
      }
    }
  }
}

// ---------------------------------------------------------------- Schiffe
export class Boats {
  constructor(world, scene) {
    this.world = world; this.boats = [];
    const rnd = mulberry32(world.seed + 99);
    const hullMat = new THREE.MeshLambertMaterial({ color: 0x9a2a2a });
    const deckMat = new THREE.MeshLambertMaterial({ color: 0xeeeeee });
    const wakeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false });
    for (let t = 0; t < 400 && this.boats.length < 9; t++) {
      const a = rnd() * Math.PI * 2, r = 17000 + rnd() * 6000;
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r, R = 500 + rnd() * 900;
      let ok = true;
      for (let k = 0; k < 16; k++) if (world.heightAt(cx + Math.cos(k / 16 * 6.283) * R, cz + Math.sin(k / 16 * 6.283) * R) > -6) { ok = false; break; }
      if (!ok) continue;
      const big = rnd() < 0.4;
      const L = big ? 90 : 25;
      const g = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(L * 0.18, L * 0.1, L), big ? new THREE.MeshLambertMaterial({ color: 0x2b3a55 }) : hullMat); hull.position.y = L * 0.03; g.add(hull);
      const bow = new THREE.Mesh(new THREE.ConeGeometry(L * 0.09, L * 0.2, 4), hull.material); bow.rotation.x = Math.PI / 2; bow.rotation.y = Math.PI / 4; bow.scale.set(1, 1, 0.55); bow.position.set(0, L * 0.03, L * 0.6); g.add(bow);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(L * 0.14, L * 0.09, L * 0.22), deckMat); cab.position.set(0, L * 0.12, -L * 0.25); g.add(cab);
      if (big) for (let c = 0; c < 5; c++) { const ct = new THREE.Mesh(new THREE.BoxGeometry(L * 0.15, L * 0.07, L * 0.1), new THREE.MeshLambertMaterial({ color: [0xc2410c, 0x1d4ed8, 0x15803d, 0xb45309, 0x6b7280][c] })); ct.position.set(0, L * 0.11, L * (0.25 - c * 0.11)); g.add(ct); }
      const wake = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.35, L * 1.6), wakeMat); wake.rotation.x = -Math.PI / 2; wake.position.set(0, 0.3, -L * 1.25); g.add(wake);
      scene.add(g);
      this.boats.push({ g, cx, cz, R, ang: rnd() * 6.28, V: big ? 7 : 11, dir: rnd() < 0.5 ? 1 : -1 });
    }
  }
  update(dt, t) {
    for (const b of this.boats) {
      b.ang += b.dir * b.V / b.R * dt;
      b.g.position.set(b.cx + Math.cos(b.ang) * b.R, Math.sin(t * 0.8 + b.cx) * 0.3, b.cz + Math.sin(b.ang) * b.R);
      const tx = -Math.sin(b.ang) * b.dir, tz = Math.cos(b.ang) * b.dir;
      b.g.rotation.set(Math.sin(t * 0.6 + b.cz) * 0.02, Math.atan2(tx, tz), Math.sin(t * 0.9) * 0.02);
    }
  }
}
