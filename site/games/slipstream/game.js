import { createEngine } from '../../engine.js';
import { createRenderer } from './renderer.js';
import { RaceInput } from '../../input.js';
import { t, preferredLanguage, setLanguage } from '../../locale.js';
import { RaceAudio } from '../../audio.js';
import { createDiagnostics } from '../../diagnostics.js';

const $ = id => document.getElementById(id);
$('language').value = setLanguage(preferredLanguage());
const seed = 8173;
const dt = 1 / 60;
const SAVE_KEY = 'plitz-slipstream-race-v1';
const BEST_KEY = 'plitz-slipstream-best-v1';
const elements = Object.fromEntries(['start','brief','controls','hud','touch-pad','count','digit','state-screen','state-title','state-kicker','state-detail','continue','restart','pause','load-save','save-race','speed','place','lap','time','boost-fill','boost-meter','lap-progress','race-notice','announcement'].map(id => [id,$(id)]));
const audio = new RaceAudio();
const diagnostics = createDiagnostics($('diagnostics'));
let engine, renderer, latest, previous;
let view = 'menu';
let countdown = 0, lastCount = 0, goUntil = 0, now = 0, lastFrame, accumulator = 0, noticeUntil = 0;
let previousBest = null;
let mode = 'race', profileId = 0, mission = null;
audio.musicEnabled = read('plitz.music') !== 'off';
$('music-on').checked = audio.musicEnabled;
let noticePriority = -1;
let displayedEvents = 0;
let helpFromRace = false;
let finishWasRecord = false;
let audioBusy = false;
let bestKey = BEST_KEY;
let reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function read(key) { try { return localStorage.getItem(key); } catch { return null; } }
function write(key, data) { try { localStorage.setItem(key,data); return true; } catch { return false; } }
function remove(key) { try { localStorage.removeItem(key); } catch {} }
function clock(seconds) {
  const cs = Math.max(0, Math.floor(seconds * 100 + .0001));
  return Math.floor(cs / 6000) + ':' + String(Math.floor(cs / 100) % 60).padStart(2,'0') + '.' + String(cs % 100).padStart(2,'0');
}
function announce(text) { elements.announcement.textContent = text; }
function notice(text, duration, priority) {
  if (now < noticeUntil && priority < noticePriority) return;
  noticePriority = priority;
  elements['race-notice'].textContent = text;
  elements['race-notice'].hidden = !text;
  noticeUntil = now + duration;
  if (text) announce(text);
}
function setRecordCategory() {
  const course = JSON.stringify(latest.pads || []);
  const profile = engine.profile().key;
  // Preserve records from the original circuit with balanced handling.
  bestKey = mode === 'race' && profile === 'balanced' ? BEST_KEY + ':' + course
    : [BEST_KEY,mode,profile,course,mission?.targets.map(t => t.id).join('-') || ''].join(':');
  const prior = Number(read(bestKey));
  previousBest = Number.isFinite(prior) && prior > 0 ? prior : null;
}
function syncModeLabels() {
  const relay = mode === 'relay';
  const valid = !relay || latest?.pads?.length >= 3;
  $('mode').value = mode; $('profile').value = String(profileId);
  $('brief-copy').textContent = t(relay
    ? (valid ? 'Cross three marked recharge gates in order before the 95-second timer runs out.' : 'Add at least three recharge pads in the workshop to play Midnight Relay.')
    : 'Race four rivals through the sweeping turns of Meridian Run.');
  $('start-label').textContent = t(relay ? 'Start relay' : 'Start race');
  elements.start.disabled = !valid;
  $('position-panel').hidden = relay;
  $('goal-label').textContent = t(relay ? 'Gates' : 'Lap');
  $('timer-label').textContent = t(relay ? 'Time left' : 'Race time');
  $('relay-target').hidden = !relay;
}
function finishCopy() {
  const relay = mode === 'relay', expired = relay && mission.status !== 'complete';
  elements['state-title'].textContent = t(relay ? (expired ? 'Time expired' : 'Relay complete') : (latest.place === 1 ? 'First place!' : 'Race complete'));
  const raceTime = relay ? mission.elapsed : latest.time;
  const result = relay ? t('Gates') + ' ' + mission.index + ' / ' + mission.total : t('Position') + ' ' + latest.place + ' ' + t('of') + ' 5';
  elements['state-detail'].textContent = result + '  ·  ' + clock(raceTime)
    + (previousBest === null || expired ? '' : '\n' + t(finishWasRecord ? 'New personal best' : 'Personal best') + '  ' + clock(previousBest));
  elements.continue.querySelector('span').textContent = t(relay ? 'Retry relay' : 'Race again');
}
function transition(next, focus = true) {
  view = next;
  document.body.dataset.view = next;
  const racing = next === 'race';
  const modal = next === 'paused' || next === 'finish';
  elements.brief.hidden = next !== 'menu';
  elements.hud.hidden = next === 'menu';
  elements['touch-pad'].hidden = !racing;
  elements['state-screen'].hidden = !modal;
  elements.count.hidden = next !== 'countdown';
  elements.pause.hidden = !racing;
  elements['load-save'].hidden = next !== 'menu' || !read(SAVE_KEY);
  if (next === 'menu' && !elements['load-save'].hidden) {
    elements['load-save'].disabled = false;
    elements['load-save'].textContent = t('Resume saved race');
  }
  if (!racing) {
    previous = null;
    if (latest) audio.update(latest,false,0);
    input.clear(); accumulator = 0;
    elements['race-notice'].hidden = true;
  }
  if (next === 'paused') {
    engine.setPaused(true);
    elements['state-title'].textContent = t('Race paused');
    elements['state-detail'].textContent = mode === 'relay' ? t('Gates') + ' ' + mission.index + ' / ' + mission.total + '  ·  ' + clock(mission.timeLeft) : t('Lap') + ' ' + latest.lap + ' ' + t('of') + ' 3  ·  ' + clock(latest.time);
    elements.continue.querySelector('span').textContent = t('Resume race');
    elements.restart.hidden = false;
    elements['save-race'].hidden = false;
    elements['save-race'].textContent = t('Save race');
    if (focus) elements.continue.focus({preventScroll:true});
    announce(t('Race paused.'));
  } else if (next === 'finish') {
    const raceTime = mode === 'relay' ? mission.elapsed : latest.time;
    const successful = mode !== 'relay' || mission.status === 'complete';
    finishWasRecord = successful && (previousBest === null || raceTime < previousBest);
    if (finishWasRecord && write(bestKey, String(raceTime))) previousBest = raceTime;
    remove(SAVE_KEY);
    finishCopy();
    elements.restart.hidden = true;
    elements['save-race'].hidden = true;
    audio.cue(successful ? 'finish' : 'impact'); announce(elements['state-title'].textContent + '. ' + elements['state-detail'].textContent);
    if (focus) elements.continue.focus({preventScroll:true});
  } else if (next === 'menu' && focus) {
    elements.start.focus({preventScroll:true});
  }
}
function startRace() {
  if (!engine || !renderer || elements.controls.open) return;
  engine.reset(seed);
  engine.setProfile(profileId);
  if (mode === 'relay') {
    engine.startMission();
    mission = engine.mission();
    if (mission.status !== 'active') return;
  } else {
    engine.clearMission(); mission = null;
  }
  latest = engine.snapshot(); setRecordCategory(); syncModeLabels();
  countdown = 3; lastCount = 3; goUntil = 0; noticeUntil = 0; noticePriority = -1;
  elements.digit.textContent = '3';
  elements.count.querySelector('small').textContent = t('Starting grid');
  transition('countdown'); audio.cue('count'); announce(t('Starting grid. Three.'));
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
function resume() {
  engine.setPaused(false); transition('race'); announce(t('Race resumed.'));
  elements.pause.focus({preventScroll:true});
}
function menu() {
  engine.reset(seed); latest = engine.snapshot(); mission = null; syncModeLabels(); transition('menu');
}
function saveRace() {
  if (view !== 'paused') return;
  const bytes = engine.save();
  if (!bytes?.length) return;
  const text = btoa(Array.from(bytes,b => String.fromCharCode(b)).join(''));
  const success = write(SAVE_KEY, text);
  elements['save-race'].textContent = t(success ? 'Race saved' : 'Storage unavailable');
  announce(elements['save-race'].textContent);
}
function loadRace() {
  const encoded = read(SAVE_KEY);
  if (!engine || !encoded) return;
  let restored = false;
  try { restored = encoded.length <= 100000 && engine.restore(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))); } catch {}
  if (!restored) {
    remove(SAVE_KEY);
    elements['load-save'].textContent = t('Save unavailable for this circuit');
    elements['load-save'].disabled = true;
    announce(elements['load-save'].textContent);
    return;
  }
  latest = engine.snapshot();
  mission = engine.mission();
  mode = mission.status === 'idle' ? 'race' : 'relay';
  if (mode === 'race') mission = null;
  profileId = engine.profile().id;
  setRecordCategory(); syncModeLabels();
  transition('paused');
}
function shortcut(code,target) {
  if (elements.controls.open || !engine) return false;
  if (code === 'GamepadStart') {
    if (view === 'menu') startRace();
    else if (view === 'paused') resume();
    else if (view === 'race') transition('paused');
    else if (view === 'finish') startRace();
    return true;
  }
  if (code === 'Escape' || code === 'KeyP') {
    if (view === 'race') transition('paused');
    else if (view === 'paused') resume();
    else if (view === 'countdown') menu();
    else return false;
    return true;
  }
  if (code === 'Enter' && view === 'menu' && !target?.closest?.('button,a,dialog,select,input,label')) {
    startRace();return true;
  }
  return false;
}
const input = new RaceInput(elements['touch-pad'], () => !elements.controls.open && (view === 'race' || view === 'countdown'), shortcut);
function drawMap() {
  if (typeof renderer.trackPoint !== 'function') { $('map-wrap').hidden = true; return; }
  const points = Array.from({length: 181}, (_,i) => renderer.trackPoint(i / 180));
  if (points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.z))) { $('map-wrap').hidden = true; return; }
  const xs = points.map(p=>p.x), zs = points.map(p=>p.z);
  const x0 = Math.min(...xs), dx = Math.max(...xs) - x0;
  const z0 = Math.min(...zs), dz = Math.max(...zs) - z0;
  if (dx + dz < .001) { $('map-wrap').hidden = true; return; }
  const scale = Math.min(128 / Math.max(dx,.001),54 / Math.max(dz,.001));
  const xy = p => [(p.x - x0 - dx/2) * scale + 68, 31 - (p.z - z0 - dz/2) * scale];
  $('map-path').setAttribute('d',points.map((p,i) => (i ? 'L' : 'M') + xy(p).map(v=>v.toFixed(1)).join(' ')).join(' ') + ' Z');
  const [x,z] = xy(points[0]);
  $('map-start').setAttribute('cx',x.toFixed(1));$('map-start').setAttribute('cy',z.toFixed(1));
}
function instrument(s) {
  elements.place.textContent = s.place;
  elements.lap.textContent = mission ? mission.index : s.lap;
  $('goal-total').textContent = ' / ' + (mission ? mission.total : 3);
  if (mission?.next) {
    const meters = Math.round(((mission.next.s - s.s) % 3600 + 3600) % 3600);
    const lane = mission.next.lateral < -1 ? t('Left lane') : mission.next.lateral > 1 ? t('Right lane') : t('Center lane');
    $('relay-target').textContent = t('Next gate') + '  ' + meters + ' m  ·  ' + lane;
  } else if (mode === 'relay') $('relay-target').textContent = '';

  elements.speed.textContent = String(Math.round(s.speed * 3.6)).padStart(3,'0');
  elements.time.textContent = clock(mission ? mission.timeLeft : s.time);
  const boost = Math.min(1,Math.max(0,s.boost));
  elements['boost-fill'].style.transform = 'scaleX(' + boost + ')';
  elements['boost-meter'].setAttribute('aria-valuenow',String(Math.round(boost * 100)));
  elements['lap-progress'].style.transform = 'scaleX(' + (s.finished ? 1 : s.s / 3600) + ')';
}
const cueNames = {eventImpact:'impact', eventLap:'lap', eventBoost:'boost', eventRecharge:'recharge'};
const cueMessages = {eventImpact:'Barrier contact', eventBoost:'Boost engaged', eventRecharge:'Boost recharged'};
function handleEvents(s) {
  if (s.finished || (mission && mission.status !== 'active')) { transition('finish'); return; }
  if (!s.events) return;
  const scripted = engine.describeEvent(s.events);
  if (!scripted) return;
  const {key, duration, priority} = scripted;
  if (cueNames[key]) audio.cue(cueNames[key]);
  const message = key === 'eventLap' ? (s.lap === 3 ? t('Final lap') : t('Lap') + ' ' + s.lap)
    : cueMessages[key] ? t(cueMessages[key]) : '';
  if (message) notice(message, duration, priority);
}
function displaySnapshot() {
  if (view !== 'race' || !previous) return {...latest, view, relayTarget:mission?.next || null};
  const alpha = Math.max(0, Math.min(1, accumulator / dt));
  const mix = (a,b) => a + (b - a) * alpha;
  const wrap = d => ((d % 3600) + 3600) % 3600;
  const display = {...latest, view, relayTarget:mission?.next || null, events:displayedEvents, s:wrap(mix(previous.distance,latest.distance))};
  for (const key of ['lateral','speed','roll','yaw','y','steer']) display[key] = mix(previous[key],latest[key]);
  display.opponents = latest.opponents.map((r,i) => {
    const old = previous.opponents[i];
    return old?.id === r.id ? {...r, s:wrap(mix(old.distance,r.distance)), lateral:mix(old.lateral,r.lateral)} : r;
  });
  return display;
}
function frame(stamp) {
  const workStart = diagnostics.begin();
  now = stamp / 1000;
  const elapsed = Math.max(0, Math.min(.2, now - (lastFrame ?? now)));
  if (lastFrame !== undefined) renderer.recordFrame((now - lastFrame) * 1000);
  lastFrame = now;
  const action = input.poll();
  displayedEvents = 0;
  if (view === 'countdown' && !elements.controls.open) {
    countdown -= elapsed;
    const n = Math.max(0,Math.ceil(countdown));
    if (n !== lastCount) {
      lastCount = n; elements.digit.textContent = n || t('GO');
      audio.cue(n ? 'count' : 'go');
      if (n) announce(String(n));
    }
    if (countdown <= 0) {
      transition('race',false);
      elements.count.hidden = false; elements.count.querySelector('small').textContent = '';
      goUntil = now + .6; announce(t('Go!'));
    }
  } else if (view === 'race') {
    if (goUntil && now > goUntil) { elements.count.hidden = true; goUntil = 0; }
    if (now > noticeUntil) elements['race-notice'].hidden = true;
    accumulator += elapsed;
    while (accumulator + 1e-9 >= dt && view === 'race') {
      accumulator -= dt;
      previous = latest;
      engine.step(action.throttle,action.steer,action.brake,action.boost);
      latest = engine.snapshot();
      if (mission) {
        const priorIndex = mission.index;
        mission = engine.mission();
        if (mission.index > priorIndex && mission.status === 'active') notice(t('Gate cleared'),1.25,90);
      }
      displayedEvents |= latest.events;
      handleEvents(latest);
    }
  }
  renderer.render(displaySnapshot(), reducedMotion && view === 'menu' ? 0 : now);
  if (view !== 'menu') instrument(latest);
  audio.update(latest, view === 'race', action.throttle, action.boost && latest.boost > 0, !!mission && mission.timeLeft < 25);
  diagnostics.end(stamp, workStart, latest.ticks, renderer);
  requestAnimationFrame(frame);
}
$('mode').addEventListener('change',e => { mode = e.target.value === 'relay' ? 'relay' : 'race'; syncModeLabels(); });
$('profile').addEventListener('change',e => { profileId = Math.max(0,Math.min(2,Number(e.target.value) || 0)); syncModeLabels(); });
$('music-on').addEventListener('change',e => {
  audio.musicEnabled = e.target.checked;
  write('plitz.music',audio.musicEnabled ? 'on' : 'off');
  if (!audio.musicEnabled) audio.score?.stop();
});
elements.start.addEventListener('click',startRace);
elements.pause.addEventListener('click',() => { if (view === 'race') transition('paused'); });
elements.continue.addEventListener('click',() => view === 'finish' ? startRace() : resume());
elements.restart.addEventListener('click',startRace);
$('menu').addEventListener('click',menu);
elements['save-race'].addEventListener('click',saveRace);
elements['load-save'].addEventListener('click',loadRace);
$('audio').addEventListener('click',async () => {
  if (audioBusy) return;
  audioBusy = true;
  try {
    const enabled = await audio.toggle();
    $('audio-label').textContent = t(enabled ? 'Sound on' : 'Sound off');
    $('audio').setAttribute('aria-label', t(enabled ? 'Mute sound' : 'Enable sound'));
    $('audio').setAttribute('aria-pressed',String(enabled));
    $('audio-icon').setAttribute('href',enabled ? '#i-volume' : '#i-muted');
  } catch { announce(t('Audio playback is unavailable.')); }
  finally { audioBusy = false; }
});
$('help').addEventListener('click', () => {
  helpFromRace = view === 'race';
  if (helpFromRace) transition('paused',false);
  input.clear(); elements.controls.showModal();
});
$('close-help').addEventListener('click',() => elements.controls.close());
elements.controls.addEventListener('click', e => {
  if (e.target !== elements.controls) return;
  const r = elements.controls.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) elements.controls.close();
});
elements.controls.addEventListener('close',() => {
  if (helpFromRace && !document.hidden && view === 'paused') resume();
  helpFromRace = false;
});
document.addEventListener('visibilitychange', () => {
  lastFrame = undefined; accumulator = 0;
  if (!document.hidden) return;
  helpFromRace = false;
  if (view === 'race') transition('paused',false);
  if (view === 'countdown') menu();
  input.clear();
});
$('language').addEventListener('change', e => {
  setLanguage(e.target.value);
  $('audio-label').textContent = t(audio.enabled ? 'Sound on' : 'Sound off');
  $('audio').setAttribute('aria-label', t(audio.enabled ? 'Mute sound' : 'Enable sound'));
  if (engine && renderer) syncModeLabels();
  if (view === 'paused') transition('paused',false);
  if (view === 'finish') finishCopy();
});
async function boot() {
  try {
    engine = await createEngine();
    engine.reset(seed); latest = engine.snapshot();
    renderer = createRenderer($('world'),engine);
    renderer.setQuality(new URLSearchParams(globalThis.location?.search).get('quality'));
    drawMap();
    setRecordCategory(); syncModeLabels();
    transition('menu',false);
    requestAnimationFrame(frame);
  } catch (error) {
    console.error('Race initialization failed',error);
    $('start-label').textContent = t('Reload game');
    elements.start.disabled = false;
    elements.start.addEventListener('click',() => location.reload(),{once:true});
    const message = t('The race could not start. Reload to try again.');
    document.querySelector('#brief p').textContent = message;
    announce(message);
  }
}
boot();
