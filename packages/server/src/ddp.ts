// DDP (Distributed Display Protocol) sender over UDP, port 4048.
export const DDP_PORT = 4048;
const HEADER = 10;
const PX_PER_PACKET = 480; // 1440 bytes
const CHUNK = PX_PER_PACKET * 3;

/** Encode one RGB24 frame into DDP packets. Push flag only on the last packet. */
export function encodeDdp(frame: Uint8Array, seq: number): Uint8Array[] {
  const packets: Uint8Array[] = [];
  for (let off = 0; off < frame.length || off === 0; off += CHUNK) {
    const len = Math.min(CHUNK, frame.length - off);
    const last = off + CHUNK >= frame.length;
    const p = new Uint8Array(HEADER + len);
    const v = new DataView(p.buffer);
    p[0] = last ? 0x41 : 0x40;
    p[1] = seq & 0x0f;
    p[2] = 0x0b; // RGB24
    p[3] = 1; // dest id
    v.setUint32(4, off);
    v.setUint16(8, len);
    p.set(frame.subarray(off, off + len), HEADER);
    packets.push(p);
  }
  return packets;
}

export class DdpSender {
  private sock: Bun.udp.Socket<"buffer"> | null = null;
  private seq = 0;
  constructor(private host: string) {
    Bun.udpSocket({}).then((s) => (this.sock = s)).catch((e) => console.error("ddp socket", e));
  }
  /** Send a frame. Returns once the packets are handed to the OS. */
  send(frame: Uint8Array): void {
    if (!this.sock) return;
    this.seq = (this.seq % 15) + 1;
    for (const p of encodeDdp(frame, this.seq)) this.sock.send(p, DDP_PORT, this.host);
  }
  close(): void {
    this.sock?.close();
  }
}
