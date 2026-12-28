// SKYFORGE – prozeduraler Flugsimulator: Hauptprogramm (Laden, Menü, Spielschleife, Kamera, Warnsystem)
import * as THREE from 'three';
import { World } from './world.js';
import { Terrain, Trees } from './terrain.js';
import { Structures } from './structures.js';
import { Traffic, AITraffic, Boats } from './traffic.js';
import { Environment } from './environment.js';
import { Effects } from './effects.js';
import { Audio } from './audio.js';
import { Controls } from './controls.js';
import { Panel, HUD, MapView } from './instruments.js';
import { Aircraft } from './physics.js';
import { buildAircraftModel, disposeModel } from './models.js';
import { AIRCRAFT, AIRCRAFT_ORDER } from './data.js';
import { clamp, lerp, DEG, RAD, KT, FT, FPM, NM, wrap180, wrap360, atmosphere, hashStr } from './util.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('skyforge.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('skyforge.' + k, JSON.stringify(v)); } catch { /* egal */ } },
};

const DEFAULTS = { aircraft: 'airliner', airport: 0, spawn: 'runway', hours: 10.5, clouds: 1, windDir: 250, windKts: 8, turb: 0.2, vis: 45, instr: 'auto', assist: true, quality: 1, traffic: 700, volume: 0.7 };
const S = {
  settings: { ...DEFAULTS, ...store.get('settings', {}) },
  ac: null, parts: null, started: false, paused: true, menuOpen: true, mapOpen: false, panelVisible: true, hudOn: false,
  cam: { mode: 'chase', lookYaw: 0, lookPitch: 0, orbitYaw: 0.6, orbitPitch: 0.25, orbitDist: 60, zoom: 1, fov: 70, smoothQ: new THREE.Quaternion(), dragging: false, towerPos: null, crashPos: null },
  warn: {}, called: new Set(), lastRA: 0, simTime: 0, fps: 60,
};
const CAM_MODES = ['cockpit', 'chase', 'orbit', 'tower'];
const CAM_NAMES = { cockpit: 'Cockpit', chase: 'Verfolger', orbit: 'Außen', tower: 'Tower' };

// ------------------------------------------------------------------ Renderer
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, 1, 0.25, 95000);
scene.add(camera);

let world, terrain, trees, structs, traffic, ai, boats, env, fx, audio, controls, panel, hud, mapView;

function applyQuality() {
  const q = S.settings.quality;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q === 0 ? 0.85 : q === 1 ? 1.25 : 2));
  renderer.shadowMap.enabled = q > 0;
  if (env) { env.sun.castShadow = q > 0; env.sun.shadow.mapSize.set(q === 2 ? 4096 : 2048, q === 2 ? 4096 : 2048); if (env.sun.shadow.map) { env.sun.shadow.map.dispose(); env.sun.shadow.map = null; } }
  if (trees) trees.setQuality(q);
  layout();
}

function layout() {
  const W = window.innerWidth, H = window.innerHeight;
  const ph = S.panelVisible ? Math.round(clamp(H * 0.27, Math.min(150, H * 0.3), 250)) : 0;
  const vh = Math.max(1, H - ph);
  renderer.setSize(W, vh);
  camera.aspect = W / vh; camera.updateProjectionMatrix();
  if (hud) hud.resize(W, vh);
  const pc = $('panel');
  pc.style.display = ph ? 'block' : 'none';
  if (panel && ph) panel.resize(W, ph);
  document.documentElement.style.setProperty('--panel-h', ph + 'px');
}
window.addEventListener('resize', layout);

