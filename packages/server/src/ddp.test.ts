import { expect, test } from "bun:test";
import { DdpSender, encodeDdp } from "./ddp.ts";

test("800 px frame -> 2 packets, push only on last", () => {
  const ps = encodeDdp(new Uint8Array(2400), 3);
  expect(ps.length).toBe(2);
  const dv = (p: Uint8Array) => new DataView(p.buffer);
  expect(ps[0]![0]).toBe(0x40);
  expect(ps[1]![0]).toBe(0x41);
  expect(dv(ps[0]!).getUint32(4)).toBe(0);
  expect(dv(ps[1]!).getUint32(4)).toBe(1440);
  expect(dv(ps[0]!).getUint16(8)).toBe(1440);
  expect(dv(ps[1]!).getUint16(8)).toBe(960);
  expect(ps[0]!.length).toBe(1450);
  expect(ps[0]![1]).toBe(3);
  expect(ps[0]![2]).toBe(0x0b);
  expect(ps[0]![3]).toBe(1);
});

test("small frame -> single push packet", () => {
  const ps = encodeDdp(new Uint8Array(30), 1);
  expect(ps.length).toBe(1);
  expect(ps[0]![0]).toBe(0x41);
});

test("sends to a hostname, with or without a port (Bun itself only accepts IP addresses)", async () => {
  for (const host of ["localhost", "localhost:80", "127.0.0.1"]) {
    let got = 0;
    const rx = await Bun.udpSocket({ hostname: "127.0.0.1", socket: { data: () => { got++; } } });
    const tx = new DdpSender(host, rx.port);
    for (let k = 0; k < 40 && !got; k++) { tx.send(new Uint8Array(30)); await Bun.sleep(25); }
    tx.close(); rx.close();
    expect(got).toBeGreaterThan(0);
  }
});
