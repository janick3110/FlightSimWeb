// Partikeleffekte: Reifenrauch, Explosion & Feuer, Kondensstreifen, Rotorabwind-Staub
import * as THREE from 'three';
import { glowTexture, cloudTexture, clamp } from './util.js';

const VS = `
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
attribute vec4 aPos; attribute vec4 aCol;
varying vec2 vUv; varying vec4 vCol;
void main(){
  vUv = uv; vCol = aCol;
  vec4 mvPosition = modelViewMatrix * vec4(aPos.xyz, 1.0);
  float r = aCol.a * 13.0 + aPos.x * 0.1;
  mvPosition.xy += mat2(cos(r), -sin(r), sin(r), cos(r)) * position.xy * aPos.w;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}`;
const FS = `
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
uniform sampler2D map;
varying vec2 vUv; varying vec4 vCol;
void main(){
  #include <logdepthbuf_fragment>
  vec4 t = texture2D(map, vUv);
  gl_FragColor = vec4(vCol.rgb, t.a * vCol.a);
  if (gl_FragColor.a < 0.004) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

class Particles {
  constructor(scene, max, additive, tex) {
    this.max = max; this.n = 0;
    this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3);
    this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max);
    this.c = new Float32Array(max * 3); this.a0 = new Float32Array(max);
    this.drag = new Float32Array(max); this.rise = new Float32Array(max);
    const plane = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index; g.attributes.position = plane.attributes.position; g.attributes.uv = plane.attributes.uv;
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); this.aPos.setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); this.aCol.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPos', this.aPos); g.setAttribute('aCol', this.aCol);
    g.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null } }]),
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    mat.uniforms.map.value = tex;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 12 : 11;
    scene.add(this.mesh);
    this.geo = g;
  }
  emit(x, y, z, vx, vy, vz, o) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.life[i] = 0; this.maxLife[i] = o.life; this.s0[i] = o.s0; this.s1[i] = o.s1;
    this.c[i * 3] = o.c[0]; this.c[i * 3 + 1] = o.c[1]; this.c[i * 3 + 2] = o.c[2];
    this.a0[i] = o.a; this.drag[i] = o.drag ?? 0.5; this.rise[i] = o.rise ?? 0;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.life[i] += dt;
      if (this.life[i] >= this.maxLife[i]) {
        const j = --this.n;
        if (i !== j) {
          for (const arr of [this.life, this.maxLife, this.s0, this.s1, this.a0, this.drag, this.rise]) arr[i] = arr[j];
          for (let k = 0; k < 3; k++) { this.p[i * 3 + k] = this.p[j * 3 + k]; this.v[i * 3 + k] = this.v[j * 3 + k]; this.c[i * 3 + k] = this.c[j * 3 + k]; }
        }
        continue;
      }
      const d = Math.exp(-this.drag[i] * dt);
      this.v[i * 3] *= d; this.v[i * 3 + 1] = this.v[i * 3 + 1] * d + this.rise[i] * dt; this.v[i * 3 + 2] *= d;
      this.p[i * 3] += this.v[i * 3] * dt; this.p[i * 3 + 1] += this.v[i * 3 + 1] * dt; this.p[i * 3 + 2] += this.v[i * 3 + 2] * dt;
      const t = this.life[i] / this.maxLife[i];
      const P = this.aPos.array, C = this.aCol.array;
      P[i * 4] = this.p[i * 3]; P[i * 4 + 1] = this.p[i * 3 + 1]; P[i * 4 + 2] = this.p[i * 3 + 2];
      P[i * 4 + 3] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      C[i * 4] = this.c[i * 3]; C[i * 4 + 1] = this.c[i * 3 + 1]; C[i * 4 + 2] = this.c[i * 3 + 2];
      C[i * 4 + 3] = this.a0[i] * (1 - t) * clamp(t * 8, 0, 1);
      i++;
    }
    this.geo.instanceCount = this.n;
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true;
  }
  clear() { this.n = 0; this.geo.instanceCount = 0; }
}

export class Effects {
  constructor(scene) {
    const soft = cloudTexture(64, 3);
    this.smoke = new Particles(scene, 4000, false, soft);
    this.fire = new Particles(scene, 1500, true, glowTexture(64, 0.1));
    this.fires = [];
    this.tmp = new THREE.Vector3();
  }
  clear() { this.smoke.clear(); this.fire.clear(); this.fires = []; }

  tireSmoke(p, vel, strength = 1) {
    for (let i = 0; i < 6 * strength; i++) {
      this.smoke.emit(p.x + (Math.random() - 0.5), p.y + 0.3, p.z + (Math.random() - 0.5), vel.x * 0.3 + (Math.random() - 0.5) * 3, 1 + Math.random(), vel.z * 0.3 + (Math.random() - 0.5) * 3,
        { life: 2.5 + Math.random() * 2, s0: 1.5, s1: 9, c: [0.85, 0.85, 0.85], a: 0.55, drag: 1.2, rise: 0.3 });
    }
  }

  explosion(p) {
    for (let i = 0; i < 160; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI - 0.3, s = 8 + Math.random() * 35;
      this.fire.emit(p.x, p.y + 1, p.z, Math.cos(a) * Math.cos(b) * s, Math.sin(b) * s * 0.8 + 5, Math.sin(a) * Math.cos(b) * s,
        { life: 0.8 + Math.random() * 1.4, s0: 6, s1: 22, c: [1, 0.55 + Math.random() * 0.2, 0.2], a: 0.9, drag: 2.2, rise: 2 });
    }
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2, s = 4 + Math.random() * 14;
      this.smoke.emit(p.x, p.y + 2, p.z, Math.cos(a) * s, 3 + Math.random() * 10, Math.sin(a) * s,
        { life: 6 + Math.random() * 6, s0: 10, s1: 45, c: [0.12, 0.11, 0.1], a: 0.7, drag: 0.8, rise: 1.5 });
    }
    this.fires.push({ p: p.clone(), t: 0 });
  }

  contrail(p, rate, dt) {
    this.acc = (this.acc || 0) + rate * dt;
    while (this.acc > 1) {
      this.acc -= 1;
      this.smoke.emit(p.x + (Math.random() - 0.5) * 0.5, p.y, p.z + (Math.random() - 0.5) * 0.5, 0, 0, 0,
        { life: 14, s0: 2.0, s1: 16, c: [0.97, 0.98, 1.0], a: 0.5, drag: 0.1, rise: 0 });
    }
  }

  dust(p, strength, dt) {
    this.dacc = (this.dacc || 0) + strength * 40 * dt;
    while (this.dacc > 1) {
      this.dacc -= 1;
      const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 5, s = 8 + Math.random() * 8;
      this.smoke.emit(p.x + Math.cos(a) * r, p.y + 0.5, p.z + Math.sin(a) * r, Math.cos(a) * s, 0.8 + Math.random() * 1.5, Math.sin(a) * s,
        { life: 2 + Math.random() * 1.5, s0: 3, s1: 12, c: [0.72, 0.66, 0.55], a: 0.35 * strength, drag: 1.2, rise: 0.4 });
    }
  }

  exhaust(p, dir, strength, dt) {
    this.eacc = (this.eacc || 0) + strength * 25 * dt;
    while (this.eacc > 1) {
      this.eacc -= 1;
      this.smoke.emit(p.x, p.y, p.z, dir.x * 25, dir.y * 25 + 1, dir.z * 25,
        { life: 1.6, s0: 1, s1: 6, c: [0.5, 0.5, 0.5], a: 0.12 * strength, drag: 1.5, rise: 0.5 });
    }
  }

  update(dt) {
    for (const f of this.fires) {
      f.t += dt;
      if (f.t > 40) continue;
      const k = f.t < 25 ? 1 : 1 - (f.t - 25) / 15;
      for (let i = 0; i < 3 * k; i++) {
        this.fire.emit(f.p.x + (Math.random() - 0.5) * 8, f.p.y + 1, f.p.z + (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 2, 4 + Math.random() * 4, (Math.random() - 0.5) * 2,
          { life: 0.8 + Math.random() * 0.6, s0: 4, s1: 9, c: [1, 0.5, 0.15], a: 0.8, drag: 0.8, rise: 2 });
      }
      if (Math.random() < 0.6 * k) this.smoke.emit(f.p.x, f.p.y + 4, f.p.z, (Math.random() - 0.5) * 2, 6, (Math.random() - 0.5) * 2,
        { life: 10, s0: 8, s1: 40, c: [0.1, 0.1, 0.1], a: 0.55, drag: 0.3, rise: 0.8 });
    }
    this.smoke.update(dt);
    this.fire.update(dt);
  }
}
