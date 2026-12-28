// Flugdynamik: 6-DOF Starrkörper, Aerodynamik (Starrflügler & Helikopter), Fahrwerk/Bodenkontakt,
// Triebwerke, Fly-by-Wire / SAS, Autopilot (HDG/ALT/VS/SPD/APP-Autoland)
import * as THREE from 'three';
import { atmosphere, clamp, lerp, approach, smoothstep, DEG, RAD, KT, FT, FPM, wrap360, wrap180 } from './util.js';

const G = 9.81;
const UP = new THREE.Vector3(0, 1, 0);
const tv1 = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tv4 = new THREE.Vector3();
const tq = new THREE.Quaternion(), tq2 = new THREE.Quaternion();

export class Aircraft {
  constructor(spec, world, env) {
    this.spec = spec; this.world = world; this.env = env;
    this.isHeli = spec.type === 'heli';
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion(); this.omega = new THREE.Vector3();
    this.mass = spec.mass + spec.fuel; this.fuel = spec.fuel;
    this.ctl = { pitch: 0, roll: 0, yaw: 0, thr: 0, brake: 0 };
    this.parkBrake = false;
    this.flapIdx = 0; this.flap = 0;
    this.gearDown = true; this.gearPos = 1;
    this.spoilerCmd = 0; this.spoiler = 0; this.spoilerArm = false;
    this.trim = 0; this.ab = false; this.abLevel = 0;
    this.landingLights = false;
    this.fbwOn = true; this.sasOn = true;
    this.engines = [];
    for (let i = 0; i < (spec.engines || 1); i++) this.engines.push({ n1: 0, egt: 15, ff: 0, running: false, starting: 0, thrust: 0 });
    this.nr = 0; this.collective = 0; this.torque = 0;
    this.ap = { on: false, athr: false, hdg: 0, alt: 0, spd: 0, vs: 1500, vsMode: false, app: false, locCap: false, gsCap: false, flare: false };
    this.athrI = 0; this.apCollI = 0;
    this.gammaHold = 0; this.phiHold = 0; this.hdgHold = 0; this.lawBlend = 0; this.pitchI = 0;
    this.crashed = false; this.crashReason = '';
    this.wow = false; this.wowTime = 0; this.airTime = 0;
    this.events = [];
    this.time = 0;
    this.buffet = 0; this.stallNoise = 0;
    this.surf = { de: 0, da: 0, dr: 0 };
    this.contacts = [];
    this.ils = null;
    this.rev = 0;
    this.lastTouchVS = 0;
    this.setupGear();
    this.computeDerived();
  }

  setupGear() {
    const s = this.spec, m = this.mass;
    this.gearPts = s.gear.map((g) => ({ ...g, pb: new THREE.Vector3(...g.p), load: 0, comp: 0, spin: 0, contact: false }));
    if (this.isHeli) {
      for (const g of this.gearPts) g.load = 0.25;
    } else {
      const zn = s.gear[0].p[2], zm = s.gear[1].p[2];
      const fn = zm / (zm - zn);
      this.gearPts[0].load = fn;
      this.gearPts[1].load = this.gearPts[2].load = (1 - fn) / 2;
    }
    for (const g of this.gearPts) {
      const lm = g.load * m;
      g.k = lm * G / (this.isHeli ? 0.08 : 0.2);
      g.c = 2 * 0.75 * Math.sqrt(g.k * lm);
      g.stroke = this.isHeli ? 0.25 : 0.55;
    }
    this.bodyPts = s.body.map((b) => ({ ...b, pb: new THREE.Vector3(...b.p) }));
    this.bodyK = m * G / 0.3; this.bodyC = 2 * Math.sqrt(this.bodyK * m) * 0.5;
    this.gearHeight = -s.gear[s.gear.length - 1].p[1];
  }

  computeDerived() {
    // abgeleitete Anzeigewerte aus dem Zustand
    const q = this.quat;
    const f = tv1.set(0, 0, -1).applyQuaternion(q);
    const r = tv2.set(1, 0, 0).applyQuaternion(q);
    const u = tv3.set(0, 1, 0).applyQuaternion(q);
    this.heading = wrap360(Math.atan2(f.x, -f.z) * RAD);
    this.pitch = Math.asin(clamp(f.y, -1, 1));
    this.bank = Math.atan2(-r.y, u.y);
    const atm = atmosphere(this.pos.y);
    this.atm = atm;
    const wind = this.env.windAt(this.pos, this.time, tv4);
    const vax = this.vel.x - wind.x, vay = this.vel.y - wind.y, vaz = this.vel.z - wind.z;
    this.tas = Math.hypot(vax, vay, vaz);
    this.ias = this.tas * Math.sqrt(atm.rho / 1.225);
    this.mach = this.tas / atm.a;
    this.gs = Math.hypot(this.vel.x, this.vel.z);
    this.vs = this.vel.y;
    this.track = this.gs > 1 ? wrap360(Math.atan2(this.vel.x, -this.vel.z) * RAD) : this.heading;
    this.fpa = this.tas > 5 ? Math.asin(clamp(this.vel.y / Math.max(1, this.vel.length()), -1, 1)) : 0;
    const gh = this.world.heightAt(this.pos.x, this.pos.z);
    this.groundH = Math.max(gh, 0);
    this.agl = this.pos.y - this.groundH - this.gearHeight;
  }

