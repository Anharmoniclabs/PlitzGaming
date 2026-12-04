import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Exercise the production UI and compiled engine together. Only the DOM, animation
// clock and graphics surface are replaced. This test does not verify visual output.
class TestElement {
  style = {};
  dataset = {};
  attributes = {};
  events = new Map();
  nodes = new Map();
  hidden = false;
  disabled = false;
  textContent = '';
  addEventListener(name, fn) {
    if (!this.events.has(name)) this.events.set(name, []);
    this.events.get(name).push(fn);
  }
  emit(type, extra = {}) {
    const event = { type, target: this, preventDefault() {}, ...extra };
    for (const callback of this.events.get(type) || []) callback(event);
  }
  querySelector(selector) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new TestElement());
    return this.nodes.get(selector);
  }
  querySelectorAll() { return []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = null; }
  closest() { return null; }
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
}

test('localized player can drive, save, restore, finish and rematch using the Wasm engine', async t => {
  const source = fileURLToPath(new URL('../site/', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'plitz-ui-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  for (const name of ['game.js', 'engine.js', 'input.js', 'locale.js', 'audio.js', 'music.js', 'diagnostics.js', 'engine.wasm']) {
    await copyFile(join(source, name), join(dir, name));
  }
  const raceDir = join(dir, 'games', 'slipstream');
  await mkdir(raceDir, {recursive: true});
  await copyFile(join(source, 'games', 'slipstream', 'game.js'), join(raceDir, 'game.js'));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(join(raceDir, 'renderer.js'), `
    export function createRenderer() {
      return {
        render(snapshot) { globalThis.uiRenderedSnapshot = snapshot; },
        setQuality() {},
        recordFrame() {},
        trackPoint(t) { return { x: Math.cos(t * 2 * Math.PI), z: Math.sin(t * 2 * Math.PI) }; }
      };
    }
  `);
  const doc = new TestElement();
  doc.body = new TestElement();
  doc.documentElement = new TestElement();
  doc.getElementById = id => doc.querySelector('#' + id);
  doc.querySelector('meta[name="description"]').dataset.key = 'Slipstream';
  const scheduled = [];
  const storage = new Map();
  const globals = {
    document: doc,
    window: new TestElement(),
    HTMLElement: TestElement,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: callback => scheduled.push(callback),
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    fetch: async () => new Response(await readFile(join(dir, 'engine.wasm')), {
      headers: { 'content-type': 'application/wasm' }
    })
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  t.after(() => delete globalThis.uiRenderedSnapshot);
  const $ = id => doc.getElementById(id);
  let stamp = 1;
  function frame(count = 1) {
    for (let i = 0; i < count; i++) {
      assert.equal(scheduled.length, 1, 'one animation callback owns the game loop');
      scheduled.shift()(stamp);
      stamp += 1000 / 60;
    }
    return globalThis.uiRenderedSnapshot;
  }
  await import(pathToFileURL(join(dir, 'game.js')));
  for (let i = 0; !scheduled.length && i < 200; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal($('start-label').textContent, 'Start race');
  frame();
  $('help').emit('click');
  assert.equal($('controls').open, true);
  $('language').value = 'es';
  $('language').emit('change');
  assert.equal($('start-label').textContent, 'Iniciar carrera');
  $('close-help').emit('click');
  $('start').emit('click');
  assert.equal(doc.body.dataset.view, 'countdown');
  frame(190);
  assert.equal(doc.body.dataset.view, 'race');
  window.emit('keydown', { code: 'KeyW' });
  const moving = frame(200);
  assert.ok(moving.speed > 5);

  $('pause').emit('click');
  assert.equal(frame(8).distance, moving.distance);
  $('save-race').emit('click');
  assert.ok(storage.has('plitz-slipstream-race-v1'));
  $('menu').emit('click');
  assert.equal(frame().distance, 0);
  $('load-save').emit('click');
  assert.equal(frame().distance, moving.distance);
  assert.equal(doc.body.dataset.view, 'paused');
  $('continue').emit('click');
  window.emit('keydown', { code: 'KeyW' });
  window.emit('keydown', { code: 'Space' });
  let steps = 0;
  while (doc.body.dataset.view === 'race' && steps++ < 60_000) frame();
  assert.equal(doc.body.dataset.view, 'finish');
  const result = frame();
  assert.equal(result.finished, true);
  assert.equal(result.lap, 3);
  assert.ok(result.place >= 1 && result.place <= 5);
  assert.ok(!storage.has('plitz-slipstream-race-v1'));
  assert.ok([...storage.keys()].some(key => key.startsWith('plitz-slipstream-best-v1:')));
  assert.match($('state-detail').textContent, /récord personal/i);
  $('continue').emit('click');
  assert.ok(frame(190).time < 1);
  assert.equal(doc.body.dataset.view, 'race');

  $('pause').emit('click');
  $('menu').emit('click');
  $('mode').value='relay'; $('mode').emit('change');
  $('profile').value='1'; $('profile').emit('change');
  assert.equal($('start-label').textContent,'Iniciar relevo');
  $('start').emit('click'); frame(190);
  window.emit('keydown',{code:'KeyW'});
  let relaySteps=0, checkpointed=false;
  while (doc.body.dataset.view==='race' && relaySteps++<7000) {
    const state=globalThis.uiRenderedSnapshot;
    const diff=(state.relayTarget?.lateral || 0)-state.lateral;
    for (const [code,on] of [['KeyA',diff<-.3],['KeyD',diff>.3]]) {
      window.emit(on?'keydown':'keyup',{code});
    }
    frame();
    if (!checkpointed && $('lap').textContent == 1) {
      const gate=globalThis.uiRenderedSnapshot.relayTarget?.id;
      const clockText=$('time').textContent;
      $('pause').emit('click');$('save-race').emit('click');
      $('menu').emit('click');$('load-save').emit('click');frame();
      assert.equal($('mode').value,'relay');
      assert.equal($('profile').value,'1');
      assert.equal(globalThis.uiRenderedSnapshot.relayTarget?.id,gate);
      assert.equal($('time').textContent,clockText);
      $('continue').emit('click');window.emit('keydown',{code:'KeyW'});
      checkpointed=true;
    }
  }
  assert.ok(checkpointed,'saved at the second relay target');
  assert.equal(doc.body.dataset.view,'finish');
  assert.equal($('state-title').textContent,'Relevo completado');
  assert.ok([...storage.keys()].some(key=>key.includes('relay:agile:')));
  $('continue').emit('click');frame(190);
  for (let i=0;doc.body.dataset.view==='race' && i<6500;i++) frame();
  assert.equal($('state-title').textContent,'Tiempo agotado');
  assert.equal($('continue').querySelector('span').textContent,'Repetir relevo');

});

test('rival audio attenuates across the start line and fades on pause', async t => {
  const { RaceAudio } = await import(new URL('../site/audio.js', import.meta.url));
  function parameter() {
    return { value: 0, setTargetAtTime(value) { this.value = value; }, setValueAtTime(value) {this.value=value;}, exponentialRampToValueAtTime(value) {this.value=value;}, linearRampToValueAtTime(value) {this.value=value;} };
  }
  function node() {
    return {
      gain: parameter(), frequency: parameter(), pan: parameter(),
      connect(next) { return next; }, start() {}, stop() {}
    };
  }
  class AudioContext {
    currentTime = 0;
    destination = node();
    createGain = node;
    createOscillator = node;
    createBiquadFilter = node;
    createStereoPanner = node;
    async resume() {}
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {configurable:true, value:{AudioContext}});
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  const sound = new RaceAudio();
  assert.equal(await sound.toggle(), true);
  const field = {s:3596, lateral:0, speed:70, opponents:[{s:4, lateral:3, speed:75}]};
  sound.update(field, true, 1);
  assert.ok(sound.rivals[0].volume.gain.value > 0, 'a ship eight meters ahead remains audible across lap zero');
  assert.ok(sound.rivals[0].pan.pan.value > 0, 'rival to the right is panned right');
  sound.update({...field, opponents:[{s:200, lateral:3, speed:75}]}, true, 1);
  assert.equal(sound.rivals[0].volume.gain.value, 0);
  sound.update(field, false, 0);
  assert.equal(sound.gain.gain.value, 0);
  assert.equal(sound.rivals[0].volume.gain.value, 0);
  assert.equal(await sound.toggle(), false);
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

test('adaptive score adds synchronized layers and resets its transport without replaying stalled frames',async () => {
  const { scoreStep,musicIntensity,AdaptiveMusic }=await import(new URL('../site/music.js',import.meta.url));
  const low=scoreStep(0,musicIntensity(12,false,false)), high=scoreStep(0,musicIntensity(120,true,true));
  assert.deepEqual(low.map(n=>n.voice),['kick','bass']);
  assert.deepEqual(high.map(n=>n.voice),['kick','bass','lead']);
  assert.ok(scoreStep(2,.75).some(note=>note.voice==='hat'));
  assert.deepEqual(scoreStep(64,.83),scoreStep(0,.83),'four bars repeat on their original boundaries');
  const scheduled=[];
  const ctx={currentTime:1,createGain(){return {gain:{value:0,setTargetAtTime(){}},connect(){}}}};
  const score=new AdaptiveMusic(ctx,{},120);
  score.schedule=(note,time)=>scheduled.push({note,time});
  score.update(true,1);
  assert.equal(scheduled.length,3);
  assert.ok(scheduled.every(e=>Math.abs(e.time-1.035)<1e-8));
  ctx.currentTime=1.11; score.update(true,1);
  assert.ok(scheduled.every(e=>Math.abs((e.time-1.035)/.125-Math.round((e.time-1.035)/.125))<1e-7));
  score.stop(); const before=scheduled.length;
  ctx.currentTime=23;score.update(false,1);assert.equal(scheduled.length,before);
  score.update(true,.1);assert.equal(scheduled.length-before,2);
  assert.ok(scheduled.slice(before).every(e=>e.time>=23));
});