// ------------------------------------------------------------------ UI-Helfer
function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), 2200);
  setTimeout(() => el.remove(), 2700);
  while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
}
function progress(text, f) {
  $('load-text').textContent = text;
  $('load-bar').style.width = Math.round(f * 100) + '%';
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// ------------------------------------------------------------------ Start
async function boot() {
  layout();
  const url = new URL(location.href);
  let seed = parseInt(url.searchParams.get('seed') || '', 10);
  if (!Number.isFinite(seed)) seed = store.get('seed', 0) || Math.floor(Math.random() * 1e6);
  store.set('seed', seed);
  $('seed').value = seed;
  progress('Welt ' + seed + ' wird erzeugt …', 0.02); await tick();
  world = new World(seed);
  await world.generate(progress);
  progress('Gelände-Meshes werden gebaut …', 0.6); await tick();
  terrain = new Terrain(world, scene);
  env = new Environment(scene, renderer);
  progress('Städte, Straßen und Flughäfen …', 0.7); await tick();
  structs = new Structures(world, scene, env);
  trees = new Trees(world, scene);
  progress('Verkehr wird eingesetzt …', 0.82); await tick();
  traffic = new Traffic(world, scene, S.settings.traffic);
  ai = new AITraffic(world, scene);
  boats = new Boats(world, scene);
  fx = new Effects(scene);
  progress('Instrumente werden kalibriert …', 0.9); await tick();
  panel = new Panel($('panel'), world);
  hud = new HUD($('hud'));
  mapView = new MapView($('mapcv'), world, panel.overview);
  controls = new Controls();
  audio = new Audio();
  controls.on(onAction);
  applyEnvSettings();
  applyQuality();
  buildMenu();
  buildMCP();
  spawn(S.settings.aircraft, S.settings.airport, S.settings.spawn);
  progress('Bereit.', 1);
  terrain.update(camera.position, true);
  trees.update(camera.position, 0, true);
  window.__sim = { S, world, get ac() { return S.ac; }, terrain, env, structs, spawn, camera, renderer, scene, panel, tick: (n = 1) => { for (let i = 0; i < n; i++) frame(last + 1000 / 60); } };
  setTimeout(() => $('loading').classList.add('hidden'), 150);
  openMenu();
  requestAnimationFrame(loop);
}

function applyEnvSettings() {
  const s = S.settings;
  env.windDir = s.windDir; env.windKts = s.windKts; env.turb = s.turb; env.setVisibility(s.vis * 1000);
  if (env.cloudCover !== s.clouds) env.setClouds(s.clouds);
  env.setTime(s.hours);
  if (audio) audio.setVolume(s.volume);
  if (panel) panel.mode = s.instr === 'auto' ? (S.ac && (S.ac.spec.id === 'airliner' || S.ac.spec.id === 'fighter') ? 'glass' : 'analog') : s.instr;
}

// ------------------------------------------------------------------ Luftfahrzeug erzeugen
function bestEnd(ap) {
  const wd = S.settings.windDir;
  return ap.ends.reduce((a, b) => (Math.abs(wrap180(b.hdg - wd)) < Math.abs(wrap180(a.hdg - wd)) ? b : a));
}

function spawn(id, apIdx, mode) {
  const spec = AIRCRAFT[id];
  if (S.parts) { scene.remove(S.parts.root); disposeModel(S.parts); }
  fx?.clear();
  const ac = new Aircraft(spec, world, env);
  ac.fbwOn = S.settings.assist; ac.sasOn = S.settings.assist;
  const parts = buildAircraftModel(id);
  scene.add(parts.root);
  S.ac = ac; S.parts = parts;
  const ap = world.airports[clamp(apIdx, 0, world.airports.length - 1)];
  const e = bestEnd(ap);
  const h = e.hdg * DEG, dir = new THREE.Vector3(Math.sin(h), 0, -Math.cos(h));
  let hdg = e.hdg, air = false, pitch = 0, speed = 0;
  const gh = ac.gearHeight - 0.12;
  ac.ap.hdgSet = false; ac.ap.altSet = false; ac.ap.spdSet = false;
  if (mode === 'parking' || (ac.isHeli && mode === 'runway')) {
    let p;
    if (ac.isHeli) { p = ap.helipad; hdg = p.hdg; }
    else { p = ap.stands.find((st) => !st.occupied) || ap.stands[0]; hdg = p.hdg; }
    ac.pos.set(p.x, ap.elev + gh, p.z);
    if (mode === 'parking') {
      ac.parkBrake = true;
      for (const en of ac.engines) { en.running = false; en.n1 = 0; en.egt = 15; }
      ac.nr = 0; ac.lightsOn = false;
      ac.flapIdx = ac.flap = 0;
    } else {
      for (const en of ac.engines) { en.running = true; en.n1 = spec.idleN1; en.egt = 450; }
      ac.nr = 1;
    }
  } else if (mode === 'runway') {
    const p = new THREE.Vector3(e.x, 0, e.z).addScaledVector(dir, 40);
    ac.pos.set(p.x, ap.elev + gh, p.z);
    for (const en of ac.engines) { en.running = true; en.n1 = spec.idleN1; en.egt = 450; }
    ac.flapIdx = ac.flap = spec.takeoffFlaps ?? 0;
    ac.trim = id === 'bizjet' ? 0.08 : 0;
    ac.spoilerArm = true;
  } else {
    air = true;
    const approach = mode === 'approach';
    if (ac.isHeli) {
      const d = approach ? 3 * NM : 0;
      const p = new THREE.Vector3(e.x, 0, e.z).addScaledVector(dir, -d);
      ac.pos.set(p.x, ap.elev + (approach ? 300 : spec.cruiseAlt), p.z);
      speed = (approach ? 60 : 110) / KT;
      ac.collective = 0.6;
    } else if (approach) {
      const d = 10 * NM;
      const p = new THREE.Vector3(e.x, 0, e.z).addScaledVector(dir, -d);
      ac.pos.set(p.x, ap.elev + Math.tan(3 * DEG) * (d + 300) + 15, p.z);
      speed = spec.v.vapp / KT;
      ac.flapIdx = ac.flap = spec.approachFlaps;
      ac.gearDown = true; ac.gearPos = 1; ac.spoilerArm = true;
      pitch = -3 * DEG;
    } else {
      const p = new THREE.Vector3(ap.x, 0, ap.z).addScaledVector(dir, -15 * NM);
      ac.pos.set(p.x, spec.cruiseAlt, p.z);
      const atm = atmosphere(spec.cruiseAlt);
      speed = Math.min(spec.v.cruise / KT / Math.sqrt(atm.rho / 1.225), spec.v.mmo * 0.97 * atm.a);
      ac.gearDown = false; ac.gearPos = 0; ac.flapIdx = ac.flap = 0;
    }
    for (const en of ac.engines) { en.running = true; en.n1 = 0.75; en.egt = 600; }
    ac.nr = 1;
    ac.airTime = 10; ac.lawBlend = 1;
  }
  ac.quat.setFromEuler(new THREE.Euler(0, -hdg * DEG, 0, 'YXZ'));
  ac.hdgHold = hdg;
  if (air) {
    const atm = atmosphere(ac.pos.y), fwd = new THREE.Vector3(0, 0, -1);
    let alpha = 0;
    if (!ac.isHeli) {
      const q = 0.5 * atm.rho * speed * speed;
      const fl = ac.flapStall();
      const cl = ac.mass * 9.81 / (q * spec.S);
      alpha = clamp((cl - spec.CL0 - fl.cl) / spec.CLa, -0.05, 0.2);
      ac.trim = clamp(-(spec.Cm0 + spec.Cma * alpha + spec.Cmflap * fl.frac) / spec.Cmde, -1, 1);
      // Gleichgewichtsschub grob
      const CD = spec.CD0 + spec.CDgear * ac.gearPos + fl.cd + spec.k * cl * cl;
      const Treq = q * spec.S * CD + ac.mass * 9.81 * Math.sin(pitch);
      const Tmax = spec.thrust * spec.engines * Math.pow(atm.rho / 1.225, 0.75) * (spec.lapse === 'fan' ? 1 - 0.28 * Math.min(speed / atm.a, 1) : 1);
      const frac = clamp(Treq / Tmax, 0.05, 1);
      ac.ctl.thr = clamp(Math.pow((frac - 0.04) / 0.96, 1 / 1.6), 0, 1);
      for (const en of ac.engines) en.n1 = spec.idleN1 + (1 - spec.idleN1) * ac.ctl.thr;
    } else {
      ac.apTheta = -3 * DEG;
    }
    ac.quat.setFromEuler(new THREE.Euler(pitch + alpha, -hdg * DEG, 0, 'YXZ'));
    ac.vel.copy(fwd.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, -hdg * DEG, 0, 'YXZ')))).multiplyScalar(speed);
    ac.gammaHold = pitch; ac.phiHold = 0;
    ac.wow = false;
  }
  ac.ap.hdg = Math.round(hdg); ac.ap.alt = Math.round(ac.pos.y * FT / 100) * 100 / FT; ac.ap.spd = Math.round(air ? speed * Math.sqrt(atmosphere(ac.pos.y).rho / 1.225) * KT : spec.v.v2 || 60); ac.ap.vs = 0;
  if (mode === 'cruise') { ac.apEngage(); if (!ac.isHeli) ac.athrToggle(); ac.events.length = 0; }
  ac.landingLights = env.night > 0.4 || mode === 'approach';
  ac.computeDerived();
  S.hudOn = id === 'fighter';
  S.called.clear(); S.lastRA = ac.agl * FT;
  S.cam.smoothQ.copy(ac.quat);
  S.cam.crashPos = null;
  $('crash').classList.add('hidden');
  if (S.cam.mode === 'tower') S.cam.towerPos = null;
  applyEnvSettings();
  S.spawnInfo = { id, apIdx, mode };
  updateInfo();
}

