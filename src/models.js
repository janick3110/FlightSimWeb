// Prozedurale 3D-Modelle: Passagierjet, Privatjet, Kampfjet, Helikopter – mit beweglichen Rudern, Fahrwerk, Rotoren, Lichtern
import * as THREE from 'three';
import { glowTexture, DEG, clamp, smoothstep } from './util.js';

const V3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
let glowTex = null;

function mat(color, o = {}) {
  return new THREE.MeshStandardMaterial({ color, metalness: o.metal ?? 0.25, roughness: o.rough ?? 0.4, ...o.extra });
}

// Prisma aus 8 Punkten (0-3 Oberseite, 4-7 Unterseite), Flächen automatisch nach außen orientiert
function prism(pts) {
  const P = pts.map(V3);
  const c = new THREE.Vector3();
  P.forEach((p) => c.add(p)); c.multiplyScalar(1 / 8);
  const faces = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  const pos = [];
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3(), fc = new THREE.Vector3();
  for (const f of faces) {
    fc.set(0, 0, 0); f.forEach((i) => fc.add(P[i])); fc.multiplyScalar(0.25);
    for (const [a, b, d] of [[f[0], f[1], f[2]], [f[0], f[2], f[3]]]) {
      ab.subVectors(P[b], P[a]); ac.subVectors(P[d], P[a]); n.crossVectors(ab, ac);
      if (n.lengthSq() < 1e-12) continue;
      const out = n.dot(fc.clone().sub(c)) >= 0;
      const tri = out ? [a, b, d] : [a, d, b];
      for (const i of tri) pos.push(P[i].x, P[i].y, P[i].z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

// Tragflächen-Segment (Wurzel/Spitze: x, y, zLE, chord, t)
function wingGeo(r, t, mirror = false) {
  const m = mirror ? -1 : 1;
  return prism([
    [m * r.x, r.y + r.t / 2, r.zLE], [m * r.x, r.y + r.t * 0.12, r.zLE + r.c], [m * t.x, t.y + t.t * 0.12, t.zLE + t.c], [m * t.x, t.y + t.t / 2, t.zLE],
    [m * r.x, r.y - r.t / 2, r.zLE], [m * r.x, r.y - r.t * 0.12, r.zLE + r.c], [m * t.x, t.y - t.t * 0.12, t.zLE + t.c], [m * t.x, t.y - t.t / 2, t.zLE],
  ]);
}
// senkrechtes Leitwerk (Wurzel/Spitze: y, zLE, chord, t)
function finGeo(r, t, x = 0) {
  return prism([
    [x - r.t / 2, r.y, r.zLE], [x - r.t * 0.12, r.y, r.zLE + r.c], [x - t.t * 0.12, t.y, t.zLE + t.c], [x - t.t / 2, t.y, t.zLE],
    [x + r.t / 2, r.y, r.zLE], [x + r.t * 0.12, r.y, r.zLE + r.c], [x + t.t * 0.12, t.y, t.zLE + t.c], [x + t.t / 2, t.y, t.zLE],
  ]);
}

// bewegliche Ruderfläche: Scharnier A->B, Profiltiefe cA/cB nach hinten, Rückgabe {base, rot}
function surface(A, B, cA, cB, thick, material, chordDir = [0, 0, 1]) {
  const a = V3(A), b = V3(B);
  const X = b.clone().sub(a); const L = X.length(); X.normalize();
  const Z = V3(chordDir); Z.addScaledVector(X, -Z.dot(X)).normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X);
  const base = new THREE.Group();
  base.position.copy(a);
  base.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
  const rot = new THREE.Group(); base.add(rot);
  const g = prism([
    [0, thick / 2, 0], [0, thick * 0.1, cA], [L, thick * 0.1, cB], [L, thick / 2, 0],
    [0, -thick / 2, 0], [0, -thick * 0.1, cA], [L, -thick * 0.1, cB], [L, -thick / 2, 0],
  ]);
  const mesh = new THREE.Mesh(g, material);
  rot.add(mesh);
  return { base, rot };
}

function lathe(profile, segs, material, tweak) {
  const pts = profile.map(([r, z]) => new THREE.Vector2(Math.max(r, 0.0001), z));
  const g = new THREE.LatheGeometry(pts, segs);
  g.rotateX(Math.PI / 2);
  // Lathe-Achse war y -> jetzt z; y' = -z_alt: Profil z bleibt z. Spiegelkorrektur:
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (tweak) [x, y, z] = tweak(x, y, z);
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

function cyl(rt, rb, len, seg, material, along = 'z') {
  const g = new THREE.CylinderGeometry(rt, rb, len, seg);
  if (along === 'z') g.rotateX(Math.PI / 2);
  if (along === 'x') g.rotateZ(Math.PI / 2);
  return new THREE.Mesh(g, material);
}

function wheel(r, w, material) {
  const g = new THREE.CylinderGeometry(r, r, w, 16);
  g.rotateZ(Math.PI / 2);
  return new THREE.Mesh(g, material);
}

// Fahrwerksbein mit Rädern; hinge = Befestigungspunkt oben, bottom = Radmittelpunkt
function gearLeg(hinge, bottomY, r, nWheels, spread, mats, wheelW = 0.3) {
  const leg = new THREE.Group(); leg.position.set(...hinge);
  const len = hinge[1] - bottomY;
  const strut = cyl(0.09 + r * 0.1, 0.09 + r * 0.1, len, 8, mats.metal, 'y');
  strut.position.y = -len / 2; leg.add(strut);
  const steer = new THREE.Group(); steer.position.y = -len; leg.add(steer);
  const wheels = new THREE.Group(); steer.add(wheels);
  for (let i = 0; i < nWheels; i++) {
    const w = wheel(r, wheelW, mats.tire);
    w.position.x = nWheels === 1 ? 0 : (i - (nWheels - 1) / 2) * spread;
    wheels.add(w);
    const hub = wheel(r * 0.5, wheelW + 0.02, mats.metal); hub.position.copy(w.position); wheels.add(hub);
  }
  return { leg, steer, wheels, len };
}

function lightPoints(list) {
  if (!glowTex) glowTex = glowTexture(64, 0.15);
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(list.length * 3), col = new Float32Array(list.length * 3);
  list.forEach((l, i) => { pos.set(l.p, i * 3); });
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, map: glowTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.userData.lights = list;
  return pts;
}

function cockpitFrame(style, eye, mats) {
  const g = new THREE.Group();
  const dark = mats.cockpit;
  const [ex, ey, ez] = eye;
  const add = (w, h, d, x, y, z, rx = 0, ry = 0, rz = 0, m = dark) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); b.rotation.set(rx, ry, rz); g.add(b); return b;
  };
  if (style === 'airliner' || style === 'bizjet') {
    const cw = style === 'airliner' ? 1.05 : 0.8;
    add(cw * 2.1, 0.14, 0.7, 0, ey - 0.42, ez - 0.75);
    add(cw * 2.1, 0.7, 0.1, 0, ey - 0.8, ez - 1.05);
    add(0.08, 0.7, 0.08, 0, ey - 0.05, ez - 1.0, -0.35);
    add(0.1, 0.8, 0.1, -cw, ey - 0.02, ez - 0.85, -0.3, 0, 0.15);
    add(0.1, 0.8, 0.1, cw, ey - 0.02, ez - 0.85, -0.3, 0, -0.15);
    add(cw * 2.1, 0.1, 0.4, 0, ey + 0.34, ez - 0.7);
    add(0.1, 0.9, 0.1, -cw - 0.05, ey - 0.05, ez + 0.1);
    add(0.1, 0.9, 0.1, cw + 0.05, ey - 0.05, ez + 0.1);
    add(0.1, 0.1, 1.1, -cw - 0.05, ey + 0.38, ez - 0.35);
    add(0.1, 0.1, 1.1, cw + 0.05, ey + 0.38, ez - 0.35);
    add(0.1, 0.1, 1.1, -cw - 0.05, ey - 0.45, ez - 0.35);
    add(0.1, 0.1, 1.1, cw + 0.05, ey - 0.45, ez - 0.35);
  } else if (style === 'fighter') {
    add(0.9, 0.12, 0.6, 0, ey - 0.38, ez - 0.7);
    add(0.9, 0.5, 0.1, 0, ey - 0.65, ez - 0.95);
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.03, 6, 20, Math.PI), dark);
    bow.position.set(0, ey - 0.35, ez + 0.15); g.add(bow);
    const hud = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.18), mats.hudGlass);
    hud.position.set(0, ey - 0.18, ez - 0.62); hud.rotation.x = -0.25; g.add(hud);
    add(0.05, 0.2, 0.05, -0.11, ey - 0.28, ez - 0.64); add(0.05, 0.2, 0.05, 0.11, ey - 0.28, ez - 0.64);
  } else if (style === 'heli') {
    add(1.3, 0.1, 0.5, -0.1, ey - 0.5, ez - 0.7);
    add(0.5, 0.45, 0.4, -0.1, ey - 0.75, ez - 0.55);
    add(0.06, 1.2, 0.06, -0.12, ey + 0.1, ez - 0.95, -0.55);
    add(0.08, 1.4, 0.08, -1.2, ey + 0.05, ez - 0.1, 0, 0, 0.1);
    add(0.08, 1.4, 0.08, 1.0, ey + 0.05, ez - 0.1, 0, 0, -0.1);
    add(2.1, 0.12, 0.9, -0.1, ey + 0.62, ez + 0.1);
  }
  g.traverse((o) => { if (o.isMesh) o.renderOrder = 5; });
  return g;
}

