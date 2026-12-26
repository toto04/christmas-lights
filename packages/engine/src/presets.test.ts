import { expect, test } from "bun:test";
import { SceneMemory, cleanParams, defaultId, sameLook } from "./presets.ts";
import type { ParamSpec } from "./types.ts";

const specs: ParamSpec[] = [
  { key: "speed", label: "Speed", type: "number", min: 0, max: 2, step: 0.1, default: 1 },
  { key: "on", label: "On", type: "boolean", default: true },
  { key: "tint", label: "Tint", type: "color", default: "#ff0000" },
  { key: "kind", label: "Kind", type: "select", options: ["a", "b"], default: "a" },
  { key: "clip", label: "Clip", type: "clip", default: "" },
];
const defs = [{ id: "one", params: specs }, { id: "two", params: specs.slice(0, 1) }];

test("only usable values get through", () => {
  expect(cleanParams(specs, { speed: 9, on: "yes", tint: "red", kind: "c", clip: "x", gone: 1 })).toEqual({ speed: 2, clip: "x" });
  expect(cleanParams(specs, { speed: NaN, on: false, tint: "#00FF00", kind: "b" })).toEqual({ on: false, tint: "#00FF00", kind: "b" });
  expect(cleanParams(specs, null)).toEqual({});
});

test("a scene remembers what was changed, and follows the defaults for the rest", () => {
  const m = new SceneMemory(defs);
  m.remember("one", { speed: 0.5, on: true, tint: "#FF0000", kind: "a", clip: "c1" });
  m.remember("two", { speed: 2 });
  expect(m.savedScenes()).toEqual({ one: { params: { speed: 0.5, clip: "c1" } }, two: { params: { speed: 2 } } });
  const later = new SceneMemory(defs, JSON.parse(JSON.stringify({ scenes: m.savedScenes() })));
  expect(later.recall("one")).toEqual({ speed: 0.5, clip: "c1" });
  expect(later.recall("two")).toEqual({ speed: 2 });
  expect(() => later.recall("nope")).toThrow("no such scene");
});

test("presets: save, update by name, rename, delete", () => {
  const m = new SceneMemory(defs);
  const p = m.save("one", "  Slow   red ", { speed: 0.2, clip: "c1" });
  expect(p).toMatchObject({ sceneId: "one", name: "Slow red", params: { speed: 0.2, on: true, tint: "#ff0000", kind: "a" } });
  expect("clip" in p.params).toBe(false); // which clip is on isn't part of the look
  m.setBase("one", p.id);
  m.remember("one", { speed: 0.3 });
  expect(m.base("one")).toBe(p.id); // survives further changes
  expect(sameLook(specs, { speed: 0.3 }, p.params)).toBe(false);
  expect(m.save("one", "slow RED", { speed: 0.3 }).id).toBe(p.id);
  expect(m.presets()).toHaveLength(1);
  expect(m.look("one", p.id).speed).toBe(0.3);
  expect(m.look("one", null)).toEqual({ speed: 1, on: true, tint: "#ff0000", kind: "a" });

  const q = m.save("one", "Other", {});
  m.save("two", "Other", {}); // another scene's names are its own
  expect(() => m.rename(q.id, "Slow Red")).toThrow("already");
  m.rename(q.id, "OTHER");
  expect(m.find(q.id).name).toBe("OTHER");
  expect(() => m.save("one", " ", {})).toThrow("name");
  expect(() => m.save("one", "default", {})).toThrow("another name");
  m.remove(p.id);
  expect(m.base("one")).toBeNull();
  expect(() => m.look("one", p.id)).toThrow("no longer");
});

test("built-in presets: listed first, can be applied but not changed, never saved; an older one of yours keeps its name", () => {
  const d = [{ id: "one", params: specs, presets: { "Slow & red": { speed: 0.2 }, Fast: { speed: 2 } } }];
  const m = new SceneMemory(d);
  const own = m.save("one", "Mine", { speed: 1.5 });
  expect(m.presets().map((p) => p.name)).toEqual(["Slow & red", "Fast", "Mine"]);
  expect(m.savedPresets()).toEqual([own]);
  const slow = m.named("one", "slow & RED")!;
  expect(slow.id).toBe("builtin/one/slow-red"); // stable: it is what state.json remembers
  expect(m.look("one", slow.id)).toEqual({ speed: 0.2, on: true, tint: "#ff0000", kind: "a" });
  m.setBase("one", slow.id);
  expect(m.base("one")).toBe(slow.id);
  expect(() => m.save("one", "fast", {})).toThrow("built-in");
  expect(() => m.rename(own.id, "Fast")).toThrow("already");
  expect(() => m.rename(slow.id, "Slower")).toThrow("can't be changed");
  expect(() => m.remove(slow.id)).toThrow("can't be changed");

  const older = new SceneMemory(d, { presets: [{ id: "x", sceneId: "one", name: "fast", params: { speed: 1.9 } }] });
  expect(older.presets().map((p) => p.name)).toEqual(["Slow & red", "fast"]);
  expect(older.look("one", older.named("one", "Fast")!.id).speed).toBe(1.9);
  older.save("one", "Fast", { speed: 1.8 }); // still yours to update
  expect(older.savedPresets()).toHaveLength(1);
});