  // ---------------- Systeme ----------------
  updateSystems(dt) {
    const s = this.spec;
    // Klappen
    if (!this.isHeli) this.flap = approach(this.flap, this.flapIdx, 1 / s.flapTime, dt);
    // Fahrwerk
    if (s.gearRetract) this.gearPos = approach(this.gearPos, this.gearDown ? 1 : 0, 1 / s.gearTime, dt);
    // Spoiler: automatische Bodenspoiler
    if (this.spoilerArm && this.wow && this.ias * KT > 50 && this.ctl.thr <= 0.05) this.spoilerCmd = 1;
    if (this.spoilerArm && this.wow && this.ctl.thr > 0.4 && this.spoilerCmd === 1) this.spoilerCmd = 0;
    this.spoiler = approach(this.spoiler, this.spoilerCmd, 1.2, dt);
    // Umkehrschub nur am Boden
    if (!this.wow && this.ctl.thr < 0) this.ctl.thr = 0;
    this.rev = approach(this.rev, this.ctl.thr < -0.02 ? 1 : 0, 0.8, dt);
    this.abLevel = approach(this.abLevel, (this.ab && this.ctl.thr > 0.97 && this.engines[0].running) ? 1 : 0, 1.8, dt);
    // Triebwerke
    const rhoR = this.atm.rho / 1.225;
    let fuelFlow = 0;
    for (const e of this.engines) {
      if (e.starting > 0) {
        e.starting += dt;
        e.n1 = approach(e.n1, (this.isHeli ? s.idleN1 : s.idleN1) * 1.02, (this.isHeli ? 0.06 : 0.025), dt);
        e.egt = approach(e.egt, 620, 60, dt);
        if (e.n1 >= s.idleN1) { e.running = true; e.starting = 0; }
      } else if (e.running) {
        let thr = Math.abs(this.ctl.thr);
        if (this.ctl.thr < 0) thr *= 0.85;
        const target = this.isHeli ? lerp(s.idleN1, 1, clamp(0.3 + this.collective * 0.75, 0, 1)) : s.idleN1 + (1 - s.idleN1) * thr;
        const up = target > e.n1;
        const tau = this.isHeli ? 1.2 : s.spool * (up ? (e.n1 < 0.5 ? 2.2 : 1) : 0.8);
        e.n1 += (target - e.n1) * Math.min(1, dt / tau);
        e.egt = approach(e.egt, 350 + 520 * e.n1 * e.n1 + 280 * this.abLevel, 80, dt);
      } else {
        e.n1 = approach(e.n1, 0, 0.05, dt);
        e.egt = approach(e.egt, this.atm.T - 273.15, 8, dt);
      }
      // Schub
      if (!this.isHeli) {
        const tn = clamp((e.n1 - s.idleN1) / (1 - s.idleN1), 0, 1);
        let frac = e.running ? 0.04 + 0.96 * Math.pow(tn, 1.6) : e.n1 / s.idleN1 * 0.02;
        let lapse = Math.pow(rhoR, 0.75);
        if (s.lapse === 'fan') lapse *= 1 - 0.28 * Math.min(this.mach, 1);
        else lapse *= 1 + 0.35 * this.mach * this.mach;
        let T = s.thrust * frac * lapse * (1 + (s.abRatio - 1) * this.abLevel);
        if (this.rev > 0.5) T *= -0.45;
        e.thrust = T;
        e.ff = e.running ? (Math.abs(T) * s.sfc * (1 + 1.9 * this.abLevel) + 0.05 * s.thrust * s.sfc) : 0;
        fuelFlow += e.ff;
      } else {
        e.ff = e.running ? 0.035 + 0.045 * this.collective : 0;
        fuelFlow += e.ff;
      }
    }
    this.fuelFlow = fuelFlow;
    this.fuel = Math.max(0, this.fuel - fuelFlow * dt);
    if (this.fuel <= 0) for (const e of this.engines) { if (e.running) this.events.push({ t: 'flameout' }); e.running = false; e.starting = 0; }
    this.mass = this.spec.mass + this.fuel;
    // Rotor
    if (this.isHeli) {
      const running = this.engines.some((e) => e.running);
      const power = running ? this.engines.reduce((a, e) => a + (e.running ? 1 : 0), 0) / this.engines.length : 0;
      if (running) {
        const target = power >= 1 ? 1.0 - Math.max(0, this.collective - 0.97) * 0.8 : 1.0 - Math.max(0, this.collective - 0.6) * 0.5;
        this.nr = approach(this.nr, target, this.nr < 0.9 ? 0.07 : 0.2, dt);
      } else {
        const vUp = this.vbody ? this.vbody.y : 0;
        this.nr += (-0.035 - 0.11 * this.collective + 0.03 * clamp(-vUp / 6, 0, 2.2) * (this.nr > 0.2 ? 1 : 0)) * dt;
        this.nr = clamp(this.nr, 0, 1.12);
      }
    }
  }

  toggleEngines() {
    const anyRunning = this.engines.some((e) => e.running || e.starting > 0);
    for (const e of this.engines) {
      if (anyRunning) { e.running = false; e.starting = 0; }
      else if (this.fuel > 0) { e.starting = 0.001; }
    }
    return !anyRunning;
  }

  flapStall() {
    const f = this.spec.flaps, i = Math.floor(this.flap), t = this.flap - i, j = Math.min(f.length - 1, i + 1);
    return {
      cl: lerp(f[i].cl, f[j].cl, t), cd: lerp(f[i].cd, f[j].cd, t), stall: lerp(f[i].stall, f[j].stall, t),
      frac: this.flap / Math.max(1, f.length - 1),
    };
  }

  alphaStallNow() { return this.spec.alphaStall + this.flapStall().stall; }
  alphaProt() { return this.spec.alphaProt ?? (this.alphaStallNow() - 2 * DEG); }

  liftCoef(alpha, fl) {
    const s = this.spec;
    const a0 = s.CL0 + fl.cl, aS = s.alphaStall + fl.stall;
    if (alpha < -aS * 0.8) {
      const peak = a0 - s.CLa * aS * 0.8;
      return lerp(peak, 1.05 * Math.sin(2 * alpha), smoothstep(-aS * 0.8, -aS * 0.8 - 0.3, alpha));
    }
    if (alpha <= aS) return a0 + s.CLa * alpha;
    const peak = a0 + s.CLa * aS;
    const post = 1.05 * Math.sin(2 * alpha) + fl.cl * 0.4;
    const drop = smoothstep(aS, aS + 0.06, alpha) * 0.25 * peak;
    return lerp(peak - drop, post, smoothstep(aS, aS + 0.35, alpha));
  }