// -------------------------------------------------------------------------------------------
export function buildAircraftModel(id, opts = {}) {
  const livery = opts.livery ?? 0;
  const mats = {
    white: mat(0xf3f5f8, { metal: 0.35, rough: 0.32 }),
    metal: mat(0x9aa0a8, { metal: 0.85, rough: 0.3 }),
    dark: mat(0x2a2d33, { metal: 0.5, rough: 0.5 }),
    tire: mat(0x151515, { metal: 0, rough: 0.9 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0c1824, metalness: 0.9, roughness: 0.06, envMapIntensity: 1.5 }),
    canopy: new THREE.MeshStandardMaterial({ color: 0x3a3a20, metalness: 0.9, roughness: 0.05, transparent: true, opacity: 0.55 }),
    cockpit: new THREE.MeshStandardMaterial({ color: 0x1b1e22, metalness: 0.2, roughness: 0.8 }),
    hudGlass: new THREE.MeshBasicMaterial({ color: 0x66ff99, transparent: true, opacity: 0.08, depthWrite: false }),
    engine: mat(0x0b0b0c, { metal: 0.6, rough: 0.5 }),
  };
  const liveries = [
    { main: 0xf3f5f8, accent: 0x173f8a, tail: 0x173f8a, belly: 0xc9ced6 },
    { main: 0xf3f5f8, accent: 0xc8102e, tail: 0xc8102e, belly: 0xd0d0d0 },
    { main: 0xf3f5f8, accent: 0x0a7a5c, tail: 0x0a7a5c, belly: 0xc9ced6 },
    { main: 0xf3f5f8, accent: 0xf2a900, tail: 0x23262b, belly: 0xc9ced6 },
  ];
  const L = liveries[livery % liveries.length];
  mats.accent = mat(L.accent, { metal: 0.3, rough: 0.35 });
  mats.tail = mat(L.tail, { metal: 0.3, rough: 0.35 });
  mats.belly = mat(L.belly, { metal: 0.4, rough: 0.35 });

  const root = new THREE.Group();
  const ext = new THREE.Group(); root.add(ext);     // im Cockpit ausgeblendete Teile
  const parts = { surfaces: {}, gear: [], fans: [], root, ext, mats };
  let lights = [];

  if (id === 'airliner') buildAirliner(ext, root, parts, mats, lights);
  else if (id === 'bizjet') buildBizjet(ext, root, parts, mats, lights);
  else if (id === 'fighter') buildFighter(ext, root, parts, mats, lights);
  else buildHeli(ext, root, parts, mats, lights);

  root.traverse((o) => { if (o.isMesh) { o.castShadow = !o.material.transparent; o.receiveShadow = false; } });
  if (parts.flame) parts.flame.traverse((o) => { o.castShadow = false; });

  if (!opts.simple) {
    parts.lightPts = lightPoints(lights);
    root.add(parts.lightPts);
    const spot = new THREE.SpotLight(0xfff4e0, 0, 1400, 0.3, 0.5, 1.2);
    const lp = parts.landingLight ?? [0, -1, -8];
    spot.position.set(...lp);
    spot.target.position.set(lp[0], lp[1] - 12, lp[2] - 120);
    root.add(spot, spot.target);
    parts.spot = spot;
    parts.cockpit = cockpitFrame(id, parts.eye, mats);
    parts.cockpit.visible = false;
    root.add(parts.cockpit);
  }
  parts.update = (ac, dt, t) => animate(parts, ac, dt, t, id);
  parts.setCockpit = (on) => {
    ext.visible = !on;
    if (parts.cockpit) parts.cockpit.visible = on;
    if (parts.canopy) parts.canopy.visible = !on;
  };
  parts.rotorAngle = 0; parts.tailAngle = 0; parts.fanAngle = 0;
  return parts;
}

