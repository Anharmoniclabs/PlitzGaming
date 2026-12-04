/** Host adapter for ABI v1. All time advancement, opponent AI and race rules are in Rust. */
const HEADER = 20;
const RIVAL_WORDS = 5;
const PAD_WORDS = 5;
const COURSE_KEY = 'plitz.course.v1';

async function loadWasm(bytes) {
  if (bytes) return (await WebAssembly.instantiate(bytes, {})).instance;
  const response = await fetch(new URL('../../engine.wasm', import.meta.url));
  if (!response.ok) throw new Error(`Engine download failed (HTTP ${response.status}).`);
  if (typeof WebAssembly.instantiateStreaming === 'function' &&
      response.headers.get('content-type')?.split(';')[0].trim() === 'application/wasm') {
    return (await WebAssembly.instantiateStreaming(response, {})).instance;
  }
  return (await WebAssembly.instantiate(await response.arrayBuffer(), {})).instance;
}

function savedCourse(storage, capacity) {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const encoded = store?.getItem(COURSE_KEY);
    if (!encoded || encoded.length > 4 * Math.ceil(capacity / 3)) return null;
    return Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  } catch {
    // Browser storage can be unavailable in private or embedded contexts.
    return null;
  }
}

export async function createEngine({ seed = 1, bytes, storage } = {}) {
  const instance = await loadWasm(bytes);
  const api = instance.exports;
  if (api.pg_abi_version?.() !== 1) throw new Error('Unsupported Plitz engine ABI.');
  api.pg_reset(seed >>> 0);
  const wordCount = api.pg_snapshot_len();
  if (wordCount < HEADER || (wordCount - HEADER) % RIVAL_WORDS !== 0) {
    throw new Error('Invalid engine snapshot layout.');
  }
  const capacity = api.pg_transfer_capacity();
  let cachedPads;

  const readPads = () => {
    const count = api.pg_pad_count();
    const ptr = api.pg_pads_ptr();
    const buffer = api.memory.buffer;
    const data = new Float32Array(buffer, ptr, count * PAD_WORDS);
    const ids = new Uint32Array(buffer, ptr, count * PAD_WORDS);
    const result = [];
    for (let i = 0; i < data.length; i += PAD_WORDS) {
      result.push(Object.freeze({
        id: ids[i], s: data[i+1], lateral: data[i+2], halfWidth: data[i+3], charge: data[i+4]
      }));
    }
    return Object.freeze(result);
  };

  const transfer = (input, commit) => {
    if (!(input instanceof Uint8Array) || input.byteLength > capacity) return false;
    const ptr = api.pg_transfer_ptr();
    new Uint8Array(api.memory.buffer, ptr, input.byteLength).set(input);
    return commit(input.byteLength) === 1;
  };

  function setCourse(input) {
    if (!transfer(input, api.pg_course_replace)) return false;
    cachedPads = readPads(); cachedTargets=undefined;
    return true;
  }

  const keyDecoder = new TextDecoder();
  function describeEvent(events) {
    if (!events) return null;
    const ptr = api.pg_describe_event(events >>> 0);
    if (!ptr) return null;
    const buffer = api.memory.buffer;
    const header = new DataView(buffer, ptr, 12);
    const length = header.getUint32(0, true);
    return {
      key: keyDecoder.decode(new Uint8Array(buffer, ptr + 12, length)),
      duration: header.getUint32(4, true) / 1000,
      priority: header.getUint32(8, true),
    };
  }

  function setRules(source) {
    if (typeof source !== 'string' || source.length > capacity) return false;
    return transfer(new TextEncoder().encode(source), api.pg_script_replace);
  }

  function rigPose(seconds, blend = 1) {
    const ptr = api.pg_rig_sample(seconds, blend);
    return new Float32Array(api.memory.buffer, ptr, 6).slice();
  }

  function save() {
    const size = api.pg_session_save();
    const ptr = api.pg_transfer_ptr();
    return new Uint8Array(api.memory.buffer, ptr, size).slice();
  }

  const profiles = ['balanced','agile','heavy','custom'];
  function profile() {
    const [id,thrust,boostThrust,brake,steering,drag] = Array.from({length:6},(_,i)=>api.pg_profile_value(i));
    return {id,key:profiles[id],thrust,boostThrust,brake,steering,drag};
  }
  function setProfile(spec) {
    if (spec && typeof spec === 'object') {
      const fields = [spec.thrust,spec.boostThrust,spec.brake,spec.steering,spec.drag];
      return fields.every(Number.isFinite) && api.pg_profile_custom(...fields)===1;
    }
    const id = typeof spec === 'string' ? profiles.indexOf(spec) : spec;
    return Number.isInteger(id) && id>=0 && id<=2 && api.pg_profile_set(id)===1;
  }
  let cachedTargets;
  function mission() {
    const field = i => api.pg_mission_value(i,0);
    const status = ['idle','active','complete','expired'][field(0)];
    const index=field(1), total=field(2), deadlineTicks=field(3), spent=field(4);
    if (!cachedTargets) cachedTargets=Object.freeze(Array.from({length:total},(_,i)=>{
      const id=api.pg_mission_value(5,i);
      return cachedPads.find(p=>p.id===id);
    }));
    return {status,active:status==='active',index,total,targets:cachedTargets,
      next:status==='active' ? cachedTargets[index] : null,deadlineTicks,
      timeLeft:(deadlineTicks-spent)/60,elapsed:spent/60};
  }
  function startMission(config) {
    let ok;
    if(typeof config==='string') {
      if(!config.length || config.length>2048) return false;
      ok=transfer(new TextEncoder().encode(config),api.pg_mission_source);
    } else {
      if(config!=null && typeof config!=='object')return false;
      const ids=config?.targetIds ?? [...cachedPads].sort((a,b)=>a.s-b.s).slice(0,3).map(p=>p.id);
      const seconds=config?.seconds ?? 95;
      if(!Array.isArray(ids) || !ids.length || ids.length>16 || !ids.every(id=>Number.isInteger(id)&&id>=0&&id<=0xffffffff)
         || !Number.isFinite(seconds) || seconds<=0 || seconds>3600) return false;
      const defaultAsset=config===undefined && ids.length===3 && ids.every((n,i)=>n===i+1);
      if(defaultAsset) ok=api.pg_mission_source(0)===1;
      else {
        const bytes=new Uint8Array(ids.length*4), view=new DataView(bytes.buffer);
        ids.forEach((id,i)=>view.setUint32(i*4,id,true));
        ok=transfer(bytes,()=>api.pg_mission_start(ids.length,Math.max(1,Math.round(seconds*60))));
      }
    }
    if(ok)cachedTargets=undefined;
    return ok;
  }
  function clearMission(){api.pg_mission_clear();cachedTargets=undefined;}
  function restore(input){const ok=transfer(input,api.pg_session_restore);if(ok)cachedTargets=undefined;return ok;}

  function snapshot() {
    const ptr = api.pg_snapshot_ptr();
    const f = new Float32Array(api.memory.buffer, ptr, wordCount);
    const opponents = [];
    for (let i = HEADER; i < f.length; i += RIVAL_WORDS) {
      opponents.push({s: f[i], lateral: f[i+1], speed: f[i+2], id: f[i+3], distance: f[i+4]});
    }
    return {
      s: f[0], distance: f[1], lateral: f[2], speed: f[3], lap: f[4], time: f[5],
      boost: f[6], roll: f[7], y: f[8], steer: f[9], finished: f[10] === 1,
      events: f[11], place: f[12], phase: f[13], last_lap: f[14], best_lap: f[15],
      lap_time: f[16], yaw: f[17], ticks: f[18], visible: f[19], opponents, pads: cachedPads,
    };
  }

  const custom = savedCourse(storage, capacity);
  if (!custom || !setCourse(custom)) cachedPads = readPads();

  return {
    step(throttle, steer, brake, boost) { api.pg_step(throttle, steer, brake, boost ? 1 : 0); },
    reset(seed = 1) { api.pg_reset(seed >>> 0); cachedTargets=undefined; },
    setPaused(paused) { api.pg_pause(paused ? 1 : 0); },
    snapshot, save, restore, profile, setProfile, mission, startMission, clearMission, setCourse, describeEvent, setRules, rigPose,
    pads: () => cachedPads,
    trackCurve: api.pg_track_curve,
    trackHeight: api.pg_track_height,
    trackBank: api.pg_track_bank,
  };
}
