// What a scene remembers between visits, and named presets of its parameters. Host-agnostic: the server keeps
// one SceneMemory and saves it, the portal's mock mode keeps one that is forgotten with the page.
import type { ParamSpec, ParamValue, ParamValues } from "./types.ts";

export interface Preset {
  id: string;
  sceneId: string;
  name: string;
  params: ParamValues; // every parameter except clips and shared ones, so that a later change of defaults leaves the look alone
}

export interface SavedScene {
  /** Only what differs from the defaults: improving a default reaches everybody who hadn't touched it. */
  params: ParamValues;
  /** The preset these started from. */
  preset?: string;
}

export const PRESET_NAME_MAX = 40;

export function defaults(specs: ParamSpec[]): ParamValues {
  const p: ParamValues = {};
  for (const s of specs) p[s.key] = s.default;
  return p;
}

/** The value if the scene can use it (numbers clamped to their range), else undefined. */
function clean(s: ParamSpec, v: unknown): ParamValue | undefined {
  switch (s.type) {
    case "number": return typeof v === "number" && Number.isFinite(v) ? Math.min(s.max, Math.max(s.min, v)) : undefined;
    case "boolean": return typeof v === "boolean" ? v : undefined;
    case "color": return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined;
    case "select": return s.options.includes(v as string) ? (v as string) : undefined;
    case "clip": return typeof v === "string" ? v : undefined;
  }
}

/** Only the parameters the scene has, only with values it can use: scenes change between versions. */
export function cleanParams(specs: ParamSpec[], values: unknown): ParamValues {
  const out: ParamValues = {};
  if (!values || typeof values !== "object") return out;
  for (const s of specs) {
    const v = Object.hasOwn(values, s.key) ? clean(s, (values as ParamValues)[s.key]) : undefined;
    if (v !== undefined) out[s.key] = v;
  }
  return out;
}

/** Sliders and JSON may disagree in the last digits. */
export function sameValue(s: ParamSpec, a: ParamValue | undefined, b: ParamValue | undefined): boolean {
  if (s.type === "number" && typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= (s.max - s.min) * 1e-6;
  if (s.type === "color" && typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

/** Everything a preset holds, complete. Which clip is on and where the viewer stands aren't part of a look. */
export function lookOf(specs: ParamSpec[], params?: ParamValues): ParamValues {
  const own = specs.filter((s) => s.type !== "clip" && !s.shared);
  return { ...defaults(own), ...cleanParams(own, params) };
}

export function sameLook(specs: ParamSpec[], a?: ParamValues, b?: ParamValues): boolean {
  const x = lookOf(specs, a), y = lookOf(specs, b);
  return specs.every((s) => sameValue(s, x[s.key], y[s.key]));
}

const isPreset = (p: any): p is Preset =>
  !!p && typeof p.id === "string" && typeof p.sceneId === "string" && typeof p.name === "string" && !!p.params && typeof p.params === "object";

export class SceneMemory {
  private scenes = new Map<string, SavedScene>();
  private common: ParamValues = {}; // shared parameters that differ from their default
  private list: Preset[] = [];

  /** Anything unusable in the saved data is dropped; what belongs to scenes this version doesn't have is kept. */
  constructor(private defs: { id: string; params: ParamSpec[] }[], saved: { scenes?: unknown; shared?: unknown; presets?: unknown } = {}) {
    for (const [id, s] of Object.entries((saved.scenes ?? {}) as Record<string, SavedScene>))
      if (s?.params && typeof s.params === "object") this.scenes.set(id, { params: s.params, ...(typeof s.preset === "string" && { preset: s.preset }) });
    if (saved.shared && typeof saved.shared === "object") this.common = { ...(saved.shared as ParamValues) };
    // files from before parameters were shared have them in the scenes
    else for (const d of defs) Object.assign(this.common, cleanParams(d.params.filter((s) => s.shared), this.scenes.get(d.id)?.params));
    if (Array.isArray(saved.presets)) this.list = saved.presets.filter(isPreset);
  }

  private specs(sceneId: string): ParamSpec[] {
    const d = this.defs.find((x) => x.id === sceneId);
    if (!d) throw new Error(`no such scene ${sceneId}`);
    return d.params;
  }

  // ----- the last look of every scene -----

  remember(sceneId: string, params: ParamValues) {
    const specs = this.specs(sceneId), all = cleanParams(specs, params), changed: ParamValues = {};
    for (const s of specs) {
      const v = all[s.key], to = s.shared ? this.common : changed;
      if (v === undefined) continue;
      if (sameValue(s, v, s.default)) delete to[s.key]; else to[s.key] = v;
    }
    this.scenes.set(sceneId, { ...this.scenes.get(sceneId), params: changed });
  }

  /** What to start the scene with, on top of its defaults. */
  recall(sceneId: string): ParamValues {
    const specs = this.specs(sceneId);
    return {
      ...cleanParams(specs.filter((s) => !s.shared), this.scenes.get(sceneId)?.params),
      ...cleanParams(specs.filter((s) => s.shared), this.common),
    };
  }

  /** The preset the scene's parameters started from; null: its defaults. */
  base(sceneId: string): string | null {
    const id = this.scenes.get(sceneId)?.preset;
    return this.list.find((p) => p.id === id && p.sceneId === sceneId)?.id ?? null;
  }

  setBase(sceneId: string, preset: string | null) {
    const { params } = this.scenes.get(sceneId) ?? { params: {} };
    this.scenes.set(sceneId, preset === null ? { params } : { params, preset });
  }

  savedScenes(): Record<string, SavedScene> { return Object.fromEntries(this.scenes); }
  savedShared(): ParamValues { return { ...this.common }; }

  // ----- presets -----

  presets(): Preset[] { return this.list; }

  find(id: string): Preset {
    const p = this.list.find((x) => x.id === id);
    if (!p) throw new Error("that preset no longer exists");
    return p;
  }

  /** The complete parameters of a preset; null: the scene's defaults. */
  look(sceneId: string, preset: string | null): ParamValues {
    return lookOf(this.specs(sceneId), preset === null ? undefined : this.find(preset).params);
  }

  /** A name the scene already has is overwritten: that's how a preset is updated. */
  save(sceneId: string, name: unknown, params: ParamValues): Preset {
    const look = lookOf(this.specs(sceneId), params), n = this.name(name);
    const old = this.named(sceneId, n);
    const p: Preset = { id: old?.id ?? crypto.randomUUID?.() ?? Math.random().toString(36).slice(2), sceneId, name: n, params: look };
    this.list = old ? this.list.map((x) => (x === old ? p : x)) : [...this.list, p];
    return p;
  }

  rename(id: string, name: unknown) {
    const p = this.find(id), n = this.name(name), other = this.named(p.sceneId, n);
    if (other && other.id !== id) throw new Error(`there is already a preset called ${other.name}`);
    this.list = this.list.map((x) => (x === p ? { ...p, name: n } : x));
  }

  remove(id: string) {
    this.find(id);
    this.list = this.list.filter((x) => x.id !== id);
  }

  /** The scene's preset of that name, whatever its capitals. */
  named(sceneId: string, name: string) {
    return this.list.find((p) => p.sceneId === sceneId && p.name.toLowerCase() === name.toLowerCase());
  }

  private name(name: unknown): string {
    const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX).trim() : "";
    if (!n) throw new Error("a preset needs a name");
    if (n.toLowerCase() === "default") throw new Error("Default is the scene's own look, pick another name");
    return n;
  }
}