// ------------------------------------------------------------------ Aktionen
function onAction(act) {
  if (act === 'menu') { if (S.mapOpen) toggleMap(false); else if (S.menuOpen) { if (S.started) closeMenu(); } else openMenu(); return; }
  if (S.menuOpen) return;
  if (act === 'map') { toggleMap(); return; }
  const ac = S.ac; if (!ac) return;
  const s = ac.spec;
  audio.click();
  switch (act) {
    case 'gear':
      if (!s.gearRetract) { toast('Kufenlandegestell – nicht einziehbar'); break; }
      if (ac.wow && ac.gearDown) { toast('Fahrwerk kann am Boden nicht eingefahren werden', 'warn'); break; }
      ac.gearDown = !ac.gearDown; toast(ac.gearDown ? 'Fahrwerk: AUSFAHREN' : 'Fahrwerk: EINFAHREN');
      break;
    case 'flapsDown': case 'flapsUp':
      if (ac.isHeli) break;
      ac.flapIdx = clamp(ac.flapIdx + (act === 'flapsDown' ? 1 : -1), 0, s.flaps.length - 1);
      toast('Klappen ' + s.flaps[ac.flapIdx].name + (ac.ias * KT > s.flaps[ac.flapIdx].vfe ? '  – über VFE!' : ''), ac.ias * KT > s.flaps[ac.flapIdx].vfe ? 'warn' : '');
      break;
    case 'spoiler': if (ac.isHeli) break; ac.spoilerCmd = ac.spoilerCmd < 0.25 ? 0.5 : ac.spoilerCmd < 0.75 ? 1 : 0; toast(s.id === 'fighter' ? 'Luftbremse ' + Math.round(ac.spoilerCmd * 100) + '%' : 'Spoiler ' + Math.round(ac.spoilerCmd * 100) + '%'); break;
    case 'spoilerArm': if (ac.isHeli) break; ac.spoilerArm = !ac.spoilerArm; toast('Bodenspoiler ' + (ac.spoilerArm ? 'SCHARF' : 'AUS')); break;
    case 'parkBrake': ac.parkBrake = !ac.parkBrake; toast('Parkbremse ' + (ac.parkBrake ? 'GEZOGEN' : 'GELÖST')); break;
    case 'ab': if (s.abRatio > 1) { ac.ab = !ac.ab; toast('Nachbrenner ' + (ac.ab ? 'FREIGEGEBEN (Schub 100 %)' : 'AUS')); } else toast('Kein Nachbrenner an Bord'); break;
    case 'ap': if (ac.ap.on) { ac.apDisconnect(true); } else { ac.apEngage(); } break;
    case 'athr': if (!ac.isHeli) ac.athrToggle(); break;
    case 'engines': { const on = ac.toggleEngines(); toast(on ? 'Triebwerksstart eingeleitet …' : 'Triebwerke abgestellt', on ? '' : 'warn'); break; }
    case 'lights': ac.landingLights = !ac.landingLights; toast('Landescheinwerfer ' + (ac.landingLights ? 'AN' : 'AUS')); break;
    case 'camera': { const i = (CAM_MODES.indexOf(S.cam.mode) + 1) % CAM_MODES.length; setCam(CAM_MODES[i]); break; }
    case 'hud': S.hudOn = !S.hudOn; toast('HUD ' + (S.hudOn ? 'AN (Cockpit-Ansicht)' : 'AUS')); break;
    case 'instr': panel.mode = panel.mode === 'analog' ? 'glass' : 'analog'; S.settings.instr = panel.mode; toast(panel.mode === 'glass' ? 'Glass-Cockpit' : 'Analoge Instrumente'); break;
    case 'panel': S.panelVisible = !S.panelVisible; layout(); break;
    case 'mute': toast(audio.toggleMute() ? 'Ton aus' : 'Ton an'); break;
    case 'restart': restart(); break;
    case 'ac1': case 'ac2': case 'ac3': case 'ac4': {
      const id = AIRCRAFT_ORDER[+act.slice(2) - 1];
      S.settings.aircraft = id; store.set('settings', S.settings);
      spawn(id, nearestAirportIdx(), 'runway'); toast(AIRCRAFT[id].name + ' – bereit auf der Startbahn');
      break;
    }
  }
}

