import {STRIDE} from '../../../graphics/mesh.js';
import {worldVS,worldFS,skyVS,skyFS} from './shaders.js';
import {linkProgram as program} from '../../../graphics/gl-program.js';
import {createMaterialPass} from '../../../graphics/material-renderer.js';
import {perspectiveCameraMatrix, sunMatrix} from '../../../graphics/camera.js';

const sun = [.66,.7,.3];
// Match the world shader's original clip coordinates, including their depth precision.
const near=.30007/(1.00048+1), far=.30007/(1.00048-1);
export function createGPU(gl) {
 const world=program(gl,worldVS,worldFS),sky=program(gl,skyVS,skyFS);
 let materials=null, lastMaterialStats=null;
 try { materials=createMaterialPass(gl,{shadowSize:512}); }
 catch(error){ console.warn('Using vertex-colored race props on this WebGL device.',error); }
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
 function release(mesh){
   materials?.release(mesh);
   const old=uploaded.get(mesh);if(old){gl.deleteBuffer(old);uploaded.delete(mesh);}
 }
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
  backend:'webgl',setSkyImage,usesMaterials:!!materials,
  get materialStats(){return lastMaterialStats;},
  release,
  render(c,items,w,h,props=[],lightCenter=c.eye){
   gl.viewport(0,0,w,h);gl.depthMask(true);gl.clear(gl.DEPTH_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
   gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,skyTexture);
   gl.useProgram(sky.prg);gl.bindBuffer(gl.ARRAY_BUFFER,full);gl.enableVertexAttribArray(sky.aCoord);gl.vertexAttribPointer(sky.aCoord,2,gl.FLOAT,false,0,0);
   sceneUniforms(sky,c);gl.uniform1i(sky.uSky,0);gl.uniform1i(sky.uHasSky,hasSky?1:0);gl.drawArrays(gl.TRIANGLES,0,3);gl.disableVertexAttribArray(sky.aCoord);
   gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.useProgram(world.prg);sceneUniforms(world,c);gl.uniform3fv(world.uEye,c.eye);
   for(const [n] of attrs)gl.enableVertexAttribArray(world[n]);
   for(const item of items)if(!item.flame&&!item.shadow)draw(item);
   lastMaterialStats=null;
   if(materials && props.length){
     for(const [n] of attrs)gl.disableVertexAttribArray(world[n]);
     materials.render({
       items:props,viewProjection:perspectiveCameraMatrix(c,near,far),eye:c.eye,
       lightDirection:sun,lightViewProjection:sunMatrix(lightCenter,sun,12),
     },{loadColor:true,loadDepth:true});
     lastMaterialStats={...materials.stats};
     gl.useProgram(world.prg);
     for(const [n] of attrs)gl.enableVertexAttribArray(world[n]);
   }
   gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
   for(const item of items)if(item.shadow)draw(item);
   gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
   for(const item of items)if(item.flame)draw(item);
   gl.depthMask(true);gl.disable(gl.BLEND);
   for(const [n] of attrs)gl.disableVertexAttribArray(world[n]);
  },
  dispose(){materials?.dispose();for(const b of uploaded.values())gl.deleteBuffer(b);uploaded.clear();gl.deleteBuffer(full);gl.deleteTexture(skyTexture);gl.deleteProgram(world.prg);gl.deleteProgram(sky.prg);}
 };
}
