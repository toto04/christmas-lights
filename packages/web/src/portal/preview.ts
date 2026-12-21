// 3D point-cloud preview of the tree. One point per LED, coloured by the latest binary frame.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Coords } from "@xmas/engine/types.ts";

const VERT = `
  attribute vec3 color; varying vec3 vColor; uniform float size;
  void main() {
    vColor = color;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float a = smoothstep(1.0, 0.2, d);
    gl_FragColor = vec4(vColor * a, 1.0);
  }`;

export class Preview {
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
  private controls: OrbitControls;
  private points?: THREE.Points;
  private colors?: Float32Array;
  private material = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms: { size: { value: 5 } },
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
  });

  constructor(private el: HTMLElement) {
    this.camera.up.set(0, 0, 1); // tree z is up
    this.camera.position.set(3.2, 3.2, 1.6);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x05060a);
    el.appendChild(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0.8);
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.8;
    this.controls.enableDamping = true;
    this.renderer.domElement.addEventListener("pointerdown", () => (this.controls.autoRotate = false));
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  private resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    // Portrait phones: widen the vertical fov so the full width of the tree still fits.
    this.camera.fov = Math.max(45, (2 * Math.atan(0.3 / this.camera.aspect) * 180) / Math.PI);
    this.camera.updateProjectionMatrix();
    this.material.uniforms.size.value = 5 * this.renderer.getPixelRatio();
  }

  setCoords(c: Coords) {
    if (this.points) { this.scene.remove(this.points); this.points.geometry.dispose(); }
    const n = c.leds.length;
    const pos = new Float32Array(n * 3);
    let zmax = 0;
    for (const l of c.leds) { pos.set([l.x, l.y, l.z], l.i * 3); zmax = Math.max(zmax, l.z); }
    this.colors = new Float32Array(n * 3).fill(0.04); // faint grey so the shape shows when dark
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(this.colors, 3));
    g.computeBoundingSphere();
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    this.controls.target.set(0, 0, zmax / 2);
  }

  /** rgb: linear PWM bytes, length 3 * led_count. */
  setFrame(rgb: Uint8Array) {
    const col = this.colors;
    if (!col || !this.points) return;
    const n = Math.min(col.length, rgb.length);
    for (let k = 0; k < n; k++) {
      const s = Math.pow(rgb[k] / 255, 1 / 2.2);
      col[k] = Math.max(0.04, Math.pow(s, 0.8)); // boost dim LEDs a little
    }
    (this.points.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
  }
}