function nearestAirportIdx() {
  let bi = 0, bd = 1e12;
  world.airports.forEach((ap, i) => { const d = Math.hypot(ap.x - S.ac.pos.x, ap.z - S.ac.pos.z); if (d < bd) { bd = d; bi = i; } });
  return bi;
}
function restart() { const si = S.spawnInfo; spawn(si.id, si.apIdx, si.mode); toast('Neustart'); }

function setCam(mode) {
  S.cam.mode = mode; S.cam.lookYaw = 0; S.cam.lookPitch = 0; S.cam.towerPos = null;
  S.parts.setCockpit(mode === 'cockpit');
  S.cam.smoothQ.copy(S.ac.quat);
  toast('Kamera: ' + CAM_NAMES[mode]);
  updateInfo();
}

// ------------------------------------------------------------------ Kamera
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
function updateCamera(dt) {
  const ac = S.ac, c = S.cam;
  const target = c.crashPos || ac.pos;
  let fov = 60;
  if (!S.started || S.menuOpen) {
    c.orbitYaw += dt * 0.08;
    const d = ac.spec.chase[2] * 1.3;
    camera.position.set(target.x + Math.sin(c.orbitYaw) * d, target.y + d * 0.25 + 4, target.z + Math.cos(c.orbitYaw) * d);
    camera.up.set(0, 1, 0); camera.lookAt(target);
    fov = 55;
  } else if (c.mode === 'cockpit' && !c.crashPos) {
    const eye = tmpV.set(...S.parts.eye).applyQuaternion(ac.quat).add(ac.pos);
    camera.position.copy(eye);
    const look = tmpQ.setFromEuler(new THREE.Euler(c.lookPitch, c.lookYaw, 0, 'YXZ'));
    camera.quaternion.copy(ac.quat).multiply(look);
    const b = ac.buffet || 0;
    if (b > 0.05) camera.rotateX((Math.random() - 0.5) * 0.006 * b);
    fov = c.fov;
  } else if (c.mode === 'chase' && !c.crashPos) {
    c.smoothQ.slerp(ac.quat, 1 - Math.exp(-dt * 3.5));
    const f = tmpV.set(0, 0, -1).applyQuaternion(c.smoothQ);
    const ch = ac.spec.chase, z = c.zoom;
    const yawOff = c.lookYaw, pitchOff = c.lookPitch;
    const fh = tmpV2.set(f.x, 0, f.z).normalize();
    const back = fh.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yawOff);
    const pos = ac.pos.clone().addScaledVector(back, -ch[2] * z * Math.cos(pitchOff)).addScaledVector(f, 0);
    pos.y += ch[1] * z + f.y * -ch[2] * z * 0.6 + Math.sin(pitchOff) * ch[2] * z;
    const gh = Math.max(0, world.heightAt(pos.x, pos.z));
    pos.y = Math.max(pos.y, gh + 2);
    camera.position.copy(pos);
    camera.up.set(0, 1, 0);
    camera.lookAt(tmpV2.copy(ac.pos).addScaledVector(f, 8).add(new THREE.Vector3(0, ch[1] * 0.3, 0)));
    fov = 62;
  } else if (c.mode === 'tower' && !c.crashPos) {
    if (!c.towerPos || c.towerPos.distanceTo(ac.pos) > 9000) {
      let best = null, bd = 1e12;
      for (const ap of world.airports) if (ap.towerPos) { const d = ap.towerPos.distanceTo(ac.pos); if (d < bd) { bd = d; best = ap.towerPos; } }
      if (best && bd < 7000) c.towerPos = best.clone();
      else {
        const f = ac.vel.lengthSq() > 4 ? ac.vel.clone().normalize() : new THREE.Vector3(0, 0, -1).applyQuaternion(ac.quat);
        const p = ac.pos.clone().addScaledVector(f, 600).add(new THREE.Vector3(f.z * 60, 0, -f.x * 60));
        p.y = Math.max(p.y - 10, world.heightAt(p.x, p.z) + 3);
        c.towerPos = p;
      }
    }
    camera.position.copy(c.towerPos);
    camera.up.set(0, 1, 0); camera.lookAt(ac.pos);
    const d = c.towerPos.distanceTo(ac.pos);
    fov = clamp(2 * Math.atan((ac.spec.b || 12) * 2.2 / d) * RAD, 2, 65) / c.zoom;
  } else {
    const d = c.orbitDist * (c.crashPos ? 3 : 1);
    const cp = Math.cos(c.orbitPitch);
    const h = S.ac.heading * DEG;
    const yaw = c.orbitYaw + (c.crashPos ? 0 : -h) + Math.PI;
    camera.position.set(target.x + Math.sin(yaw) * cp * d, target.y + Math.sin(c.orbitPitch) * d, target.z - Math.cos(yaw) * cp * d);
    const gh = Math.max(0, world.heightAt(camera.position.x, camera.position.z));
    camera.position.y = Math.max(camera.position.y, gh + 2);
    camera.up.set(0, 1, 0); camera.lookAt(target);
    if (c.crashPos) c.orbitYaw += dt * 0.1;
    fov = 60;
  }
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
}

