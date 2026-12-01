import {HORIZON_UV,HALF_VIEW,VE} from './sky-image.js';

export const worldVS = `
attribute vec3 aPos,aNorm,aColor;
attribute float aEm,aKind;
uniform vec3 uEye,uRight,uUp,uForward,uOrigin,uX,uY,uZ;
uniform vec2 uLens;
uniform float uFlame;
varying vec3 vP,vN,vC;
varying float vE,vK,vDepth; varying vec3 vLocal;
void main(){
 vec3 p=aPos;vLocal=p;
 if(aKind>2.5 && aKind<3.5)p.z=-2.5+(p.z+2.5)*uFlame;
 vP=uOrigin+uX*p.x+uY*p.y+uZ*p.z;
 vN=normalize(uX*aNorm.x+uY*aNorm.y+uZ*aNorm.z);
 vec3 rel=vP-uEye;
 vDepth=dot(rel,uForward);
 vC=aColor;vE=aEm;vK=aKind;
 gl_Position=vec4(dot(rel,uRight)*uLens.x,dot(rel,uUp)*uLens.y,
 vDepth*1.00048-.30007,vDepth);
}`;

export const worldFS = `
precision highp float;
varying vec3 vP,vN,vC; varying float vE,vK,vDepth; varying vec3 vLocal;
uniform vec3 uEye;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*4375.545);}
void main(){
 vec3 n=normalize(vN), eye=normalize(uEye-vP), sun=normalize(vec3(.66,.7,.3));
 if(dot(n,eye)<0.)n=-n;
 float light=max(0.,dot(n,sun)),top=max(n.y,0.);
 vec3 c=vC*(vec3(.52,.55,.66)+vec3(.42,.30,.17)*light+.16*top);
 float rim=pow(1.-max(0.,dot(n,eye)),2.);
 if(vK>.5 && vK<1.5){
    float grain=(hash(floor(vP.xz*61.5))-.5)*.027/(1.+vDepth*.05);
    float gloss=pow(max(0.,dot(reflect(-sun,n),eye)),14.)*.18;
    c+=vec3(grain)+gloss*vec3(1.,.65,.4);
 } else if(vK>1.5 && vK<2.5){
    c+=vec3(.27,.38,.46)*rim*.55;
    c+=pow(max(0.,dot(reflect(-sun,n),eye)),27.)*.67*vec3(1.,.84,.68);
 } else if(vK>3.5 && vK<4.5 && n.y<.5){
    float coord=abs(n.x)>.68?vP.z:vP.x;
    vec2 q=vec2(coord*1.05,vP.y*1.35);
    vec2 f=fract(q);
    float fade=1.-smoothstep(80.,230.,vDepth);
    if(f.x>.22 && f.x<.78 && f.y>.34 && f.y<.59){
       c=mix(c,hash(floor(q)*.39)>.73?vec3(.96,.63,.35):vec3(.35,.49,.55),.70*fade);
    }
 }
 c=mix(c,vC*(1.+.17*vE),vE);
 if(vK>4.5 && vK<5.5)c=vec3(.084,.103,.137);
 if(vK>5.5){
   float detail=sin(vP.x*.069+sin(vP.z*.136)*2.)*cos(vP.z*.081+sin(vP.x*.127)*2.4);
   c*=.92+.15*detail;
 }
 float fog=(1.-exp(-max(vDepth-12.,0.)*.0030))*.87;
 c=mix(c,vec3(.57,.53,.61),fog);
 float alpha=1.;
 if(vK>2.5 && vK<3.5){
   float tail=clamp((-vLocal.z-2.5)/1.42,0.,1.);
   float side=abs(abs(vLocal.x)-1.21)/.27;
   alpha=(1.-tail)*(1.-tail)*(.50+.50*(1.-smoothstep(.25,1.,side)));
   c=mix(vec3(.29,.65,1.),vec3(.78,.98,1.),(1.-tail)*(1.-side));
 }
 if(vK>4.5 && vK<5.5)alpha=vE;
 gl_FragColor=vec4(c,alpha);
}`;