// ------------------------------------------------ Passagierjet
function buildAirliner(ext, root, parts, m, lights) {
  parts.eye = [-0.55, 0.9, -16.3];
  const fus = lathe([[0, -19], [0.95, -18.7], [1.45, -18.1], [1.8, -17.2], [2.0, -15.8], [2.06, -14], [2.06, 9], [1.95, 11], [1.6, 14], [1.1, 16.5], [0.55, 18.2], [0.2, 18.8], [0, 18.95]], 28, m.white,
    (x, y, z) => [x, y + (z > 9 ? (z - 9) * 0.14 : 0) - (z < -14 ? (-14 - z) * 0.09 : 0), z]);
  ext.add(fus);
  // Bauch und Fensterlinie
  const belly = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.9, 24), m.belly); belly.position.set(0, -1.6, -2); belly.scale.set(1, 1, 1); ext.add(belly);
  for (const sx of [-1, 1]) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.22, 27), m.accent); stripe.position.set(sx * 2.04, 0.15, -1.5); ext.add(stripe);
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.28, 26), m.glass); win.position.set(sx * 2.05, 0.62, -1.5); ext.add(win);
    const cw = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.45, 1.2), m.glass); cw.position.set(sx * 1.55, 0.85, -16.6); cw.rotation.y = sx * 0.45; ext.add(cw);
  }
  const wsh = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.45, 0.05), m.glass); wsh.position.set(0, 0.95, -17.35); wsh.rotation.x = -0.9; ext.add(wsh);
  // Flügel
  const wr = { x: 1.9, y: -1.1, zLE: -4.5, c: 7.0, t: 0.62 }, wt = { x: 17.2, y: 0.24, zLE: 3.3, c: 1.6, t: 0.18 };
  for (const mir of [false, true]) {
    root.add(new THREE.Mesh(wingGeo(wr, wt, mir), m.white));
    const s = mir ? -1 : 1;
    const wl = new THREE.Mesh(finGeo({ y: 0.3, zLE: 3.2, c: 1.6, t: 0.14 }, { y: 2.6, zLE: 4.8, c: 0.6, t: 0.06 }, s * 17.25), m.tail); root.add(wl);
  }
  const teZ = (x) => 2.5 + (x - 1.9) / 15.3 * 2.4, wy = (x) => -1.1 + (x - 1.9) * Math.tan(5 * DEG);
  const mkSurf = (x0, x1, c0, c1, side, thick, material = m.metal) => {
    const s = side;
    const A = [s * (s > 0 ? x0 : x1), wy(s > 0 ? x0 : x1), teZ(s > 0 ? x0 : x1) - (s > 0 ? c0 : c1)];
    const B = [s * (s > 0 ? x1 : x0), wy(s > 0 ? x1 : x0), teZ(s > 0 ? x1 : x0) - (s > 0 ? c1 : c0)];
    const sf = surface(A, B, s > 0 ? c0 : c1, s > 0 ? c1 : c0, thick, material);
    root.add(sf.base); return sf;
  };
  // Hinweis: für linke Seite (s=-1) läuft das Scharnier von außen (x=-x1) nach innen (x=-x0) -> +X Richtung
  parts.surfaces.flapL = mkSurf(2.2, 11.5, 1.9, 1.1, -1, 0.22, m.white);
  parts.surfaces.flapR = mkSurf(2.2, 11.5, 1.9, 1.1, 1, 0.22, m.white);
  parts.surfaces.ailL = mkSurf(11.8, 16.2, 0.9, 0.6, -1, 0.14);
  parts.surfaces.ailR = mkSurf(11.8, 16.2, 0.9, 0.6, 1, 0.14);
  const spo = (s) => {
    const x0 = 4, x1 = 11;
    const A = s > 0 ? [x0, wy(x0) + 0.2, teZ(x0) - 3.0] : [-x1, wy(x1) + 0.2, teZ(x1) - 2.2];
    const B = s > 0 ? [x1, wy(x1) + 0.2, teZ(x1) - 2.2] : [-x0, wy(x0) + 0.2, teZ(x0) - 3.0];
    const sf = surface(A, B, s > 0 ? 1.1 : 0.9, s > 0 ? 0.9 : 1.1, 0.06, m.metal); root.add(sf.base); return sf;
  };
  parts.surfaces.spoL = spo(-1); parts.surfaces.spoR = spo(1);
  // Triebwerke
  for (const s of [-1, 1]) {
    const nac = cyl(0.95, 1.08, 4.4, 24, m.accent); nac.position.set(s * 5.7, -2.3, -5.3); root.add(nac);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(1.03, 0.08, 8, 24), m.metal); lip.position.set(s * 5.7, -2.3, -7.5); root.add(lip);
    const fan = new THREE.Group(); fan.position.set(s * 5.7, -2.3, -7.35); root.add(fan);
    const disk = new THREE.Mesh(new THREE.CircleGeometry(0.98, 24), m.engine); disk.rotation.y = Math.PI; fan.add(disk);
    for (let b = 0; b < 8; b++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.9, 0.02), m.metal); bl.position.set(Math.sin(b * 0.785) * 0.48, Math.cos(b * 0.785) * 0.48, -0.03); bl.rotation.z = -b * 0.785 + 0.3; fan.add(bl); }
    const spin = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.6, 12), m.white); spin.rotation.x = -Math.PI / 2; spin.position.z = -0.25; fan.add(spin);
    parts.fans.push(fan);
    const noz = cyl(0.5, 0.8, 1.4, 16, m.metal); noz.position.set(s * 5.7, -2.3, -2.4); root.add(noz);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.0, 12), m.engine); cone.rotation.x = Math.PI / 2; cone.position.set(s * 5.7, -2.3, -1.4); root.add(cone);
    const py = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.0, 4.0), m.white); py.position.set(s * 5.7, -1.35, -4.2); root.add(py);
  }
  // Leitwerk
  root.add(new THREE.Mesh(finGeo({ y: 1.5, zLE: 11.8, c: 6.3, t: 0.45 }, { y: 8.6, zLE: 16.4, c: 2.2, t: 0.16 }), m.tail));
  parts.surfaces.rudder = (() => { const sf = surface([0, 1.7, 16.7], [0, 8.4, 18.0], 1.4, 0.6, 0.18, m.tail, [0, 0, 1]); root.add(sf.base); return sf; })();
  for (const mir of [false, true]) root.add(new THREE.Mesh(wingGeo({ x: 0.5, y: 1.25, zLE: 13.8, c: 3.4, t: 0.3 }, { x: 6.2, y: 1.8, zLE: 16.9, c: 1.3, t: 0.1 }, mir), m.white));
  parts.surfaces.elevL = (() => { const sf = surface([-6.1, 1.8, 17.75], [-0.6, 1.26, 16.2], 0.45, 1.0, 0.12, m.metal); root.add(sf.base); return sf; })();
  parts.surfaces.elevR = (() => { const sf = surface([0.6, 1.26, 16.2], [6.1, 1.8, 17.75], 1.0, 0.45, 0.12, m.metal); root.add(sf.base); return sf; })();
  // Fahrwerk
  const ng = gearLeg([0, -1.7, -12.6], -2.9, 0.45, 2, 0.5, m, 0.28); root.add(ng.leg);
  parts.gear.push({ ...ng, axis: 'x', sign: 1, idx: 0, r: 0.45 });
  for (const s of [-1, 1]) {
    const mg = gearLeg([s * 3.8, -1.3, 1.5], -2.78, 0.57, 2, 0.9, m, 0.36); root.add(mg.leg);
    parts.gear.push({ ...mg, axis: 'z', sign: -s, idx: s < 0 ? 1 : 2, r: 0.57 });
  }
  parts.landingLight = [0, -1.9, -12];
  lights.push({ p: [-17.3, 0.5, 5.2], c: [1, 0.1, 0.1], kind: 'nav' }, { p: [17.3, 0.5, 5.2], c: [0.1, 1, 0.2], kind: 'nav' },
    { p: [0, 1.6, 18.95], c: [1, 1, 1], kind: 'nav' }, { p: [0, 2.15, 0], c: [1, 0.1, 0.05], kind: 'beacon' },
    { p: [0, -2.15, 2], c: [1, 0.1, 0.05], kind: 'beacon' }, { p: [-17.4, 0.6, 5.6], c: [1, 1, 1], kind: 'strobe' }, { p: [17.4, 0.6, 5.6], c: [1, 1, 1], kind: 'strobe' });
  parts.cockpitStyle = 'airliner';
}

