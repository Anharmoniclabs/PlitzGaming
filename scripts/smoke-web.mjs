// Run the same adapter and WebAssembly file that the static host sends to players.
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "../site/engine/api/engine.js";
import { encodeCourse } from "../site/engine/api/course-pack.js";

const site = new URL("../site/", import.meta.url);

async function checkEntrypoints() {
  // Traverse the public bookmarks through their links to the packaged applications.
  const entries = ["index.html", "studio.html", "workshop.html", "nav.html", "physics.html"];
  const visit = entries.map(entry => new URL(entry, site));
  const seen = new Set();
  while (visit.length) {
    const resource = visit.pop();
    if (seen.has(resource.href)) continue;
    seen.add(resource.href);
    assert.ok(resource.href.startsWith(site.href), `URL escapes deployed directory: ${resource}`);
    const file = fileURLToPath(resource);
    assert.ok((await stat(file)).size > 0, `Empty deployed asset: ${file}`);

    const type = extname(file);
    if (![".html", ".js", ".mjs", ".css"].includes(type)) continue;
    const source = await readFile(file, "utf8");
    const pattern = type === ".html"
      ? /(?:src|href)\s*=\s*["']([^"'\s]+)["']/g
      : type === ".css"
        ? /url\(\s*["']?([^"'\s)]+)["']?\s*\)/g
        : /(?:from\s*|import\s*\(?\s*|new\s+URL\(\s*)["'](\.{1,2}\/[^"'\s]+)["']/g;
    for (const [, ref] of source.matchAll(pattern)) {
      if (ref.startsWith("#") || /^(?:[a-z]+:|\/\/)/i.test(ref)) continue;
      const next = new URL(ref, resource);
      next.hash = "";
      next.search = "";
      if (next.pathname.endsWith("/")) next.pathname += "index.html";
      visit.push(next);
    }
  }
  for (const page of ["games/slipstream/index.html", "games/slipstream/workshop.html",
    "studio/labs/navigation/index.html", "studio/labs/physics/index.html", "studio/index.html"]) {
    assert.ok(seen.has(new URL(page, site).href), `Public entry points must reach ${page}`);
  }
  assert.ok(seen.has(new URL("engine.wasm", site).href), "The browser applications must load their Rust module.");
  return seen.size;
}

const bytes = await readFile(new URL("engine.wasm", site));
assert.ok(WebAssembly.validate(bytes), "Shipped module is valid WebAssembly");
const seed = 17;
const engine = await createEngine({ bytes, seed, storage: null });
const initial = engine.snapshot();
assert.equal(initial.phase, 0);
assert.equal(initial.ticks, 0);
assert.equal(initial.opponents.length, 4);
assert.equal(new Set(initial.opponents.map(rival => rival.id)).size, 4);
assert.ok(initial.pads.length > 0);

// Check that the compiler embedded the exact authored course.
const sourceCourse = await readFile(new URL("../games/slipstream/assets/course/meridian.course", import.meta.url), "utf8");
const rows = sourceCourse.split(/\r?\n/).map(line => line.split("#")[0].trim()).filter(Boolean);
const circuitLength = Number(rows.find(line => line.startsWith("length=")).slice(7));
const records = rows.filter(line => !line.startsWith("length=")).map(line => line.split(",").map(Number));
assert.equal(circuitLength, 3600);
assert.deepEqual(initial.pads.map(pad => [
  pad.id, pad.s, pad.lateral, pad.halfWidth, pad.charge,
]), records.map(row => row.map(Math.fround)));

let state = initial;
let previousLateral = initial.lateral;
let laps = 0;
let finishes = 0;
const maxTicks = 16000;
for (let tick = 0; tick < maxTicks && !state.finished; tick++) {
  const curve = engine.trackCurve(state.s);
  assert.ok(Number.isFinite(curve));
  const lateralVelocity = (state.lateral - previousLateral) * 60;
  const steer = curve * state.speed ** 2 * 0.27 / (3.4 * 19)
    + (-5.1 - state.lateral) * 0.10 - lateralVelocity * 0.025;
  previousLateral = state.lateral;
  engine.step(1, steer, 0, state.boost > 0.38);
  state = engine.snapshot();
  assert.equal(state.ticks, tick + 1);
  assert.ok(state.place >= 1 && state.place <= initial.opponents.length + 1);
  assert.ok(Number.isFinite(state.speed) && Number.isFinite(state.y));
  assert.ok(Math.abs(state.lateral) <= 8);
  if (state.events & 2) laps++;
  if (state.events & 4) finishes++;
}
assert.equal(state.phase, 2);
assert.equal(state.finished, true);
assert.equal(state.distance, circuitLength * 3);
assert.equal(state.lap, 3);
assert.equal(laps, 3);
assert.equal(finishes, 1);
assert.ok(Math.abs(state.time - state.ticks / 60) < 0.001);
assert.ok(state.best_lap > 0 && state.best_lap <= state.last_lap);
engine.step(1, 1, 0, true);
assert.deepEqual(engine.snapshot(), state);
engine.reset(seed);
assert.deepEqual(engine.snapshot(), initial);

// Exercise a real workshop edit through the published pack format and the Rust consumer.
const edited = [{ id: 1234, s: 12.5, lateral: -1.5, halfWidth: 1.25, charge: 0.5 }];
const pack = encodeCourse(edited);
assert.ok(engine.setCourse(pack));
assert.deepEqual(engine.pads(), edited);
assert.deepEqual(encodeCourse(engine.pads()), pack);
engine.reset(seed);
assert.deepEqual(engine.snapshot().pads, edited);
const damaged = pack.slice();
damaged[15] ^= 0x10;
assert.equal(engine.setCourse(damaged), false);
assert.deepEqual(engine.pads(), edited);
assert.ok(engine.setCourse(encodeCourse(initial.pads)));
assert.deepEqual(engine.pads(), initial.pads);

const dependencies = await checkEntrypoints();
console.log(`Browser module completed ${laps} laps (${state.distance} m) in ${state.ticks} fixed ticks, reset to the opening grid, and resolved ${dependencies} deployed assets.`);
