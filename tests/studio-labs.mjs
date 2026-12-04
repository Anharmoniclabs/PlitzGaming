import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const site = new URL('../site/', import.meta.url);
async function linksFrom(path) {
  const page = new URL(path, site);
  const html = await readFile(page, 'utf8');
  const links = new Set();
  for (const [, href] of html.matchAll(/<a\b[^>]*?\shref=["']([^"']+)["']/gi)) {
    const target = new URL(href, page);
    if (target.pathname.endsWith('/')) target.pathname += 'index.html';
    links.add(target.pathname);
  }
  return links;
}

test('Studio links to its navigation and physics labs and the racing pages keep their own navigation', async () => {
  const studio = 'studio/index.html';
  const labs = ['studio/labs/navigation/index.html', 'studio/labs/physics/index.html'];
  const studioLinks = await linksFrom(studio);
  for (const lab of labs) {
    assert.ok(studioLinks.has(new URL(lab, site).pathname), `Studio must link to ${lab}`);
    assert.ok((await linksFrom(lab)).has(new URL(studio, site).pathname), `${lab} must link back to Studio`);
  }
  const labPaths = [...labs, 'nav.html', 'physics.html'].map(path => new URL(path, site).pathname);
  for (const gamePage of ['games/slipstream/index.html', 'games/slipstream/workshop.html']) {
    const links = await linksFrom(gamePage);
    assert.ok(labPaths.every(path => !links.has(path)), `${gamePage} links to a Studio lab`);
  }
});

test('route planner uses the shipped Wasm and reroutes around actual building lots and live street closures',async () => {
  const bytes = await readFile(new URL('../site/engine.wasm', import.meta.url));
  const api = (await WebAssembly.instantiate(bytes,{})).instance.exports;
  api.pg_nav_reset(8173);
  const tiles = () => new Uint8Array(api.memory.buffer,api.pg_nav_tiles(),256);
  const path = () => [...new Uint16Array(api.memory.buffer,api.pg_nav_path(),api.pg_nav_len())];
  const start = 32, goal = 47;
  assert.equal(tiles().filter(v => v === 1).length,16);
  assert.equal(api.pg_nav_plan(start,goal,256),0);
  const original = path();
  assert.equal(original.length,18);
  assert.equal(original[0],start);
  assert.equal(original.at(-1),goal);
  assert.ok(original.every(i=>tiles()[i]===0));
  assert.equal(api.pg_nav_toggle(original[3]),1);
  assert.equal(api.pg_nav_plan(start,goal,256),0);
  assert.ok(!path().includes(original[3]));
  assert.equal(api.pg_nav_plan(start,goal,1),4);
  assert.equal(api.pg_nav_expanded(),1);
  assert.equal(api.pg_nav_len(),0);
  api.pg_nav_reset(8173);
  assert.equal(api.pg_nav_plan(34,goal,256),2);
  for(let row=0;row<16;row++) api.pg_nav_toggle(row*16+8);
  assert.equal(api.pg_nav_plan(start,goal,256),3);
  assert.equal(api.pg_nav_plan(260,goal,256),1);
});