// ------------------------------------------------ Privatjet
function buildBizjet(ext, root, parts, m, lights) {
  parts.eye = [-0.42, 0.55, -5.1];
  m.accent.color.set(0xb08a3e);
  m.tail.color.set(0x1f2a44);
  const fus = lathe([[0, -7.6], [0.45, -7.35], [0.72, -6.9], [0.88, -6.1], [0.97, -4.9], [0.98, 2.5], [0.9, 4.5], [0.7, 6.3], [0.35, 7.7], [0, 8.1]], 24, m.white,
    (x, y, z) => [x, y + (z > 2.5 ? (z - 2.5) * 0.1 : 0) - (z < -5 ? (-5 - z) * 0.08 : 0), z]);
  ext.add(fus);
  for (const sx of [-1, 1]) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 11), m.accent); stripe.position.set(sx * 0.97, -0.1, -0.7); ext.add(stripe);
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.26, 6), m.glass); win.position.set(sx * 0.97, 0.25, -1.3); ext.add(win);
    const cw = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.3, 0.8), m.glass); cw.position.set(sx * 0.7, 0.45, -5.5); cw.rotation.y = sx * 0.35; ext.add(cw);
  }
  const wsh = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.36, 0.04), m.glass); wsh.position.set(0, 0.52, -6.05); wsh.rotation.x = -1.0; ext.add(wsh);
  const wr = { x: 0.8, y: -0.55, zLE: -0.7, c: 2.9, t: 0.34 }, wt = { x: 7.6, y: -0.2, zLE: 0.9, c: 1.1, t: 0.1 };
  for (const mir of [false, true]) {
    root.add(new THREE.Mesh(wingGeo(wr, wt, mir), m.white));
    root.add(new THREE.Mesh(finGeo({ y: -0.2, zLE: 0.9, c: 1.1, t: 0.08 }, { y: 1.0, zLE: 1.6, c: 0.5, t: 0.04 }, (mir ? -1 : 1) * 7.65), m.tail));
  }
  const teZ = (x) => 2.2 + (x - 0.8) / 6.8 * (-0.2), wy = (x) => -0.55 + (x - 0.8) / 6.8 * 0.35;
  const mk = (x0, x1, c0, c1, s, th, material) => {
    const A = s > 0 ? [x0, wy(x0), teZ(x0) - c0] : [-x1, wy(x1), teZ(x1) - c1];
    const B = s > 0 ? [x1, wy(x1), teZ(x1) - c1] : [-x0, wy(x0), teZ(x0) - c0];
    const sf = surface(A, B, s > 0 ? c0 : c1, s > 0 ? c1 : c0, th, material); root.add(sf.base); return sf;
  };
  parts.surfaces.flapL = mk(1.0, 4.8, 0.8, 0.55, -1, 0.12, m.white); parts.surfaces.flapR = mk(1.0, 4.8, 0.8, 0.55, 1, 0.12, m.white);
  parts.surfaces.ailL = mk(5.0, 7.2, 0.45, 0.35, -1, 0.08, m.metal); parts.surfaces.ailR = mk(5.0, 7.2, 0.45, 0.35, 1, 0.08, m.metal);
  parts.surfaces.spoL = mk(1.6, 4.4, 0.4, 0.35, -1, 0.04, m.metal); parts.surfaces.spoR = mk(1.6, 4.4, 0.4, 0.35, 1, 0.04, m.metal);
  parts.surfaces.spoL.base.position.y += 0.14; parts.surfaces.spoR.base.position.y += 0.14;
  parts.surfaces.spoL.base.position.z -= 0.8; parts.surfaces.spoR.base.position.z -= 0.8;
  for (const s of [-1, 1]) {
    const nac = cyl(0.42, 0.46, 2.7, 18, m.white); nac.position.set(s * 1.6, 0.45, 4.2); root.add(nac);
    const fan = new THREE.Group(); fan.position.set(s * 1.6, 0.45, 2.84); root.add(fan);
    const disk = new THREE.Mesh(new THREE.CircleGeometry(0.4, 18), m.engine); disk.rotation.y = Math.PI; fan.add(disk);
    for (let b = 0; b < 6; b++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.36, 0.02), m.metal); bl.position.set(Math.sin(b) * 0.19, Math.cos(b) * 0.19, -0.02); bl.rotation.z = -b; fan.add(bl); }
    parts.fans.push(fan);
    const py = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.18, 1.2), m.white); py.position.set(s * 1.05, 0.45, 4.3); root.add(py);
    const stripe = cyl(0.465, 0.465, 0.25, 18, m.accent); stripe.position.set(s * 1.6, 0.45, 3.3); root.add(stripe);
  }
  root.add(new THREE.Mesh(finGeo({ y: 0.6, zLE: 4.6, c: 3.3, t: 0.3 }, { y: 3.6, zLE: 7.2, c: 1.4, t: 0.12 }), m.tail));
  parts.surfaces.rudder = (() => { const sf = surface([0, 0.8, 7.4], [0, 3.5, 8.25], 0.6, 0.35, 0.1, m.tail); root.add(sf.base); return sf; })();
  for (const mir of [false, true]) root.add(new THREE.Mesh(wingGeo({ x: 0.1, y: 3.62, zLE: 7.0, c: 1.5, t: 0.14 }, { x: 3.1, y: 3.75, zLE: 7.9, c: 0.75, t: 0.06 }, mir), m.tail));
  parts.surfaces.elevL = (() => { const sf = surface([-3.0, 3.75, 8.45], [-0.2, 3.62, 8.1], 0.2, 0.4, 0.06, m.metal); root.add(sf.base); return sf; })();
  parts.surfaces.elevR = (() => { const sf = surface([0.2, 3.62, 8.1], [3.0, 3.75, 8.45], 0.4, 0.2, 0.06, m.metal); root.add(sf.base); return sf; })();
  const ng = gearLeg([0, -0.7, -5.2], -1.47, 0.28, 1, 0, m, 0.18); root.add(ng.leg);
  parts.gear.push({ ...ng, axis: 'x', sign: 1, idx: 0, r: 0.28 });
  for (const s of [-1, 1]) {
    const mg = gearLeg([s * 2.2, -0.55, 0.6], -1.41, 0.34, 1, 0, m, 0.2); root.add(mg.leg);
    parts.gear.push({ ...mg, axis: 'z', sign: -s, idx: s < 0 ? 1 : 2, r: 0.34 });
  }
  parts.landingLight = [0, -0.8, -5];
  lights.push({ p: [-7.7, 0.0, 1.2], c: [1, 0.1, 0.1], kind: 'nav' }, { p: [7.7, 0.0, 1.2], c: [0.1, 1, 0.2], kind: 'nav' },
    { p: [0, 3.7, 8.7], c: [1, 1, 1], kind: 'nav' }, { p: [0, 1.0, 0.5], c: [1, 0.1, 0.05], kind: 'beacon' },
    { p: [-7.75, 0.1, 1.5], c: [1, 1, 1], kind: 'strobe' }, { p: [7.75, 0.1, 1.5], c: [1, 1, 1], kind: 'strobe' });
}

