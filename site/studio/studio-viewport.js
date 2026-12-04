import { MaterialRenderer, makeMaterialMesh } from '../graphics/material-renderer.js';
import { readProp } from '../graphics/prop-mesh.js';
import { parseGltf } from '../graphics/gltf.js';
import { STRIDE } from '../graphics/mesh.js';

const IDENTITY = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
const SUN = [0.45, 0.85, 0.3];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function multiplyMatrices(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) {
    for (let k = 0; k < 4; k++) out[column * 4 + row] += a[k * 4 + row] * b[column * 4 + k];
  }
  return out;
}

export function transformPoint(matrix, x, y, z) {
  return [matrix[0]*x + matrix[4]*y + matrix[8]*z + matrix[12],
    matrix[1]*x + matrix[5]*y + matrix[9]*z + matrix[13],
    matrix[2]*x + matrix[6]*y + matrix[10]*z + matrix[14]];
}

function normalTransform(matrix) {
  const a=matrix[0],b=matrix[1],c=matrix[2],d=matrix[4],e=matrix[5],f=matrix[6],g=matrix[8],h=matrix[9],i=matrix[10];
  const x=e*i-f*h,y=f*g-d*i,z=d*h-e*g,det=a*x+b*y+c*z;
  if (Math.abs(det) < 1e-12) return [1,0,0,0,1,0,0,0,1];
  return [x/det,y/det,z/det,(h*c-i*b)/det,(i*a-g*c)/det,(g*b-h*a)/det,(b*f-c*e)/det,(c*d-a*f)/det,(a*e-b*d)/det];
}

export function skinPrimitive(primitive, skin, worlds, target = null) {
  const vertices = target ?? makeMaterialMesh(primitive);
  const matrices = skin.joints.map((joint, index) => multiplyMatrices(
    worlds.subarray(joint*16, joint*16+16), skin.inverseBindMatrices.subarray(index*16,index*16+16)));
  const normals = matrices.map(normalTransform);
  for (let vertex = 0; vertex < primitive.positions.length/3; vertex++) {
    const p=vertex*3, q=vertex*4, dst=vertex*11;
    let x=0,y=0,z=0,nx=0,ny=0,nz=0;
    for (let influence=0; influence<4; influence++) {
      const weight=primitive.weights[q+influence];
      if (!weight) continue;
      const joint=primitive.joints[q+influence], matrix=matrices[joint], normal=normals[joint];
      if (!matrix) throw new RangeError('Skin joint index exceeds its joint palette.');
      const px=primitive.positions[p],py=primitive.positions[p+1],pz=primitive.positions[p+2];
      x+=(matrix[0]*px+matrix[4]*py+matrix[8]*pz+matrix[12])*weight;
      y+=(matrix[1]*px+matrix[5]*py+matrix[9]*pz+matrix[13])*weight;
      z+=(matrix[2]*px+matrix[6]*py+matrix[10]*pz+matrix[14])*weight;
      const a=primitive.normals[p],b=primitive.normals[p+1],c=primitive.normals[p+2];
      nx+=(normal[0]*a+normal[3]*b+normal[6]*c)*weight;
      ny+=(normal[1]*a+normal[4]*b+normal[7]*c)*weight;
      nz+=(normal[2]*a+normal[5]*b+normal[8]*c)*weight;
    }
    const magnitude=Math.hypot(nx,ny,nz)||1;
    vertices.vertices[dst]=x; vertices.vertices[dst+1]=y; vertices.vertices[dst+2]=z;
    vertices.vertices[dst+3]=nx/magnitude; vertices.vertices[dst+4]=ny/magnitude; vertices.vertices[dst+5]=nz/magnitude;
  }
  vertices.version=(vertices.version??0)+1;
  return vertices;
}