// Maus
canvas.addEventListener('pointerdown', (e) => { S.cam.dragging = true; S.cam.lx = e.clientX; S.cam.ly = e.clientY; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointerup', (e) => { S.cam.dragging = false; canvas.releasePointerCapture(e.pointerId); if (S.cam.mode === 'chase') { S.cam.springBack = true; } });
canvas.addEventListener('pointermove', (e) => {
  const c = S.cam; if (!c.dragging) return;
  const dx = e.clientX - c.lx, dy = e.clientY - c.ly; c.lx = e.clientX; c.ly = e.clientY;
  if (c.mode === 'cockpit') { c.lookYaw = clamp(c.lookYaw - dx * 0.005, -2.6, 2.6); c.lookPitch = clamp(c.lookPitch - dy * 0.005, -1.2, 1.2); }
  else if (c.mode === 'chase') { c.lookYaw -= dx * 0.006; c.lookPitch = clamp(c.lookPitch + dy * 0.004, -0.5, 1.2); c.springBack = false; }
  else { c.orbitYaw -= dx * 0.006; c.orbitPitch = clamp(c.orbitPitch + dy * 0.005, -0.3, 1.45); }
});
canvas.addEventListener('dblclick', () => { S.cam.lookYaw = 0; S.cam.lookPitch = 0; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const c = S.cam, k = Math.exp(e.deltaY * 0.001);
  if (c.mode === 'cockpit') c.fov = clamp(c.fov * k, 25, 95);
  else if (c.mode === 'orbit') c.orbitDist = clamp(c.orbitDist * k, 8, 2000);
  else if (c.mode === 'tower') c.zoom = clamp(c.zoom / k, 0.3, 4);
  else c.zoom = clamp(c.zoom * k, 0.4, 6);
}, { passive: false });

// ------------------------------------------------------------------ Warnsystem & Ereignisse
function nearRunway(ac) {
  const ils = ac.ils;
  return ils && ils.valid && Math.abs(ils.locDev) < 4 && ils.dme < 9;
}
function computeWarnings(ac) {
  const s = ac.spec, fixed = !ac.isHeli, air = !ac.wow && ac.airTime > 2;
  const agl = ac.agl * FT, ias = ac.ias * KT, vsF = ac.vs * FPM;
  const w = S.warn;
  w.stall = fixed && air && ias > 40 && ac.alpha > ac.alphaStallNow() - 1.5 * DEG;
  w.overspeed = ias > s.v.vmo + 3 || ac.mach > s.v.mmo + 0.01;
  w.gear = fixed && s.gearRetract && ac.gearPos < 0.99 && air && agl < 800 && vsF < -300 && (ac.ctl.thr < 0.35 || ac.flapIdx >= s.approachFlaps);
  let pull = false, terr = false, sink = false;
  if (air && ac.tas > 35) {
    const landing = fixed ? ac.gearPos > 0.99 && nearRunway(ac) : ac.gs < 30;
    if (!landing) {
      for (let t = 4; t <= 24; t += 4) {
        const px = ac.pos.x + ac.vel.x * t, pz = ac.pos.z + ac.vel.z * t, py = ac.pos.y + ac.vel.y * t;
        const th = Math.max(0, world.heightAt(px, pz));
        if (py < th + (fixed ? 40 : 15)) { if (t <= 12) pull = true; else terr = true; break; }
      }
    }
    if (fixed && agl < 2500 && vsF < 0) { const lim = 1100 + agl * 1.25; if (-vsF > lim * 1.55) pull = true; else if (-vsF > lim) sink = true; }
  }
  w.pullup = pull; w.terrain = terr && !pull; w.sinkrate = sink && !pull;
  w.bank = fixed && s.id !== 'fighter' && air && Math.abs(ac.bank) > 35 * DEG && agl > 30;
  w.lowrpm = ac.isHeli && ac.nr < 0.9 && (air || (ac.engines.some((e) => e.running) && ac.nr > 0.6 && ac.collective > 0.3));
  w.master = w.stall || w.pullup || w.overspeed || w.gear || w.lowrpm;
  w.caution = ac.fuel < s.fuelMax * 0.08 || (air && ac.engines.some((e) => !e.running)) || w.bank || w.sinkrate || w.terrain;
  for (const k of ['stall', 'overspeed', 'pullup', 'terrain', 'sinkrate', 'bank', 'gear', 'lowrpm']) audio.setWarning(k, !S.paused && !ac.crashed && w[k]);
  audio.setWarning('gearhorn', !S.paused && w.gear);
  // Radarhöhen-Ansagen
  const words = { 2500: 'twenty five hundred', 1000: 'one thousand', 500: 'five hundred', 400: 'four hundred', 300: 'three hundred', 200: 'two hundred', 100: 'one hundred', 50: 'fifty', 40: 'forty', 30: 'thirty', 20: 'twenty', 10: 'ten' };
  if (fixed && !ac.wow && vsF < -100 && ac.gearPos > 0.99) {
    for (const h of [2500, 1000, 500, 400, 300, 200, 100, 50, 40, 30, 20, 10]) {
      if (S.lastRA > h && agl <= h && !S.called.has(h)) { S.called.add(h); audio.speak(words[h]); break; }
    }
    if (agl < 22 && s.id === 'airliner' && ac.ctl.thr > 0.05 && !S.called.has('ret')) { S.called.add('ret'); audio.speak('Retard, retard'); }
  }
  if (agl > 2700 || (ac.wow && ac.gs < 20)) S.called.clear();
  S.lastRA = agl;
}

function handleEvents(ac) {
  for (const ev of ac.events) {
    switch (ev.t) {
      case 'touchdown': {
        const fpm = Math.round(-ev.vs * FPM);
        const rating = fpm < 120 ? 'Butterweich!' : fpm < 250 ? 'Sehr sanft' : fpm < 450 ? 'Gute Landung' : fpm < 700 ? 'Fest' : 'Harte Landung';
        toast(`Aufsetzen: −${fpm} ft/min · ${(ev.g ?? 1).toFixed(2)} G · ${rating}`, fpm > 600 ? 'warn' : 'good');
        audio.touchdown(clamp(fpm / 400, 0.3, 1.5));
        if (!ac.isHeli) for (const g of ac.gearPts.slice(1)) fx.tireSmoke(tmpV.copy(g.pb).applyQuaternion(ac.quat).add(ac.pos), ac.vel, clamp(ac.gs / 60, 0.3, 1.5));
        break;
      }
      case 'crash': onCrash(ev.reason); break;
      case 'ap_off': audio.apDisconnect(); toast('AUTOPILOT AUS', 'warn'); break;
      case 'ap_on': toast('AUTOPILOT EIN – hält Kurs ' + String(ac.ap.hdg).padStart(3, '0') + '°, ' + Math.round(ac.ap.alt * FT) + ' ft'); break;
      case 'athr_on': toast('AUTOTHRUST EIN – ' + ac.ap.spd + ' kt'); break;
      case 'athr_off': toast('AUTOTHRUST AUS'); audio.chime(); break;
      case 'loc': toast('LOCALIZER erfasst', 'good'); break;
      case 'gs': toast('GLEITPFAD erfasst', 'good'); break;
      case 'flare': toast('FLARE'); break;
      case 'flameout': toast('TRIEBWERKSAUSFALL – Treibstoff leer!', 'warn'); audio.chime(); break;
      case 'tailstrike': toast('TAIL STRIKE!', 'warn'); break;
      case 'belly': toast('Rumpf berührt den Boden!', 'warn'); break;
    }
  }
  ac.events.length = 0;
}

function onCrash(reason) {
  const ac = S.ac;
  fx.explosion(ac.pos.clone());
  audio.crash();
  S.parts.root.visible = false;
  S.cam.crashPos = ac.pos.clone();
  S.parts.setCockpit(false);
  $('crash-reason').textContent = reason;
  $('crash').classList.remove('hidden');
  for (const k in S.warn) S.warn[k] = false;
  for (const k of ['stall', 'overspeed', 'pullup', 'terrain', 'sinkrate', 'bank', 'gear', 'lowrpm', 'gearhorn']) audio.setWarning(k, false);
}

// ------------------------------------------------------------------ Spielschleife
let last = performance.now(), acc = 0, lodTimer = 0, uiTimer = 0, fpsAcc = 0, fpsN = 0;
function loop(now) {
  requestAnimationFrame(loop);
  frame(now);
}
function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
  fpsAcc += dt; fpsN++; if (fpsAcc > 0.5) { S.fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
  const ac = S.ac;
  const running = S.started && !S.paused;
  const dts = running ? dt : 0;
  S.simTime += dts;
  if (running && !ac.crashed) {
    controls.update(dt, ac);
    acc += dt;
    const h = 1 / 200; let n = 0;
    while (acc >= h && n < 40) { ac.step(h); acc -= h; n++; if (ac.crashed) break; }
    if (n >= 40) acc = 0;
    ac.computeDerived();
  }
  if (ac.events.length) handleEvents(ac);
  if (S.cam.springBack && !S.cam.dragging) { S.cam.lookYaw *= Math.exp(-dt * 2); S.cam.lookPitch *= Math.exp(-dt * 2); if (Math.abs(S.cam.lookYaw) < 0.01) S.cam.springBack = false; }
  // Modell
  const P = S.parts;
  if (!ac.crashed) {
    P.root.position.copy(ac.pos); P.root.quaternion.copy(ac.quat);
    P.update(ac, dts, S.simTime);
  }
  updateCamera(dt);
  env.update(dts, S.simTime, camera.position, S.cam.crashPos || ac.pos);
  lodTimer -= dt;
  if (lodTimer <= 0) { terrain.update(camera.position); lodTimer = 0.2; }
  trees.update(camera.position, dt);
  terrain.animate(S.simTime);
  traffic.update(dts, env.night);
  ai.update(dts, S.simTime);
  boats.update(dts, S.simTime);
  structs.update(dts, S.simTime, camera.position, env.night, env.windAt(ac.pos.clone().setY(world.heightAt(ac.pos.x, ac.pos.z) + 8), S.simTime, tmpV2));
  // Effekte am Flugzeug
  if (running && !ac.crashed) {
    if (ac.isHeli && ac.agl < 18 && ac.nr > 0.7) {
      const gp = tmpV.set(ac.pos.x, Math.max(0, world.heightAt(ac.pos.x, ac.pos.z)), ac.pos.z);
      if (world.heightAt(gp.x, gp.z) > 0.5 && !world.isPaved(gp.x, gp.z)) fx.dust(gp, clamp((1 - ac.agl / 18) * (ac.collEff || 0) * 1.4, 0, 1), dt);
    }
    if (!ac.isHeli && ac.pos.y > 8200 && ac.atm.T < 233) {
      const offs = { airliner: [[-5.7, -2.3, 1], [5.7, -2.3, 1]], bizjet: [[-1.6, 0.45, 6], [1.6, 0.45, 6]], fighter: [[0, 0, 9]] }[ac.spec.id] || [];
      for (const o of offs) fx.contrail(tmpV.set(...o).applyQuaternion(ac.quat).add(ac.pos), 40, dt);
    }
    P.lightPts && (P.lightPts.visible = true);
  }
  fx.update(dts);
  // Warnungen, Ton, Instrumente
  if (running && !ac.crashed) computeWarnings(ac);
  audio.update(dt, ac, S.cam.mode, camera.position.distanceTo(ac.pos));
  if (S.panelVisible) panel.draw(ac, env, S.simTime, { warn: S.warn });
  const showHud = S.hudOn && S.cam.mode === 'cockpit' && !ac.crashed && Math.abs(S.cam.lookYaw) < 0.3 && Math.abs(S.cam.lookPitch) < 0.3 && S.started && !S.menuOpen;
  hud.draw(ac, camera.fov, showHud);
  uiTimer -= dt;
  if (uiTimer <= 0) { updateMCP(); updateInfo(); uiTimer = 0.1; }
  if (S.mapOpen) mapView.draw(ac);
  renderer.render(scene, camera);
}

// ------------------------------------------------------------------ Autopilot-Bedienteil (FCU)
function buildMCP() {
  const el = $('mcp');
  const cells = [['spd', 'SPD', 'kt'], ['hdg', 'HDG', '°'], ['alt', 'ALT', 'ft'], ['vs', 'V/S', 'ft/min']];
  el.innerHTML = cells.map(([k, l]) => `<div class="fcu-cell" data-k="${k}"><span class="fcu-label">${l}</span><button class="fcu-knob" data-k="${k}" data-d="-1" aria-label="${l} verringern">−</button><span class="fcu-val" id="mcp-${k}">---</span><button class="fcu-knob" data-k="${k}" data-d="1" aria-label="${l} erhöhen">+</button></div>`).join('')
    + '<div class="fcu-btns"><button id="b-ap" class="fcu-btn">AP</button><button id="b-athr" class="fcu-btn">A/THR</button><button id="b-app" class="fcu-btn">APP</button></div>';
  const adjust = (k, d, big) => {
    const ap = S.ac.ap;
    if (k === 'spd') { ap.spd = clamp(Math.round(ap.spd + d * (big ? 10 : 5)), 0, S.ac.spec.v.vmo); ap.spdSet = true; }
    if (k === 'hdg') { ap.hdg = Math.round(wrap360(ap.hdg + d * (big ? 10 : 1))) || 360; ap.hdgSet = true; }
    if (k === 'alt') { ap.alt = clamp(ap.alt + d * (big ? 1000 : 100) / FT, 0, 15000); ap.altSet = true; }
    if (k === 'vs') { ap.vs = clamp(ap.vs + d * 100, -6000, 6000); ap.vsMode = ap.vs !== 0; }
    audio.click(); updateMCP();
  };
  let rep = null;
  el.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.fcu-knob'); if (!b) return;
    e.preventDefault();
    const go = () => adjust(b.dataset.k, +b.dataset.d, e.shiftKey);
    go(); let n = 0;
    rep = setInterval(() => { n++; if (n > 3) go(); }, 90);
  });
  window.addEventListener('pointerup', () => { clearInterval(rep); rep = null; });
  el.addEventListener('wheel', (e) => { const c = e.target.closest('.fcu-cell'); if (!c) return; e.preventDefault(); adjust(c.dataset.k, e.deltaY < 0 ? 1 : -1, e.shiftKey); }, { passive: false });
  $('b-ap').onclick = () => onAction('ap');
  $('b-athr').onclick = () => onAction('athr');
  $('b-app').onclick = () => {
    const ac = S.ac; if (ac.isHeli) return;
    if (!ac.ap.on) ac.apEngage();
    ac.ap.app = !ac.ap.app; ac.ap.locCap = false; ac.ap.gsCap = false;
    toast(ac.ap.app ? 'APPROACH scharf – LOC/G/S werden erfasst' : 'APPROACH aus');
    audio.click();
  };
}
function updateMCP() {
  const ac = S.ac; if (!ac) return;
  const ap = ac.ap;
  $('mcp-spd').textContent = String(Math.round(ap.spd)).padStart(3, '0');
  $('mcp-hdg').textContent = String(Math.round(ap.hdg) % 360 || 360).padStart(3, '0');
  $('mcp-alt').textContent = String(Math.round(ap.alt * FT / 100) * 100).padStart(5, '0');
  $('mcp-vs').textContent = ap.vs ? (ap.vs > 0 ? '+' : '−') + String(Math.abs(ap.vs)).padStart(4, '0') : '-----';
  $('b-ap').classList.toggle('on', ap.on);
  $('b-athr').classList.toggle('on', ap.athr);
  $('b-app').classList.toggle('on', ap.app);
  $('b-athr').style.display = ac.isHeli ? 'none' : '';
  $('b-app').style.display = ac.isHeli ? 'none' : '';
  $('mcp').classList.toggle('hidden', S.menuOpen || !S.started);
}
function updateInfo() {
  const ac = S.ac; if (!ac) return;
  const s = ac.spec;
  const h = Math.floor(env.hours), m = Math.floor((env.hours - h) * 60);
  $('info').innerHTML = `<b>${s.name}</b> <span>${s.model}</span><br><span>${CAM_NAMES[S.cam.mode]} · ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} Uhr · ${Math.round(S.fps)} FPS</span>`;
  $('info').classList.toggle('hidden', S.menuOpen);
}