  // ---------------- Hauptschritt ----------------
  step(dt) {
    if (this.crashed) return;
    this.time += dt;
    const s = this.spec;
    this.computeDerived();
    this.accelKts = lerp(this.accelKts ?? 0, ((this.ias - (this.prevIas ?? this.ias)) * KT) / dt, 0.05);
    this.prevIas = this.ias;
    this.turnRate = lerp(this.turnRate ?? 0, wrap180(this.heading - (this.prevHdg ?? this.heading)) / dt, 0.08);
    this.prevHdg = this.heading;
    this.updateSystems(dt);
    this.updateILS();
    this.autopilot(dt);

    const qInv = tq.copy(this.quat).invert();
    const wind = this.env.windAt(this.pos, this.time, new THREE.Vector3());
    const vb = new THREE.Vector3().subVectors(this.vel, wind).applyQuaternion(qInv);
    this.vbody = vb;
    const V = vb.length();
    const rho = this.atm.rho;
    const Fb = new THREE.Vector3(), Mb = new THREE.Vector3();

    if (this.isHeli) this.heliForces(dt, rho, vb, V, Fb, Mb);
    else this.fixedForces(dt, rho, vb, V, Fb, Mb);

    // Körperkräfte -> Welt
    const Fw = Fb.clone().applyQuaternion(this.quat);
    this.specForceBody = Fb.clone();
    Fw.y -= this.mass * G;
    // Boden
    const gF = this.groundForces(dt, Fw, Mb);
    this.specForceBody.add(gF.applyQuaternion(qInv));
    if (this.crashed) return;
    this.nz = this.specForceBody.y / (this.mass * G);
    this.ny = this.specForceBody.x / (this.mass * G);

    // Integration
    const acc = Fw.multiplyScalar(1 / this.mass);
    this.vel.addScaledVector(acc, dt);
    this.pos.addScaledVector(this.vel, dt);
    const I = s.inertia, w = this.omega;
    const Iw = tv1.set(I[0] * w.x, I[1] * w.y, I[2] * w.z);
    const gyro = tv2.crossVectors(w, Iw);
    w.x += (Mb.x - gyro.x) / I[0] * dt;
    w.y += (Mb.y - gyro.y) / I[1] * dt;
    w.z += (Mb.z - gyro.z) / I[2] * dt;
    const wl = w.length();
    if (wl > 1e-9) {
      tq2.setFromAxisAngle(tv3.copy(w).multiplyScalar(1 / wl), wl * dt);
      this.quat.multiply(tq2).normalize();
    }
    // Überlastung / Welt-Grenzen
    if (!this.isHeli && this.nz > s.nMax * 1.6 + 0.5) this.crash('Strukturversagen (Überlastung ' + this.nz.toFixed(1) + ' G)');
    if (this.pos.y > 20000) { this.pos.y = 20000; this.vel.y = Math.min(0, this.vel.y); }
    if (!isFinite(this.pos.x) || !isFinite(this.quat.x)) this.crash('Numerischer Fehler');
    this.checkBuildings();
  }

  // ---------------- Starrflügler ----------------
  fixedForces(dt, rho, vb, V, Fb, Mb) {
    const s = this.spec, fl = this.flapStall();
    const u = -vb.z;
    const alpha = V > 1 ? Math.atan2(-vb.y, u) : 0;
    const beta = V > 1 ? Math.asin(clamp(vb.x / V, -1, 1)) : 0;
    this.alpha = alpha; this.beta = beta;
    const qbar = 0.5 * rho * V * V;
    this.qbar = qbar;
    const Vd = Math.max(V, 25);
    const q = this.omega.x, r = -this.omega.y, p = -this.omega.z;
    const qh = q * s.c / (2 * Vd), ph = p * s.b / (2 * Vd), rh = r * s.b / (2 * Vd);

    // Bodeneffekt
    const hb = clamp(this.agl / s.b, 0, 2);
    const ge = hb < 1 ? (1 - hb) : 0;
    let CL = this.liftCoef(alpha, fl) * (1 + 0.12 * ge) - this.spoiler * s.spoilerLift;
    const aS = s.alphaStall + fl.stall;
    const stalled = alpha > aS && !this.wow && V > 20;
    this.stalled = stalled;
    const indK = s.k * (1 - 0.5 * ge);
    let CD = s.CD0 + s.CDgear * this.gearPos + fl.cd + s.CDspoiler * this.spoiler + indK * CL * CL
      + (Math.abs(alpha) > aS ? 1.1 * Math.sin(Math.abs(alpha) - aS) ** 2 + 0.05 : 0) + 0.3 * beta * beta;
    // Kompressibilität
    const M = this.mach;
    if (s.supersonic) {
      CD += 0.024 * smoothstep(0.85, 1.05, M) - 0.01 * smoothstep(1.2, 2.0, M);
    } else if (M > s.mcrit) {
      CD += 20 * Math.pow(M - s.mcrit, 2) + (M > s.mcrit + 0.08 ? 3 * (M - s.mcrit - 0.08) : 0);
    }
    if (V > 1) {
      const flow = tv1.copy(vb).multiplyScalar(-1 / V);
      const liftDir = tv2.set(1, 0, 0);
      liftDir.crossVectors(flow, liftDir);
      const ll = liftDir.length();
      if (ll > 1e-6) liftDir.multiplyScalar(1 / ll);
      const L = qbar * s.S * CL, D = qbar * s.S * CD, Y = qbar * s.S * s.CYb * beta;
      Fb.addScaledVector(liftDir, L).addScaledVector(flow, D);
      Fb.x += Y;
    }
    // Momente ohne Ruder
    const aC = clamp(alpha, -0.5, 0.6);
    const Cm_o = s.Cm0 + s.Cma * aC + s.Cmq * qh + s.Cmflap * fl.frac + (stalled ? -0.08 : 0) - 0.02 * this.spoiler;
    let Cl_o = s.Clp * ph + s.Clb * beta + s.Clr * rh;
    const Cn_o = s.Cnb * beta + s.Cnr * rh;
    // Strömungsabriss: unruhiges Abkippen
    this.stallNoise = lerp(this.stallNoise, (Math.random() - 0.5) * 2, 0.05);
    if (stalled) Cl_o += this.stallNoise * 0.04 * smoothstep(aS, aS + 0.1, alpha);
    this.buffet = (stalled ? 1 : smoothstep(aS - 2 * DEG, aS, alpha) * 0.5) * (this.wow ? 0 : 1);

    const aeff = 1 / (1 + Math.max(0, (V - 120) / 140));
    const surf = this.fcs(dt, { qbar, V, alpha, beta, p, q, r, Cm_o, Cl_o, Cn_o, aeff });
    this.surf = surf;
    const qS = qbar * s.S;
    const Mx = qS * s.c * (Cm_o + s.Cmde * surf.de);
    const Lr = qS * s.b * (Cl_o + s.Clda * surf.da * aeff);
    const Nn = qS * s.b * (Cn_o + s.Cndr * surf.dr + s.Cnda * surf.da);
    Mb.x += Mx; Mb.y += -Nn; Mb.z += -Lr;
    // geringe Grunddämpfung
    Mb.x -= this.omega.x * s.inertia[0] * 0.05;
    Mb.y -= this.omega.y * s.inertia[1] * 0.05;
    Mb.z -= this.omega.z * s.inertia[2] * 0.05;
    // Schub
    let T = 0;
    for (const e of this.engines) T += e.thrust;
    this.thrustTotal = T;
    Fb.z -= T;
  }