function objectMatrix(object) {
  const [x,y,z]=object.rotation.map(value=>value*Math.PI/180),[sx,sy,sz]=object.scale;
  const cx=Math.cos(x),cy=Math.cos(y),cz=Math.cos(z),ax=Math.sin(x),ay=Math.sin(y),az=Math.sin(z);
  return new Float32Array([
    cz*cy*sx,az*cy*sx,-ay*sx,0,
    (cz*ay*ax-az*cx)*sy,(az*ay*ax+cz*cx)*sy,cy*ax*sy,0,
    (cz*ay*cx+az*ax)*sz,(az*ay*cx-cz*ax)*sz,cy*cx*sz,0,
    ...object.position,1,
  ]);
}

function placement(position, scale) {
  return new Float32Array([scale[0],0,0,0,0,scale[1],0,0,0,0,scale[2],0,...position,1]);
}

function rgba(hex) {
  const value=Number.parseInt(hex.slice(1),16);
  return [((value>>16)&255)/255,((value>>8)&255)/255,(value&255)/255,1];
}

function decodeBase64(data) {
  const binary=atob(data),bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  return bytes;
}

function boxMesh() {
  const positions=[], normals=[], uvs=[], indices=[];
  const faces=[
    [[0,0,-1],[[-.5,0,-.5],[-.5,1,-.5],[.5,1,-.5],[.5,0,-.5]]],
    [[0,0,1],[[.5,0,.5],[.5,1,.5],[-.5,1,.5],[-.5,0,.5]]],
    [[-1,0,0],[[-.5,0,.5],[-.5,1,.5],[-.5,1,-.5],[-.5,0,-.5]]],
    [[1,0,0],[[.5,0,-.5],[.5,1,-.5],[.5,1,.5],[.5,0,.5]]],
    [[0,1,0],[[-.5,1,-.5],[-.5,1,.5],[.5,1,.5],[.5,1,-.5]]],
    [[0,-1,0],[[-.5,0,.5],[-.5,0,-.5],[.5,0,-.5],[.5,0,.5]]],
  ];
  for(const [normal,points] of faces){const offset=positions.length/3;for(const point of points){positions.push(...point);normals.push(...normal);}uvs.push(0,1,0,0,1,0,1,1);indices.push(offset,offset+1,offset+2,offset,offset+2,offset+3);}
  return makeMaterialMesh({positions,normals,uvs,indices});
}

function sphereMesh() {
  const positions=[],normals=[],uvs=[],indices=[],segments=16,rings=10;
  for(let j=0;j<=rings;j++)for(let i=0;i<=segments;i++){
    const a=i/segments*Math.PI*2,b=j/rings*Math.PI,normal=[Math.sin(b)*Math.cos(a),Math.cos(b),Math.sin(b)*Math.sin(a)];
    positions.push(normal[0]*.5,normal[1]*.5+.5,normal[2]*.5);normals.push(...normal);uvs.push(i/segments,j/rings);
  }
  for(let j=0;j<rings;j++)for(let i=0;i<segments;i++){const a=j*(segments+1)+i,b=a+segments+1;indices.push(a,b,a+1,b,b+1,a+1);}
  return makeMaterialMesh({positions,normals,uvs,indices});
}

function planeMesh() {
  return makeMaterialMesh({positions:[-1,0,-1,1,0,-1,1,0,1,-1,0,1],normals:[0,1,0,0,1,0,0,1,0,0,1,0],uvs:[0,0,1,0,1,1,0,1],indices:[0,2,1,0,3,2]});
}

function gridMesh() {
  const positions=[],normals=[],colors=[];
  function quad(points,color){for(const i of [0,1,2,0,2,3]){positions.push(...points[i]);normals.push(0,1,0);colors.push(...color);}}
  for(let i=-100;i<=100;i++){
    const width=i===0?.026:.012;
    const c=i===0?[.35,.22,.20]:i%5===0?[.22,.27,.29]:[.16,.20,.22];
    quad([[i-width,-.012,-100],[i+width,-.012,-100],[i+width,-.012,100],[i-width,-.012,100]],c);
    quad([[-100,-.011,i-width],[100,-.011,i-width],[100,-.011,i+width],[-100,-.011,i+width]],i===0?[.20,.27,.37]:c);
  }
  return makeMaterialMesh({positions,normals,colors});
}