export const skyVS = `
attribute vec2 aCoord;
varying vec2 uv;
void main(){uv=aCoord;gl_Position=vec4(aCoord,.999,1.);}
`;
export const skyFS = `
precision highp float;
varying vec2 uv;
uniform vec3 uForward,uRight,uUp;
uniform vec2 uLens;
uniform bool uHasSky;uniform sampler2D uSky;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){
 vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
 return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);
}
float ridge(vec2 d,float s,float off){
 vec2 q=d*s+vec2(off,off*.7);
 return .61*noise(q)+.25*noise(q*2.3)+.14*noise(q*5.17);
}
void main(){
 vec3 d=normalize(uForward+uRight*(uv.x/uLens.x)+uUp*(uv.y/uLens.y));
 vec2 az=normalize(d.xz);
 vec3 sun=normalize(vec3(.63,.195,1.0));
 float alt=d.y;
 float delta=length(d-sun);
 float hor=exp(-max(alt,0.)*5.2);
 vec3 high=mix(vec3(.07,.13,.235),vec3(.15,.22,.36),clamp(1.-alt,0.,1.));
 vec3 sky=mix(high,vec3(.66,.62,.68),hor);
 sky+=vec3(.42,.165,.020)*exp(-delta*3.5)*(.5+hor*.5);
 float disc=1.-smoothstep(.085,.087,delta);
 float stripe=smoothstep(.04,.18,abs(sin((d.y-sun.y)*185.)));
 disc*=mix(stripe,1.,smoothstep(-.09,.0,d.y-sun.y));
 sky=mix(sky,vec3(1.,.77,.56)+vec3(.02,.08,.1)*smoothstep(-.08,.08,d.y-sun.y),disc);
 vec2 starCell=floor((d.xz+vec2(d.y*.7,d.y*1.7))*420.);
 float star=smoothstep(.997,1.,h(starCell))*smoothstep(.16,.55,alt);
 sky+=vec3(.35,.4,.48)*star;
 float cloudLayer=smoothstep(.12,.32,alt)*(1.-smoothstep(.36,.7,alt));
 vec2 cv=az*5.+vec2(0.,alt*21.);
 float cloud=smoothstep(.66,.85,noise(cv)*.6+noise(cv*2.17)*.4)*cloudLayer;
 sky=mix(sky,vec3(.69,.64,.72),cloud*.24);
 float rear=.020+ridge(az,10.,7.)*.134;
 float mid=-.034+ridge(az,13.,18.)*.135;
 float front=-.095+ridge(az,15.,38.)*.135;
 if(alt<rear){
   float dl=ridge(normalize(az+vec2(az.y,-az.x)*.015),10.,7.)-ridge(az,10.,7.);
   float side=clamp(.52+dl*4.+(rear-alt)*1.9,0.,1.);
   sky=mix(vec3(.60,.54,.62),vec3(.66,.59,.64),side);
 }
 if(alt<mid){
   float dl=ridge(normalize(az+vec2(az.y,-az.x)*.012),13.,18.)-ridge(az,13.,18.);
   sky=mix(vec3(.44,.43,.53),vec3(.55,.49,.56),clamp(.45+dl*5.,0.,1.));
 }
 if(alt<front){
   float dl=ridge(normalize(az+vec2(az.y,-az.x)*.013),15.,38.)-ridge(az,15.,38.);
   sky=mix(vec3(.30,.32,.40),vec3(.42,.39,.47),clamp(.48+dl*4.,0.,1.));
 }
 if(alt<-.072)sky=mix(sky,vec3(.155,.19,.24),smoothstep(.072,.47,-alt));
 if(uHasSky){
   float arc=atan(d.x,d.z)/${HALF_VIEW.toFixed(6)}+.52;
   float ux=1.-abs(mod(arc,2.)-1.);
   float uy=${HORIZON_UV.toFixed(6)}-d.y/(max(length(d.xz),.01)*${VE.toFixed(6)});
   vec3 farArt=texture2D(uSky,vec2(ux,clamp(uy,0.,1.))).rgb;
   sky=mix(sky,farArt,smoothstep(-.05,.025,uy)*(1.-smoothstep(1.,1.08,uy)));
 }
 sky-=.038*dot(uv,uv)*vec3(.7,.8,1.);
 sky+=(h(gl_FragCoord.xy)-.5)/255.;
 gl_FragColor=vec4(sky,1.);
}
`;
