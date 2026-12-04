// Sample in road meters. Physics supplies the analytic curvature, height and bank.
export const LENGTH = 3600;
const STEP = 3;
const COUNT = LENGTH / STEP;
const mod = (x, m) => (x % m + m) % m;

export function buildTrack(engine) {
  const points = new Float64Array((COUNT + 1) * 3);
  let x = 0, z = 0, heading = 0;
  for (let i = 0; i < COUNT; i++) {
    const change = STEP * engine.trackCurve((i + 0.5) * STEP);
    x += Math.sin(heading + change * 0.5) * STEP;
    z += Math.cos(heading + change * 0.5) * STEP;
    heading += change;
    points.set([x, z, heading], (i + 1) * 3);
  }
  function frame(distance) {
    const s = mod(distance, LENGTH);
    const i = Math.floor(s / STEP), k = i * 3, a = s / STEP - i;
    const h = points[k + 2] + a * (points[k + 5] - points[k + 2]);
    const nx = Math.cos(h), nz = -Math.sin(h);
    const elevation = engine.trackHeight(s);
    const bank = engine.trackBank(s);
    const slope = (engine.trackHeight(mod(s + 1, LENGTH)) - engine.trackHeight(mod(s - 1, LENGTH))) * 0.5;
    return {x:points[k] + a * (points[k + 3] - points[k]), z:points[k + 1] + a * (points[k + 4] - points[k + 1]),
      y:elevation, nx, nz, fx:-nz, fz:nx, bank, slope, s};
  }
  return {frame, closureError:Math.hypot(x,z), totalTurn:heading,
    point(t) { const p = frame(t * LENGTH); return {x:p.x,z:p.z}; }};
}

export function roadPoint(f, lateral, height = 0, forward = 0) {
  return [f.x + f.nx*lateral + f.fx*forward,
    f.y + height - Math.sin(f.bank)*lateral + f.slope*forward,
    f.z + f.nz*lateral + f.fz*forward];
}