function flattenWorlds(model) {
  const worlds=new Float32Array(model.nodes.length*16);
  model.nodes.forEach((node,index)=>worlds.set(node.worldMatrix,index*16));
  return worlds;
}

function boundsOfItems(items) {
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const item of items){
    const vertices=item.mesh.vertices,matrix=item.model??IDENTITY;
    for(let i=0;i<vertices.length;i+=11){const p=transformPoint(matrix,vertices[i],vertices[i+1],vertices[i+2]);for(let a=0;a<3;a++){min[a]=Math.min(min[a],p[a]);max[a]=Math.max(max[a],p[a]);}}
  }
  return Number.isFinite(min[0])?{min,max}:null;
}

export class StudioViewport {
  constructor(canvas,{onInvalidate=()=>{},onError=()=>{}}={}) {
    this.canvas=canvas;
    this.renderer=new MaterialRenderer(canvas,{shadowSize:1024,allowShadowFallback:true});
    this.onInvalidate=onInvalidate;
    this.onError=onError;
    this.resources=new Map();
    this.box=boxMesh();this.sphere=sphereMesh();this.plane=planeMesh();this.grid=gridMesh();
    this.pose=new Map();this.lastItems=[];this.disposed=false;
    this.options={view:'scene',zoom:1,panX:0,panY:0,width:1,height:1};
    this.onContextRestored=()=>this.onInvalidate();
    canvas.addEventListener('webglcontextrestored',this.onContextRestored);
  }
  get stats(){return this.renderer.stats;}
  get ready(){return this.renderer.ready;}
  getModel(id){return this.resources.get(id)?.model??null;}
  modelBounds(id){const bounds=this.resources.get(id)?.bounds;return bounds?bounds.max.map((value,index)=>value-bounds.min[index]):null;}
  getModelBounds(id){return this.resources.get(id)?.bounds??null;}
  async readyAssets(){await Promise.all([...this.resources.values()].map(resource=>resource.loading));}

  setModelPose(id,worldMatrices) {
    const resource=this.resources.get(id);
    if(!resource?.model)return;
    if(worldMatrices===null){this.pose.delete(id);return;}
    if(!(worldMatrices instanceof Float32Array)||worldMatrices.length!==resource.model.nodes.length*16||!worldMatrices.every(Number.isFinite))throw new RangeError('Model pose must contain one finite matrix per node.');
    this.pose.set(id,new Float32Array(worldMatrices));
  }