  fcs(dt, a) {
    const s = this.spec, c = this.ctl;
    const fbwAc = s.fbw && this.fbwOn;
    const flying = !this.wow && this.airTime > 0.3 && this.ias * KT > 50;
    let de = clamp(c.pitch + (fbwAc ? 0 : this.trim), -1, 1), da = c.roll, dr = c.yaw;
    if (!flying) {
      this.gammaHold = this.fpa; this.phiHold = this.wow ? 0 : this.bank;
      // Startrotation: FBW regelt die Nickrate (ca. 3,5 °/s beim Airliner) statt direkter Ruderausschläge
      if (fbwAc && this.ias * KT > 50 && a.qbar > 200 && c.pitch > 0.02) {
        const qRot = (s.id === 'fighter' ? 6 : 3.5) * DEG;
        const qCmd = c.pitch * qRot;
        this.rotI = clamp((this.rotI ?? 0) + (qCmd - a.q) * dt * 6, -0.2, 1);
        const Mdes = s.inertia[0] * 5 * (qCmd - a.q);
        de = clamp((Mdes / (a.qbar * s.S * s.c) - a.Cm_o) / s.Cmde + this.rotI, -1, 1);
      } else this.rotI = 0;
    }
    if (fbwAc) {
      // Fly-by-Wire: im Flug immer Normal Law (Nickrate/Bahnwinkel, Rollrate/Querlage, Gierkoordination)
      this.lawBlend = approach(this.lawBlend, flying ? 1 : 0, 2.5, dt);
      if (flying || this.lawBlend > 0) {
        const law = this.flightLaw(dt, a);
        de = lerp(de, law.de, this.lawBlend); da = lerp(da, law.da, this.lawBlend); dr = lerp(dr, law.dr, this.lawBlend);
      }
      this.trimDisp = lerp(this.trimDisp ?? 0, this.lawBlend > 0.5 ? de : 0, Math.min(1, dt * 0.5));
    } else {
      // konventionell: direkte Ruder, Gierdämpfer im Flug, Autopilot-Servos mit Nachtrimmung
      this.lawBlend = approach(this.lawBlend, this.ap.on && flying ? 1 : 0, 0.8, dt);
      if (flying) {
        const law = this.flightLaw(dt, a);
        de = lerp(de, law.de, this.lawBlend); da = lerp(da, law.da, this.lawBlend);
        dr = lerp(dr, law.dr, this.ap.on ? this.lawBlend : 0.7);
        if (this.ap.on && this.lawBlend > 0.99) this.trim = approach(this.trim, clamp(law.de, -1, 1), 0.15, dt);
      }
      this.trimDisp = this.trim;
    }
    return { de: clamp(de, -1, 1), da: clamp(da, -1, 1), dr: clamp(dr, -1, 1) };
  }

