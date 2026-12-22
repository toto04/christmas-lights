// Page side of worker.ts: one promise per job; a crashed or stuck worker is replaced, never waited on for ever.
import type { ViewDetections, GrayImage } from "@xmas/engine/calibration/decode.ts";
import type { SolveResult } from "@xmas/engine/calibration/solve.ts";
import type { Decoded, Job, Reply } from "./worker.ts";

export class Jobs {
  private worker?: Worker;
  private nextId = 0;

  decode(frames: GrayImage[], ledCount: number): Promise<Decoded> {
    return this.run({ type: "decode", frames, ledCount }, frames.map((f) => f.data.buffer as ArrayBuffer)) as Promise<Decoded>;
  }

  solve(views: ViewDetections[], strands: number[]): Promise<SolveResult | null> {
    return this.run({ type: "solve", views, strands }, []) as Promise<SolveResult | null>;
  }

  private run(job: Job, transfer: ArrayBuffer[], timeoutMs = 60_000): Promise<unknown> {
    const worker = (this.worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const fail = (why: string) => {
        clearTimeout(timer);
        worker.terminate();
        if (this.worker === worker) this.worker = undefined;
        reject(new Error(why));
      };
      const timer = setTimeout(() => fail("Processing took too long."), timeoutMs);
      worker.onerror = (e) => fail(`Processing failed: ${e.message || "the worker crashed"}`);
      worker.onmessage = (e: MessageEvent<Reply>) => {
        if (e.data.id !== id) return;
        clearTimeout(timer);
        if (e.data.error) reject(new Error(e.data.error));
        else resolve(e.data.result);
      };
      worker.postMessage({ ...job, id }, transfer);
    });
  }
}