// ------------------------------------------------ Kampfjet
function buildFighter(ext, root, parts, m, lights) {
  parts.eye = [0, 1.0, -4.0];
  const grey = mat(0x7d8792, { metal: 0.45, rough: 0.55 });
  const grey2 = mat(0x6a737d, { metal: 0.45, rough: 0.55 });
  const fus = lathe([[0, -8.0], [0.22, -7.5], [0.45, -6.6], [0.66, -5.4], [0.8, -4], [0.9, -2], [0.95, 1], [0.95, 4.5], [0.82, 6.2], [0.6, 7.2], [0.55, 7.3]], 22, grey,
    (x, y, z) => [x * (z > -4 && z < 5 ? 1.12 : 1), y * (z > -4 ? 0.9 : 1), z]);
  ext.add(fus);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 12), m.dark); nose.rotation.x = -Math.PI / 2; nose.position.set(0, 0, -8.1); ext.add(nose);
  const intake = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.8, 4.2), grey2); intake.position.set(0, -0.85, -1.1); ext.add(intake);
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.62, 0.05), m.engine); mouth.position.set(0, -0.85, -3.21); ext.add(mouth);
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 6), grey); spine.position.set(0, 0.7, 1.8); ext.add(spine);
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), m.canopy);
  canopy.scale.set(0.5, 0.55, 1.8); canopy.position.set(0, 0.62, -3.6); root.add(canopy); parts.canopy = canopy;
  // Flügel mit Vorderkantenwurzel (LERX)
  for (const mir of [false, true]) {
    root.add(new THREE.Mesh(wingGeo({ x: 0.9, y: -0.1, zLE: -1.8, c: 4.9, t: 0.28 }, { x: 4.55, y: -0.1, zLE: 1.3, c: 1.1, t: 0.08 }, mir), grey));
    root.add(new THREE.Mesh(wingGeo({ x: 0.7, y: 0.0, zLE: -5.0, c: 3.4, t: 0.12 }, { x: 1.1, y: -0.08, zLE: -1.9, c: 0.6, t: 0.08 }, mir), grey));
    const s = mir ? -1 : 1;
    const msl = cyl(0.07, 0.07, 3.0, 8, m.white); msl.position.set(s * 4.8, -0.12, 1.2); root.add(msl);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.35, 0.4), m.white); fin.position.set(s * 4.8, -0.12, 2.5); root.add(fin);
  }
  const mk = (A, B, cA, cB) => { const sf = surface(A, B, cA, cB, 0.08, grey2); root.add(sf.base); return sf; };
  parts.surfaces.flapL = mk([-3.4, -0.1, 1.85], [-1.0, -0.1, 2.25], 0.7, 0.9);
  parts.surfaces.flapR = mk([1.0, -0.1, 2.25], [3.4, -0.1, 1.85], 0.9, 0.7);
  parts.surfaces.ailL = parts.surfaces.flapL; parts.surfaces.ailR = parts.surfaces.flapR; parts.flaperons = true;
  // Pendelhöhenruder (ganz beweglich)
  for (const s of [-1, 1]) {
    const piv = new THREE.Group(); piv.position.set(s * 1.0, 0.0, 5.8);
    const g = wingGeo({ x: 0, y: 0, zLE: -1.1, c: 2.6, t: 0.12 }, { x: 2.6, y: -0.25, zLE: 0.6, c: 0.9, t: 0.05 }, s < 0);
    piv.add(new THREE.Mesh(g, grey)); root.add(piv);
    parts.surfaces[s < 0 ? 'stabL' : 'stabR'] = { base: piv, rot: piv };
  }
  root.add(new THREE.Mesh(finGeo({ y: 0.8, zLE: 2.9, c: 4.2, t: 0.26 }, { y: 4.1, zLE: 6.3, c: 1.2, t: 0.08 }), grey));
  parts.surfaces.rudder = (() => { const sf = surface([0, 1.0, 6.2], [0, 3.95, 7.0], 0.9, 0.5, 0.08, grey2); root.add(sf.base); return sf; })();
  for (const s of [-1, 1]) { const vf = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.8, 1.6), grey); vf.position.set(s * 0.7, -0.9, 5.2); vf.rotation.z = s * 0.4; root.add(vf); }
  const noz = cyl(0.5, 0.58, 1.1, 18, m.metal); noz.position.set(0, 0, 7.8); root.add(noz);
  const nozIn = new THREE.Mesh(new THREE.CircleGeometry(0.46, 18), m.engine); nozIn.position.set(0, 0, 8.3); root.add(nozIn);
  // Nachbrennerflamme
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  const flameMat2 = new THREE.MeshBasicMaterial({ color: 0x6fa8ff, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false });
  const flame = new THREE.Group(); flame.position.set(0, 0, 8.35); root.add(flame);
  const f1 = new THREE.Mesh(new THREE.ConeGeometry(0.44, 4.5, 16, 1, true), flameMat); f1.rotation.x = Math.PI / 2; f1.position.z = 2.25; flame.add(f1);
  const f2 = new THREE.Mesh(new THREE.ConeGeometry(0.3, 2.2, 16, 1, true), flameMat2); f2.rotation.x = Math.PI / 2; f2.position.z = 1.1; flame.add(f2);
  for (let i = 0; i < 4; i++) { const d = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), flameMat); d.position.z = 0.8 + i * 0.85; d.scale.set(1, 1, 1.6); flame.add(d); }
  flame.traverse((o) => { if (o.isMesh) o.castShadow = false; });
  parts.flame = flame; flame.visible = false;
  const ng = gearLeg([0, -0.9, -4.3], -1.72, 0.28, 1, 0, m, 0.16); root.add(ng.leg);
  parts.gear.push({ ...ng, axis: 'x', sign: 1, idx: 0, r: 0.28 });
  for (const s of [-1, 1]) {
    const mg = gearLeg([s * 1.2, -0.8, 0.9], -1.66, 0.34, 1, 0, m, 0.22); root.add(mg.leg);
    parts.gear.push({ ...mg, axis: 'z', sign: -s, idx: s < 0 ? 1 : 2, r: 0.34 });
  }
  parts.landingLight = [0, -1.5, -4.2];
  lights.push({ p: [-4.6, -0.05, 1.8], c: [1, 0.1, 0.1], kind: 'nav' }, { p: [4.6, -0.05, 1.8], c: [0.1, 1, 0.2], kind: 'nav' },
    { p: [0, 4.15, 6.8], c: [1, 1, 1], kind: 'nav' }, { p: [0, -1.25, -1], c: [1, 0.1, 0.05], kind: 'beacon' });
}

