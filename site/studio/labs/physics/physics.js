// The browser projects the Rust body's pose. All integration, contacts and
// ray intersection run inside engine.wasm.
const $ = (id) => document.getElementById(id);
const canvas = $('viewport');
const ctx = canvas.getContext('2d');
const eye = [10.5, 9.3, 15.5], aim = [0.2, 1.35, 0.0];
const sub = (a,b) => a.map((x,i) => x-b[i]);
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const norm = (a) => { const l=Math.hypot(...a); return a.map(x=>x/l); };
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const fwd=norm(sub(aim,eye)), right=norm(cross(fwd,[0,1,0])), up=cross(right,fwd);
const faces=[[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]];
const signs=[[-1,-1,-1],[1,-1,-1],[-1,1,-1],[1,1,-1],[-1,-1,1],[1,-1,1],[-1,1,1],[1,1,1]];
let engine, width=1, height=1, focal=1, cx=0, cy=0, frozen=false, tickDebt=0, previous=0;
let selected=0, selectedUntil=0, frameNumber=0;
function projection(p){
  const local=sub(p,eye),depth=dot(local,fwd);
  return [cx+focal*dot(local,right)/depth,cy-focal*dot(local,up)/depth,depth];
}
function ray(x,y){const dx=(x-cx)/focal,dy=(cy-y)/focal;return norm(fwd.map((v,i)=>v+right[i]*dx+up[i]*dy));}
function polygon(points, fill, stroke, lineWidth=1) {
  ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
  ctx.closePath();
  if(fill){ ctx.fillStyle=fill;ctx.fill(); }
  if(stroke){ctx.lineWidth=lineWidth;ctx.strokeStyle=stroke;ctx.stroke();}
}
function line(a,b,color,weight=1){
  ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.stroke();
}
function rotate(v,[x,y,z,w]){
  const q=[x,y,z], t=cross(q,v).map(n=>n*2), c=cross(q,t);
  return v.map((n,i)=>n+w*t[i]+c[i]);
}
function floor(){
  const bg=ctx.createLinearGradient(0,0,0,height);
  bg.addColorStop(0,'#182b30');bg.addColorStop(.54,'#304a49');bg.addColorStop(1,'#172723');
  ctx.fillStyle=bg;ctx.fillRect(0,0,width,height);
  const corners=[[-9,-7.5],[9,-7.5],[9,7.5],[-9,7.5]];
  const edge=(y)=>corners.map(([x,z])=>projection([x,y,z]));
  polygon(edge(-.35),'#1d2b28','#526461');polygon(edge(0),'#48605b','#9cae95',1.25);
  for (let i=-8;i<=8;i++) line(projection([i,.01,-7.5]),projection([i,.01,7.5]),i%4?'#576d64':'#718577');
  for (let i=-7;i<=7;i++) line(projection([-9,.01,i]),projection([9,.01,i]),i%4?'#576d64':'#718577');
  for(let i=-8;i<8;i+=.72) polygon([[i,.02,6.8],[i+.28,.02,6.8],[i+.47,.02,7.1],[i+.19,.02,7.1]].map(projection),'#deac64');
}
function sphere(p,v,highlight){
  const screen=projection(p),r=focal*v.half[0]/screen[2], [x,y]=screen;
  const g=ctx.createRadialGradient(x-.34*r,y-.42*r,r*.08,x,y,r*1.1);
  g.addColorStop(0,highlight?'#fffbc6':'#e6eac7');g.addColorStop(.23,'#a9c6b1');g.addColorStop(.61,'#527a70');g.addColorStop(1,'#233b3b');
  ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  ctx.strokeStyle=highlight?'#ffeabc':'#c0d5bd';ctx.lineWidth=1;ctx.stroke();
}
function box(v,highlight,commands){
  const verts=signs.map(s=>{
    const rotated=rotate(s.map((x,i)=>x*v.half[i]),v.q);return v.p.map((x,i)=>x+rotated[i]);
  });
  for(const face of faces){
    const a=verts[face[0]],b=verts[face[1]],c=verts[face[2]], normal=norm(cross(sub(b,a),sub(c,a)));
    // Winding of the cube faces is inward. The sign test selects the visible half.
    if(dot(normal,sub(eye,a))>=0) continue;
    const brightness=Math.max(0,dot(normal,[-.35,-.86,.37]));
    const pts=face.map(i=>projection(verts[i]));
    const value=v.dynamic ? [126,73,44] : [43,62,64];
    const color='rgb('+value.map((n,i)=>Math.round(n+brightness*(v.dynamic?[103,92,61]:[74,85,79])[i])).join(',')+')';
    commands.push({depth:pts.reduce((s,p)=>s+p[2],0)/4,draw(){
      polygon(pts,color,highlight?'#ffe5a9':v.dynamic?'#67452e':'#324746',1.2);
      if(v.dynamic) {
        const center=pts.reduce((s,p)=>[s[0]+p[0]/4,s[1]+p[1]/4],[0,0]);
        const inset=pts.map(p=>[center[0]+(p[0]-center[0])*.79,center[1]+(p[1]-center[1])*.79]);
        polygon(inset,null,'rgba(62,42,31,.69)',1);
        line(inset[0],inset[2],'rgba(61,43,32,.43)',1.15);
        line(inset[1],inset[3],'rgba(61,43,32,.43)',1.15);
      }
    }});
  }
}
function readWorld(){
  const ptr=engine.pg_lab_ptr(),count=engine.pg_lab_count();
  const data=new Float32Array(engine.memory.buffer,ptr,count*13), out=[];
  for(let i=0;i<count;i++){
    const o=i*13;out.push({id:data[o],kind:data[o+1],dynamic:!!data[o+2],
      p:[...data.subarray(o+3,o+6)],q:[...data.subarray(o+6,o+10)],half:[...data.subarray(o+10,o+13)]});
  }
  return out;
}
function draw(){
  floor();
  const bodies=readWorld(),bobID=engine.pg_lab_bob(), draws=[];
  for(const v of bodies){
    if(!v.dynamic)continue;
    const pts=[];
    for(let i=0;i<16;i++){const t=i*Math.PI/8;pts.push(projection([v.p[0]+.25+v.half[0]*1.32*Math.cos(t),.02,v.p[2]+.17+v.half[2]*1.32*Math.sin(t)]));}
    polygon(pts,'rgba(10,24,23,'+Math.max(.05,.30-v.p[1]*.03)+')');
  }
  for(const v of bodies){
    if(v.id===1)continue;
    const highlight=v.id===selected && performance.now()<selectedUntil;
    if(v.id===bobID){
      const a=projection([2.85,5.06,-2.25]),b=projection(v.p);
      draws.push({depth:(a[2]+b[2])/2+.035,draw:()=>line(a,b,'#cfddca',2)});
    }
    if(v.kind===1){draws.push({depth:projection(v.p)[2],draw:()=>sphere(v.p,v,highlight)});}
    else box(v,highlight,draws);
  }
  draws.sort((a,b)=>b.depth-a.depth).forEach(c=>c.draw());
  if(frameNumber++%8===0){
    $('bodies').textContent=bodies.filter(v=>v.dynamic).length;
    $('contacts').textContent=engine.pg_lab_contacts();
  }
}
function resize(){
  const rect=canvas.getBoundingClientRect();
  width=rect.width;height=rect.height;
  const dpr=Math.min(devicePixelRatio||1,2); canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  focal=Math.min(height*1.41,width*1.28);cx=width*.5;cy=height*.53;
}
function loop(now){
  if(!previous)previous=now;
  const elapsed=Math.min(.12,(now-previous)/1000); previous=now;
  if(!frozen){ tickDebt+=elapsed;while(tickDebt>=1/60){engine.pg_lab_step();tickDebt-=1/60;} }
  draw();requestAnimationFrame(loop);
}
function pause(state){
  frozen=state;tickDebt=0;$('pause').setAttribute('aria-pressed',String(state));$('pause').textContent=state?'Resume':'Pause';$('status').textContent=state?'Paused':'Live · 60 Hz';
}
async function init(){
  const response=await fetch(new URL('../../../engine.wasm',import.meta.url));if(!response.ok)throw new Error('Engine unavailable');
  const {instance}=await WebAssembly.instantiate(await response.arrayBuffer(),{});engine=instance.exports;
  if(typeof engine.pg_lab_step!=='function')throw new Error('Physics module missing');
  resize();engine.pg_lab_reset();pause(false);
  for(const [i,id] of ['cube','ball','launch'].entries()){$(id).onclick=()=>{engine.pg_lab_spawn(i);pause(false);};}
  $('pause').onclick=()=>pause(!frozen);
  $('reset').onclick=()=>{engine.pg_lab_reset();$('gravity').value='-9.81';pause(false);};
  $('gravity').onchange=()=>engine.pg_lab_gravity(Number($('gravity').value));
  canvas.addEventListener('pointerdown',e=>{const r=canvas.getBoundingClientRect();const d=ray(e.clientX-r.left,e.clientY-r.top);
    const picked=engine.pg_lab_push(...eye,...d);if(picked){selected=picked;selectedUntil=performance.now()+600;pause(false);}});
  document.querySelectorAll('button,select').forEach(e=>e.disabled=false);
  new ResizeObserver(resize).observe(canvas);
  document.addEventListener('visibilitychange',()=>{previous=0;tickDebt=0;});
  requestAnimationFrame(loop);
}
init().catch(e=>{$('status').textContent=e.message;});
