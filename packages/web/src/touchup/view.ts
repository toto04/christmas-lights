// 3D view of the LEDs for editing: tap to pick, drag the selection in the plane facing the camera, orbit elsewhere.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Coords, Vec3 } from "@xmas/engine/types.ts";
import { pick, strandRange } from "./model.ts";

const TAP_PX = 8;
const GRAB_PX = 28;

const VERT = `
  attribute vec3 color; attribute float size; varying vec3 vColor; uniform float ratio; uniform float focus;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // Farther dots are dimmer, so front and back can be told apart.
    vColor = color * clamp(1.0 - (-mv.z - focus) * 0.45, 0.3, 1.0);
    gl_PointSize = size * ratio;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  varying vec3 vColor;
  void main() {
    if (length(gl_PointCoord - 0.5) > 0.5) discard;
    gl_FragColor = vec4(vColor, 1.0);
  }`;

export interface ViewEvents {
  tap(i: number): void;
  /** True if LED i belongs to the selection, so a drag starting on it moves the selection. */
  isSelected(i: number): boolean;
  dragStart(): void;
  /** Total offset from where the drag started, in tree units. */
  drag(delta: Vec3): void;
  dragEnd(commit: boolean): void;
}

export interface Look {
  suspicious: ReadonlyMap<number, unknown>;
  reviewed: ReadonlySet<number>;
  /** Selected index range, inclusive. */
  selection: [number, number] | null;
}

export class View {
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
  private controls: OrbitControls;
  private coords?: Coords;
  private selection: [number, number] | null = null;
  private dots = new THREE.BufferGeometry();
  private wires = new THREE.BufferGeometry();
  private uniforms = { ratio: { value: 1 }, focus: { value: 4 } };
  private framed = false;