// ------------------------------------------------ Helikopter
function buildHeli(ext, root, parts, m, lights) {
  parts.eye = [0.45, 0.45, -2.1];
  const red = mat(0xc41f1f, { metal: 0.3, rough: 0.35 });
  const pod = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), red); pod.scale.set(1.25, 1.15, 2.5); pod.position.set(0, 0.1, -0.5); ext.add(pod);
  const glass = new THREE.Mesh(new THREE.SphereGeometry(1.02, 24, 16, Math.PI * 1.12, Math.PI * 0.76, Math.PI * 0.12, Math.PI * 0.55), m.glass);
  glass.scale.set(1.25, 1.15, 2.5); glass.position.set(0, 0.1, -0.5); ext.add(glass);
  const band = new THREE.Mesh(new THREE.BoxGeometry(2.52, 0.2, 3.2), m.white); band.position.set(0, -0.35, 0.3); ext.add(band);
  const cowl = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 2.6), red); cowl.position.set(0, 1.2, 0.6); root.add(cowl);
  const exh = cyl(0.14, 0.14, 0.4, 8, m.dark); exh.position.set(0, 1.35, 2.0); root.add(exh);
  const boom = cyl(0.25, 0.48, 6.4, 14, red); boom.position.set(0, 0.45, 4.6); root.add(boom);
  root.add(new THREE.Mesh(finGeo({ y: 0.5, zLE: 7.2, c: 1.2, t: 0.16 }, { y: 2.2, zLE: 8.1, c: 0.7, t: 0.08 }), red));
  const stab = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.06, 0.6), m.white); stab.position.set(0, 0.55, 6.8); root.add(stab);
  for (const s of [-1, 1]) { const ep = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.5), red); ep.position.set(s * 1.3, 0.6, 6.8); root.add(ep); }
  // Hauptrotor
  const mast = cyl(0.09, 0.09, 0.6, 8, m.metal, 'y'); mast.position.set(0, 1.75, 0.2); root.add(mast);
  const rotor = new THREE.Group(); rotor.position.set(0, 2.05, 0.2); root.add(rotor);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.15, 12), m.dark); rotor.add(hub);
  const bladeMat = new THREE.MeshStandardMaterial({ color: 0x22252a, metalness: 0.3, roughness: 0.6, transparent: true, opacity: 1 });
  for (let b = 0; b < 4; b++) {
    const bl = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.04, 0.3), bladeMat);
    bl.geometry.translate(2.6, 0, 0); bl.rotation.y = b * Math.PI / 2; rotor.add(bl);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.045, 0.31), m.white); tip.position.set(Math.cos(b * Math.PI / 2) * 4.95, 0, -Math.sin(b * Math.PI / 2) * 4.95); tip.rotation.y = b * Math.PI / 2; rotor.add(tip);
  }
  const discMat = new THREE.MeshBasicMaterial({ color: 0x1a1c20, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const disc = new THREE.Mesh(new THREE.RingGeometry(0.3, 5.1, 48), discMat); disc.rotation.x = -Math.PI / 2; rotor.add(disc);
  disc.castShadow = false;
  parts.rotor = rotor; parts.bladeMat = bladeMat; parts.discMat = discMat;
  // Heckrotor
  const tr = new THREE.Group(); tr.position.set(0.28, 1.3, 8.2); root.add(tr);
  for (let b = 0; b < 2; b++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.5, 0.14), m.dark); bl.rotation.x = b * Math.PI / 2; tr.add(bl); }
  const tdisc = new THREE.Mesh(new THREE.CircleGeometry(0.75, 20), discMat); tdisc.rotation.y = Math.PI / 2; tr.add(tdisc);
  parts.tailRotor = tr;
  // Kufen
  for (const s of [-1, 1]) {
    const sk = cyl(0.05, 0.05, 3.6, 8, m.metal); sk.position.set(s * 1.1, -1.5, -0.1); root.add(sk);
    const tipc = cyl(0.05, 0.05, 0.4, 8, m.metal); tipc.position.set(s * 1.1, -1.38, -2.05); tipc.rotation.x = 0.6; root.add(tipc);
    for (const z of [-1.2, 1.1]) { const st = cyl(0.045, 0.045, 1.0, 8, m.metal, 'y'); st.position.set(s * 0.95, -1.05, z); st.rotation.z = s * 0.35; root.add(st); }
  }
  parts.landingLight = [0, -0.9, -2.5];
  lights.push({ p: [-1.3, 0.4, 6.8], c: [1, 0.1, 0.1], kind: 'nav' }, { p: [1.3, 0.4, 6.8], c: [0.1, 1, 0.2], kind: 'nav' },
    { p: [0, 2.25, 8.1], c: [1, 1, 1], kind: 'nav' }, { p: [0, 1.55, 1.8], c: [1, 0.1, 0.05], kind: 'beacon' }, { p: [0, -0.95, 0.4], c: [1, 0.1, 0.05], kind: 'beacon' });
}

