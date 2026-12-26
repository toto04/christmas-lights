// What a scene remembers between visits, and named presets of its parameters. Host-agnostic: the server keeps
// one SceneMemory and saves it, the portal's mock mode keeps one that is forgotten with the page.
import type { ParamSpec, ParamValue, ParamValues } from "./types.ts";

export interface Preset {
  id: string;
  sceneId: string;
  name: string;
  params: ParamValues; // every parameter except clips and shared ones, so that a later change of defaults leaves the look alone
  builtin?: true; // comes with the scene: can't be changed, and isn't saved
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

/** What a scene's defaults are called where presets are listed by id: they can be a favourite too. */
export const defaultId = (sceneId: string) => `default/${sceneId}`;

const same = (p: Preset, sceneId: string, name: string) => p.sceneId === sceneId && p.name.toLowerCase() === name.toLowerCase();

const isPreset = (p: any): p is Preset =>
  !!p && typeof p.id === "string" && typeof p.sceneId === "string" && typeof p.name === "string" && !!p.params && typeof p.params === "object";

export class SceneMemory {
  private scenes = new Map<string, SavedScene>();
  private common: ParamValues = {}; // shared parameters that differ from their default
  private list: Preset[] = [];
  private builtin: Preset[];
  private favs: Set<string>;

  /** Anything unusable in the saved data is dropped; what belongs to scenes this version doesn't have is kept. */
  constructor(private defs: { id: string; params: ParamSpec[]; presets?: Record<string, ParamValues> }[], saved: { scenes?: unknown; shared?: unknown; presets?: unknown; favourites?: unknown } = {}) {
    this.builtin = defs.flatMap((d) => Object.entries(d.presets ?? {}).map(([name, params]): Preset => ({
      id: `builtin/${d.id}/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, sceneId: d.id, name, params: lookOf(d.params, params), builtin: true,
    })));
    for (const [id, s] of Object.entries((saved.scenes ?? {}) as Record<string, SavedScene>))
      if (s?.params && typeof s.params === "object") this.scenes.set(id, { params: s.params, ...(typeof s.preset === "string" && { preset: s.preset }) });
    if (saved.shared && typeof saved.shared === "object") this.common = { ...(saved.shared as ParamValues) };
    // files from before parameters were shared have them in the scenes
    else for (const d of defs) Object.assign(this.common, cleanParams(d.params.filter((s) => s.shared), this.scenes.get(d.id)?.params));
    if (Array.isArray(saved.presets)) this.list = saved.presets.filter(isPreset);
    // files from before there were favourites: start with the presets somebody cared to save
    this.favs = new Set(Array.isArray(saved.favourites) ? saved.favourites.filter((x) => typeof x === "string") : this.list.map((p) => p.id));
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
    return this.presets().find((p) => p.id === id && p.sceneId === sceneId)?.id ?? null;
  }

  setBase(sceneId: string, preset: string | null) {
    const { params } = this.scenes.get(sceneId) ?? { params: {} };
    this.scenes.set(sceneId, preset === null ? { params } : { params, preset });
  }

  savedScenes(): Record<string, SavedScene> { return Object.fromEntries(this.scenes); }
  savedShared(): ParamValues { return { ...this.common }; }

  // ----- presets -----

  /** The ones the scenes come with, then the saved ones. A saved one hides a built-in one of the same name: it may be older. */
  presets(): Preset[] {
    return [...this.builtin.filter((b) => !this.list.some((p) => same(p, b.sceneId, b.name))), ...this.list];
  }

  /** What to keep in a file. */
  savedPresets(): Preset[] { return this.list; }

  find(id: string): Preset {
    const p = this.presets().find((x) => x.id === id);
    if (!p) throw new Error("that preset no longer exists");
    return p;
  }

  /** The complete parameters of a preset; null: the scene's defaults. */
  look(sceneId: string, preset: string | null): ParamValues {
    return lookOf(this.specs(sceneId), preset === null ? undefined : this.find(preset).params);
  }

  /** The favourites in the order they are listed: scene by scene, its defaults first. */
  favourites(): Pick<Preset, "id" | "sceneId" | "name">[] {
    const all = this.presets();
    return this.defs.flatMap((d) => [{ id: defaultId(d.id), sceneId: d.id, name: "Default" }, ...all.filter((p) => p.sceneId === d.id)])
      .filter((p) => this.favs.has(p.id)).map(({ id, sceneId, name }) => ({ id, sceneId, name }));
  }

  setFavourite(id: string, on: boolean) {
    this.target(id);
    if (on) this.favs.add(id); else this.favs.delete(id);
  }

  /** What to keep in a file: also the ones this version doesn't have. */
  savedFavourites(): string[] { return [...this.favs]; }

  /** The scene of a preset or of defaultId(), and the preset; null: the defaults. */
  target(id: string): { sceneId: string; preset: string | null } {
    const d = this.defs.find((x) => defaultId(x.id) === id);
    return d ? { sceneId: d.id, preset: null } : { sceneId: this.find(id).sceneId, preset: id };
  }

  /** A name the scene already has is overwritten: that's how a preset is updated. */
  save(sceneId: string, name: unknown, params: ParamValues): Preset {
    const look = lookOf(this.specs(sceneId), params), n = this.name(name), old = this.named(sceneId, n);
    if (old?.builtin) throw new Error(`${old.name} is a built-in preset, pick another name`);
    const p: Preset = { id: old?.id ?? crypto.randomUUID?.() ?? Math.random().toString(36).slice(2), sceneId, name: n, params: look };
    this.list = old ? this.list.map((x) => (x === old ? p : x)) : [...this.list, p];
    return p;
  }

  rename(id: string, name: unknown) {
    const p = this.own(id), n = this.name(name), other = this.named(p.sceneId, n);
    if (other && other.id !== id) throw new Error(`there is already a preset called ${other.name}`);
    this.list = this.list.map((x) => (x === p ? { ...p, name: n } : x));
  }

  remove(id: string) {
    this.own(id);
    this.list = this.list.filter((x) => x.id !== id);
    this.favs.delete(id);
  }

  /** The scene's preset of that name, whatever its capitals. */
  named(sceneId: string, name: string) {
    return this.presets().find((p) => same(p, sceneId, name));
  }

  private own(id: string): Preset {
    const p = this.find(id);
    if (p.builtin) throw new Error(`${p.name} is a built-in preset, it can't be changed`);
    return p;
  }

  private name(name: unknown): string {
    const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX).trim() : "";
    if (!n) throw new Error("a preset needs a name");
    if (n.toLowerCase() === "default") throw new Error("Default is the scene's own look, pick another name");
    return n;
  }
}
