import { expect, test } from "bun:test";
import { sampleTree } from "@xmas/engine/coords.ts";
import { nextPlace } from "./guide.ts";
import { upVector } from "./motion.ts";

const near = (v: number[], w: number[]) => v.forEach((x, k) => expect(x).toBeCloseTo(w[k]!, 5));

test("up from the motion sensors, in the camera's frame", () => {
  near(upVector(90, 0, 0), [0, -1, 0]); // held upright: up is the top of the picture
  near(upVector(0, 0, 0), [0, 0, -1]); // flat on a table, camera down: up is behind the camera
  near(upVector(60, 0, 0), [0, -Math.sin(Math.PI / 3), -0.5]); // camera tilted down
  near(upVector(0, -90, 90), [0, -1, 0]); // landscape, top of the phone to the left
  near(upVector(0, 90, 270), [0, -1, 0]); // landscape, top of the phone to the right
});

test("guidance points to the missing part", () => {
  const c = sampleTree();
  const without = (gone: (x: number, y: number) => boolean) => ({ ...c, leds: c.leds.map((l) => ({ ...l, interpolated: gone(l.x, l.y) })) });
  expect(nextPlace(without(() => false), [2, 0, 1])).toContain("Finish");
  expect(nextPlace(without((x, y) => y > Math.abs(x)), [2, 0, 1])).toContain("right");
  expect(nextPlace(without((x, y) => -y > Math.abs(x)), [2, 0, 1])).toContain("left");
  expect(nextPlace(without((x, y) => x > Math.abs(y)), [2, 0, 1])).toContain("right here");
});