// ------------------------------------------------------------------ Menü
function silhouette(id) {
  const p = {
    airliner: 'M50 4 L53 10 L53 38 L94 56 L94 62 L53 52 L52 80 L64 88 L64 92 L50 89 L36 92 L36 88 L48 80 L47 52 L6 62 L6 56 L47 38 L47 10 Z',
    bizjet: 'M50 6 L53 14 L53 40 L88 50 L88 55 L53 52 L53 74 L58 74 L58 80 L66 86 L66 90 L50 87 L34 90 L34 86 L42 80 L42 74 L47 74 L47 52 L12 55 L12 50 L47 40 L47 14 Z',
    fighter: 'M50 2 L54 20 L56 36 L86 66 L86 72 L57 64 L57 82 L70 92 L70 96 L50 92 L30 96 L30 92 L43 82 L43 64 L14 72 L14 66 L44 36 L46 20 Z',
    heli: 'M50 18 C60 18 62 30 62 40 C62 50 56 54 52 56 L52 88 L60 90 L60 93 L40 93 L40 90 L48 88 L48 56 C44 54 38 50 38 40 C38 30 40 18 50 18 Z M8 40 L92 40 L92 42 L8 42 Z M49 0 L51 0 L51 82 L49 82 Z',
  }[id];
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${p}"/></svg>`;
}

