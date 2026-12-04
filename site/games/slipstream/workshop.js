import { createEngine } from '../../engine/api/engine.js';
import { encodeCourse } from '../../engine/api/course-pack.js';

const el = id => document.getElementById(id);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const key = 'plitz.course.v1';
const map = el('layout');
const ctx = map.getContext('2d');
let engine, defaults, pads = [], selected = 0, undo = [], redo = [], drag;
const note = (message, error = false) => {
  el('status').textContent = message;
  el('status').dataset.error = String(error);
};
const copy = list => list.map(p => ({ ...p }));
const active = () => pads.find(p => p.id === selected);
function replace(next, id = selected) {
  const bytes = encodeCourse(next);
  if (!engine.setCourse(bytes)) throw Error('The engine rejected this course. Change was discarded.');
  pads = copy(engine.pads());
  selected = pads.some(p => p.id === id) ? id : (pads[0]?.id ?? 0);
  refresh();
}
function edit(next, id) {
  const previous = {pads:copy(pads), id:selected};
  try {
    replace(next, id);
    undo.push(previous); undo = undo.slice(-64); redo = [];
    refresh(); note('Edited layout. Save to use it in the race.');
  } catch (e) { refresh(); note(e.message,true); }
}
function restore(from, to) {
  if (!from.length) return;
  to.push({pads:copy(pads), id:selected});
  const state = from.pop(); replace(state.pads, state.id); note('Layout updated.');
}
function refresh() {
  const selector = el('selector');
  selector.replaceChildren(...pads.map(p => new Option('Pad ' + p.id, String(p.id))));
  selector.value = String(selected);
  el('count').textContent = pads.length + (pads.length === 1 ? ' pad' : ' pads');
  el('config').disabled = !active();
  el('undo').disabled = !undo.length; el('redo').disabled = !redo.length;
  el('add').disabled = pads.length >= 64;
  const p = active();
  for (const prop of ['s','lateral','halfWidth','charge']) {
    el(prop).value = p ? Number((p[prop] * (prop === 'charge' ? 100 : 1)).toFixed(2)) : '';
  }
  draw();
}
function viewport() {
  const w = map.clientWidth, h = map.clientHeight;
  return {w,h, l:44,r:w-18,t:25,b:h-32};
}
function pixel(p,v) {
  return {x:v.l+p.s/3600*(v.r-v.l),y:v.t+(p.lateral+8)/16*(v.b-v.t)};
}
function draw() {
  const v = viewport(), dpr = Math.min(devicePixelRatio || 1, 2);
  if (!v.w || !v.h || !ctx) return;
  map.width = Math.round(v.w*dpr); map.height = Math.round(v.h*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle = '#172224'; ctx.fillRect(v.l,v.t,v.r-v.l,v.b-v.t);
  ctx.font = '11px ui-monospace,monospace'; ctx.lineWidth = 1;
  for (let i=0; i<=6; i++) {
    const x=v.l+(v.r-v.l)*i/6;
    ctx.fillStyle='#34474a';ctx.fillRect(x,v.t,1,v.b-v.t);
    ctx.fillStyle='#a9bcb8';ctx.textAlign='center';ctx.fillText(String(i*600), x, v.h-10);
  }
  for (let i=0; i<=4; i++) {
    const y=v.t+(v.b-v.t)*i/4;
    ctx.fillStyle=i===2?'#657c78':'#34474a';ctx.fillRect(v.l,y,v.r-v.l,1);
    ctx.fillStyle='#a9bcb8';ctx.textAlign='right';ctx.fillText((i*4-8)+' m',v.l-7,y+4);
  }
  for (const p of pads) {
    const {x,y}=pixel(p,v), h=p.halfWidth/8*(v.b-v.t);
    ctx.fillStyle=p.id===selected?'#ff855f':'#62dac5';
    ctx.fillRect(x-4,y-h/2,8,h);
    ctx.beginPath();ctx.moveTo(x+4,y-5);ctx.lineTo(x+11,y);ctx.lineTo(x+4,y+5);ctx.fill();
    if (p.id===selected) {
      ctx.strokeStyle='#fff4dd';ctx.strokeRect(x-7,y-h/2-3,14,h+6);
    }
  }
}
function at(event) {
  const box=map.getBoundingClientRect(),v=viewport();
  const x=(event.clientX-box.left)*v.w/box.width,y=(event.clientY-box.top)*v.h/box.height;
  return {x,y,s:Math.round(clamp((x-v.l)/(v.r-v.l)*3600,0,3599.99)*100)/100,
    lateral:Math.round(clamp((y-v.t)/(v.b-v.t)*16-8,-7.75,7.75)*100)/100};
}
function add(s,lateral) {
  if (pads.length >= 64) return note('The circuit already has 64 pads.',true);
  let id=1; const ids=new Set(pads.map(p=>p.id)); while(ids.has(id)) id++;
  edit([...pads,{id,s,lateral:clamp(lateral,-6,6),halfWidth:2,charge:.3}],id);
}
map.addEventListener('pointerdown',e=>{
  if (!engine || drag) return;
  const pos=at(e),v=viewport();
  if(pos.x<v.l || pos.x>v.r || pos.y<v.t || pos.y>v.b) return;
  const candidates=pads.filter(p=>{const {x,y}=pixel(p,v);return Math.abs(pos.x-x)<16&&Math.abs(pos.y-y)<(p.halfWidth/16*(v.b-v.t)+10);});
  if(!candidates.length){add(pos.s,pos.lateral);return;}
  const p=candidates.sort((a,b)=>Math.abs(a.s-pos.s)-Math.abs(b.s-pos.s))[0];
  selected=p.id;drag={before:copy(pads),id:p.id,pointer:e.pointerId,start:pos};map.setPointerCapture(e.pointerId);refresh();
});
map.addEventListener('pointermove',e=>{
  if(!drag||e.pointerId!==drag.pointer)return;
  const pos=at(e),p=active();
  if(!drag.moved&&Math.hypot(pos.x-drag.start.x,pos.y-drag.start.y)<3)return;
  drag.moved=true; p.s=pos.s;p.lateral=clamp(pos.lateral,-8+p.halfWidth,8-p.halfWidth);
  draw();
});
function stopDrag(e,keep) {
  if(!drag||e.pointerId!==drag.pointer)return;
  const before=drag.before,id=drag.id,moved=drag.moved,next=copy(pads);drag=null;pads=before;
  if(keep&&moved)edit(next,id);else refresh();
}
map.addEventListener('pointerup',e=>stopDrag(e,true));
map.addEventListener('pointercancel',e=>stopDrag(e,false));
el('selector').onchange=e=>{selected=Number(e.target.value);refresh();};
for(const name of ['s','lateral','halfWidth','charge'])el(name).onchange=()=>{
  if(!el(name).value.trim()||!el(name).checkValidity()){refresh();return note('Enter a value in the displayed range.',true);}
  const next=copy(pads),p=next.find(p=>p.id===selected);
  p[name]=Number(el(name).value)/(name==='charge'?100:1);
  edit(next,selected);
};
el('undo').onclick=()=>restore(undo,redo);el('redo').onclick=()=>restore(redo,undo);
el('add').onclick=()=>add(active()?(active().s+150)%3600:180,0);
el('remove').onclick=()=>edit(pads.filter(p=>p.id!==selected));
el('defaults').onclick=()=>edit(copy(defaults));
function persist() {
  try {
    const bytes=encodeCourse(pads);
    localStorage.setItem(key,btoa(String.fromCharCode(...bytes)));note('Layout saved on this device.');
    return true;
  } catch {note('Could not save on this device. Export the pack to keep your edits.',true);return false;}
}
el('save').onclick=persist;el('drive').onclick=()=>{if(persist())location.href='./';};
el('export').onclick=()=>{
  const url=URL.createObjectURL(new Blob([encodeCourse(pads)],{type:'application/octet-stream'}));
  const a=document.createElement('a');a.href=url;a.download='meridian.pack';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
el('import').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  try{
    if(file.size>4096)throw Error('Course packs must fit in 4096 bytes.');
    const previous={pads:copy(pads),id:selected};
    if(!engine.setCourse(new Uint8Array(await file.arrayBuffer())))throw Error('The engine rejected this pack. Check the format and checksum.');
    pads=copy(engine.pads());selected=pads[0]?.id??0;
    undo.push(previous);undo=undo.slice(-64);redo=[];refresh();note('Imported layout. Save to use it in the race.');
  }catch(err){note(err.message,true);}finally{e.target.value='';}
};
new ResizeObserver(draw).observe(map);
async function boot() {
  engine=await createEngine({storage:null});defaults=copy(engine.pads());
  let hadError=false;
  try {
    const saved=localStorage.getItem(key);
    if(saved){if(saved.length>5464)throw Error(); hadError=!engine.setCourse(Uint8Array.from(atob(saved),c=>c.charCodeAt(0)));}
  }catch{hadError=true;}
  pads=copy(engine.pads());selected=pads[0]?.id??0;
  for(const id of ['save','drive','add','export','import','defaults'])el(id).disabled=false;
  refresh();note(hadError?'Opened the original layout. The saved copy could not be read.':'Engine ready.',hadError);
}
boot().catch(e=>note('Engine could not start. '+e.message,true));
