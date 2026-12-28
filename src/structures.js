// Städte, Dörfer, Straßen, Flughäfen (Pisten mit Markierungen, Rollwege, Vorfeld, Terminal, Tower, Hangars),
// Befeuerung (Pisten-, Anflug-, Rollweg-, PAPI-, Straßenlichter), Windsäcke, Kollisionsgitter
import * as THREE from 'three';
import { makeCanvas, mulberry32, glowTexture, clamp, DEG, hash2, lerp } from './util.js';
import { buildAircraftModel } from './models.js';
import { AIRCRAFT } from './data.js';

// ------------------------------------------------------------ Gebäudematerial mit Fenster-Shader
export function makeBuildingMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uniforms.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aStyle;
        varying vec3 vLPos; varying vec3 vLNormal; varying float vStyle; varying float vInst; varying float vH;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 isc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vInst = float(gl_InstanceID);
        #else
          vec3 isc = vec3(1.0); vInst = 0.0;
        #endif
        vLPos = position * isc; vLNormal = normal; vStyle = aStyle; vH = isc.y;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight;
        varying vec3 vLPos; varying vec3 vLNormal; varying float vStyle; varying float vInst; varying float vH;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float bWin = 0.0; float bLit = 0.0;
        {
          vec3 n = normalize(vLNormal);
          if (abs(n.y) < 0.5) {
            float u = abs(n.x) > 0.5 ? vLPos.z : vLPos.x;
            float v = vLPos.y;
            vec2 cid = vec2(0.0);
            if (vStyle < 0.5) {
              vec2 c = vec2(u / 3.0, v / 3.4); vec2 f = fract(c); cid = floor(c);
              bWin = step(0.18, f.x) * step(f.x, 0.82) * step(0.3, f.y) * step(f.y, 0.86) * step(3.2, v);
            } else if (vStyle < 1.5) {
              vec2 c = vec2(u / 1.6, v / 3.6); vec2 f = fract(c); cid = floor(c / vec2(3.0, 1.0));
              bWin = step(0.07, f.x) * step(0.14, f.y) * step(f.y, 0.93);
            } else if (vStyle < 2.5) {
              vec2 c = vec2(u / 4.2, v / 3.0); vec2 f = fract(c); cid = floor(c);
              bWin = step(0.33, f.x) * step(f.x, 0.67) * step(0.35, f.y) * step(f.y, 0.78) * step(v, vH - 0.6);
            } else if (vStyle < 3.5) {
              diffuseColor.rgb *= 0.9 + 0.1 * step(0.5, fract(v / 1.1));
            } else {
              vec2 c = vec2(u / 2.6, v / 4.6); vec2 f = fract(c); cid = floor(c);
              bWin = step(0.05, f.x) * step(0.08, f.y) * step(0.8, v);
            }
            float fw = max(fwidth(u), fwidth(v));
            bWin *= 1.0 - smoothstep(0.7, 3.0, fw) * 0.75;
            float hsh = fract(sin(dot(cid + vec2(vInst * 1.37, vInst * 0.71), vec2(12.9898, 78.233))) * 43758.5453);
            bLit = step(0.52, hsh);
            vec3 glass = vec3(0.035, 0.055, 0.075) + diffuseColor.rgb * 0.08;
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, bWin);
            diffuseColor.rgb *= 0.9 + 0.1 * smoothstep(0.0, 4.0, v);
          } else if (n.y > 0.5) {
            diffuseColor.rgb *= 0.55;
          }
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.12, bWin);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.5, bWin);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += bWin * bLit * uNight * vec3(1.0, 0.78, 0.45) * 1.4;`);
  };
  return m;
}

function roofGeometry() {
  // Satteldach: Einheitsprisma, Basis y=0, First y=1, Breite x -0.5..0.5, Tiefe z -0.5..0.5
  const p = [
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5,
    0.5, 0, 0.5, -0.5, 0, 0.5, 0, 1, 0.5,
    -0.5, 0, 0.5, -0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5,
    0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  // Wicklung korrigieren: Normalen nach außen
  const pos = g.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), ctr = new THREE.Vector3(0, 0.33, 0);
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    n.crossVectors(b.clone().sub(a), c.clone().sub(a));
    const mid = a.clone().add(b).add(c).multiplyScalar(1 / 3).sub(ctr);
    if (n.dot(mid) < 0) { pos.setXYZ(i + 1, c.x, c.y, c.z); pos.setXYZ(i + 2, b.x, b.y, b.z); }
  }
  g.computeVertexNormals();
  return g;
}

function roadTexture() {
  const c = makeCanvas(64, 256), g = c.getContext('2d');
  g.fillStyle = '#3a3c3f'; g.fillRect(0, 0, 64, 256);
  const r = mulberry32(3);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${r() < 0.5 ? 0 : 255},${r() < 0.5 ? 0 : 255},${r() < 0.5 ? 0 : 255},0.05)`; g.fillRect(r() * 64, r() * 256, 2, 2); }
  g.fillStyle = '#d8d8d0'; g.fillRect(3, 0, 2, 256); g.fillRect(59, 0, 2, 256);
  g.fillRect(31, 0, 2, 120);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function runwayTexture(ap) {
  const W = ap.width, L = ap.len;
  const cw = 128, chh = 4096;
  const c = makeCanvas(cw, chh), g = c.getContext('2d');
  const px = cw / W, py = chh / L; // Pixel pro Meter
  g.fillStyle = '#2e3033'; g.fillRect(0, 0, cw, chh);
  const r = mulberry32(ap.len);
  for (let i = 0; i < 6000; i++) { const v = r(); g.fillStyle = `rgba(${v < 0.5 ? 20 : 90},${v < 0.5 ? 20 : 90},${v < 0.5 ? 22 : 92},0.25)`; g.fillRect(r() * cw, r() * chh, 1 + r() * 2, 1 + r() * 3); }
  // Gummiabrieb in Aufsetzzonen
  for (const endTop of [false, true]) {
    for (let i = 0; i < 400; i++) {
      const d = 250 + r() * 500;
      const y = endTop ? d * py : chh - d * py;
      g.fillStyle = 'rgba(10,10,10,0.18)'; g.fillRect(cw / 2 - 14 * px + r() * 28 * px, y, 1.5, 6 + r() * 20);
    }
  }
  const white = '#e9e9e4';
  g.fillStyle = white;
  g.fillRect(1 * px, 0, 0.9 * px, chh); g.fillRect(cw - 1.9 * px, 0, 0.9 * px, chh);
  // Mittellinie
  for (let d = 90; d < L - 90; d += 50) g.fillRect(cw / 2 - 0.5 * px, chh - (d + 30) * py, 1.0 * px, 30 * py);
  const nStripes = W >= 60 ? 16 : W >= 45 ? 12 : 8;
  const drawEnd = (name, top) => {
    g.save();
    if (top) { g.translate(cw, 0); g.scale(-1, 1); g.translate(0, chh); g.scale(1, -1); }
    // Schwelle (Klaviertasten), von unten gemessen
    const sw = (W - 6) / (nStripes * 2);
    for (let k = 0; k < nStripes; k++) {
      const x0 = 3 + k * sw * 2 + (k >= nStripes / 2 ? sw : 0);
      g.fillRect(x0 * px, chh - (6 + 30) * py, sw * px * 0.9, 30 * py);
    }
    // Pistenkennung
    g.save();
    g.translate(cw / 2, chh - 60 * py);
    g.scale(1, py / px * 1.8);
    g.font = `bold ${Math.round(W * px * 0.36)}px Arial`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name, 0, 0);
    g.restore();
    // Aufsetzzone & Zielpunkt
    const tdz = [150, 300, 450, 600, 750, 900].filter((d) => d < L / 2 - 100);
    for (const d of tdz) {
      const bars = d === 150 ? 3 : d <= 450 ? 2 : 1;
      for (const s of [-1, 1]) for (let b = 0; b < bars; b++) {
        const x = W / 2 + s * (5 + b * 3.2) + (s < 0 ? -1.8 : 0);
        if (d === 300 && W >= 30) continue;
        g.fillRect(x * px, chh - (d + 22.5) * py, 1.8 * px, 22.5 * py);
      }
    }
    if (L > 1200) for (const s of [-1, 1]) g.fillRect((W / 2 + s * 7 + (s < 0 ? -8 : 0)) * px, chh - (300 + 45) * py, 8 * px, 45 * py);
    g.restore();
  };
  drawEnd(ap.ends[0].name, false);
  drawEnd(ap.ends[1].name, true);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 16; t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function concreteTexture(base, lines) {
  const c = makeCanvas(256, 256), g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, 256, 256);
  const r = mulberry32(8);
  for (let i = 0; i < 1500; i++) { g.fillStyle = `rgba(0,0,0,${r() * 0.06})`; g.fillRect(r() * 256, r() * 256, 2 + r() * 4, 2 + r() * 4); }
  if (lines) { g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1; for (let i = 0; i <= 256; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke(); } }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Quad im Flughafen-Koordinatensystem (u entlang Piste, v quer)