  flightLaw(dt, a) {
    const s = this.spec, c = this.ctl;
    const I = s.inertia, V = Math.max(a.V, 30), qS = Math.max(a.qbar, 50) * s.S;
    const phi = this.bank, gam = this.fpa, theta = this.pitch;
    let pIn = c.pitch, rIn = c.roll;
    if (this.ap.on) {
      if (Math.abs(pIn) > 0.5 || Math.abs(rIn) > 0.5) { this.apDisconnect(true); }
      else { pIn = 0; rIn = 0; }
    }
    // --- Nick: Bahnwinkel halten, Stick = Nickrate
    const cphi = Math.cos(phi);
    let phiC = phi;
    const lim = s.bankComp;
    if (Math.abs(phi) < Math.PI / 2) phiC = clamp(phi, -lim, lim); else phiC = 0;
    const turnComp = (G / V) * Math.sin(phiC) * Math.sin(phiC) / Math.max(0.2, Math.cos(phiC));
    let qCmd;
    const qMax = Math.min(s.qMax, (s.nMax - 1) * G / V + 0.02);
    if (Math.abs(pIn) > 0.03 && !this.ap.on) {
      qCmd = pIn * (pIn > 0 ? qMax : Math.min(s.qMax, (1 - s.nMin) * G / V)) + turnComp;
      this.gammaHold = gam;
    } else {
      qCmd = clamp(1.2 * (this.gammaHold - gam), -qMax, qMax) * cphi + turnComp;
    }
    // Schutzfunktionen
    const nz = this.nz ?? 1;
    const q0 = qCmd;
    if (nz > s.nMax) qCmd = Math.min(qCmd, (s.nMax - nz) * 0.3);
    if (nz < s.nMin) qCmd = Math.max(qCmd, (s.nMin - nz) * 0.3);
    const aProt = this.alphaProt();
    if (a.alpha > aProt - 1 * DEG) qCmd = Math.min(qCmd, (aProt - a.alpha) * 2.5);
    if (this.ias * KT > s.v.vmo + 6 || this.mach > s.v.mmo + 0.01) qCmd = Math.max(qCmd, 0.03);
    if (qCmd !== q0 && !this.ap.on) this.gammaHold = gam;
    this.protActive = qCmd !== q0;
    const Kq = 3.2;
    const Mdes = I[0] * Kq * (qCmd - a.q);
    const de = (Mdes / (qS * s.c) - a.Cm_o) / s.Cmde;

    // --- Rollen: Stick = Rollrate, neutral = Querlage halten
    let pCmd;
    if (Math.abs(rIn) > 0.03 && !this.ap.on) {
      pCmd = rIn * s.pMax;
      this.phiHold = phi;
      this.rollRelease = true;
      if (Math.abs(phi) > s.bankProt && Math.sign(rIn) === Math.sign(phi)) pCmd = (Math.sign(phi) * s.bankProt - phi) * 1.2;
    } else if (!this.ap.on && this.rollRelease && Math.abs(a.p) > 3 * DEG) {
      // nach dem Loslassen erst die Rollrate stoppen, dann die erreichte Querlage halten
      pCmd = 0; this.phiHold = phi;
    } else {
      this.rollRelease = false;
      let target = this.phiHold;
      if (!this.ap.on && Math.abs(target) > s.bankHold) target = Math.sign(target) * s.bankHold;
      pCmd = clamp(wrap180((target - phi) * RAD) * DEG * 1.6, -s.pMax, s.pMax);
      if (!this.ap.on && Math.abs(this.phiHold) > s.bankHold) this.phiHold = approach(this.phiHold, Math.sign(this.phiHold) * s.bankHold, 5 * DEG, dt);
    }
    const Kp = 4.0;
    const Ldes = I[2] * Kp * (pCmd - a.p);
    const da = (Ldes / (qS * s.b) - a.Cl_o) / (s.Clda * a.aeff);

    // --- Gieren: Koordination + Pedal
    const rCoord = (G / V) * Math.sin(phi) * Math.cos(theta);
    const rCmd = rCoord + c.yaw * 0.12 + 2.5 * a.beta;
    const Kr = 2.5;
    const Ndes = I[1] * Kr * (rCmd - a.r);
    const dr = (Ndes / (qS * s.b) - a.Cn_o - s.Cnda * clamp(da, -1, 1)) / s.Cndr;
    return { de: clamp(de, -1, 1), da: clamp(da, -1, 1), dr: clamp(dr, -1, 1) };
  }

  // ---------------- Helikopter ----------------
  heliForces(dt, rho, vb, V, Fb, Mb) {
    const s = this.spec, c = this.ctl;
    const W0 = (s.mass + s.fuelMax * 0.8) * G;
    const Tmax = s.TmaxFactor * W0;
    const u = -vb.z, horiz = Math.hypot(vb.x, vb.z);
    this.alpha = V > 2 ? Math.atan2(-vb.y, u) : 0;
    this.beta = V > 2 ? Math.asin(clamp(vb.x / V, -1, 1)) : 0;
    const qbar = 0.5 * rho * V * V;
    this.qbar = qbar;
    const q = this.omega.x, r = -this.omega.y, p = -this.omega.z;

    // Kollektiv (AP kann übersteuern)
    let coll = this.collective;
    if (this.ap.on) coll = this.apCollective(dt);
    this.collEff = coll;
    const nr2 = this.nr * this.nr;
    const etl = 1 + 0.2 * smoothstep(6, 16, horiz) - 0.12 * smoothstep(60, 80, horiz);
    const ge = 1 + 0.22 * clamp(1 - (this.agl + 1.5) / (2 * s.rotorR), 0, 1);
    let T = Tmax * (coll * 1.08 - 0.08) * nr2 * (rho / 1.225) * etl * ge - s.Kvert * vb.y * clamp(this.nr, 0.2, 1);
    T = clamp(T, -0.15 * Tmax, 1.7 * Tmax);
    this.rotorThrust = T;

    // Steuerbefehle
    const cmd = this.heliControl(dt, { q, r, p, u, vb, V, T, Tmax });
    this.surf = cmd;
    const tilt = 0.06;
    const tdir = tv1.set(cmd.cr * tilt, 1, cmd.cp * tilt).normalize();
    Fb.addScaledVector(tdir, T);
    // Rumpfwiderstand
    const cdF = s.CdA[2] * (1 + 2.8 * smoothstep(62, 80, horiz));
    Fb.x -= 0.5 * rho * Math.abs(vb.x) * vb.x * s.CdA[0];
    Fb.y -= 0.5 * rho * Math.abs(vb.y) * vb.y * s.CdA[1];
    Fb.z -= 0.5 * rho * Math.abs(vb.z) * vb.z * cdF;
    // Momente
    const eff = clamp(0.3 + 0.7 * T / W0, 0.1, 1.5) * clamp(nr2, 0, 1.2);
    const Mp = cmd.cp * s.Kcyc[0] * eff - s.Dq * q + s.Mu * u - 400 * this.alpha * Math.min(qbar, 3000) / 100;
    const Mr = cmd.cr * s.Kcyc[1] * eff - s.Dp * p - s.Lv * vb.x;
    const power = clamp(T / Tmax, 0, 1.2);
    const Nq = s.Qk * power * nr2 * (this.engines.some((e) => e.running) ? 1 : 0.1);
    const Ny = s.Ktr * cmd.pedal * nr2 - s.Dr * r + Nq + qbar * s.finK * this.beta;
    Mb.x += Mp; Mb.y += -Ny; Mb.z += -Mr;
    this.torque = clamp((coll * 0.95 + 0.08 + clamp(vb.y, -5, 10) * 0.012) * (this.engines.some((e) => e.running) ? 1 : 0) * 100 * (1.1 - 0.1 * etl), 0, 130);
    this.thrustTotal = T;
    this.stalled = false; this.buffet = smoothstep(68, 80, horiz) * 0.7 + (this.nr < 0.85 && !this.wow ? 0.5 : 0);
  }