  load(project) {
    const wanted=new Set();
    for(const object of project.objects){
      if(!object.asset)continue;
      wanted.add(object.id);
      const existing=this.resources.get(object.id);
      if(existing?.data===object.asset.data&&existing?.mime===object.asset.mime)continue;
      if(existing)this.releaseResource(existing);
      this.pose.delete(object.id);
      const resource={data:object.asset.data,mime:object.asset.mime,meshes:[],textures:[],images:[],materialTextures:new Map(),loading:Promise.resolve()};
      this.resources.set(object.id,resource);
      if(object.type==='mesh'){
        const raw=readProp(decodeBase64(object.asset.data)),positions=[],normals=[],colors=[];
        for(let i=0;i<raw.length;i+=STRIDE){positions.push(...raw.subarray(i,i+3));normals.push(...raw.subarray(i+3,i+6));colors.push(...raw.subarray(i+6,i+9));}
        resource.meshes=[makeMaterialMesh({positions,normals,colors})];
        resource.bounds=boundsOfItems([{mesh:resource.meshes[0]}]);
      }else if(object.type==='image'){
        resource.loading=this.decodeImage(resource,decodeBase64(object.asset.data),object.asset.mime,0);
      }else if(object.type==='model'){
        resource.model=parseGltf(decodeBase64(object.asset.data));
        resource.worlds=flattenWorlds(resource.model);
        resource.primitives=[];
        const staticMeshes=new Map();
        const active=new Set();
        const visit=index=>{if(active.has(index))return;active.add(index);for(const child of resource.model.nodes[index].children)visit(child);};
        resource.model.sceneRoots.forEach(visit);
        for(const nodeIndex of active){
          const node=resource.model.nodes[nodeIndex];
          if(node.mesh===undefined)continue;
          for(const primitive of resource.model.meshes[node.mesh].primitives){
            const skin=node.skin===undefined?null:resource.model.skins[node.skin];
            let mesh=skin?skinPrimitive(primitive,skin,resource.worlds):staticMeshes.get(primitive);
            if(!mesh){mesh=makeMaterialMesh(primitive);staticMeshes.set(primitive,mesh);}
            if(!resource.meshes.includes(mesh))resource.meshes.push(mesh);
            resource.primitives.push({mesh,primitive,nodeIndex,skin,lastWorlds:resource.worlds,material:resource.model.materials[primitive.material]});
          }
        }
        resource.bounds=boundsOfItems(resource.primitives.map(entry=>({mesh:entry.mesh,model:entry.skin?IDENTITY:resource.model.nodes[entry.nodeIndex].worldMatrix})));
        resource.loading=Promise.all(resource.model.images.map((image,index)=>this.decodeImage(resource,image.bytes,image.mime,index)));
      }
      resource.loading.catch(error=>this.onError(`Could not load ${object.name}: ${error.message}`));
    }
    for(const [id,resource] of this.resources)if(!wanted.has(id)){this.releaseResource(resource);this.resources.delete(id);this.pose.delete(id);}
  }

  async decodeImage(resource,bytes,mime,index) {
    const url=URL.createObjectURL(new Blob([bytes],{type:mime}));
    try{
      const image=new Image();image.src=url;await image.decode();
      if(this.disposed||![...this.resources.values()].includes(resource))return;
      if(image.naturalWidth<1||image.naturalHeight<1||image.naturalWidth>4096||image.naturalHeight>4096)throw new RangeError('Texture dimensions exceed 4096 pixels.');
      resource.images[index]=image;
      resource.textures[index]=this.renderer.texture(image);
      this.onInvalidate();
    }finally{URL.revokeObjectURL(url);}
  }

  releaseResource(resource) {
    for(const handle of [...resource.meshes,...resource.textures,...resource.materialTextures.values()])if(handle)this.renderer.release(handle);
    resource.images.length=resource.textures.length=resource.meshes.length=0;
    resource.materialTextures.clear();
  }

  viewParameters(options=this.options) {
    const width=options.width??this.canvas.clientWidth,height=options.height??this.canvas.clientHeight;
    const unit=Math.max(12,Math.min(28,height/17))*options.zoom;
    return {width,height,unit,cx:width*.5+options.panX,cy:height*(options.view==='map'?.5:.57)+options.panY};
  }

  projectPoint(x,y,z) {
    const view=this.viewParameters();
    if(this.options.view==='map')return {x:view.cx+x*view.unit,y:view.cy+z*view.unit};
    const unit=view.unit*.83;
    return {x:view.cx+(x-z)*unit*.72,y:view.cy+(x+z)*unit*.34-y*unit*.8};
  }

