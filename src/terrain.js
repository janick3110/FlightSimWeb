// Gelände-Rendering: Chunks mit LOD + Schürzen, Felder-Shader, Wasser, Wälder (instanziert, nachladend)
import * as THREE from 'three';
import { N, CELL, HALF, NV, LU } from './world.js';
import { hash2, makeCanvas, mulberry32, clamp, lerp, mergeGeometries } from './util.js';

const CH = 64;
const NC = N / CH;
const LOD_STEPS = [1, 2, 4, 8];

function detailTexture() {
  const S = 256, c = makeCanvas(S, S), g = c.getContext('2d');
  const img = g.createImageData(S, S), rnd = mulberry32(99);
  // mehrlagiges Wertrauschen, kachelbar
  const layers = [[8, 0.5], [32, 0.3], [128, 0.2]];
  const grids = layers.map(([n]) => { const a = new Float32Array(n * n); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; });
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 0;
    layers.forEach(([n, amp], li) => {
      const fx = x / S * n, fy = y / S * n, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
      const G = grids[li], at = (a, b) => G[((b % n + n) % n) * n + ((a % n + n) % n)];
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      v += amp * lerp(lerp(at(ix, iy), at(ix + 1, iy), sx), lerp(at(ix, iy + 1), at(ix + 1, iy + 1), sx), sy);
    });
    const k = (y * S + x) * 4, val = Math.round(clamp(0.78 + v * 0.36, 0, 1) * 255);
    img.data[k] = val; img.data[k + 1] = val; img.data[k + 2] = val; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function waterNormalTexture() {
  const S = 256, c = makeCanvas(S, S), g = c.getContext('2d');
  const h = new Float32Array(S * S);
  const rnd = mulberry32(5);
  const waves = [];
  for (let i = 0; i < 24; i++) waves.push({ kx: Math.round((rnd() - 0.5) * 16), ky: Math.round((rnd() - 0.5) * 16), a: 0.4 + rnd(), p: rnd() * 6.28 });
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 0;
    for (const w of waves) v += Math.sin((w.kx * x + w.ky * y) / S * Math.PI * 2 + w.p) * w.a / (1 + Math.hypot(w.kx, w.ky) * 0.15);
    h[y * S + x] = v;
  }
  const img = g.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const hx = h[y * S + ((x + 1) % S)] - h[y * S + ((x - 1 + S) % S)];
    const hy = h[((y + 1) % S) * S + x] - h[((y - 1 + S) % S) * S + x];
    const nx = -hx * 0.35, ny = -hy * 0.35, nz = 1, l = Math.hypot(nx, ny, nz);
    const k = (y * S + x) * 4;
    img.data[k] = (nx / l * 0.5 + 0.5) * 255; img.data[k + 1] = (ny / l * 0.5 + 0.5) * 255; img.data[k + 2] = (nz / l * 0.5 + 0.5) * 255; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const FIELD_GLSL = `
varying float vField;
varying vec3 vWPos;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 fieldColor(vec2 p){
  float a = 0.52;
  vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
  vec2 cs = vec2(260.0, 170.0);
  float row = floor(q.y / cs.y);
  q.x += h21(vec2(row, 3.1)) * cs.x;
  vec2 cell = floor(q / cs);
  vec2 f = fract(q / cs);
  float r = h21(cell);
  vec3 c;
  if (r < 0.2) c = vec3(0.80, 0.70, 0.36);
  else if (r < 0.38) c = vec3(0.45, 0.60, 0.24);
  else if (r < 0.52) c = vec3(0.50, 0.39, 0.27);
  else if (r < 0.60) c = vec3(0.86, 0.80, 0.24);
  else if (r < 0.80) c = vec3(0.40, 0.55, 0.22);
  else c = vec3(0.64, 0.62, 0.38);
  float dcoord = h21(cell + 7.0) > 0.5 ? q.x : q.y;
  float fw = fwidth(dcoord);
  c *= 1.0 - 0.07 * sin(dcoord * 1.3) * (1.0 - smoothstep(0.4, 1.6, fw));
  vec2 e = min(f, 1.0 - f) * cs;
  float edgeW = 1.0 - smoothstep(1.5, 4.5, min(e.x, e.y));
  edgeW *= 1.0 - smoothstep(1.0, 6.0, fwidth(q.x));
  c = mix(c, vec3(0.26, 0.34, 0.17), edgeW * 0.85);
  return pow(c, vec3(2.2));
}
`;

export function makeTerrainMaterial(detail) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, map: detail });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aField;\nvarying float vField;\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvField = aField;\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FIELD_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vField > 0.01) {
          float det = texture2D(map, vMapUv * 0.37).g * 1.15;
          diffuseColor.rgb = mix(diffuseColor.rgb, fieldColor(vWPos.xz) * det, vField);
        }`);
  };
  return m;
}

const COLORS = {};
function col(hex) { return new THREE.Color(hex); }
function initColors() {
  COLORS[LU.MEADOW] = col(0x5f7f38); COLORS[LU.FARM] = col(0x8a8a4c); COLORS[LU.FOREST] = col(0x2c4722);
  COLORS[LU.URBAN] = col(0x7a776e); COLORS[LU.ROCK] = col(0x7b756b); COLORS[LU.BEACH] = col(0xd3c497);
  COLORS[LU.SNOW] = col(0xf1f4f8); COLORS[LU.WATER] = col(0xb4a276);
  COLORS.deep = col(0x234652); COLORS.alpine = col(0x8a8a55);
}

export class Terrain {
  constructor(world, scene) {
    initColors();
    this.world = world; this.scene = scene;
    this.detail = detailTexture();
    this.material = makeTerrainMaterial(this.detail);
    this.chunks = [];
    this.tmpC = new THREE.Color();
    for (let cz = 0; cz < NC; cz++) for (let cx = 0; cx < NC; cx++) {
      const i0 = cx * CH, j0 = cz * CH;
      let sum = 0, mx = -1e9;
      for (let j = j0; j <= j0 + CH; j += 8) for (let i = i0; i <= i0 + CH; i += 8) { const h = world.H[j * NV + i]; sum += h; mx = Math.max(mx, h); }
      const center = new THREE.Vector3(-HALF + (i0 + CH / 2) * CELL, sum / 81, -HALF + (j0 + CH / 2) * CELL);
      const chunk = { cx, cz, i0, j0, center, geoms: {}, lod: -1, maxH: mx };
      chunk.mesh = new THREE.Mesh(this.buildGeometry(chunk, 8), this.material);
      chunk.geoms[8] = chunk.mesh.geometry; chunk.lod = 8;
      chunk.mesh.receiveShadow = true;
      chunk.mesh.matrixAutoUpdate = false;
      scene.add(chunk.mesh);
      this.chunks.push(chunk);
    }
    this.buildWater();
  }

  vertexColor(i, j, out) {
    const w = this.world, k = j * NV + i, h = w.H[k], lu = w.landuse[k];
    out.copy(COLORS[lu]);
    if (lu === LU.WATER) {
      out.lerp(COLORS.deep, clamp(-h / 25, 0, 1));
    } else if (lu === LU.MEADOW) {
      out.lerp(COLORS.alpine, clamp((h - 700) / 900, 0, 0.8));
    }
    const v = hash2(i >> 1, j >> 1, 17) * 0.1 - 0.05 + w.nC.noise(i * 0.05, j * 0.05) * 0.07;
    out.r = clamp(out.r * (1 + v), 0, 1); out.g = clamp(out.g * (1 + v * 1.1), 0, 1); out.b = clamp(out.b * (1 + v), 0, 1);
    return out;
  }

  buildGeometry(chunk, step) {
    const w = this.world, H = w.H;
    const n = CH / step, nv = n + 1;
    const skirtN = 4 * nv;
    const total = nv * nv + skirtN;
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), colr = new Float32Array(total * 3);
    const uv = new Float32Array(total * 2), fld = new Float32Array(total);
    const c = this.tmpC;
    const put = (vi, i, j, drop) => {
      const k = j * NV + i;
      const x = -HALF + i * CELL, z = -HALF + j * CELL;
      pos[vi * 3] = x; pos[vi * 3 + 1] = H[k] - drop; pos[vi * 3 + 2] = z;
      const il = Math.max(0, i - 1), ir = Math.min(N, i + 1), jd = Math.max(0, j - 1), ju = Math.min(N, j + 1);
      const nx = -(H[j * NV + ir] - H[j * NV + il]) / ((ir - il) * CELL);
      const nz = -(H[ju * NV + i] - H[jd * NV + i]) / ((ju - jd) * CELL);
      const l = Math.hypot(nx, 1, nz);
      nor[vi * 3] = nx / l; nor[vi * 3 + 1] = 1 / l; nor[vi * 3 + 2] = nz / l;
      this.vertexColor(i, j, c);
      colr[vi * 3] = c.r; colr[vi * 3 + 1] = c.g; colr[vi * 3 + 2] = c.b;
      uv[vi * 2] = x / 55; uv[vi * 2 + 1] = z / 55;
      fld[vi] = w.landuse[k] === LU.FARM ? 1 : 0;
    };
    for (let jj = 0; jj <= n; jj++) for (let ii = 0; ii <= n; ii++) put(jj * nv + ii, chunk.i0 + ii * step, chunk.j0 + jj * step, 0);
    const idx = [];
    for (let jj = 0; jj < n; jj++) for (let ii = 0; ii < n; ii++) {
      const a = jj * nv + ii, b = a + 1, cc = a + nv, d = cc + 1;
      idx.push(a, cc, b, b, cc, d);
    }
    // Schürzen gegen Risse zwischen LOD-Stufen
    const drop = step * CELL * 0.6 + 8;
    let sv = nv * nv;
    const edges = [
      (t) => [t, 0], (t) => [t, n], (t) => [0, t], (t) => [n, t],
    ];
    for (const e of edges) {
      const start = sv;
      for (let t = 0; t <= n; t++) { const [ii, jj] = e(t); put(sv++, chunk.i0 + ii * step, chunk.j0 + jj * step, drop); }
      for (let t = 0; t < n; t++) {
        const [ii0, jj0] = e(t), [ii1, jj1] = e(t + 1);
        const a = jj0 * nv + ii0, b = jj1 * nv + ii1, a2 = start + t, b2 = start + t + 1;
        idx.push(a, b, a2, b, b2, a2, a, a2, b, b, a2, b2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('aField', new THREE.BufferAttribute(fld, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  update(camPos, force = false, budget = 3) {
    const tmp = new THREE.Vector3();
    let built = 0;
    const list = this.chunks.map((ch) => ({ ch, d: tmp.copy(ch.center).setY(Math.max(ch.center.y, Math.min(camPos.y, ch.maxH))).distanceTo(camPos) }));
    list.sort((a, b) => a.d - b.d);
    for (const { ch, d } of list) {
      const want = d < 3200 ? 1 : d < 7500 ? 2 : d < 15000 ? 4 : 8;
      if (want === ch.lod) continue;
      if (!ch.geoms[want]) {
        if (!force && built >= budget) continue;
        ch.geoms[want] = this.buildGeometry(ch, want);
        built++;
      }
      ch.mesh.geometry = ch.geoms[want];
      ch.lod = want;
      // hochaufgelöste Geometrie weit entfernter Chunks freigeben
      if (want >= 4 && ch.geoms[1]) { ch.geoms[1].dispose(); delete ch.geoms[1]; }
    }
  }

  buildWater() {
    const tex = waterNormalTexture();
    tex.repeat.set(1600, 1600);
    this.waterTex = tex;
    const m = new THREE.MeshStandardMaterial({ color: 0x1b4a5c, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.84, normalMap: tex, normalScale: new THREE.Vector2(0.45, 0.45), envMapIntensity: 1.1 });
    const g = new THREE.PlaneGeometry(240000, 240000, 1, 1);
    g.rotateX(-Math.PI / 2);
    const w = new THREE.Mesh(g, m);
    w.position.y = 0.02;
    w.receiveShadow = true;
    w.renderOrder = 1;
    this.water = w;
    this.scene.add(w);
  }

  animate(t) {
    if (this.waterTex) this.waterTex.offset.set(t * 0.004, t * 0.0025);
  }
}

// ---------------------------------------------------------------- Bäume
export function treeGeometries() {
  const trunkC = new THREE.CylinderGeometry(0.22, 0.32, 3.2, 4, 1, true); trunkC.translate(0, 1.6, 0);
  const cone = new THREE.ConeGeometry(3.0, 11, 6, 1, true); cone.translate(0, 8.2, 0);
  const conifer = mergeGeometries([{ geo: trunkC, color: 0x4a3524 }, { geo: cone, color: 0x2a4a28 }]);
  const trunkD = new THREE.CylinderGeometry(0.28, 0.38, 4.2, 4, 1, true); trunkD.translate(0, 2.1, 0);
  const crown = new THREE.IcosahedronGeometry(4.2, 0); crown.scale(1, 0.85, 1); crown.translate(0, 7.6, 0);
  const decid = mergeGeometries([{ geo: trunkD, color: 0x55402a }, { geo: crown, color: 0x3d6b2c }]);
  return { conifer, decid };
}

export class Trees {
  constructor(world, scene) {
    this.world = world; this.scene = scene;
    const g = treeGeometries();
    this.geo = g;
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.groups = new Map();
    this.timer = 0;
    this.radius = 4800;
    this.parks();
  }

  setQuality(q) { this.radius = q === 0 ? 2800 : q === 1 ? 4200 : 5600; }

  parks() {
    const list = this.world.parkTrees;
    if (!list.length) return;
    const im = new THREE.InstancedMesh(this.geo.decid, this.material, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    list.forEach((t, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.x * 0.1);
      s.setScalar(t.s); p.set(t.x, t.y - 0.2, t.z);
      m.compose(p, q, s); im.setMatrixAt(i, m);
    });
    im.computeBoundingSphere();
    this.scene.add(im);
  }

  build(cx, cz) {
    const w = this.world, H = w.H;
    const conifers = [], decids = [];
    const i0 = cx * CH, j0 = cz * CH;
    for (let j = j0; j < j0 + CH; j++) for (let i = i0; i < i0 + CH; i++) {
      const k = j * NV + i;
      if (w.clear[k]) continue;
      const lu = w.landuse[k];
      let n = 0;
      const r0 = hash2(i, j, 1);
      if (lu === LU.FOREST) n = r0 < 0.6 ? 2 : 1;
      else if (lu === LU.MEADOW) n = r0 < 0.035 ? 1 : 0;
      else if (lu === LU.FARM) n = r0 < 0.008 ? 1 : 0;
      for (let t = 0; t < n; t++) {
        const x = -HALF + (i + hash2(i, j, 10 + t)) * CELL, z = -HALF + (j + hash2(i, j, 20 + t)) * CELL;
        const y = w.heightAt(x, z);
        if (y < 2) continue;
        const r = hash2(i, j, 30 + t);
        const con = y > 520 ? r < 0.85 : r < 0.3;
        const s = 0.7 + hash2(i, j, 40 + t) * 0.65;
        (con ? conifers : decids).push(x, y - 0.3, z, s, r * 6.28);
      }
    }
    const grp = new THREE.Group();
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const colr = new THREE.Color();
    for (const [arr, geo] of [[conifers, this.geo.conifer], [decids, this.geo.decid]]) {
      const cnt = arr.length / 5;
      if (!cnt) continue;
      const im = new THREE.InstancedMesh(geo, this.material, cnt);
      for (let t = 0; t < cnt; t++) {
        const o = t * 5;
        p.set(arr[o], arr[o + 1], arr[o + 2]); q.setFromAxisAngle(up, arr[o + 4]);
        const s = arr[o + 3]; sc.set(s, s * (0.9 + (arr[o + 4] % 1) * 0.3), s);
        m.compose(p, q, sc); im.setMatrixAt(t, m);
        const v = 0.82 + (arr[o + 4] * 13.7 % 1) * 0.3;
        colr.setRGB(v, v * (0.95 + (arr[o + 4] * 7.3 % 1) * 0.1), v * 0.9);
        im.setColorAt(t, colr);
      }
      im.computeBoundingSphere();
      grp.add(im);
    }
    this.scene.add(grp);
    return grp;
  }

  update(camPos, dt, force = false) {
    this.timer -= dt;
    if (this.timer > 0 && !force) return;
    this.timer = 0.35;
    const R = this.radius * (camPos.y > 3000 ? 0.6 : 1), Rdel = R + 1500;
    let built = 0;
    const cands = [];
    for (let cz = 0; cz < NC; cz++) for (let cx = 0; cx < NC; cx++) {
      const x = -HALF + (cx + 0.5) * CH * CELL, z = -HALF + (cz + 0.5) * CH * CELL;
      const d = Math.hypot(x - camPos.x, z - camPos.z) - CH * CELL * 0.7;
      const key = cz * NC + cx;
      const g = this.groups.get(key);
      if (d < R && !g) cands.push({ key, cx, cz, d });
      else if (d > Rdel && g) {
        g.children.forEach((c) => c.dispose());
        this.scene.remove(g); this.groups.delete(key);
      }
    }
    cands.sort((a, b) => a.d - b.d);
    for (const c of cands) {
      if (!force && built >= 2) break;
      this.groups.set(c.key, this.build(c.cx, c.cz));
      built++;
    }
  }
}