function buildMenu() {
  const s = S.settings;
  $('ac-cards').innerHTML = AIRCRAFT_ORDER.map((id, i) => {
    const a = AIRCRAFT[id];
    const spec = a.type === 'heli' ? `Rotor ⌀ ${(a.rotorR * 2).toFixed(1)} m · Vne ${a.v.vmo} kt` : `Spannweite ${a.b.toFixed(1)} m · Vmo ${a.v.vmo} kt`;
    return `<button class="ac-card" data-id="${id}" id="card-${id}"><span class="key">${i + 1}</span>${silhouette(id)}<span class="ac-name">${a.name}</span><span class="ac-model">${a.model}</span><span class="ac-desc">${a.desc}</span><span class="ac-spec">${spec}</span></button>`;
  }).join('');
  $('ac-cards').addEventListener('click', (e) => { const b = e.target.closest('.ac-card'); if (!b) return; s.aircraft = b.dataset.id; syncMenu(); });
  $('airport').innerHTML = world.airports.map((ap, i) => `<option value="${i}">${ap.icao} – Flughafen ${ap.name} (${ap.len} m, Piste ${ap.ends[0].name}/${ap.ends[1].name})</option>`).join('');
  const bind = (id, key, conv = (v) => v, live) => {
    const el = $(id);
    el.addEventListener('input', () => { s[key] = conv(el.type === 'checkbox' ? el.checked : el.value); syncMenu(); if (live) live(); });
  };
  bind('airport', 'airport', Number);
  bind('spawn', 'spawn');
  bind('hours', 'hours', Number, () => env.setTime(s.hours));
  bind('clouds', 'clouds', Number, () => env.setClouds(s.clouds));
  bind('windDir', 'windDir', Number, () => { env.windDir = s.windDir; });
  bind('windKts', 'windKts', Number, () => { env.windKts = s.windKts; });
  bind('turb', 'turb', Number, () => { env.turb = s.turb; });
  bind('vis', 'vis', Number, () => env.setVisibility(s.vis * 1000));
  bind('instr', 'instr', (v) => v, () => applyEnvSettings());
  bind('assist', 'assist', (v) => v, () => { if (S.ac) { S.ac.fbwOn = s.assist; S.ac.sasOn = s.assist; } });
  bind('quality', 'quality', Number, applyQuality);
  bind('volume', 'volume', Number, () => audio.setVolume(s.volume));
  bind('trafficN', 'traffic', Number);
  $('btn-fly').onclick = () => startFlight(true);
  $('btn-resume').onclick = () => startFlight(false);
  $('btn-newworld').onclick = () => {
    const v = parseInt($('seed').value, 10);
    const seed = Number.isFinite(v) ? v : Math.floor(Math.random() * 1e6);
    store.set('seed', seed); store.set('settings', s);
    const u = new URL(location.href);
    if (u.searchParams.has('seed')) { u.searchParams.set('seed', seed); location.href = u.toString(); } else location.reload();
  };
  $('btn-random').onclick = () => { $('seed').value = Math.floor(Math.random() * 1e6); };
  $('crash-restart').onclick = () => restart();
  $('crash-menu').onclick = () => openMenu();
  $('mapcv').addEventListener('click', (e) => {
    const r = $('mapcv').getBoundingClientRect();
    const ap = mapView.pick(e.clientX - r.left, e.clientY - r.top);
    if (ap) { const i = world.airports.indexOf(ap); S.settings.airport = i; spawn(S.ac.spec.id, i, 'runway'); toggleMap(false); toast('Startbahn ' + ap.icao); }
  });
  syncMenu();
}