  heliControl(dt, a) {
    const s = this.spec, c = this.ctl;
    let pIn = c.pitch, rIn = c.roll, yIn = c.yaw;
    if (this.ap.on && (Math.abs(pIn) > 0.5 || Math.abs(rIn) > 0.5 || Math.abs(yIn) > 0.5)) this.apDisconnect(true);
    const I = s.inertia;
    const W0 = (s.mass + s.fuelMax * 0.8) * G;
    const eff = clamp(0.3 + 0.7 * a.T / W0, 0.15, 1.5) * clamp(this.nr * this.nr, 0.05, 1.2);
    const Mp_o = -s.Dq * a.q + s.Mu * a.u, Mr_o = -s.Dp * a.p - s.Lv * a.vb.x;
    let cp, cr, pedal;
    const stab = this.sasOn || this.ap.on;
    if (stab && !this.wow) {
      let thetaT, phiT;
      if (this.ap.on) { thetaT = this.apTheta; phiT = this.apPhi; }
      else { thetaT = s.hoverPitch + pIn * 20 * DEG; phiT = rIn * 35 * DEG; }
      const qCmd = clamp((thetaT - this.pitch) * 1.8, -0.7, 0.7);
      const pCmd = clamp((phiT - this.bank) * 2.2, -1.2, 1.2);
      cp = clamp((I[0] * 3.5 * (qCmd - a.q) - Mp_o) / (s.Kcyc[0] * eff), -1, 1);
      cr = clamp((I[2] * 4.0 * (pCmd - a.p) - Mr_o) / (s.Kcyc[1] * eff), -1, 1);
    } else if (stab && this.wow) {
      cp = pIn * 0.6; cr = rIn * 0.6;
    } else { cp = pIn; cr = rIn; }
    // Gieren
    const Nq = s.Qk * clamp(a.T / (s.TmaxFactor * W0), 0, 1.2) * this.nr * this.nr;
    if (stab) {
      let rCmd;
      const hSpd = Math.hypot(a.vb.x, a.vb.z);
      if (Math.abs(yIn) > 0.05) { rCmd = yIn * 1.0; this.hdgHold = this.heading; }
      else if (hSpd > 22 && !this.wow) { rCmd = (G / Math.max(hSpd, 20)) * Math.sin(this.bank) + 1.5 * this.beta; this.hdgHold = this.heading; }
      else rCmd = clamp(wrap180((this.ap.on && hSpd < 22 ? this.ap.hdg : this.hdgHold) - this.heading) * DEG * 1.5, -0.5, 0.5);
      const Ndes = I[1] * 3 * (rCmd - a.r);
      pedal = clamp((Ndes + s.Dr * a.r - Nq - this.qbar * s.finK * this.beta) / (s.Ktr * Math.max(0.05, this.nr * this.nr)), -1, 1);
      if (this.wow && Math.abs(yIn) < 0.05) pedal = clamp(-Nq / (s.Ktr * Math.max(0.05, this.nr * this.nr)), -1, 1);
    } else pedal = yIn;
    return { cp, cr, pedal, de: cp, da: cr, dr: pedal };
  }

  apCollective(dt) {
    const ap = this.ap;
    const altErr = ap.alt - this.pos.y;
    let vsT = clamp(altErr * 0.18, -5, 4);
    if (ap.vsMode && Math.abs(altErr) > 30 && Math.sign(ap.vs) === Math.sign(altErr)) vsT = clamp(ap.vs / FPM, -6, 5);
    const err = vsT - this.vel.y;
    this.apCollI = clamp(this.apCollI + err * 0.02 * dt, -0.4, 0.4);
    const base = 0.67 * (this.mass / (this.spec.mass + this.spec.fuelMax * 0.8));
    const c = clamp(base + this.apCollI + err * 0.05, 0.05, 1);
    this.collective = approach(this.collective, c, 0.4, dt);
    return this.collective;
  }