  render(project,options={}) {
    if(this.disposed)return false;
    this.options={...this.options,...options,width:options.width??this.canvas.clientWidth,height:options.height??this.canvas.clientHeight};
    const view=this.viewParameters();
    if(!view.width||!view.height)return false;
    const dpr=Math.min(globalThis.devicePixelRatio||1,2);
    if(this.canvas.width!==Math.round(view.width*dpr)||this.canvas.height!==Math.round(view.height*dpr)){
      this.canvas.width=Math.round(view.width*dpr);this.canvas.height=Math.round(view.height*dpr);
    }
    this.load(project);
    const items=[{mesh:this.plane,model:placement([0,-.04,0],[100,1,100]),color:[.09,.12,.135,1],castShadow:false,receiveShadow:true},
      {mesh:this.grid,unlit:true,castShadow:false,receiveShadow:false}];
    const selection=[];
    for(const object of project.objects){
      if(!object.visible||(options.play&&object.type==='player'))continue;
      const model=objectMatrix(object),color=rgba(object.color),resource=this.resources.get(object.id),added=[];
      const add=(mesh,position,scale,tint=color,extra={})=>added.push({mesh,model:multiplyMatrices(model,placement(position,scale)),color:tint,...extra});
      if(object.type==='model'&&resource?.model){
        const worlds=this.pose.get(object.id)??resource.worlds;
        for(const entry of resource.primitives){
          const material=entry.material;
          if(entry.skin&&entry.lastWorlds!==worlds){
            skinPrimitive(entry.primitive,entry.skin,worlds,entry.mesh);
            entry.lastWorlds=worlds;
          }
          const nodeMatrix=worlds.subarray(entry.nodeIndex*16,entry.nodeIndex*16+16);
          let texture=null;
          if(material.texture!==undefined&&resource.images[material.texture]){
            const textureKey=JSON.stringify([material.texture,material.sampler]);
            texture=resource.materialTextures.get(textureKey);
            if(!texture){
              texture=this.renderer.texture(resource.images[material.texture]);
              texture.sampler=material.sampler;
              resource.materialTextures.set(textureKey,texture);
            }
          }
          added.push({mesh:entry.mesh,model:entry.skin?model:multiplyMatrices(model,nodeMatrix),
            color:Array.from(material.color,(value,index)=>index<3?value*color[index]:value),texture,blend:material.alphaMode==='BLEND',opaque:material.alphaMode==='OPAQUE',mask:material.alphaMode==='MASK',
            cutout:material.alphaMode==='MASK'?material.alphaCutoff:undefined,
            shadowCutoff:material.alphaMode==='MASK'?material.alphaCutoff:undefined,
            doubleSided:material.doubleSided,castShadow:material.alphaMode!=='BLEND',specular:.12});
        }
        if(object.id===options.selected&&options.showSkeleton){
          this.addSkeleton(items,resource.model,worlds,model,options.jointIndex);
        }
      }else if(object.type==='mesh'&&resource?.meshes[0]){
        added.push({mesh:resource.meshes[0],model,color:[1,1,1,1],specular:.1});
      }else if(object.type==='image'){
        added.push({mesh:this.plane,model,texture:resource?.textures[0],color:[1,1,1,1],blend:true,castShadow:false,receiveShadow:false,unlit:true});
      }else if(object.type==='sphere')add(this.sphere,[0,0,0],[1,1,1],color,{specular:.25});
      else if(object.type==='tree'){add(this.box,[0,0,0],[.18,1.2,.18],[.4,.26,.16,1]);add(this.sphere,[0,.95,0],[.95,1.3,.95]);}
      else if(object.type==='building'){add(this.box,[0,0,0],[1.24,2,1.24]);add(this.box,[0,2,0],[1.35,.1,1.35],[.2,.24,.27,1]);}
      else if(object.type==='camera'){add(this.box,[0,0,0],[.42,.28,.3]);add(this.box,[0,.08,-.23],[.22,.14,.2],[.09,.13,.17,1]);}
      else if(object.type==='light')add(this.sphere,[0,0,0],[.4,.4,.4],color,{unlit:true,castShadow:false});
      else if(object.type==='player'){add(this.box,[0,0,0],[.07,1,.07]);add(this.box,[.22,.7,0],[.4,.3,.05]);}
      else if(object.type==='rig'){
        const pose=options.rigPose??[0,0,.42,0,.82,0];
        for(let joint=0;joint<2;joint++){
          const x=pose[joint*2],y=pose[joint*2+1],dx=pose[joint*2+2]-x,dy=pose[joint*2+3]-y,length=Math.hypot(dx,dy);
          const bar={position:[x,y,0],rotation:[0,0,Math.atan2(dy,dx)*180/Math.PI-90],scale:[.12,length,.12]};
          added.push({mesh:this.box,model:multiplyMatrices(model,objectMatrix(bar)),color});
        }
      }else add(this.box,[0,0,0],[.92,1.05,.92]);
      for(const item of added)item.objectId=object.id;
      items.push(...added);
      if(object.id===options.selected)selection.push(...added);
    }
    if(options.play){
      const p=options.play.position;
      items.push({mesh:this.sphere,model:placement([p[0],(options.play.height??0)+.1,p[2]],[.45,1.2,.45]),color:[.45,.84,.75,1]});
    }
    this.lastItems=items.filter(item=>item.objectId!==undefined);
    const selectedBounds=boundsOfItems(selection);
    if(selectedBounds)this.addSelection(items,selectedBounds);
    // View-space depth order is stable for transparent planes and glTF materials.
    items.sort((a,b)=>Number(Boolean(a.blend))-Number(Boolean(b.blend))||
      (a.blend&&b.blend?this.depth(a.model)-this.depth(b.model):0));
    const unit=view.unit*.83,w=view.width,h=view.height;
    const projection=this.options.view==='map'
      ?new Float32Array([2*view.unit/w,0,0,0, 0,0,-1/12000,0, 0,-2*view.unit/h,0,0, 2*view.cx/w-1,1-2*view.cy/h,0,1])
      :new Float32Array([2*unit*.72/w,-2*unit*.34/h,-.5/12000,0, 0,2*unit*.8/h,-.7/12000,0, -2*unit*.72/w,-2*unit*.34/h,-.5/12000,0, 2*view.cx/w-1,1-2*view.cy/h,0,1]);
    this.projection=projection;
    const focus=[0,0,0];
    const result=this.renderer.render({items,viewProjection:projection,lightViewProjection:MaterialRenderer.sunMatrix(focus,SUN,50),lightDirection:SUN,
      eye:[24,32,24],clearColor:[.09,.12,.135,1],lighting:{ambient:[.67,.67,.68],diffuse:[.38,.38,.36]}});
    return result;
  }

