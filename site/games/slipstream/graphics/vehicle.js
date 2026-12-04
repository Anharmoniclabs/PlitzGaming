import {Mesh,box} from '../../../graphics/mesh.js';

const white='dedfe2', pearl='b3b9c4', dark='26334a', carbon='131c2a', steel='546277', glass='36586d';
const accents=['f36840','65cddb','c3df58','e3b6f5','f0ae58'];

// A closed faceted loft. Stations run from tail to nose; each builds its own shoulder and belly.
function loft(m,stations,base,palette) {
  const rings=stations.map(([z,w,b,t,x=0])=>[
    [x-w*.68,b,z],[x-w,b+(t-b)*.37,z],[x-w*.72,t-.05,z],
    [x,t,z],[x+w*.72,t-.05,z],[x+w,b+(t-b)*.37,z],[x+w*.68,b,z]
  ]);
  for(let j=0;j<rings.length-1;j++)for(let i=0;i<7;i++) {
    const n=(i+1)%7;
    m.quad(rings[j][i],rings[j+1][i],rings[j+1][n],rings[j][n],palette[i]||base,0,2);
  }
  for(const k of [0,rings.length-1]) {
    const ring=rings[k];
    for(let i=1;i<6;i++) m.tri(ring[0],ring[i],ring[i+1],base,0,2);
  }
}
function panel(m,poly,bottom,col,side=dark) {
  const lower=poly.map(p=>[p[0],p[1]-bottom,p[2]]);
  for(let i=1;i<poly.length-1;i++)m.tri(poly[0],poly[i],poly[i+1],col,0,2,[0,1,0]);
  for(let i=0;i<poly.length;i++){const j=(i+1)%poly.length;m.quad(lower[i],lower[j],poly[j],poly[i],side,0,2);}
}

export function makeVehicle(livery=0) {
 const m=new Mesh(), paint=accents[livery%accents.length];
 loft(m,[[-2.18,.66,-.38,.12],[-1.62,.94,-.32,.37],[.24,.80,-.27,.47],[1.53,.55,-.20,.31],[2.8,.10,-.06,.05]],dark,[carbon,steel,white,pearl,white,steel,carbon]);
 // Recessed armored deck with a faceted, tinted canopy.
 loft(m,[[-1.06,.49,.21,.39],[-.64,.56,.30,.67],[.20,.44,.43,.84],[.83,.33,.34,.67],[1.35,.16,.27,.33]],dark,[carbon,dark,'6c8296',glass,'7c9bab',dark,carbon]);
 for(const sign of [-1,1]){
   const sym=p=>[p[0]*sign,p[1],p[2]];
   const symPoly=pts=>pts.map(sym);
   panel(m,symPoly([[.70,.28,-.98],[1.87,.13,-2.1],[2.08,.11,-1.81],[1.45,.21,.95],[.72,.38,1.7]]),.17,paint);
   panel(m,symPoly([[.83,.32,-.67],[1.63,.19,-1.43],[1.75,.19,-1.31],[1.35,.255,.53]]),.04,pearl);
   panel(m,symPoly([[1.82,.16,-1.64],[1.91,.16,-1.72],[1.49,.253,.29],[1.39,.259,.47]]),.022,carbon);
   // Independent vector-thrust nacelles, segmented armor and nozzle housings.
   const x=sign*1.21;
   loft(m,[[-2.47,.34,-.24,.12,x],[-2.14,.45,-.31,.3,x],[-1.24,.46,-.19,.37,x],[-.02,.30,-.13,.30,x],[.69,.10,-.04,.15,x]],carbon,[carbon,steel,pearl,paint,white,steel,carbon]);
   for(let i=0;i<3;i++) {
     const z=-1.86+i*.25;
     panel(m,symPoly([[1.03,.36,z],[1.45,.32,z-.1],[1.41,.33,z+.01],[1.02,.365,z+.085]]),.022,carbon);
   }
   // Swept vertical stabilizers. The tip is raked toward the outside of the craft.
   const blade=symPoly([[1.37,.28,-1.94],[1.51,.34,-.92],[1.69,.95,-1.75],[1.63,.88,-2.17]]);
   m.quad(...blade,white,0,2);
   const inner=blade.map(p=>[p[0]-.075*sign,p[1],p[2]]);
   m.quad(...inner,paint,0,2);
   for(let i=0;i<4;i++)m.quad(blade[i],blade[(i+1)%4],inner[(i+1)%4],inner[i],pearl,0,2);
   m.quad(...symPoly([[1.625,.884,-2.161],[1.683,.945,-1.75],[1.656,.846,-1.648],[1.61,.797,-2.064]]),paint,0,2);
   // Two rectangular exhaust apertures with machined concentric collars.
   const rear=-2.482;
   for(const [w,h,z,col,light] of [[.68,.33,rear,steel,0],[.56,.25,rear-.012,'172335',0],[.48,.155,rear-.024,'50cae6',1],[.32,.066,rear-.03,'dcffff',1]]){
     m.quad([x-w/2,-.06-h/2,z],[x+w/2,-.06-h/2,z],[x+w/2,-.06+h/2,z],[x-w/2,-.06+h/2,z],col,light,2);
   }
   // Surface stencils and narrow running lamps.
   for(let i=0;i<3;i++) {
    const z=.45+i*.15;
    panel(m,symPoly([[.89,.343,z],[1.055,.312,z-.082],[1.04,.314,z-.003],[.88,.345,z+.08]]),.014,white);
   }
   m.quad(...symPoly([[.17,.092,2.56],[.22,.117,2.28],[.255,.115,2.23],[.20,.087,2.54]]),'bcf8ff',1,2);
 }
 panel(m,[[-.12,.325,1.37],[-.06,.07,2.74],[.06,.07,2.74],[.12,.325,1.37]],.014,paint);
 box(m,[0,.17,-1.83],.88,.12,.46,carbon,steel,0,2);
 for (const x of [-.2,0,.2]) box(m,[x,.235,-1.85],.09,.025,.33,'394b5d',pearl,0,2);
 m.quad([-.48,-.06,-2.2],[.48,-.06,-2.2],[.45,.025,-2.2],[-.45,.025,-2.2],'ff4d38',1,2);
 return m.finish();
}

export function makePlumes() {
 const m=new Mesh();
 for (const x of [-1.21,1.21]) {
   const a=[x-.24,-.13,-2.51],b=[x+.24,-.13,-2.51],c=[x+.24,.027,-2.51],d=[x-.24,.027,-2.51],tip=[x,-.08,-3.92];
   for(const [p,q] of [[a,b],[b,c],[c,d],[d,a]])m.tri(p,q,tip,'4798dc',1,3);
   m.tri([x-.14,-.035,-2.53],[x+.14,-.035,-2.53],[x,-.06,-3.35],'c9fcff',1,3);
 }
 return m.finish();
}