  // ---------------- Bodenkontakt ----------------
  groundForces(dt, Fw, Mb) {
    const s = this.spec, world = this.world;
    const qInv = tq2.copy(this.quat).invert();
    const omegaW = tv4.copy(this.omega).applyQuaternion(this.quat);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);
    const total = new THREE.Vector3();
    let anyGear = false, anyContact = false;
    const gearOut = this.isHeli || this.gearPos > 0.98;
    const n = new THREE.Vector3();
    const handle = (pt, isGear) => {
      const rw = tv1.copy(pt.pb).applyQuaternion(this.quat);
      const P = tv2.copy(this.pos).add(rw);
      const th = world.heightAt(P.x, P.z);
      const water = th < 0;
      const hs = water ? 0 : th;
      const pen = hs - P.y;
      if (isGear) { pt.contact = false; pt.comp = approach(pt.comp, 0, 1, dt); }
      if (pen <= 0) return;
      anyContact = true;
      const vP = tv3.crossVectors(omegaW, rw).add(this.vel);
      if (water) {
        const sp = this.vel.length();
        if (sp > 18 || this.vel.y < -4 || !this.isHeli) { this.crash(sp > 18 ? 'Aufprall auf Wasser' : 'Notwasserung'); return; }
      }
      if (water) n.set(0, 1, 0); else world.normalAt(P.x, P.z, n);
      const vn = vP.dot(n);
      let k = isGear ? pt.k : this.bodyK, c = isGear ? pt.c : this.bodyC;
      let Fn = k * pen - c * vn;
      if (isGear && pen > pt.stroke) Fn += k * 8 * (pen - pt.stroke);
      Fn = Math.max(0, Fn);
      if (!isGear) {
        const speed = this.vel.length();
        if (pt.fatal) { this.crash(this.isHeli ? 'Rotor- / Heckberührung' : 'Tragfläche / Triebwerk berührt den Boden'); return; }
        if (vn < (pt.tail ? -6 : -3.5) || speed > 95) { this.crash(speed > 95 ? 'Aufprall' : pt.tail ? 'Heck schlägt auf der Piste auf' : 'Harter Aufschlag mit dem Rumpf'); return; }
        if (pt.tail && !this.tailStrikeWarned) { this.events.push({ t: 'tailstrike' }); this.tailStrikeWarned = true; }
        else if (!pt.tail && !this.bellyWarned) { this.events.push({ t: 'belly' }); this.bellyWarned = true; }
      }
      if (isGear) {
        anyGear = true; pt.contact = true; pt.comp = pen;
        if (!this.wasGear) this.touchVS = Math.min(this.touchVS ?? 0, vn);
      }
      // Reibung
      const paved = world.isPaved(P.x, P.z);
      let dirF = tv1.copy(fwd).addScaledVector(n, -fwd.dot(n)).normalize();
      if (isGear && pt.steer) {
        const kts = this.gs * KT;
        const maxSteer = (kts < 20 ? 65 : kts < 60 ? lerp(65, 8, (kts - 20) / 40) : 6) * DEG;
        const st = -this.ctl.yaw * maxSteer;
        dirF.applyAxisAngle(n, st);
        pt.steerAngle = st;
      }
      const side = tv2.crossVectors(n, dirF).normalize();
      const vf = vP.dot(dirF), vs = vP.dot(side);
      let muRoll, muLat;
      if (!isGear) { muRoll = 0.45; muLat = 0.5; }
      else if (pt.skid) { muRoll = 0.55; muLat = 0.6; }
      else {
        const br = pt.brake ? Math.max(this.ctl.brake, this.parkBrake ? 1 : 0) : 0;
        muRoll = (paved ? 0.018 : 0.07) + br * (paved ? 0.62 : 0.35);
        muLat = paved ? 0.85 : 0.55;
        pt.spin = vf;
      }
      const Ff = -clamp(vf / 0.15, -1, 1) * muRoll * Fn;
      const Fs = -clamp(vs / 0.15, -1, 1) * muLat * Fn;
      const F = tv3.copy(n).multiplyScalar(Fn).addScaledVector(dirF, Ff).addScaledVector(side, Fs);
      Fw.add(F); total.add(F);
      const rw2 = tv1.copy(pt.pb).applyQuaternion(this.quat);
      const tw = rw2.cross(F);
      tw.applyQuaternion(qInv);
      Mb.add(tw);
    };
    if (gearOut) for (const g of this.gearPts) { handle(g, true); if (this.crashed) return total; }
    else for (const g of this.gearPts) g.contact = false;
    for (const b of this.bodyPts) { handle(b, false); if (this.crashed) return total; }