function syncMenu() {
  const s = S.settings;
  document.querySelectorAll('.ac-card').forEach((c) => c.classList.toggle('sel', c.dataset.id === s.aircraft));
  $('airport').value = String(s.airport);
  $('spawn').value = s.spawn;
  $('hours').value = s.hours; $('hours-v').textContent = `${String(Math.floor(s.hours)).padStart(2, '0')}:${String(Math.round((s.hours % 1) * 60)).padStart(2, '0')}`;
  $('clouds').value = s.clouds;
  $('windDir').value = s.windDir; $('windDir-v').textContent = String(s.windDir).padStart(3, '0') + '°';
  $('windKts').value = s.windKts; $('windKts-v').textContent = s.windKts + ' kt';
  $('turb').value = s.turb; $('turb-v').textContent = ['keine', 'leicht', 'mäßig', 'stark'][Math.min(3, Math.round(s.turb * 3))];
  $('vis').value = s.vis; $('vis-v').textContent = s.vis + ' km';
  $('instr').value = s.instr;
  $('assist').checked = s.assist;
  $('quality').value = s.quality;
  $('volume').value = s.volume; $('volume-v').textContent = Math.round(s.volume * 100) + ' %';
  $('trafficN').value = s.traffic;
  $('spawn-heli-note').classList.toggle('hidden', s.aircraft !== 'heli');
  store.set('settings', s);
}

function startFlight(respawn) {
  audio.init();
  const s = S.settings;
  if (respawn || !S.started) spawn(s.aircraft, s.airport, s.spawn);
  applyEnvSettings();
  S.started = true;
  closeMenu();
  if (S.parts) S.parts.setCockpit(S.cam.mode === 'cockpit');
}

function openMenu() {
  S.menuOpen = true; S.paused = true;
  $('menu').classList.remove('hidden');
  $('btn-resume').classList.toggle('hidden', !S.started || S.ac?.crashed);
  audio?.pause(true);
  updateMCP(); updateInfo();
}
function closeMenu() {
  S.menuOpen = false; S.paused = false;
  $('menu').classList.add('hidden');
  audio?.pause(false);
  last = performance.now();
  updateMCP(); updateInfo();
}
function toggleMap(force) {
  S.mapOpen = force ?? !S.mapOpen;
  $('map').classList.toggle('hidden', !S.mapOpen);
}

boot().catch((err) => {
  console.error(err);
  $('load-text').textContent = 'Fehler beim Start: ' + err.message;
});
