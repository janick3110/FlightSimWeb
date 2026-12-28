// Umgebung: Himmel (Tageszeit, Sonne, Sterne), Licht & Schatten, Nebel/Sicht, Wolken, Wind & Turbulenz
import * as THREE from 'three';
import { mulberry32, cloudTexture, clamp, lerp, smoothstep, DEG, KT } from './util.js';

const SKY_VS = `
varying vec3 vDir;
void main(){
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const SKY_FS = `
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uNight; uniform float uHaze;
varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.42));
  if (d.y < 0.0) col = mix(uHorizon, uHorizon * 0.55, clamp(-d.y * 3.0, 0.0, 1.0));
  float sd = max(dot(d, uSunDir), 0.0);
  float above = smoothstep(-0.12, 0.02, uSunDir.y);
  col += uSunColor * (pow(sd, 6.0) * 0.22 + pow(sd, 48.0) * 0.5) * above;
  col += uSunColor * smoothstep(0.99955, 0.9998, sd) * 12.0 * above;
  if (uNight > 0.01 && d.y > 0.0) {
    vec3 p = floor(d * 380.0);
    float s = fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    float tw = fract(s * 91.7);
    col += vec3(0.9, 0.95, 1.0) * step(0.9972, s) * uNight * (0.5 + tw) * smoothstep(0.0, 0.15, d.y);
    // Mond
    vec3 md = normalize(vec3(-uSunDir.x, abs(uSunDir.y) * 0.6 + 0.25, -uSunDir.z));
    float m = max(dot(d, md), 0.0);
    col += vec3(0.85, 0.88, 0.95) * smoothstep(0.99965, 0.9998, m) * uNight * 2.0 + vec3(0.1, 0.12, 0.18) * pow(m, 40.0) * uNight;
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const CLOUD_VS = `
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
attribute vec4 aInst;
attribute float aShade;
uniform vec3 uOffset;
varying vec2 vUv; varying float vShade;
void main(){
  vUv = uv; vShade = aShade;
  vec3 c = aInst.xyz + uOffset;
  c.xz = mod(c.xz + 32000.0, 64000.0) - 32000.0;
  vec4 mvPosition = modelViewMatrix * vec4(c, 1.0);
  float rot = aShade * 37.0;
  vec2 pp = mat2(cos(rot), -sin(rot), sin(rot), cos(rot)) * position.xy;
  mvPosition.xy += pp * aInst.w;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}`;
const CLOUD_FS = `
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
uniform sampler2D map; uniform vec3 uLit; uniform vec3 uShadow; uniform float uOpacity;
varying vec2 vUv; varying float vShade;
void main(){
  #include <logdepthbuf_fragment>
  vec4 t = texture2D(map, vUv);
  float lit = clamp(vShade + (vUv.y - 0.5) * 0.35, 0.0, 1.0);
  vec3 col = mix(uShadow, uLit, lit);
  gl_FragColor = vec4(col, t.a * uOpacity);
  if (gl_FragColor.a < 0.01) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export class Environment {
  constructor(scene, renderer) {
    this.scene = scene; this.renderer = renderer;
    this.hours = 10.5; this.cloudCover = 1; this.windDir = 250; this.windKts = 8; this.turb = 0.2; this.visibility = 45000;
    this.night = 0;
    this.sunDir = new THREE.Vector3();
    this.inCloud = 0;
    this.windOffset = new THREE.Vector3();
    // Licht
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera; sc.left = -130; sc.right = 130; sc.top = 130; sc.bottom = -130; sc.near = 10; sc.far = 5000;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
    scene.add(sun, sun.target);
    this.sun = sun;
    this.hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4a4a3a, 1.0);
    scene.add(this.hemi);
    // Himmel
    this.skyUniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSunDir: { value: this.sunDir },
      uSunColor: { value: new THREE.Color() }, uNight: { value: 0 }, uHaze: { value: 0 },
    };
    const skyMat = new THREE.ShaderMaterial({ uniforms: this.skyUniforms, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), skyMat);
    this.sky.renderOrder = -1000; this.sky.frustumCulled = false;
    scene.add(this.sky);
    // Szene für Umgebungs-Reflexionen
    this.envScene = new THREE.Scene();
    this.envSky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat);
    this.envScene.add(this.envSky);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    scene.fog = new THREE.Fog(0xaaccee, 3000, 45000);
    this.cloudTex = cloudTexture(128, 11);
    this.buildClouds();
    this.setTime(this.hours);
  }

  setTime(h) {
    this.hours = ((h % 24) + 24) % 24;
    const t = this.hours;
    const elev = Math.sin((t - 6) / 12 * Math.PI) * 58 * DEG;
    const az = (t / 24 * 360) * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(elev), Math.sin(elev), -Math.cos(az) * Math.cos(elev)).normalize();
    const e = elev / DEG;
    const night = 1 - smoothstep(-8, 4, e);
    const golden = (1 - smoothstep(4, 22, e)) * (1 - night);
    this.night = night;
    const C = (r, g, b) => new THREE.Color().setRGB(r, g, b);
    const zen = C(0.16, 0.36, 0.78).lerp(C(0.2, 0.26, 0.5), golden).lerp(C(0.005, 0.008, 0.025), night);
    const hor = C(0.62, 0.74, 0.9).lerp(C(0.95, 0.55, 0.3), golden).lerp(C(0.02, 0.028, 0.06), night);
    // Bewölkung trübt
    const ov = this.cloudCover >= 3 ? 0.5 : this.cloudCover === 2 ? 0.2 : 0;
    zen.lerp(C(0.45, 0.5, 0.56).multiplyScalar(1 - night * 0.95), ov);
    hor.lerp(C(0.62, 0.65, 0.68).multiplyScalar(1 - night * 0.95), ov);
    const sunCol = C(1, 0.96, 0.9).lerp(C(1, 0.55, 0.28), golden);
    this.skyUniforms.uZenith.value.copy(zen);
    this.skyUniforms.uHorizon.value.copy(hor);
    this.skyUniforms.uSunColor.value.copy(sunCol).multiplyScalar(1 - ov * 0.7);
    this.skyUniforms.uNight.value = night;
    // Lichter
    const sunUp = smoothstep(-4, 6, e);
    this.sun.color.copy(sunCol);
    this.sun.intensity = 3.2 * sunUp * (1 - ov * 0.55) + 0.25 * night;
    if (night > 0.5) this.sun.color.setRGB(0.55, 0.62, 0.8);
    this.hemi.color.copy(zen).lerp(C(0.8, 0.85, 0.9), 0.35 * (1 - night));
    this.hemi.groundColor.setRGB(0.32, 0.3, 0.25).multiplyScalar(1 - night * 0.85);
    this.hemi.intensity = lerp(1.25, 0.18, night) * (1 + ov * 0.3);
    this.fogColor = hor.clone();
    this.scene.fog.color.copy(hor);
    this.renderer.toneMappingExposure = lerp(1.0, 1.6, night);
    this.cloudMat.uniforms.uLit.value.copy(C(1, 1, 1).lerp(C(1, 0.72, 0.5), golden).multiplyScalar(lerp(1, 0.06, night)).multiplyScalar(this.cloudCover >= 3 ? 0.78 : 1));
    this.cloudMat.uniforms.uShadow.value.copy(C(0.55, 0.6, 0.68).lerp(C(0.45, 0.35, 0.4), golden).multiplyScalar(lerp(1, 0.04, night)));
    this.updateEnvMap();
  }

  updateEnvMap() {
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(this.envScene, 0.02);
    this.scene.environment = this.envRT.texture;
  }

  setVisibility(m) { this.visibility = m; }

  buildClouds() {
    if (this.clouds) { this.scene.remove(this.clouds); this.clouds.geometry.dispose(); }
    const counts = [0, 70, 170, 320];
    const n = counts[this.cloudCover] ?? 0;
    const rnd = mulberry32(4242 + this.cloudCover);
    const inst = [], shade = [];
    this.clusters = [];
    const base = this.cloudCover >= 3 ? 1100 : 1600;
    for (let c = 0; c < n; c++) {
      const cx = (rnd() - 0.5) * 64000, cz = (rnd() - 0.5) * 64000, cy = base + rnd() * 500;
      const rx = 350 + rnd() * 650 * (this.cloudCover >= 3 ? 1.6 : 1), ry = 130 + rnd() * 200;
      this.clusters.push({ x: cx, y: cy + ry * 0.4, z: cz, r: rx * 0.9, ry });
      const puffs = 10 + Math.floor(rnd() * 12);
      for (let p = 0; p < puffs; p++) {
        const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd());
        const ox = Math.cos(a) * d * rx, oz = Math.sin(a) * d * rx * 0.8;
        const oy = rnd() * ry * (1 - d * 0.5);
        inst.push(cx + ox, cy + oy, cz + oz, 260 + rnd() * 320);
        shade.push(clamp(0.35 + oy / ry * 0.6 + rnd() * 0.1, 0, 1));
      }
    }
    const plane = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index; g.attributes.position = plane.attributes.position; g.attributes.uv = plane.attributes.uv;
    g.setAttribute('aInst', new THREE.InstancedBufferAttribute(new Float32Array(inst.length ? inst : [0, -9999, 0, 0]), 4));
    g.setAttribute('aShade', new THREE.InstancedBufferAttribute(new Float32Array(shade.length ? shade : [0]), 1));
    g.instanceCount = inst.length / 4;
    if (!this.cloudMat) {
      this.cloudMat = new THREE.ShaderMaterial({
        uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, uLit: { value: new THREE.Color(1, 1, 1) }, uShadow: { value: new THREE.Color(0.6, 0.65, 0.7) }, uOpacity: { value: 0.85 }, uOffset: { value: new THREE.Vector3() } }]),
        vertexShader: CLOUD_VS, fragmentShader: CLOUD_FS, transparent: true, depthWrite: false, fog: true,
      });
      this.cloudMat.uniforms.map.value = this.cloudTex;
    }
    this.clouds = new THREE.Mesh(g, this.cloudMat);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 10;
    this.scene.add(this.clouds);
  }

  setClouds(cover) { this.cloudCover = cover; this.buildClouds(); this.setTime(this.hours); }

  windAt(pos, t, out) {
    const spd = this.windKts / KT, dir = this.windDir * DEG;
    const h = Math.max(0, pos.y);
    const f = h < 300 ? clamp(0.4 + 0.6 * Math.log(1 + h / 20) / Math.log(16), 0.4, 1) : 1 + (h - 300) / 8000;
    out.set(-Math.sin(dir) * spd * f, 0, Math.cos(dir) * spd * f);
    if (this.turb > 0) {
      const a = this.turb * (1.2 + spd * 0.25) * (h < 3000 ? 1 : 0.5);
      out.x += a * (Math.sin(t * 0.9 + pos.x * 0.004) * 0.5 + Math.sin(t * 2.3 + pos.z * 0.007) * 0.3 + Math.sin(t * 5.1 + pos.y * 0.01) * 0.2);
      out.z += a * (Math.sin(t * 1.1 + pos.z * 0.005 + 2) * 0.5 + Math.sin(t * 2.9 + pos.x * 0.006) * 0.3 + Math.sin(t * 4.7) * 0.2);
      out.y += a * 0.6 * (Math.sin(t * 1.3 + pos.x * 0.003 + pos.z * 0.002) * 0.5 + Math.sin(t * 3.7 + pos.z * 0.009) * 0.35 + Math.sin(t * 7.3) * 0.15);
    }
    return out;
  }

  update(dt, t, camPos, focus) {
    this.sky.position.copy(camPos);
    this.sky.scale.setScalar(1);
    // Wolken driften mit dem Wind
    const spd = this.windKts / KT, dir = this.windDir * DEG;
    this.windOffset.x += -Math.sin(dir) * spd * dt; this.windOffset.z += Math.cos(dir) * spd * dt;
    if (this.cloudMat) this.cloudMat.uniforms.uOffset.value.copy(this.windOffset);
    // In Wolke?
    let inside = 0;
    if (this.clusters) for (const c of this.clusters) {
      let x = c.x + this.windOffset.x, z = c.z + this.windOffset.z;
      x = ((x + 32000) % 64000 + 64000) % 64000 - 32000; z = ((z + 32000) % 64000 + 64000) % 64000 - 32000;
      const dx = (camPos.x - x) / c.r, dy = (camPos.y - c.y) / (c.ry * 1.3), dz = (camPos.z - z) / c.r;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1) inside = Math.max(inside, 1 - d);
    }
    this.inCloud = lerp(this.inCloud, clamp(inside * 2.5, 0, 1), Math.min(1, dt * 3));
    const fog = this.scene.fog;
    const vis = this.visibility * (this.cloudCover >= 3 ? 0.7 : 1);
    const cloudFar = lerp(vis, 60, this.inCloud);
    fog.far = cloudFar;
    fog.near = lerp(Math.min(vis * 0.08, 4000), 0, this.inCloud);
    fog.color.copy(this.fogColor).lerp(this.cloudMat.uniforms.uShadow.value.clone().lerp(this.cloudMat.uniforms.uLit.value, 0.6), this.inCloud);
    // Schatten folgt dem Fokus
    this.sun.position.copy(focus).addScaledVector(this.sunDir.y > 0 ? this.sunDir : new THREE.Vector3(0.3, 1, 0.2).normalize(), 2000);
    this.sun.target.position.copy(focus);
  }
}
