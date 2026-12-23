// 3D preview of the tree: one glowing point per LED, coloured by the latest binary frame, and the light it throws on the floor.
// The camera turns around the tree, stands where the picture of a projected scene is meant to be seen from, or is the user's.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { View } from "@xmas/engine/scenes/projection.ts";
import type { Coords } from "@xmas/engine/types.ts";
import { el, icon } from "./dom.ts";

const VERT = `
  attribute vec3 color; varying vec3 vColor; uniform float size;
  void main() {
    vColor = color;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * projectionMatrix[1][1] / -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float core = smoothstep(0.30, 0.14, d), halo = pow(1.0 - d, 3.0) * 0.32;
    float top = max(vColor.r, max(vColor.g, vColor.b));
    // the bulb itself is nearly white when bright, its halo has the colour
    gl_FragColor = vec4(mix(vColor, vec3(top), 0.18 * top) * core + vColor * vColor * halo, 1.0);
  }`;
const FLOOR_VERT = `varying vec2 p; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FLOOR_FRAG = `
  varying vec2 p; uniform vec3 color; uniform float radius;
  void main() { float r = min(1.0, length(p) / radius); gl_FragColor = vec4(color * pow(1.0 - r, 2.0), 1.0); }`;

const DIST = 4.6; // from the tree when turning around it
const DEG = Math.PI / 180;
type Mode = "turn" | "viewer" | "free";

export class Preview {
  private renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "low-power" });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.05, 100);
  private controls: OrbitControls;
  private points?: THREE.Points;
  private colors?: Float32Array;
  private pos = new Float32Array(0);
  private low: number[] = []; // LEDs near the floor
  private centre = new THREE.Vector3(0, 0, 1);
  private mode: Mode = matchMedia("(prefers-reduced-motion: reduce)").matches ? "free" : "turn";
  private before: Mode = this.mode; // a projected scene took the camera
  private settle = 0; // seconds left of the move back to the usual height and distance
  private view: View | null = null;
  private resized = true;
  private fov = 45;
  private last = performance.now();
  private turnButton = el("button", { type: "button", onclick: () => this.set(this.mode === "turn" ? "free" : "turn") }, icon("turn"), "Turn");
  private viewButton = el("button", { type: "button", title: "See the tree from the spot its picture is made for", onclick: () => this.set("viewer") }, icon("eye"), "Viewer's spot");
  private material = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms: { size: { value: 5 } },
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
  });
  private floor = new THREE.Mesh(new THREE.CircleGeometry(2.4, 48), new THREE.ShaderMaterial({
    vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG, uniforms: { color: { value: new THREE.Color(0) }, radius: { value: 2.4 } },
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
  }));

  constructor(private box: HTMLElement) {
    this.camera.up.set(0, 0, 1); // tree z is up
    this.camera.position.set(3.2, 3.2, 1.9);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x050908);
    box.append(this.renderer.domElement, this.buttons);
    this.scene.add(this.floor);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.autoRotateSpeed = 0.8;
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.minDistance = 1;
    this.controls.maxDistance = 20;
    this.controls.addEventListener("start", () => this.set("free"));
    new ResizeObserver(() => (this.resized = true)).observe(box);
    this.set(this.mode);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  private buttons = el("div", { id: "cams" }, this.viewButton, this.turnButton);

  private set(m: Mode) {
    if (m === "turn" && this.mode !== "turn") this.settle = 1.5;
    this.mode = m;
    this.controls.autoRotate = m === "turn";
    this.turnButton.setAttribute("aria-pressed", String(m === "turn"));
    this.viewButton.setAttribute("aria-pressed", String(m === "viewer"));
    this.viewButton.hidden = !this.view;
  }

  /** Where a projected scene is watched from; null for the others. Coming to such a scene takes the camera there. */
  setView(v: View | null) {
    const had = this.view;
    this.view = v;
    if (v && !had) { this.before = this.mode; this.set("viewer"); }
    else if (!v && had) this.set(this.mode === "viewer" ? this.before : this.mode);
  }

  /** Vertical field of view that just holds the tree from the given distance and height, from every side. */
  private fit(dist: number, el: number): number {
    const c = this.centre, s = Math.sin(el), k = Math.cos(el);
    let tall = 0.1, wide = 0.1;
    for (let i = 0; i < this.pos.length; i += 3) {
      const r = Math.hypot(this.pos[i]! - c.x, this.pos[i + 1]! - c.y), z = this.pos[i + 2]! - c.z;
      wide = Math.max(wide, r / dist);
      for (const f of [r, -r]) tall = Math.max(tall, Math.abs(z * k - f * s) / Math.max(0.3, dist - f * k - z * s));
    }
    return Math.min(100, 2 * Math.atan(1.06 * Math.max(tall, wide / this.camera.aspect)) / DEG);
  }

  private frame() {
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (this.resized) this.resize();
    const a = 1 - Math.exp(-dt / 0.18), v = this.mode === "viewer" ? this.view : null;
    if (v || this.settle > 0) {
      const o = this.camera.position.clone().sub(this.centre), d = o.length();
      let az = Math.atan2(o.y, o.x), el = Math.asin(Math.max(-1, Math.min(1, o.z / d)));
      if (v) az += Math.atan2(Math.sin(v.az * DEG - az), Math.cos(v.az * DEG - az)) * a; // the short way round
      const elTo = v ? v.el * DEG : 10 * DEG, dTo = v ? v.dist : DIST, d2 = d + (dTo - d) * a;
      el += (elTo - el) * a;
      this.camera.position.set(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)).multiplyScalar(d2).add(this.centre);
      this.fov = this.fit(dTo, elTo);
      if (!v) this.settle -= dt;
    }
    if (Math.abs(this.camera.fov - this.fov) > 0.01) { this.camera.fov += (this.fov - this.camera.fov) * a; this.camera.updateProjectionMatrix(); }
    this.controls.update(dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Done right before drawing: a resized canvas is blank until then, which would flicker while the sheet is dragged. */
  private resize() {
    this.resized = false;
    const w = this.box.clientWidth || 1, h = this.box.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.refit();
    this.material.uniforms.size!.value = 0.085 * h * this.renderer.getPixelRatio();
  }

  private refit() {
    const v = this.mode === "viewer" ? this.view : null;
    this.camera.fov = this.fov = v ? this.fit(v.dist, v.el * DEG) : this.fit(DIST, 10 * DEG);
    this.camera.updateProjectionMatrix();
  }

  setCoords(c: Coords) {
    if (this.points) { this.scene.remove(this.points); this.points.geometry.dispose(); }
    const n = c.leds.length;
    const pos = (this.pos = new Float32Array(n * 3));
    let lo = Infinity, hi = -Infinity, x = 0, y = 0;
    for (const l of c.leds) { pos.set([l.x, l.y, l.z], l.i * 3); lo = Math.min(lo, l.z); hi = Math.max(hi, l.z); x += l.x / n; y += l.y / n; }
    this.low = c.leds.filter((l) => l.z < lo + 0.3 * (hi - lo)).map((l) => l.i);
    this.colors = new Float32Array(n * 3).fill(0.04); // faint grey so the shape shows when dark
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(this.colors, 3));
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    // the same centre as Projection, so that the viewer's spot is the real one
    const to = new THREE.Vector3(x, y, (lo + hi) / 2);
    this.camera.position.add(to).sub(this.centre);
    this.centre.copy(to);
    this.controls.target.copy(to);
    this.floor.position.set(x, y, lo - 0.08);
    this.resized = true;
  }

  /** rgb: linear PWM bytes, length 3 * led_count. */
  setFrame(rgb: Uint8Array) {
    const col = this.colors;
    if (!col || !this.points) return;
    const n = Math.min(col.length, rgb.length);
    for (let k = 0; k < n; k++) col[k] = Math.max(0.04, Math.pow(rgb[k]! / 255, 0.8 / 2.2)); // dim LEDs a little brighter than life
    (this.points.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    const f = this.floor.material.uniforms.color!.value as THREE.Color, sum = [0, 0, 0];
    for (const i of this.low) for (let c = 0; c < 3; c++) sum[c]! += (rgb[3 * i + c] ?? 0) / 255 / this.low.length;
    const to = sum.map((v) => 0.3 * Math.pow(v, 0.5));
    f.setRGB(f.r + (to[0]! - f.r) * 0.2, f.g + (to[1]! - f.g) * 0.2, f.b + (to[2]! - f.b) * 0.2, THREE.LinearSRGBColorSpace);
  }
}