    // Aufsetzen auswerten
    if (anyGear && !this.wasGear && this.airTime > 1.5) {
      const vsT = this.touchVS ?? this.vel.y;
      this.lastTouchVS = vsT;
      const limit = this.isHeli ? -4.2 : -5.2;
      if (vsT < limit) { this.crash('Fahrwerk bei ' + Math.round(vsT * FPM) + ' ft/min zusammengebrochen'); return total; }
      this.events.push({ t: 'touchdown', vs: vsT, g: this.nz ?? 1 });
    }
    if (!anyGear) this.touchVS = 0;
    this.wasGear = anyGear;
    const wow = anyGear || anyContact;
    if (wow) { this.wowTime += dt; this.airTime = 0; } else { this.airTime += dt; this.wowTime = 0; this.tailStrikeWarned = false; this.bellyWarned = false; }
    this.wow = wow;
    return total;
  }

  checkBuildings() {
    const hit = this.world.collide?.(this.pos, this.isHeli ? 5 : Math.min(12, this.spec.b / 3));
    if (hit) this.crash('Kollision mit ' + hit);
  }

  crash(reason) {
    if (this.crashed) return;
    this.crashed = true; this.crashReason = reason;
    this.events.push({ t: 'crash', reason });
  }

  // ---------------- ILS ----------------
  updateILS() {
    let best = null, bd = 1e9;
    for (const e of this.world.runwayEnds) {
      const h = e.hdg * DEG;
      const dx = this.pos.x - e.x, dz = this.pos.z - e.z;
      const d = { x: Math.sin(h), z: -Math.cos(h) };
      const along = dx * d.x + dz * d.z;
      if (along > e.len * 0.5 || along < -40000) continue;
      const cross = dx * Math.cos(h) + dz * Math.sin(h);
      if (Math.abs(cross) > Math.abs(along) * 0.7 + 500) continue;
      const dist = Math.hypot(dx, dz);
      const hdgDiff = Math.abs(wrap180(this.heading - e.hdg));
      const score = dist + hdgDiff * 150;
      if (score < bd) { bd = score; best = { e, along, cross, dist, d }; }
    }
    if (!best) { this.ils = null; return; }
    const { e, along, cross, dist } = best;
    const locDist = e.len - along;
    const locDev = Math.atan2(cross, locDist) * RAD;
    const gsDist = 300 - along;
    const hgt = this.pos.y - e.elev;
    const gsAngle = Math.atan2(hgt, Math.max(1, gsDist)) * RAD;
    const h = e.hdg * DEG;
    const crossRate = this.vel.x * Math.cos(h) + this.vel.z * Math.sin(h);
    this.ils = {
      id: e.id, name: e.name, ap: e.ap, hdg: e.hdg, locDev, gsDev: gsAngle - 3, dme: dist / 1852, cross, crossRate,
      along, hgt, gsDist, valid: dist < 35000 && gsDist > -200, elev: e.elev,
    };
  }

  // ---------------- Autopilot ----------------
  apEngage() {
    const ap = this.ap;
    ap.on = true;
    if (!ap.hdgSet) ap.hdg = Math.round(this.heading);
    if (!ap.altSet) ap.alt = Math.round(this.pos.y * FT / 100) * 100 / FT;
    if (!ap.spdSet) ap.spd = Math.round(this.ias * KT);
    this.gammaHold = this.fpa; this.phiHold = 0;
    ap.app = false; ap.locCap = false; ap.gsCap = false; ap.flare = false;
    this.apCollI = 0; this.apTheta = this.pitch; this.apPhi = 0;
    this.events.push({ t: 'ap_on' });
  }
  apDisconnect(warn) {
    if (!this.ap.on) return;
    this.ap.on = false; this.ap.app = false; this.ap.locCap = false; this.ap.gsCap = false; this.ap.flare = false;
    this.phiHold = this.bank; this.gammaHold = this.fpa;
    if (warn) this.events.push({ t: 'ap_off' });
  }
  athrToggle() {
    const ap = this.ap;
    ap.athr = !ap.athr;
    if (ap.athr) { if (!ap.spdSet) ap.spd = Math.round(this.ias * KT); this.athrI = clamp(this.ctl.thr, 0, 1); }
    this.events.push({ t: ap.athr ? 'athr_on' : 'athr_off' });
  }

  autopilot(dt) {
    const ap = this.ap, s = this.spec;
    if (ap.athr && !this.isHeli) {
      if (this.wow && !ap.flare) { ap.athr = false; }
      else {
        const spdErr = ap.spd - this.ias * KT;
        const accel = this.accelKts ?? 0;
        this.athrI = clamp(this.athrI + spdErr * 0.0025 * dt, 0, 1);
        let target = clamp(this.athrI + spdErr * 0.03 - accel * 0.15, 0, 1);
        if (ap.flare && this.agl < 8) target = 0;
        this.ctl.thr = approach(this.ctl.thr, target, 0.25, dt);
      }
    }
    if (!ap.on) return;
    const V = Math.max(this.tas, 30);
    // --- Lateral
    let hdgTarget = ap.hdg;
    const ils = this.ils;
    if (ap.app && ils && ils.valid) {
      if (!ap.locCap && Math.abs(ils.locDev) < 2.2 && Math.abs(wrap180(this.heading - ils.hdg)) < 90) { ap.locCap = true; this.events.push({ t: 'loc' }); }
      if (ap.locCap) {
        const off = clamp(-(ils.cross * 0.035 + ils.crossRate * 0.5), -30, 30);
        hdgTarget = wrap360(ils.hdg + off);
      }
      if (ap.locCap && !ap.gsCap && ils.gsDev < 0.15 && ils.gsDev > -0.8 && ils.gsDist > 500) { ap.gsCap = true; this.events.push({ t: 'gs' }); }
    }
    const useTrack = this.gs > 30 && !this.isHeli;
    const hdgErr = wrap180(hdgTarget - (useTrack ? this.track : this.heading));
    if (this.isHeli) {
      const hSpd = Math.hypot(this.vel.x, this.vel.z);
      this.apPhi = hSpd > 20 ? clamp(hdgErr * 1.2, -20, 20) * DEG : 0;
      const spdT = (ap.spd || 0) / KT;
      const spdErr = spdT - this.ias;
      this.apTheta = approach(this.apTheta ?? 0, s.hoverPitch - clamp(spdErr * 0.9, -14, 9) * DEG, 4 * DEG, dt);
      return;
    }
    const maxBank = ap.locCap ? 20 : 25;
    this.phiHold = clamp(hdgErr * 2.2, -maxBank, maxBank) * DEG;
    // --- Vertikal
    let vsT;
    if (ap.gsCap && ils) {
      const gsH = Math.tan(3 * DEG) * Math.max(0, ils.gsDist);
      const devM = ils.hgt - gsH;
      vsT = -this.gs * Math.tan(3 * DEG) - clamp(devM * 0.12, -4, 4);
      if (this.agl < 16) {
        if (!ap.flare) { ap.flare = true; this.events.push({ t: 'flare' }); }
        vsT = -(0.35 + this.agl * 0.09);
        hdgTarget = ils.hdg;
      }
      if (this.wow) {
        this.phiHold = 0; vsT = -0.5;
        if (this.wowTime > 2.5) { this.apDisconnect(true); return; }
      }
    } else {
      const altErr = ap.alt - this.pos.y;
      if (ap.vsMode && Math.abs(altErr) > 60) {
        vsT = ap.vs / FPM;
        if (Math.sign(vsT) !== Math.sign(altErr)) vsT = 0;
      } else {
        const cap = Math.max(Math.abs(ap.vs / FPM), 5);
        vsT = clamp(altErr * 0.1, -cap, cap);
      }
    }
    this.gammaHold = Math.asin(clamp(vsT / V, -0.35, 0.35));
  }
}