  constructor(private el: HTMLElement, private on: ViewEvents) {
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x05060a);
    this.uniforms.ratio.value = this.renderer.getPixelRatio();
    const canvas = this.renderer.domElement;
    el.prepend(canvas);
    this.camera.up.set(0, 0, 1);
    this.listen(canvas); // before OrbitControls, so that grabbing an LED can switch it off first
    this.controls = new OrbitControls(this.camera, canvas);
    const options = { depthTest: false, depthWrite: false, transparent: true };
    const wires = new THREE.LineSegments(this.wires, new THREE.LineBasicMaterial({ vertexColors: true, ...options }));
    const dots = new THREE.Points(this.dots, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms, ...options }));
    wires.frustumCulled = dots.frustumCulled = false;
    dots.renderOrder = 1;
    this.scene.add(wires, dots);
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.uniforms.focus.value = this.camera.position.distanceTo(this.controls.target);
      this.renderer.render(this.scene, this.camera);
    });
  }

  private resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Redraw after the coords or the selection changed. */
  update(c: Coords, look: Look) {
    this.coords = c;
    this.selection = look.selection;
    const n = c.leds.length;
    const pos = new Float32Array(3 * n), col = new Float32Array(3 * n), size = new Float32Array(n);
    const segs: number[] = [], segCol: number[] = [];
    const [a, b] = look.selection ?? [-1, -2];
    for (const l of c.leds) {
      const i = l.i;
      pos.set([l.x, l.y, l.z], 3 * i);
      let rgb = [0.55, 0.6, 0.65], s = 5;
      if (look.reviewed.has(i)) rgb = [0.3, 0.6, 1];
      if (look.suspicious.has(i)) { rgb = [1, 0.55, 0]; s = 9; }
      if (look.selection && (i === a - 1 || i === b + 1) && strandRange(c.strands, i).strand === strandRange(c.strands, a).strand) {
        rgb = [1, 0.3, 0.9]; s = 9; // the neighbours
      }
      if (i >= a && i <= b) { rgb = [0.2, 1, 0.4]; s = a === b ? 17 : 11; }
      col.set(rgb, 3 * i);
      size[i] = s;
    }
    let lo = 0;
    for (const len of c.strands) {
      for (let i = lo; i < lo + len - 1; i++) {
        const hot = i >= a - 2 && i <= b + 1 && a >= lo && a < lo + len;
        segs.push(...pos.subarray(3 * i, 3 * i + 6));
        const grey = hot ? [0.8, 0.8, 0.85] : [0.13, 0.15, 0.18];
        segCol.push(...grey, ...grey);
      }
      lo += len;
    }
    this.dots.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.dots.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.dots.setAttribute("size", new THREE.BufferAttribute(size, 1));
    this.wires.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
    this.wires.setAttribute("color", new THREE.Float32BufferAttribute(segCol, 3));
    if (!this.framed) { this.framed = true; this.whole(); }
  }

  /** Frame the whole tree. */
  whole() {
    if (!this.coords) return;
    const box = new THREE.Box3();
    for (const l of this.coords.leds) box.expandByPoint(new THREE.Vector3(l.x, l.y, l.z));
    const centre = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const tan = Math.tan((this.camera.fov * Math.PI) / 360);
    const fit = 1.1 * Math.max(size.z / 2 / tan, Math.max(size.x, size.y) / 2 / (tan * this.camera.aspect));
    const dir = this.camera.position.clone().sub(this.controls.target).setZ(0);
    if (dir.lengthSq() < 1e-6) dir.set(1, 1, 0);
    dir.normalize().setZ(0.2).normalize();
    this.controls.target.copy(centre);
    this.camera.position.copy(centre).addScaledVector(dir, fit + Math.max(size.x, size.y) / 2);
    this.controls.update();
  }

  /** Orbit around LED i, seen from outside the tree. */
  face(i: number) {
    const l = this.coords?.leds[i];
    if (!l) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    const flat = Math.hypot(offset.x, offset.y), r = Math.hypot(l.x, l.y);
    if (r > 0.02) offset.set((l.x / r) * flat, (l.y / r) * flat, offset.z);
    this.controls.target.set(l.x, l.y, l.z);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  /** x px, y px, distance from the camera for every LED. */
  private screen(): Float32Array {
    const leds = this.coords?.leds ?? [];
    const out = new Float32Array(3 * leds.length);
    const { clientWidth: w, clientHeight: h } = this.renderer.domElement;
    this.camera.updateMatrixWorld();
    const v = new THREE.Vector3();
    for (const l of leds) {
      const depth = v.set(l.x, l.y, l.z).distanceTo(this.camera.position);
      v.project(this.camera);
      const behind = v.z > 1;
      out.set([behind ? -1e6 : ((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h, depth], 3 * l.i);
    }
    return out;
  }

  private listen(canvas: HTMLCanvasElement) {
    const pointers = new Set<number>();
    let tap: { id: number; x: number; y: number } | null = null;
    let grab: { id: number; x: number; y: number; plane: THREE.Plane; start: THREE.Vector3; moved: boolean } | null = null;
    const ray = new THREE.Raycaster();
    const at = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hit = (x: number, y: number, plane: THREE.Plane) => {
      ray.setFromCamera(new THREE.Vector2((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2), this.camera);
      return ray.ray.intersectPlane(plane, new THREE.Vector3());
    };
    const endDrag = (commit: boolean) => {
      if (grab?.moved) this.on.dragEnd(commit);
      grab = null;
    };

    canvas.addEventListener("pointerdown", (e) => {
      pointers.add(e.pointerId);
      if (pointers.size > 1) { // a pinch: neither a tap nor a drag
        tap = null;
        endDrag(false);
        return;
      }
      this.controls.enabled = true;
      if (e.button !== 0) return;
      const { x, y } = at(e);
      tap = { id: e.pointerId, x, y };
      if (!this.selection || !this.coords) return;
      // The nearest selected LED under the finger, if any.
      const screen = this.screen();
      let best = -1, dist = GRAB_PX;
      for (let i = this.selection[0]; i <= this.selection[1]; i++) {
        const d = Math.hypot(screen[3 * i]! - x, screen[3 * i + 1]! - y);
        if (d <= dist && this.on.isSelected(i)) { best = i; dist = d; }
      }
      if (best < 0) return;
      const l = this.coords.leds[best]!;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), new THREE.Vector3(l.x, l.y, l.z));
      const start = hit(x, y, plane);
      if (!start) return;
      grab = { id: e.pointerId, x, y, plane, start, moved: false };
      this.controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      const { x, y } = at(e);
      if (tap?.id === e.pointerId && Math.hypot(x - tap.x, y - tap.y) > TAP_PX) tap = null;
      if (grab?.id !== e.pointerId) return;
      if (!grab.moved) {
        if (Math.hypot(x - grab.x, y - grab.y) <= TAP_PX) return;
        grab.moved = true;
        this.on.dragStart();
      }
      const p = hit(x, y, grab.plane);
      if (p) this.on.drag(p.sub(grab.start).toArray() as Vec3);
    });
    const up = (e: PointerEvent, cancelled: boolean) => {
      pointers.delete(e.pointerId);
      const tapped = !cancelled && tap?.id === e.pointerId;
      if (tapped) tap = null;
      if (grab?.id === e.pointerId) endDrag(!cancelled);
      if (!pointers.size) { tap = null; this.controls.enabled = true; }
      if (!tapped) return;
      const { x, y } = at(e);
      const i = pick(this.screen(), x, y);
      if (i !== null) this.on.tap(i);
    };
    canvas.addEventListener("pointerup", (e) => up(e, false));
    canvas.addEventListener("pointercancel", (e) => up(e, true));
  }
}