// ------------------------------------------------ Animation
function animate(parts, ac, dt, t, id) {
  const S = parts.surfaces;
  const sf = ac.surf || { de: 0, da: 0, dr: 0 };
  const flapA = ac.spec.flaps ? (ac.flap / Math.max(1, ac.spec.flaps.length - 1)) : 0;
  const set = (s, ang) => { if (s) s.rot.rotation.x = ang; };
  if (id === 'fighter') {
    const lef = flapA * 20 * DEG;
    set(S.flapL, lef + sf.da * 15 * DEG); set(S.flapR, lef - sf.da * 15 * DEG);
    S.stabL.rot.rotation.x = -sf.de * 20 * DEG + sf.da * 6 * DEG;
    S.stabR.rot.rotation.x = -sf.de * 20 * DEG - sf.da * 6 * DEG;
  } else if (id !== 'heli') {
    set(S.flapL, flapA * 35 * DEG); set(S.flapR, flapA * 35 * DEG);
    set(S.ailL, sf.da * 18 * DEG); set(S.ailR, -sf.da * 18 * DEG);
    set(S.elevL, -sf.de * 22 * DEG); set(S.elevR, -sf.de * 22 * DEG);
    const sp = ac.spoiler * 50 * DEG;
    set(S.spoL, -sp - Math.max(0, -sf.da) * 25 * DEG); set(S.spoR, -sp - Math.max(0, sf.da) * 25 * DEG);
  }
  if (S.rudder) S.rudder.rot.rotation.x = sf.dr * 25 * DEG;
  // Fahrwerk
  const gp = ac.gearPos;
  for (const g of parts.gear) {
    const ang = (1 - gp) * 1.65;
    if (g.axis === 'x') g.leg.rotation.x = ang; else g.leg.rotation.z = ang * g.sign;
    g.leg.visible = gp > 0.02;
    const gpData = ac.gearPts?.[g.idx];
    const comp = gpData ? Math.min(gpData.comp, 0.5) : 0;
    g.steer.position.y = -g.len + comp;
    if (g.idx === 0 && gpData?.steerAngle !== undefined) g.steer.rotation.y = gpData.contact ? gpData.steerAngle : g.steer.rotation.y * 0.9;
    if (gpData) g.wheels.rotation.x -= (gpData.contact ? gpData.spin : g.lastSpin ?? 0) / g.r * dt;
    if (gpData?.contact) g.lastSpin = gpData.spin; else g.lastSpin = (g.lastSpin ?? 0) * (1 - dt * 0.4);
  }
  // Triebwerke
  const n1 = ac.engines.length ? ac.engines[0].n1 : 0;
  parts.fanAngle += n1 * 60 * dt;
  for (const f of parts.fans) f.rotation.z = parts.fanAngle;
  if (parts.flame) {
    const ab = ac.abLevel;
    parts.flame.visible = ab > 0.02 || n1 > 0.9;
    const fl = 0.35 + ab * 0.8 + (Math.random() - 0.5) * 0.08;
    parts.flame.scale.set(0.8 + ab * 0.3, 0.8 + ab * 0.3, fl * (ab > 0.02 ? 1 : 0.35));
  }
  if (parts.rotor) {
    const nr = ac.nr;
    parts.rotorAngle += nr * (395 / 60) * Math.PI * 2 * dt;
    parts.rotor.rotation.y = parts.rotorAngle % (Math.PI * 2);
    parts.rotor.rotation.x = -(sf.de || 0) * 0.08; parts.rotor.rotation.z = -(sf.da || 0) * 0.08;
    const blur = smoothstep(0.25, 0.7, nr);
    parts.bladeMat.opacity = 1 - blur * 0.8;
    parts.discMat.opacity = blur * 0.28;
    parts.tailAngle += nr * 30 * dt;
    parts.tailRotor.rotation.x = parts.tailAngle;
  }
  // Lichter
  if (parts.lightPts) {
    const col = parts.lightPts.geometry.attributes.color;
    const L = parts.lightPts.userData.lights;
    const on = ac.lightsOn !== false;
    const beacon = (t % 1.2) < 0.12 && ac.engines.some((e) => e.running || e.starting > 0);
    const strobe = (t % 1.5) < 0.05 || ((t % 1.5) > 0.15 && (t % 1.5) < 0.2);
    L.forEach((l, i) => {
      let k = 0;
      if (l.kind === 'nav') k = on ? 1 : 0;
      else if (l.kind === 'beacon') k = beacon ? 1 : 0;
      else if (l.kind === 'strobe') k = strobe && !ac.wow ? 1.5 : 0;
      col.setXYZ(i, l.c[0] * k, l.c[1] * k, l.c[2] * k);
    });
    col.needsUpdate = true;
  }
  if (parts.spot) parts.spot.intensity = ac.landingLights ? 30000 : 0;
}

export function disposeModel(parts) {
  parts.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
}
