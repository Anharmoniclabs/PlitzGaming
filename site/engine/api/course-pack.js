/** Writes the portable PZTC v1 interchange format accepted by the Rust asset loader. */
export function encodeCourse(pads) {
  if (pads.length > 64) throw new RangeError('A circuit supports up to 64 pads.');
  const bytes = new Uint8Array(16 + pads.length * 16);
  bytes.set([80, 90, 84, 67]);
  const data = new DataView(bytes.buffer);
  data.setUint16(4, 1, true);
  data.setUint16(6, pads.length, true);
  data.setUint32(8, 360000, true);
  const ids = new Set();
  pads.forEach((p, i) => {
    if (!Number.isInteger(p.id) || p.id < 1 || p.id > 0xffffffff || ids.has(p.id) ||
        ![p.s, p.lateral, p.halfWidth, p.charge].every(Number.isFinite) ||
        p.s < 0 || Math.round(p.s * 100) >= 360000 || p.halfWidth < .25 || p.halfWidth > 4 ||
        Math.abs(p.lateral) + p.halfWidth > 8.00001 || p.charge < .001 || p.charge > 1) {
      throw new RangeError('Check the pad ID, length and lane boundaries.');
    }
    ids.add(p.id);
    const offset = 12 + i * 16;
    data.setUint32(offset, p.id, true);
    data.setUint32(offset + 4, Math.round(p.s * 100), true);
    data.setInt16(offset + 8, Math.sign(p.lateral) * Math.round(Math.abs(p.lateral) * 100), true);
    data.setUint16(offset + 10, Math.round(p.halfWidth * 100), true);
    data.setUint16(offset + 12, Math.round(p.charge * 1000), true);
  });
  let hash = 2166136261;
  for (const b of bytes.subarray(0, -4)) hash = Math.imul(hash ^ b, 16777619) >>> 0;
  data.setUint32(bytes.length - 4, hash, true);
  return bytes;
}
