// The presets every scene comes with: name → what differs from its defaults. They show up in the portal and in Home Assistant
// next to the saved ones. looks.test.ts checks that they only use parameters
// that exist, in range.
//
// Colour advice for WS2812B: warm means red leads. Green close to red reads as lemon, then olive; whites need little blue.
import type { ParamValues } from "../types.ts";

/** For the auto show: which scenes to leave out so that only these play. Ids must exist; the test checks. */
const POOL = [
  "fire", "snowfall", "thunderstorm", "golden-storm", "fireworks", "liquid", "living-patterns",
  "rainbow-sweep", "rotating-plane", "candy-cane", "sphere-bursts", "twinkle", "aurora",
];
const only = (...ids: string[]): ParamValues => Object.fromEntries(POOL.filter((id) => !ids.includes(id)).map((id) => [`play-${id}`, false]));

export const looks: Record<string, Record<string, ParamValues>> = {
  "auto-show": {
    "Cosy evening": { ...only("fire", "golden-storm", "snowfall", "twinkle", "candy-cane"), scene_time: 180, fade_time: 10, variation: 0.4 },
    "Simulations": { ...only("fire", "snowfall", "thunderstorm", "golden-storm", "fireworks", "liquid", "living-patterns"), scene_time: 120, fade_time: 6 },
    "Colour party": { ...only("fireworks", "rainbow-sweep", "rotating-plane", "candy-cane", "sphere-bursts", "aurora"), scene_time: 40, fade_time: 2, variation: 1 },
    "Quick tour": { order: "in order", scene_time: 20, fade_time: 2, variation: 0 },
  },

  fire: {
    "Fireplace": { inflow_speed: 1, buoyancy: 0.2, turbulence: 0.3, embers: 1.5, exposure_bias: 1.2 },
    "Bonfire": { inflow_speed: 2, buoyancy: 0.7, turbulence: 1, burner_radius: 1, cooling: 1.7, embers: 0.8, flicker: 1.8, reach: 0.45, salt: "calcium", salt_amount: 0.55 },
    "Fire tornado": { swirl: 3, buoyancy: 1, inflow_speed: 2, turbulence: 0.2, burner_radius: 0.6, reach: 0.55, cooling: 0.7 },
    "Gas burner": { phi: 1.1, inflow_speed: 2, buoyancy: 2, turbulence: 0.2, exposure_bias: 4, reach: 0.2, flicker: 0.3 },
    "Witches' cauldron": { salt: "boron", salt_amount: 0.95, turbulence: 0.7, buoyancy: 0.5, flicker: 1.6 },
    "Ghost flame": { salt: "copper", salt_amount: 0.92, turbulence: 0.9, buoyancy: 0.5, cooling: 1.8, exposure_bias: 0.5 },
    "Violet fire": { salt: "potassium", salt_amount: 0.85, buoyancy: 0.4, turbulence: 0.8, cooling: 1.5, exposure_bias: 0.6, reach: 0.45 },
  },

  snowfall: {
    "Silent night": { snowfall: 0.6, wind: 0.1, fall_speed: 0.45, gusts: 0.3, thaw: false, sparkle: 1.8, tree_color: "#0a1c55", avalanches: 0.3 },
    "Blizzard": { snowfall: 2.5, wind: 2, gusts: 2, fall_speed: 1.8, flake_glow: 2, cover: 0.4, sparkle: 0.3, tree_color: "#12304a" },
    "Golden snow": { snow_color: "#ffbe66", flake_color: "#ffd488", tree_color: "#5c1a05", thaw_color: "#ff5414" },
    "Cherry blossom": { snow_color: "#ff86b4", flake_color: "#ffc4da", tree_color: "#2c5a14", thaw_color: "#ff4c78", fall_speed: 0.5, wind: 1, avalanches: 0, snow_glow: 0.8 },
    "Avalanche season": { snowfall: 2, avalanches: 5, cycle_time: 60, wind: 0.4, flake_glow: 1.6, cover: 0.8, tree_color: "#7a0a10" },
  },

  thunderstorm: {
    "Distant storm": { strike_rate: 3, intensity: 0.6, sheet: 3, rain: 0.2, bolt_glow: 0.12, cloud_speed: 0.5 },
    "Monsoon": { rain: 2, rain_length: 0.75, rain_speed: 1.8, cloud_color: "#1c6c80", rain_color: "#8adcf0", after_color: "#2c78ff", strike_rate: 6, calm: 0.4 },
    "Lightning frenzy": { strike_rate: 30, branching: 2, restrikes: 2, calm: 0, rain: 0, cloud_glow: 0.45, bolt_width: 2 },
    "Volcano": { cloud_color: "#a01c08", bolt_color: "#ffb478", after_color: "#ff2606", rain_color: "#ff5a14", sheet_color: "#ff4818", white_heat: 0.3, rain_speed: 0.5, cloud_variety: 0.3 },
    "Alien sky": { cloud_color: "#167a34", bolt_color: "#c0ff70", after_color: "#10ff70", rain_color: "#3cb468", sheet_color: "#90ff60", white_heat: 0.2, cloud_size: 1.8 },
    "Neon night": { cloud_color: "#3c1078", bolt_color: "#ff64d2", after_color: "#ff1084", rain_color: "#28b4ff", sheet_color: "#ff50e0", white_heat: 0.15, afterglow: 2 },
  },

  "golden-storm": {
    "Candlelight": { strike_rate: 3, intensity: 0.7, bolt_glow: 0.12, rain: 0.4, sheet: 2, cloud_speed: 0.4, cloud_size: 1.7, afterglow: 2.2, white_heat: 0 },
    "Golden rain": { strike_rate: 0, rain: 2, rain_length: 0.9, rain_speed: 0.45, cloud_glow: 0.35, sheet: 0.3, rain_color: "#ffb450", calm: 0 },
    "Amber fury": { strike_rate: 26, branching: 1.9, restrikes: 1.7, calm: 0.2, intensity: 1.7, cloud_speed: 2, bolt_width: 1.8 },
    "Rose gold": { cloud_color: "#b83e58", bolt_color: "#ffc8a8", after_color: "#ff3058", rain_color: "#ff9478", sheet_color: "#ff7c68", cloud_variety: 0.5 },
    "Champagne": { cloud_color: "#d49a58", cloud_variety: 0.2, bolt_color: "#ffe4b8", after_color: "#ffb054", rain_color: "#ffdca0", sheet_color: "#ffd898", white_heat: 0.5, rain: 1.5, rain_speed: 0.4 },
  },

  fireworks: {
    "New Year's Eve": { rate: 2.2, finale_every: 30, sparks: 1.5, burst_size: 0.75 },
    "Golden willows": { kind: "willow", colors: "gold", trail: 0.35, spark_life: 1.2, rate: 0.45, burst_size: 0.8 },
    "Christmas crackers": { colors: "red & green", kind: "double", rate: 1.1 },
    "Popcorn": { kind: "crackle", colors: "gold", burst_size: 0.35, rate: 3, rocket_speed: 2.5, finale: false, gravity: 1.6 },
    "Ice rings": { kind: "ring", colors: "ice", gravity: 0.15, burst_size: 1, trail: 0.4, spark_life: 1.5 },
    "Slow motion": { colors: "pink", rocket_speed: 0.4, spark_life: 2.5, gravity: 0.1, trail: 0.9, rate: 0.35, finale: false },
  },

  liquid: {
    "Lava": { deep_color: "#c41400", surface_color: "#ff9418", foam_color: "#ffc040", viscosity: 0.85, slosh: 0.8, glass_color: "#1c0300", caustics: 1.6 },
    "Mulled wine": { deep_color: "#7c0024", surface_color: "#ff2c58", foam_color: "#ffa890", viscosity: 0.25, motion: "whirl", swirl: 0.5 },
    "Stormy sea": { deep_color: "#043a78", surface_color: "#38b8d8", slosh: 2, foam: 2, viscosity: 0, motion: "sway", drain: false, fill: 0.7 },
    "Honey": { deep_color: "#c85a00", surface_color: "#ffb42c", foam_color: "#ffe0a0", viscosity: 1, slosh: 0.5, foam: 0.3, caustics: 0.3, wet: 4 },
    "Slime": { deep_color: "#067a10", surface_color: "#a4ff20", foam_color: "#e0ff80", viscosity: 0.7, wet: 3, gravity: 2, glass_color: "#080010" },
    "Pink lemonade": { deep_color: "#ff1c78", surface_color: "#ffc85a", foam: 1.8, viscosity: 0.05, brightness: 1.3 },
  },

  "living-patterns": {
    "Coral garden": { regime: "coral", palette: "reef", speed: 0.8, scale: 1.3 },
    "Leopard": { regime: "spots", palette: "gold", scale: 1.6, swirl: 0.15, restless: 0.5, edges: 0.4 },
    "Christmas baubles": { regime: "spots", palette: "christmas", scale: 1.2, rise: -0.05, drops: 2 },
    "Lava lamp": { regime: "worms", palette: "magma", scale: 1.7, speed: 0.5, rise: 0.12, twist: 0, swirl: 0.02 },
    "Deep sea": { regime: "worms", palette: "biolume", restless: 2, speed: 1.4, edges: 2, scale: 0.8 },
    "Frosted window": { regime: "coral", palette: "frost", speed: 0.4, scale: 0.8, swirl: 0, rise: 0 },
  },

  "rainbow-sweep": {
    "Liquid gold": { wheel: "gold", waves: 1, speed: 0.12, repeats: 0.7, wave_speed: 0.25 },
    "Sunset": { wheel: "sunset", speed: 0.05, repeats: 0.3, waves: 0.3 },
    "Helter-skelter": { twist: 2, repeats: 0.8, bands: 1, speed: 0.4 },
    "Christmas ribbons": { wheel: "christmas", twist: 1, repeats: 0.45, bands: 0.5, speed: 0.15 },
    "Glacier": { wheel: "ice", waves: 1, repeats: 0.4, speed: 0.08, wave_speed: 0.15, brightness: 0.6 },
    "Candyfloss": { wheel: "candy", waves: 0.6, repeats: 0.8, speed: 0.15, saturation: 1 },
    "Warp speed": { speed: 1.8, repeats: 2.5, bands: 0.8 },
  },

  "rotating-plane": {
    "DNA": { twist: 3.5, width: 0.16, colorA: "#18c0ff", colorB: "#ff2c8c", speed: 0.9 },
    "Lighthouse": { colorA: "#ffe4b0", colorB: "#ffe4b0", background: "#04102c", width: 0.1, speed: 0.8, brightness: 2 },
    "Christmas windmill": { planes: 3, colorA: "#ff1414", colorB: "#10c030", width: 0.18, speed: 0.6, blend: 12 },
    "Golden helix": { planes: 2, twist: 2.5, colorA: "#ffaa28", colorB: "#ff4c0c", background: "#240600", width: 0.14, speed: -0.6 },
    "Gyroscope": { wobble: 45, wobble_speed: 1.6, speed: 1.4, colorA: "#30ffa0", colorB: "#7a28ff", width: 0.2 },
  },

  "candy-cane": {
    "Tricolore": { third: true, third_color: "#0a9a2c", share: 0.35, tilt: 0, stripes: 2, speed: 0.12 },
    "Peppermint": { red: "#08b458", tilt: -2.5, stripes: 8, share: 0.4 },
    "Gold ribbon": { red: "#ffa424", white: "#6a0808", share: 0.3, softness: 0.7, glitter: 0.25, stripes: 3, tilt: 2 },
    "Marshmallow": { red: "#ff70a8", white: "#70b8ff", third: true, third_color: "#ffe0b0", share: 0.35, softness: 1, waves: 0.8, speed: 0.08, stripes: 2 },
    "Hypnosis": { red: "#a020ff", white: "#060010", stripes: 2, tilt: 4, speed: 1.1, softness: 0.2 },
  },

  "sphere-bursts": {
    "Golden bubbles": { period: 0.3, radius: 0.45, life: 1.5, thickness: 0.1, colorA: "#ffaa2c", colorB: "#ffd890", background: "#240c02", core: 0 },
    "Heartbeat": { origin: "trunk", colorA: "#ff0c28", colorB: "#ff0c28", period: 1, life: 1.3, radius: 1.4, thickness: 0.35, background: "#30040a" },
    "Star on top": { origin: "top", radius: 2, life: 4, period: 1.6, colorA: "#ffe8b0", colorB: "#ffa430", background: "#0c1238", thickness: 0.14, core: 1 },
    "Confetti": { random_colors: true, period: 0.3, radius: 0.5, life: 0.9, thickness: 0.2, background: "#000000", brightness: 1.5 },
    "Supernova": { period: 3.5, radius: 2, life: 5, thickness: 0.5, colorA: "#ff6414", colorB: "#5a28ff", core: 1, background: "#080414" },
  },

  twinkle: {
    "Starry night": { base: 0.35, base_color: "#0c1c70", sparkle: "#f0f4ff", density: 0.35, wander: true, sharpness: 24, glow: 2 },
    "Old-time bulbs": { colorful: 1, density: 1, sharpness: 2, speed: 0.2, base: 0, glow: 1.2 },
    "Champagne": { sparkle: "#ffcc70", density: 0.9, wander: true, speed: 3, sharpness: 24, glow: 2.5, base: 0.1, base_color: "#ff9830" },
    "Fireflies": { sparkle: "#c8ff28", density: 0.1, wander: true, speed: 0.3, sharpness: 5, glow: 2, base: 0.15, base_color: "#0c4418" },
    "Breathing embers": { base: 0.5, base_color: "#ff5a18", breathe: 0.9, breathe_speed: 0.12, density: 0.12, sparkle: "#ffb050", wander: true },
  },

  aurora: {
    "Solar storm": { colorA: "#ff1424", colorB: "#ff8c14", speed: 0.4, contrast: 1.6, coverage: 0.5, balance: 0.65, scale: 1.6 },
    "Arctic night": { colorA: "#18dcff", colorB: "#1c34ff", background: "#040a30", drift: 0.12, coverage: 0.45, contrast: 1.4, scale: 1.7 },
    "Golden veil": { colorA: "#ffb040", colorB: "#ff480c", background: "#2c0a00", speed: 0.07, coverage: 0.42 },
    "Sugar plum": { colorA: "#ff48b4", colorB: "#6c1cff", scale: 2.2, coverage: 0.75, speed: 0.1 },
    "Dancing curtains": { speed: 0.3, drift: 0.35, shimmer: 0.9, stretch: 0.12, coverage: 0.55, brightness: 1.8, scale: 2.2, contrast: 1.4 },
  },
};