function apQuad(world, ap, u0, u1, v0, v1, y, uvScale) {
  const p = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => { const w = world.apToWorld(ap, u, v); return [w.x, ap.elev + y, w.z]; });
  const pos = [...p[0], ...p[3], ...p[1], ...p[1], ...p[3], ...p[2]];
  let uv;
  if (uvScale === 'runway') uv = [0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1];
  else {
    const s = uvScale || 50;
    const q = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => [v / s, u / s]);
    uv = [...q[0], ...q[3], ...q[1], ...q[1], ...q[3], ...q[2]];
  }
  return { pos, uv };
}

function geoFromQuads(quads) {
  const pos = [], uv = [];
  for (const q of quads) { pos.push(...q.pos); uv.push(...q.uv); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  // Normalen nach oben erzwingen
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  return g;
}

// ------------------------------------------------------------ Hauptklasse
export class Structures {
  constructor(world, scene, env) {
    this.world = world; this.scene = scene; this.env = env;
    this.uniforms = { uNight: { value: 0 } };
    this.buildingMat = makeBuildingMaterial(this.uniforms);
    this.colliders = new Map();
    this.lightSets = [];
    this.windsocks = [];
    this.papis = [];
    this.buildInstances = [];
    this.roofInstances = [];
    this.spireInstances = [];
    this.buildRoads();
    this.buildAirports();
    this.buildTowns();
    this.flushBuildings();
    this.buildStreetLights();
    world.collide = (pos, r) => this.collide(pos, r);
  }

  addCollider(x, z, r, top, name) {
    const key = Math.floor(x / 250) + ',' + Math.floor(z / 250);
    if (!this.colliders.has(key)) this.colliders.set(key, []);
    this.colliders.get(key).push({ x, z, r, top, name });
  }

  collide(pos, rad) {
    const cx = Math.floor(pos.x / 250), cz = Math.floor(pos.z / 250);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const list = this.colliders.get((cx + dx) + ',' + (cz + dz));
      if (!list) continue;
      for (const c of list) {
        if (pos.y > c.top + rad * 0.3) continue;
        if (Math.hypot(pos.x - c.x, pos.z - c.z) < c.r + rad * 0.6) return c.name;
      }
    }
    return null;
  }

  addBuilding(x, y, z, w, d, h, rot, color, style, name) {
    this.buildInstances.push({ x, y, z, w, d, h, rot, color, style });
    const r = Math.min(w, d) * 0.5, long = Math.max(w, d);
    const n = Math.min(24, Math.max(1, Math.round(long / (2 * r))));
    const ax = w >= d ? [Math.cos(rot), -Math.sin(rot)] : [Math.sin(rot), Math.cos(rot)];
    for (let i = 0; i < n; i++) {
      const o = n === 1 ? 0 : (i / (n - 1) - 0.5) * (long - 2 * r);
      this.addCollider(x + ax[0] * o, z + ax[1] * o, r, y + h, name || 'einem Gebäude');
    }
  }

  flushBuildings() {
    const list = this.buildInstances;
    const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
    const style = new Float32Array(list.length);
    const im = new THREE.InstancedMesh(box, this.buildingMat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    list.forEach((b, i) => {
      p.set(b.x, b.y - 1.5, b.z); q.setFromAxisAngle(up, b.rot); s.set(b.w, b.h + 1.5, b.d);
      m.compose(p, q, s); im.setMatrixAt(i, m);
      c.set(b.color); im.setColorAt(i, c);
      style[i] = b.style;
    });
    box.setAttribute('aStyle', new THREE.InstancedBufferAttribute(style, 1));
    im.computeBoundingSphere();
    im.castShadow = true; im.receiveShadow = true;
    this.scene.add(im);
    this.buildingMesh = im;
    // Dächer
    const roofs = this.roofInstances;
    if (roofs.length) {
      const rm = new THREE.InstancedMesh(roofGeometry(), new THREE.MeshLambertMaterial({ color: 0xffffff }), roofs.length);
      roofs.forEach((r, i) => {
        p.set(r.x, r.y, r.z); q.setFromAxisAngle(up, r.rot); s.set(r.w, r.h, r.d);
        m.compose(p, q, s); rm.setMatrixAt(i, m); c.set(r.color); rm.setColorAt(i, c);
      });
      rm.computeBoundingSphere(); rm.castShadow = true;
      this.scene.add(rm);
    }
    const sp = this.spireInstances;
    if (sp.length) {
      const cone = new THREE.ConeGeometry(0.72, 1, 4); cone.rotateY(Math.PI / 4); cone.translate(0, 0.5, 0);
      const sm = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ color: 0x3f5a52 }), sp.length);
      sp.forEach((r, i) => { p.set(r.x, r.y, r.z); q.setFromAxisAngle(up, r.rot); s.set(r.w, r.h, r.w); m.compose(p, q, s); sm.setMatrixAt(i, m); });
      sm.computeBoundingSphere(); sm.castShadow = true;
      this.scene.add(sm);
    }
  }

  // ---------------------------------------------------------- Straßen
  buildRoads() {
    const pos = [], uv = [];
    const pillars = [];
    for (const e of this.world.edges) {
      const pts = e.pts, w = e.width / 2;
      const off = (e.kind === 'street' ? 0.22 : 0.4) + (e.id % 4) * 0.015;
      let dist = 0;
      let prevL = null, prevR = null, prevV = 0;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)];
        let tx = b.x - a.x, tz = b.z - a.z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const rx = -tz, rz = tx;
        if (k > 0) dist += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
        const y = pts[k].y + off;
        const L = [pts[k].x - rx * w, y, pts[k].z - rz * w], R = [pts[k].x + rx * w, y, pts[k].z + rz * w];
        const v = dist / 24;
        if (prevL) {
          pos.push(...prevL, ...L, ...prevR, ...prevR, ...L, ...R);
          uv.push(0, prevV, 0, v, 1, prevV, 1, prevV, 0, v, 1, v);
        }
        prevL = L; prevR = R; prevV = v;
        if (pts[k].bridge && k % 4 === 0) {
          const th = this.world.heightAt(pts[k].x, pts[k].z);
          if (y - th > 2) pillars.push({ x: pts[k].x, z: pts[k].z, top: y - 0.3, bottom: Math.min(th, -2) });
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    const n = g.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: roadTexture() }));
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    if (pillars.length) {
      const pg = new THREE.BoxGeometry(2.5, 1, 2.5); pg.translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(pg, new THREE.MeshLambertMaterial({ color: 0x9a9890 }), pillars.length);
      const m = new THREE.Matrix4();
      pillars.forEach((p, i) => { m.makeScale(1, p.top - p.bottom, 1); m.setPosition(p.x, p.bottom, p.z); im.setMatrixAt(i, m); });
      im.computeBoundingSphere();
      this.scene.add(im);
    }
  }

  // ---------------------------------------------------------- Städte & Dörfer
  buildTowns() {
    const w = this.world;
    const styleOf = { tower: 1, office: 0, res: 2 };
    for (const b of w.buildings) {
      const col = new THREE.Color(b.color);
      this.addBuilding(b.x, b.y, b.z, b.w, b.d, b.h, b.rot, col, styleOf[b.kind], b.kind === 'tower' ? 'einem Hochhaus' : 'einem Gebäude');
      if (b.roof) this.roofInstances.push({ x: b.x, y: b.y + b.h, z: b.z, w: b.w * 1.06, d: b.d * 1.06, h: Math.min(b.w, b.d) * 0.38, rot: b.rot, color: 0x8a3a2a });
    }
    for (const h of w.houses) {
      this.addBuilding(h.x, h.y, h.z, h.w, h.d, h.h, h.rot, new THREE.Color(h.wall), 2, 'einem Haus');
      this.roofInstances.push({ x: h.x, y: h.y + h.h, z: h.z, w: h.w * 1.12, d: h.d * 1.1, h: h.w * 0.42, rot: h.rot, color: h.roof });
    }
    for (const v of w.villages) {
      const c = v.church;
      if (!c) continue;
      const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
      this.addBuilding(c.x, c.y, c.z, 11, 22, 10, c.rot, new THREE.Color(0xe9e2d0), 2, 'einer Kirche');
      this.roofInstances.push({ x: c.x, y: c.y + 10, z: c.z, w: 12, d: 23, h: 6, rot: c.rot, color: 0x6b3a2c });
      const tx = c.x + sn * 13, tz = c.z + cs * 13;
      this.addBuilding(tx, c.y, tz, 5.5, 5.5, 24, c.rot, new THREE.Color(0xe9e2d0), 2, 'einem Kirchturm');
      this.spireInstances.push({ x: tx, y: c.y + 24, z: tz, w: 6.5, h: 12, rot: c.rot });
    }
  }

  buildStreetLights() {
    const w = this.world;
    const pts = [...w.streetLights];
    // Laternen entlang Dorfstraßen
    for (const v of w.villages) for (const e of v.node.edges) {
      for (let k = 0; k < e.pts.length; k += 4) {
        const p = e.pts[k];
        if (Math.hypot(p.x - v.x, p.z - v.z) < v.R) pts.push({ x: p.x + 6, y: p.y + 6, z: p.z });
      }
    }
    // Stadtstraßen dichter
    for (const e of w.edges) if (e.kind === 'street') {
      const a = e.pts[0], b = e.pts[e.pts.length - 1];
      for (let t = 0.25; t < 1; t += 0.25) pts.push({ x: lerp(a.x, b.x, t) + 7, y: a.y + 7, z: lerp(a.z, b.z, t) + 7 });
    }
    this.addLights(pts.map((p) => [p.x, p.y, p.z]), [1.0, 0.72, 0.35], 5, 'street');
  }

  addLights(list, color, size, kind, colors) {
    if (!list.length) return null;
    if (!this.glow) this.glow = glowTexture(64, 0.2);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(list.flat(), 3));
    const colArr = new Float32Array(list.length * 3);
    for (let i = 0; i < list.length; i++) { const c = colors ? colors[i] : color; colArr.set(c, i * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    const m = new THREE.PointsMaterial({ size, sizeAttenuation: false, map: this.glow, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 1 });
    const pts = new THREE.Points(g, m);
    pts.frustumCulled = false;
    pts.renderOrder = 3;
    this.scene.add(pts);
    const set = { pts, kind };
    this.lightSets.push(set);
    return set;
  }

  // ---------------------------------------------------------- Flughäfen
  buildAirports() {
    const w = this.world;
    const asphalt = new THREE.MeshStandardMaterial({ map: concreteTexture('#45474b', false), roughness: 0.9 });
    const apronMat = new THREE.MeshStandardMaterial({ map: concreteTexture('#8d8e8c', true), roughness: 0.85 });
    const yellow = new THREE.MeshBasicMaterial({ color: 0xd8b21e });
    const templates = {};
    const getTpl = (id, liv) => {
      const key = id + liv;
      if (!templates[key]) templates[key] = buildAircraftModel(id, { simple: true, livery: liv }).root;
      return templates[key];
    };
    for (const ap of w.airports) {
      const L = ap.len, W = ap.width, tv = ap.taxiV, tw = ap.taxiW;
      // Piste
      const rq = apQuad(w, ap, -L / 2, L / 2, -W / 2, W / 2, 0.14, 'runway');
      const rmat = new THREE.MeshStandardMaterial({ map: runwayTexture(ap), roughness: 0.85 });
      const rwy = new THREE.Mesh(geoFromQuads([rq]), rmat); rwy.receiveShadow = true; this.scene.add(rwy);
      // Schulter
      const sh = [apQuad(w, ap, -L / 2 - 60, L / 2 + 60, -W / 2 - 7, -W / 2, 0.1, 40), apQuad(w, ap, -L / 2 - 60, L / 2 + 60, W / 2, W / 2 + 7, 0.1, 40),
        apQuad(w, ap, -L / 2 - 60, -L / 2, -W / 2, W / 2, 0.1, 40), apQuad(w, ap, L / 2, L / 2 + 60, -W / 2, W / 2, 0.1, 40)];
      // Rollwege
      const taxi = [apQuad(w, ap, -L / 2, L / 2, tv - tw / 2, tv + tw / 2, 0.11, 40)];
      for (const cu of ap.connectors) taxi.push(apQuad(w, ap, cu - tw / 2, cu + tw / 2, W / 2, tv - tw / 2, 0.11, 40));
      taxi.push(apQuad(w, ap, -tw / 2 - 20, tw / 2 + 20, tv + tw / 2, ap.apron.v0 + 1, 0.11, 40));
      const tmesh = new THREE.Mesh(geoFromQuads([...sh, ...taxi]), asphalt); tmesh.receiveShadow = true; this.scene.add(tmesh);
      const lines = [apQuad(w, ap, -L / 2, L / 2, tv - 0.3, tv + 0.3, 0.16)];
      for (const cu of ap.connectors) lines.push(apQuad(w, ap, cu - 0.3, cu + 0.3, W / 2 + 2, tv, 0.16));
      // Vorfeld
      const A = ap.apron;
      const apron = new THREE.Mesh(geoFromQuads([apQuad(w, ap, A.u0, A.u1, A.v0, A.v1, 0.09, 30)]), apronMat); apron.receiveShadow = true; this.scene.add(apron);
      for (const st of ap.stands) {
        const lu = w.apToLocal(ap, st.x, st.z);
        lines.push(apQuad(w, ap, lu.u - 0.25, lu.u + 0.25, A.v0 + 5, A.v1 - 8, 0.16));
      }
      this.scene.add(new THREE.Mesh(geoFromQuads(lines), yellow));
      // Hubschrauberlandeplatz
      const hpc = makeCanvas(128, 128), hg = hpc.getContext('2d');
      hg.fillStyle = '#6b6d6f'; hg.fillRect(0, 0, 128, 128);
      hg.strokeStyle = '#eee'; hg.lineWidth = 5; hg.beginPath(); hg.arc(64, 64, 55, 0, Math.PI * 2); hg.stroke();
      hg.fillStyle = '#eee'; hg.font = 'bold 76px Arial'; hg.textAlign = 'center'; hg.textBaseline = 'middle'; hg.fillText('H', 64, 68);
      const hpt = new THREE.CanvasTexture(hpc); hpt.colorSpace = THREE.SRGBColorSpace;
      const hl = w.apToLocal(ap, ap.helipad.x, ap.helipad.z);
      const hq = apQuad(w, ap, hl.u - 12, hl.u + 12, hl.v - 12, hl.v + 12, 0.15, 'runway');
      this.scene.add(new THREE.Mesh(geoFromQuads([hq]), new THREE.MeshLambertMaterial({ map: hpt })));

      // Gebäude
      const rot = -ap.hdg * DEG;
      const place = (u, v) => w.apToWorld(ap, u, v);
      const big = ap.type === 'intl', small = ap.type === 'small';
      const termLen = small ? 60 : ap.apronLen * (big ? 0.7 : 0.55);
      const termD = small ? 18 : big ? 50 : 32, termH = small ? 7 : big ? 20 : 13;
      const tp = place(0, A.v1 + termD / 2 + 2);
      this.addBuilding(tp.x, ap.elev, tp.z, termD, termLen, termH, rot, new THREE.Color(0xc9d2da), 4, 'dem Terminal');
      if (!small) {
        for (const st of ap.stands) {
          const lu = w.apToLocal(ap, st.x, st.z);
          if (Math.abs(lu.u) > termLen / 2 - 8) continue;
          const bp = place(lu.u - 8, A.v1 - 14);
          this.addBuilding(bp.x, ap.elev + 3.5, bp.z, 26, 4, 3.2, rot, new THREE.Color(0xb5b9bd), 3, 'einer Fluggastbrücke');
        }
      }
      // Tower
      const twU = ap.apronLen / 2 + (small ? 40 : 110), twV = A.v1 - 20;
      const twp = place(twU, twV);
      const th = small ? 14 : big ? 48 : 30;
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(small ? 2 : 3.2, small ? 2.6 : 4.4, th, 16), new THREE.MeshStandardMaterial({ color: 0xd9d7d0, roughness: 0.7 }));
      shaft.position.set(twp.x, ap.elev + th / 2, twp.z); shaft.castShadow = true; this.scene.add(shaft);
      const cab = new THREE.Mesh(new THREE.CylinderGeometry(small ? 4 : 7.5, small ? 3.2 : 6, small ? 4 : 6, 12), new THREE.MeshStandardMaterial({ color: 0x1c2c36, metalness: 0.7, roughness: 0.1 }));
      cab.position.set(twp.x, ap.elev + th + (small ? 2 : 3), twp.z); this.scene.add(cab);
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(small ? 4.4 : 8.2, small ? 4.4 : 8.2, 1, 12), new THREE.MeshStandardMaterial({ color: 0x55585c }));
      roof.position.set(twp.x, ap.elev + th + (small ? 4.5 : 6.5), twp.z); this.scene.add(roof);
      this.addCollider(twp.x, twp.z, small ? 4 : 8, ap.elev + th + 7, 'dem Tower');
      ap.towerPos = new THREE.Vector3(twp.x, ap.elev + th + (small ? 2.5 : 4), twp.z);
      // Hangars
      const nH = big ? 4 : small ? 2 : 3;
      for (let i = 0; i < nH; i++) {
        const hu = -ap.apronLen / 2 - 70 - i * (small ? 35 : 75), hv = A.v0 + 60;
        const hp = place(hu, hv);
        const hw = small ? 25 : 60, hd = small ? 22 : 55, hh = small ? 7 : 16;
        this.addBuilding(hp.x, ap.elev, hp.z, hd, hw, hh, rot, new THREE.Color(i % 2 ? 0x9aa3a8 : 0xb8b2a6), 3, 'einem Hangar');
        this.roofInstances.push({ x: hp.x, y: ap.elev + hh, z: hp.z, w: hd * 1.02, d: hw * 1.02, h: hh * 0.35, rot, color: 0x7d858a });
        const ap2 = w.apToLocal(ap, hp.x, hp.z);
        this.apronPatch = (this.apronPatch || []);
        this.apronPatch.push(apQuad(w, ap, ap2.u - hw / 2 - 10, ap2.u + hw / 2 + 10, A.v0, ap2.v - hd / 2, 0.09, 30));
      }
      // Parkplatz mit Autos
      const pv = A.v1 + termD + 25;
      const pl = apQuad(w, ap, -termLen / 2, termLen / 2, pv, pv + (small ? 25 : 60), 0.1, 30);
      this.apronPatch.push(pl);
      const carPts = [];
      const rr = mulberry32(ap.len + 7);
      for (let u = -termLen / 2 + 4; u < termLen / 2 - 4; u += 3) for (let v = pv + 4; v < pv + (small ? 22 : 56); v += 7) if (rr() < 0.7) carPts.push(place(u, v));
      this.parkedCars = (this.parkedCars || []).concat(carPts.map((p) => ({ x: p.x, y: ap.elev, z: p.z, rot })));
      // Geparkte Flugzeuge
      for (const st of ap.stands) {
        if (!st.occupied) continue;
        const id = small ? 'bizjet' : (rr() < 0.25 && !big ? 'bizjet' : 'airliner');
        const tpl = getTpl(id, Math.floor(rr() * 4));
        const obj = tpl.clone();
        const gh = -AIRCRAFT[id].gear[1].p[1] - 0.15;
        obj.position.set(st.x, ap.elev + gh, st.z);
        obj.rotation.y = -st.hdg * DEG;
        this.scene.add(obj);
        this.addCollider(st.x, st.z, id === 'airliner' ? 16 : 7, ap.elev + (id === 'airliner' ? 11 : 5), 'einem geparkten Flugzeug');
      }
      // Windsack
      const ws = place(-L / 2 + 350, -W / 2 - 60);
      this.addWindsock(ws.x, ap.elev, ws.z);
      // Befeuerung
      this.airportLights(ap);
    }
    if (this.apronPatch) { const m = new THREE.Mesh(geoFromQuads(this.apronPatch), apronMat); m.receiveShadow = true; this.scene.add(m); }
    // geparkte Autos
    if (this.parkedCars?.length) {
      const cg = new THREE.BoxGeometry(1.8, 1.4, 4.3); cg.translate(0, 0.7, 0);
      const im = new THREE.InstancedMesh(cg, new THREE.MeshLambertMaterial(), this.parkedCars.length);
      const m = new THREE.Matrix4(), c = new THREE.Color();
      const pal = [0xdedede, 0x1c1c1c, 0x7a7d80, 0x2b4a7a, 0x8a1c1c, 0xc4c4c4, 0x3b5b3b];
      this.parkedCars.forEach((p, i) => { m.makeRotationY(p.rot + Math.PI / 2); m.setPosition(p.x, p.y + 0.1, p.z); im.setMatrixAt(i, m); c.set(pal[i % pal.length]); im.setColorAt(i, c); });
      im.computeBoundingSphere();
      this.scene.add(im);
    }
  }

  addWindsock(x, y, z) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 8, 6), new THREE.MeshLambertMaterial({ color: 0xdddddd }));
    pole.position.set(x, y + 4, z); this.scene.add(pole);
    const pivot = new THREE.Group(); pivot.position.set(x, y + 7.8, z); this.scene.add(pivot);
    const sockG = new THREE.CylinderGeometry(0.2, 0.55, 4, 10, 5, true); sockG.rotateX(-Math.PI / 2); sockG.translate(0, 0, 2);
    const cols = [];
    const pa = sockG.attributes.position;
    for (let i = 0; i < pa.count; i++) { const zz = pa.getZ(i); const band = Math.floor(zz / 0.8) % 2; cols.push(1, band ? 1 : 0.35, band ? 1 : 0.05); }
    sockG.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const sock = new THREE.Mesh(sockG, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    pivot.add(sock);
    this.windsocks.push({ pivot, sock });
  }

  airportLights(ap) {
    const w = this.world, L = ap.len, W = ap.width;
    const P = (u, v, h = 0.4) => { const p = w.apToWorld(ap, u, v); return [p.x, ap.elev + h, p.z]; };
    const edge = [], edgeCol = [];
    for (let u = -L / 2; u <= L / 2 + 0.1; u += 60) for (const s of [-1, 1]) {
      edge.push(P(u, s * (W / 2 + 1.5)));
      edgeCol.push(Math.abs(u) > L / 2 - 600 ? [1, 0.85, 0.4] : [1, 0.95, 0.85]);
    }
    for (const s of [-1, 1]) for (let v = -W / 2; v <= W / 2; v += 3) {
      edge.push(P(s * (L / 2 + 1), v)); edgeCol.push([0.2, 1, 0.3]);
      edge.push(P(s * (L / 2 - 1), v)); edgeCol.push([1, 0.15, 0.1]);
    }
    // Mittellinienfeuer
    for (let u = -L / 2 + 15; u < L / 2; u += 30) { edge.push(P(u, 0, 0.2)); edgeCol.push([0.9, 0.9, 0.95]); }
    this.addLights(edge, null, 4, 'runway', edgeCol);
    // Anflugbefeuerung
    if (ap.type !== 'small') {
      const appr = [];
      for (const s of [-1, 1]) {
        for (let d = 60; d <= 720; d += 30) for (let k = -2; k <= 2; k++) appr.push(P(s * (L / 2 + d), k * 1.2, 0.5 + d * 0.004));
        for (let k = -9; k <= 9; k++) if (Math.abs(k) > 2) appr.push(P(s * (L / 2 + 300), k * 1.6, 1.5));
      }
      this.addLights(appr, [1, 1, 0.92], 5, 'approach');
    }
    // Rollweg-Randfeuer
    const tx = [];
    for (let u = -L / 2; u <= L / 2; u += 55) for (const s of [-1, 1]) tx.push(P(u, ap.taxiV + s * (ap.taxiW / 2 + 1), 0.3));
    this.addLights(tx, [0.2, 0.4, 1], 3.5, 'taxi');
    // PAPI (4 Einheiten links neben der Piste, 300 m hinter der Schwelle)
    for (const e of ap.ends) {
      const list = [];
      const angles = [3.5, 3.1666, 2.8333, 2.5];
      for (let k = 0; k < 4; k++) {
        const u = e.u + e.sign * 300;
        const v = -e.sign * (W / 2 + 15 + k * 9);
        list.push(P(u, v, 1.0));
      }
      const set = this.addLights(list, [1, 1, 1], 9, 'papi');
      this.papis.push({ set, angles, pos: list.map((p) => new THREE.Vector3(...p)), end: e });
    }
  }

  // ---------------------------------------------------------- pro Frame
  update(dt, t, viewer, night, wind) {
    this.uniforms.uNight.value = night;
    for (const s of this.lightSets) {
      const m = s.pts.material;
      if (s.kind === 'street') m.opacity = clamp(night * 1.3 - 0.2, 0, 1);
      else if (s.kind === 'papi') m.opacity = 1;
      else m.opacity = 0.35 + night * 0.65;
      s.pts.visible = m.opacity > 0.01;
    }
    // PAPI-Farben abhängig vom Sichtwinkel des Betrachters
    for (const p of this.papis) {
      const col = p.set.pts.geometry.attributes.color;
      p.pos.forEach((lp, i) => {
        const d = Math.hypot(viewer.x - lp.x, viewer.z - lp.z);
        const ang = Math.atan2(viewer.y - lp.y, d) / DEG;
        const white = ang > p.angles[i];
        col.setXYZ(i, 1, white ? 1 : 0.1, white ? 1 : 0.08);
      });
      col.needsUpdate = true;
    }
    // Windsäcke
    if (wind) {
      const spd = Math.hypot(wind.x, wind.z);
      const yaw = Math.atan2(wind.x, wind.z);
      const droop = clamp(1 - spd / 8, 0, 1) * 1.1;
      for (const ws of this.windsocks) {
        ws.pivot.rotation.set(0, 0, 0);
        ws.pivot.rotateY(yaw);
        ws.pivot.rotateX(droop + Math.sin(t * 3 + ws.pivot.position.x) * 0.05);
      }
    }
  }
}
