import {STRIDE} from './mesh.js';
import {worldVS,worldFS,skyVS,skyFS} from './shaders.js';

function program(gl,vs,fs) {
 const shaders=[],prg=gl.createProgram();
 try {
   for(const [kind,src] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]) {
     const shader=gl.createShader(kind); shaders.push(shader);
     gl.shaderSource(shader,src); gl.compileShader(shader);
     if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
     gl.attachShader(prg,shader);
   }
   gl.linkProgram(prg);
   if(!gl.getProgramParameter(prg,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prg));
   const loc={prg};
   for(let i=0;i<gl.getProgramParameter(prg,gl.ACTIVE_UNIFORMS);i++){
     const n=gl.getActiveUniform(prg,i).name; loc[n]=gl.getUniformLocation(prg,n);
   }
   for(let i=0;i<gl.getProgramParameter(prg,gl.ACTIVE_ATTRIBUTES);i++){
     const n=gl.getActiveAttrib(prg,i).name; loc[n]=gl.getAttribLocation(prg,n);
   }
   return loc;
 }catch(error){gl.deleteProgram(prg);throw error;}
 finally{for(const s of shaders)gl.deleteShader(s);}
}
export function createGPU(gl) {
 const world=program(gl,worldVS,worldFS),sky=program(gl,skyVS,skyFS);
 const uploaded=new Map();
 let skyTexture=gl.createTexture(),hasSky=false;
 gl.bindTexture(gl.TEXTURE_2D,skyTexture);
 gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([0,0,0,255]));
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 function setSkyImage(image){
   gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,skyTexture);
   gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,image);hasSky=true;
 }
 const full=gl.createBuffer();
 gl.bindBuffer(gl.ARRAY_BUFFER,full);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
 gl.disable(gl.CULL_FACE);
 const attrs=[['aPos',3,0],['aNorm',3,3],['aColor',3,6],['aEm',1,9],['aKind',1,10]];
 function release(mesh){const old=uploaded.get(mesh);if(old){gl.deleteBuffer(old);uploaded.delete(mesh);}}
 function sceneUniforms(p,c){
   gl.uniform3fv(p.uForward,c.forward);gl.uniform3fv(p.uRight,c.right);gl.uniform3fv(p.uUp,c.up);
   gl.uniform2f(p.uLens,c.lensX,c.lensY);
 }
 function draw(item) {
   const {mesh,model}=item;
   if(!mesh.length)return;
   let b=uploaded.get(mesh);
   if(!b){
     b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,mesh,gl.STATIC_DRAW);uploaded.set(mesh,b);
   }else gl.bindBuffer(gl.ARRAY_BUFFER,b);
   for(const [n,sz,off] of attrs)gl.vertexAttribPointer(world[n],sz,gl.FLOAT,false,STRIDE*4,off*4);
   gl.uniform3fv(world.uOrigin,model.origin);gl.uniform3fv(world.uX,model.x);gl.uniform3fv(world.uY,model.y);gl.uniform3fv(world.uZ,model.z);
   gl.uniform1f(world.uFlame,item.flame||1);
   gl.drawArrays(gl.TRIANGLES,0,mesh.length/STRIDE);
 }
 return {
  backend:'webgl',setSkyImage,
  release,
  render(c,items,w,h){
   gl.viewport(0,0,w,h);gl.depthMask(true);gl.clear(gl.DEPTH_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
   gl.useProgram(sky.prg);gl.bindBuffer(gl.ARRAY_BUFFER,full);gl.enableVertexAttribArray(sky.aCoord);gl.vertexAttribPointer(sky.aCoord,2,gl.FLOAT,false,0,0);
   sceneUniforms(sky,c);gl.uniform1i(sky.uSky,0);gl.uniform1i(sky.uHasSky,hasSky?1:0);gl.drawArrays(gl.TRIANGLES,0,3);gl.disableVertexAttribArray(sky.aCoord);
   gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.useProgram(world.prg);sceneUniforms(world,c);gl.uniform3fv(world.uEye,c.eye);
   for(const [n] of attrs)gl.enableVertexAttribArray(world[n]);
   for(const item of items)if(!item.flame&&!item.shadow)draw(item);
   gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
   for(const item of items)if(item.shadow)draw(item);
   gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
   for(const item of items)if(item.flame)draw(item);
   gl.depthMask(true);gl.disable(gl.BLEND);
   for(const [n] of attrs)gl.disableVertexAttribArray(world[n]);
  },
  dispose(){for(const b of uploaded.values())gl.deleteBuffer(b);uploaded.clear();gl.deleteBuffer(full);gl.deleteTexture(skyTexture);gl.deleteProgram(world.prg);gl.deleteProgram(sky.prg);}
 };
}