  depth(matrix=IDENTITY){return matrix[12]+matrix[14]+matrix[13]*1.4;}

  addSkeleton(items,model,worlds,objectTransform,selectedJoint) {
    const joints=new Set(model.skins.flatMap(skin=>skin.joints));
    // Node-only rigs can also be edited and inspected without a skinned mesh.
    if(!joints.size)model.nodes.forEach((node,index)=>{if(node.children.length||node.parent!==undefined)joints.add(index);});
    const thickness=.025/clamp(this.options.zoom,.3,4);
    const positions=new Map([...joints].map(index=>{
      const offset=index*16;
      return [index,transformPoint(objectTransform,worlds[offset+12],worlds[offset+13],worlds[offset+14])];
    }));
    for(const joint of joints){
      const point=positions.get(joint),selected=joint===selectedJoint,color=selected?[1,.56,.20,1]:[.35,.91,.96,1];
      const radius=(selected?4:2.7)*thickness;
      items.push({mesh:this.sphere,model:placement([point[0],point[1]-radius*.5,point[2]],[radius,radius,radius]),color,unlit:true,overlay:true,castShadow:false,receiveShadow:false});
      let parent=model.nodes[joint].parent;
      while(parent!==undefined&&!joints.has(parent))parent=model.nodes[parent].parent;
      if(parent===undefined)continue;
      const start=positions.get(parent),delta=point.map((value,index)=>value-start[index]),length=Math.hypot(...delta);
      if(length<1e-7)continue;
      const y=delta.map(value=>value/length),seed=Math.abs(y[2])<.9?[0,0,1]:[1,0,0];
      const x=[y[1]*seed[2]-y[2]*seed[1],y[2]*seed[0]-y[0]*seed[2],y[0]*seed[1]-y[1]*seed[0]];
      const magnitude=Math.hypot(...x);for(let axis=0;axis<3;axis++)x[axis]/=magnitude;
      const z=[x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]];
      const transform=new Float32Array([...x.map(value=>value*thickness),0,...delta,0,...z.map(value=>value*thickness),0,...start,1]);
      items.push({mesh:this.box,model:transform,color,unlit:true,overlay:true,castShadow:false,receiveShadow:false});
    }
  }

  addSelection(items,{min,max}) {
    const size=max.map((value,index)=>Math.max(.06,value-min[index]));
    const thickness=.025/clamp(this.options.zoom,.3,4),color=[1,.68,.32,1];
    for(let axis=0;axis<3;axis++)for(let a=0;a<2;a++)for(let b=0;b<2;b++){
      const other=[0,1,2].filter(value=>value!==axis),position=min.slice(),scale=[thickness,thickness,thickness];
      position[other[0]]=a?max[other[0]]:min[other[0]];position[other[1]]=b?max[other[1]]:min[other[1]];
      scale[axis]=size[axis];
      for(const c of [0,2])if(c===axis)position[c]+=size[c]/2;
      if(axis!==1)position[1]-=thickness/2;
      items.push({mesh:this.box,model:placement(position,scale),color,unlit:true,castShadow:false,receiveShadow:false});
    }
  }

  pick(x,y) {
    // The affine editor camera has parallel rays. Their origin can be recovered
    // directly from its screen equations; triangles are then tested in world space.
    const v=this.viewParameters();let origin,direction;
    if(this.options.view==='map'){origin=[(x-v.cx)/v.unit,20000,(y-v.cy)/v.unit];direction=[0,-1,0];}
    else{
      const a=(x-v.cx)/(v.unit*.83*.72),b=(y-v.cy)/(v.unit*.83),height=20000;
      const sum=(b+height*.8)/.34;
      origin=[(sum+a)/2,height,(sum-a)/2];direction=[-.8/.68,-1,-.8/.68];
    }
    let nearest=null,distance=Infinity;
    for(const item of this.lastItems){
      const mesh=item.mesh,vertices=mesh.vertices,matrix=item.model??IDENTITY,count=mesh.count;
      for(let i=0;i<count;i+=3){
        const points=[];
        for(let j=0;j<3;j++){const index=(mesh.indices?mesh.indices[i+j]:i+j)*11;points.push(transformPoint(matrix,vertices[index],vertices[index+1],vertices[index+2]));}
        const hit=rayTriangle(origin,direction,...points);
        if(hit!==null&&hit<distance){distance=hit;nearest=item.objectId;}
      }
    }
    return nearest;
  }

  dispose() {
    if(this.disposed)return;
    this.disposed=true;
    for(const resource of this.resources.values())this.releaseResource(resource);
    this.resources.clear();this.pose.clear();
    this.canvas.removeEventListener('webglcontextrestored',this.onContextRestored);
    this.renderer.dispose();
  }
}

function rayTriangle(origin,direction,a,b,c) {
  const edge1=b.map((v,i)=>v-a[i]),edge2=c.map((v,i)=>v-a[i]);
  const cross=(u,v)=>[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  const dot=(u,v)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
  const h=cross(direction,edge2),det=dot(edge1,h);
  if(Math.abs(det)<1e-9)return null;
  const inv=1/det,s=origin.map((v,i)=>v-a[i]),u=inv*dot(s,h);
  if(u<0||u>1)return null;
  const q=cross(s,edge1),v=inv*dot(direction,q);
  if(v<0||u+v>1)return null;
  const t=inv*dot(edge2,q);return t>=0?t:null;
}