test("float noise isn't a change", () => {
  expect(sameLook(specs, { speed: 0.1 + 0.2 }, { speed: 0.3 })).toBe(true);
});

test("broken saved data doesn't stop the show, unknown scenes' presets are kept", () => {
  const future = { id: "p", sceneId: "future", name: "F", params: { x: 1 } };
  const m = new SceneMemory(defs, { scenes: { one: null, two: { params: { speed: "fast" } }, x: 3 }, presets: [null, 4, { id: "q" }, future] });
  expect(m.recall("one")).toEqual({});
  expect(m.recall("two")).toEqual({});
  expect(m.presets()).toEqual([future]);
  expect(new SceneMemory(defs, { presets: "what" }).presets()).toEqual([]);
});

test("where the viewer is: shared by the scenes that have it, outside presets and defaults", () => {
  const az: ParamSpec = { key: "az", label: "From", type: "number", min: 0, max: 360, default: 45, shared: true };
  const d = [{ id: "one", params: [...specs, az] }, { id: "two", params: [az] }, { id: "three", params: specs }];
  const m = new SceneMemory(d);
  m.remember("one", { speed: 0.5, az: 200 });
  expect(m.recall("two")).toEqual({ az: 200 });
  expect(m.recall("three")).toEqual({});
  expect([m.savedScenes().one, m.savedShared()]).toEqual([{ params: { speed: 0.5 } }, { az: 200 }]);
  expect("az" in m.save("one", "P", { speed: 0.5, az: 10 }).params).toBe(false);
  expect("az" in m.look("one", null)).toBe(false);
  expect(sameLook(d[0]!.params, { az: 1 }, { az: 2 })).toBe(true);
  expect(new SceneMemory(d, { scenes: m.savedScenes(), shared: m.savedShared() }).recall("two")).toEqual({ az: 200 });
  m.remember("two", { az: 45 });
  expect(m.recall("one")).toEqual({ speed: 0.5 });
  // saved before it was shared
  expect(new SceneMemory(d, { scenes: { one: { params: { az: 120, speed: 2 } } } }).recall("two")).toEqual({ az: 120 });
});

test("favourites: presets of any kind and scenes' defaults, scene by scene; they survive renaming and go with the preset", () => {
  const d = [{ id: "one", params: specs, presets: { Fast: { speed: 2 } } }, { id: "two", params: specs }];
  const m = new SceneMemory(d);
  const own = m.save("two", "Mine", { speed: 1.5 });
  expect(m.favourites()).toEqual([]);
  for (const id of [own.id, defaultId("two"), "builtin/one/fast"]) m.setFavourite(id, true);
  const names = (x = m) => x.favourites().map((p) => `${p.sceneId}/${p.name}`);
  m.rename(own.id, "Ours");
  expect(names()).toEqual(["one/Fast", "two/Default", "two/Ours"]);
  expect(() => m.setFavourite("nope", true)).toThrow("no longer");
  expect(m.target(defaultId("two"))).toEqual({ sceneId: "two", preset: null });
  expect(m.target(own.id)).toEqual({ sceneId: "two", preset: own.id });
  const later = new SceneMemory(d, { presets: m.savedPresets(), favourites: [...m.savedFavourites(), "builtin/future/x", 3] });
  expect(names(later)).toEqual(names());
  expect(later.savedFavourites()).toContain("builtin/future/x");
  m.setFavourite("builtin/one/fast", false);
  m.remove(own.id);
  expect(m.savedFavourites()).toEqual([defaultId("two")]);
  // from before there were favourites
  expect(names(new SceneMemory(d, { presets: [own] }))).toEqual(["two/Mine"]);
});
