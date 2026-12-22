// Which way is up, from the phone's motion sensors. That is all they are good for here: they drift far too much to tell
// where the phone is, but gravity is exact, and it keeps the tree upright when only part of it was filmed.

const RAD = Math.PI / 180;

/** Up in the camera's frame (x right, y down, z forward), from DeviceOrientation angles and the screen's rotation, in degrees. */
export function upVector(beta: number, gamma: number, screenAngle: number): number[] {
  const b = beta * RAD, g = gamma * RAD, a = screenAngle * RAD;
  // In the phone's frame: x to its right side, y to its top, z out of the screen.
  const x = -Math.cos(b) * Math.sin(g), y = Math.sin(b), z = Math.cos(b) * Math.cos(g);
  return [x * Math.cos(a) - y * Math.sin(a), -(x * Math.sin(a) + y * Math.cos(a)), -z];
}

export class Motion {
  private angles?: { beta: number; gamma: number };
  private listen = (e: DeviceOrientationEvent) => {
    if (e.beta !== null && e.gamma !== null) this.angles = { beta: e.beta, gamma: e.gamma };
  };

  /** Call from a tap: iPhones ask for permission. Without it everything still works, only less upright. */
  async start(): Promise<void> {
    const kind = globalThis.DeviceOrientationEvent as (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }) | undefined;
    if (!kind) return;
    try {
      if (kind.requestPermission && (await kind.requestPermission()) !== "granted") return;
    } catch { return; }
    addEventListener("deviceorientation", this.listen);
  }

  stop(): void { removeEventListener("deviceorientation", this.listen); }

  up(): number[] | undefined {
    return this.angles && upVector(this.angles.beta, this.angles.gamma, screen.orientation?.angle ?? 0);
  }
}
